// Оценки Кинопоиска и IMDb — из неофициального API Кинопоиска (kinopoiskapiunofficial.tech).
// Ключ задаётся в Vercel: переменная KINOPOISK_API_KEY. Без ключа оценки просто не подтягиваются.
const KEY = String(process.env.KINOPOISK_API_KEY || "").trim();
const BASE = "https://kinopoiskapiunofficial.tech";

export const ratingsEnabled = () => !!KEY;
export const RATINGS_TTL = 14 * 24 * 3600 * 1000; // обновлять раз в две недели

export class LimitError extends Error {}

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 10) / 10 : null;
};

async function get(path) {
  const r = await fetch(BASE + path, {
    headers: { "X-API-KEY": KEY, accept: "application/json" },
    signal: AbortSignal.timeout(8000),
  });
  if (r.status === 402 || r.status === 401 || r.status === 403) throw new LimitError(`Kinopoisk API ${r.status}`);
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`Kinopoisk API ${r.status}`);
  return r.json();
}

// item: { kind, kpId?, imdbId? } → { kpId, kpRating, imdbRating } или null, если фильм не нашёлся
export async function fetchRatings(item) {
  if (!KEY) return null;
  let f = null;
  if (item.kpId) {
    f = await get(`/api/v2.2/films/${Number(item.kpId)}`);
  } else if (/^tt\d+$/.test(item.imdbId || "")) {
    const res = await get(`/api/v2.2/films?imdbId=${item.imdbId}`);
    const list = (res && res.items) || [];
    const wantTv = item.kind === "tv";
    f = list.find((x) => /SERIES|MINI/.test(x.type || "") === wantTv) || list[0] || null;
  }
  if (!f) return null;
  return {
    kpId: Number(f.kinopoiskId) || item.kpId || null,
    kpRating: num(f.ratingKinopoisk),
    imdbRating: num(f.ratingImdb),
  };
}
