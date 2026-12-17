// GET /api/status — диагностика без PIN: только счётчики, без названий фильмов
import { kv, parse } from "../lib/store.js";
import { roomKey } from "../lib/room.js";
import { ratingsEnabled } from "../lib/ratings.js";

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  const items = Object.values((await kv.hgetall(roomKey("items"))) || {}).map(parse).filter(Boolean);
  const count = (f) => items.filter(f).length;
  let last = null, kp = null;
  try { last = parse(await kv.get("diag:ratings")); } catch {}
  try { kp = parse(await kv.get("diag:kp")); } catch {}
  res.status(200).json({
    ratingsKey: ratingsEnabled(),
    pin: !!String(process.env.SITE_PIN || "").trim(),
    total: items.length,
    withKpId: count((i) => i.kpId),
    kpIdNotFound: count((i) => i.kpId === null),
    kpIdNotLooked: count((i) => i.kpId === undefined),
    withKpRating: count((i) => i.kpRating),
    withImdbRating: count((i) => i.imdbRating),
    ratingsChecked: count((i) => i.ratingsAt),
    ratingsRetryLater: count((i) => i.ratingsTry && !i.ratingsAt),
    withImdbId: count((i) => i.imdbId),
    checkedByNewVersion: count((i) => i.ratingsV === 2),
    withoutKpRating: items.filter((i) => !i.kpRating).map((i) => i.key),
    lastRatingsRun: last,
    lastWikidataError: kp,
  });
}
