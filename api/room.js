// GET  /api/room — всё содержимое комнаты
// POST /api/room — действие: add | status | remove | rate | kp | ratings
import { kv, parse } from "../lib/store.js";
import { fetchItem, tmdb, TmdbError } from "../lib/tmdb.js";
import { cleanItemKey, roomKey, loadRoom, isPerson } from "../lib/room.js";
import { checkPin } from "../lib/pin.js";
import { lookupKp } from "../lib/kp.js";
import { fetchRatings, ratingsEnabled, RATINGS_TTL, LimitError } from "../lib/ratings.js";

const MAX_ITEMS = 500;

// Пора ли (пере)запросить оценки: с оценками — раз в две недели, без — раз в сутки;
// фильмы, проверенные старой версией и оставшиеся без оценок, — сразу
function isStale(i, now) {
  const has = i.kpRating || i.imdbRating;
  if (!has && (i.ratingsV || 0) < 2) return true;
  return !(i.ratingsAt > now - (has ? RATINGS_TTL : 24 * 3600 * 1000));
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (!(await checkPin(req, res))) return;

  if (req.method === "GET") return res.status(200).json(await loadRoom());
  if (req.method !== "POST") return res.status(405).json({ error: "Метод не поддерживается" });

  const b = req.body || {};
  const member = String(b.member || "");
  if (!isPerson(member)) return res.status(403).json({ error: "Выберите, кто вы: Гурам или Аннет" });

  const itemsKey = roomKey("items");
  const ratingsKey = roomKey("ratings");

  try {
    switch (b.action) {
      case "add": {
        const key = cleanItemKey(b.key);
        if (!key) return res.status(400).json({ error: "Неверный фильм" });
        if (await kv.hget(itemsKey, key)) return res.status(409).json({ error: "Уже в списке" });
        const all = await kv.hgetall(itemsKey);
        if (all && Object.keys(all).length >= MAX_ITEMS) return res.status(400).json({ error: "В списке уже 500 позиций" });
        const [kind, id] = key.split("-");
        const item = await fetchItem(kind, Number(id));
        try { item.kpId = (await lookupKp([item])).get(key) || null; } catch {}
        try {
          const r = await fetchRatings(item, Date.now() + 8000);
          if (r) Object.assign(item, { kpId: item.kpId || r.kpId, kpRating: r.kpRating, imdbRating: r.imdbRating });
          if (ratingsEnabled()) item.ratingsAt = Date.now();
        } catch {}
        await kv.hset(itemsKey, {
          [key]: JSON.stringify({ ...item, status: "queue", addedBy: member, addedAt: Date.now(), watchedAt: null }),
        });
        break;
      }
      case "status": {
        const key = cleanItemKey(b.key);
        const item = key && parse(await kv.hget(itemsKey, key));
        if (!item) return res.status(404).json({ error: "Такого фильма нет в списке" });
        const watched = b.status === "watched";
        await kv.hset(itemsKey, {
          [key]: JSON.stringify({ ...item, status: watched ? "watched" : "queue", watchedAt: watched ? Date.now() : null }),
        });
        break;
      }
      case "remove": {
        const key = cleanItemKey(b.key);
        if (!key) return res.status(400).json({ error: "Неверный фильм" });
        await kv.hdel(itemsKey, key);
        const rs = await kv.hgetall(ratingsKey);
        const mine = Object.keys(rs || {}).filter((k) => k.startsWith(key + "|"));
        if (mine.length) await kv.hdel(ratingsKey, ...mine);
        break;
      }
      case "rate": {
        const key = cleanItemKey(b.key);
        const score = Number(b.score);
        if (!key || !(await kv.hget(itemsKey, key))) return res.status(404).json({ error: "Такого фильма нет в списке" });
        if (score === 0) await kv.hdel(ratingsKey, `${key}|${member}`);
        else if (Number.isInteger(score) && score >= 1 && score <= 10) await kv.hset(ratingsKey, { [`${key}|${member}`]: String(score) });
        else return res.status(400).json({ error: "Оценка от 1 до 10" });
        break;
      }
      case "kp": {
        // Досчитать номера Кинопоиска для фильмов, у которых их ещё не искали
        const all = Object.values((await kv.hgetall(itemsKey)) || {}).map(parse).filter((i) => i && i.kpId === undefined);
        if (!all.length) break;
        let found;
        try { found = await lookupKp(all); } catch (e) {
          try { await kv.set("diag:kp", JSON.stringify({ at: Date.now(), error: String(e.message || e).slice(0, 200) })); } catch {}
          break;
        }
        const fresh = (await kv.hgetall(itemsKey)) || {};
        const upd = {};
        for (const i of all) {
          const cur = parse(fresh[i.key]);
          if (cur && cur.kpId === undefined) upd[i.key] = JSON.stringify({ ...cur, kpId: found.get(i.key) || null });
        }
        if (Object.keys(upd).length) await kv.hset(itemsKey, upd);
        break;
      }
      case "ratings": {
        // Подтянуть оценки КП и IMDb для фильмов без оценок или с устаревшими.
        // Новые фильмы начинаем не позже чем через 12 с, всё заканчиваем к 18 с (лимит функции — 30 с) и сохраняем всё, что успели.
        if (!ratingsEnabled()) break;
        const start = Date.now();
        const now = start;
        const deadline = start + 18000;
        const stale = Object.values((await kv.hgetall(itemsKey)) || {}).map(parse)
          .filter((i) => i && isStale(i, now) && !(i.ratingsTry > now - 10 * 60 * 1000))
          .sort((a, b) => (a.ratingsAt || 0) - (b.ratingsAt || 0) || (a.key < b.key ? -1 : 1));
        const got = {};
        const failed = [];
        const diag = { at: now, tried: 0, ok: 0, empty: 0, errors: {} };
        let stop = false;
        for (const i of stale) {
          if (stop || Date.now() - start > 12000) break;
          diag.tried++;
          try {
            if (!i.imdbId) {
              // у сериалов TMDB отдаёт IMDb только отдельным запросом
              try { i.imdbId = (await tmdb(`/${i.kind}/${i.tmdbId}/external_ids`)).imdb_id || null; } catch {}
            }
            const r = await fetchRatings(i, deadline);
            if (r) r.imdbId = i.imdbId;
            got[i.key] = r || { imdbId: i.imdbId };
            if (r && (r.kpRating || r.imdbRating)) diag.ok++; else diag.empty++;
          } catch (e) {
            const code = e.status || e.name || "error";
            diag.errors[code] = (diag.errors[code] || 0) + 1;
            if (e instanceof LimitError) stop = true;
            else if (code !== "timeout") failed.push(i.key);
            else break;
          }
        }
        const fresh = (await kv.hgetall(itemsKey)) || {};
        const upd = {};
        for (const [key, r] of Object.entries(got)) {
          const cur = parse(fresh[key]);
          if (cur) upd[key] = JSON.stringify({
            ...cur,
            kpId: cur.kpId || r.kpId || null,
            imdbId: cur.imdbId || r.imdbId || null,
            kpRating: r.kpRating ?? null,
            imdbRating: r.imdbRating ?? null,
            ratingsAt: now,
            ratingsV: 2,
            ratingsTry: undefined,
          });
        }
        // Неудачные не держим в начале очереди: повторим через 10 минут
        for (const key of failed) {
          const cur = parse(fresh[key]);
          if (cur) upd[key] = JSON.stringify({ ...cur, ratingsTry: now });
        }
        if (Object.keys(upd).length) await kv.hset(itemsKey, upd);
        diag.left = Math.max(0, stale.length - Object.keys(got).length - failed.length);
        try { await kv.set("diag:ratings", JSON.stringify(diag)); } catch {}
        return res.status(200).json({ ...(await loadRoom()), more: !stop && diag.left > 0 && diag.tried > 0 });
      }
      default:
        return res.status(400).json({ error: "Неизвестное действие" });
    }
  } catch (e) {
    return res.status(e instanceof TmdbError ? 502 : 500).json({ error: e instanceof TmdbError ? e.message : "Не сохранилось, попробуйте ещё раз" });
  }

  res.status(200).json(await loadRoom());
}
