// GET /api/status — диагностика без PIN: только счётчики, без названий фильмов
import { kv, parse } from "../lib/store.js";
import { roomKey } from "../lib/room.js";
import { ratingsEnabled } from "../lib/ratings.js";

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  const items = Object.values((await kv.hgetall(roomKey("items"))) || {}).map(parse).filter(Boolean);
  const count = (f) => items.filter(f).length;
  let last = null;
  try { last = parse(await kv.get("diag:ratings")); } catch {}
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
    lastRatingsRun: last,
  });
}
