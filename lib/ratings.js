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

// deadline — момент, к которому нужно успеть (функция на Vercel не может работать бесконечно)
async function get(path, deadline, retry = true) {
  const left = deadline - Date.now();
  if (left < 800) throw Object.assign(new Error("нет времени"), { status: "timeout" });
  let r;
  try {
    r = await fetch(BASE + path, {
      headers: { "X-API-KEY": KEY, accept: "application/json" },
      signal: AbortSignal.timeout(Math.min(5000, left)),
    });
  } catch (e) {
    throw Object.assign(new Error("Kinopoisk API не ответил"), { status: e.name === "TimeoutError" ? "timeout" : "network" });
  }
  if (r.status === 429 && retry && left > 3000) {
    // слишком часто — подождать и повторить один раз
    await new Promise((ok) => setTimeout(ok, 1100));
    return get(path, deadline, false);
  }
  if (r.status === 402 || r.status === 401 || r.status === 403) throw Object.assign(new LimitError(`Kinopoisk API ${r.status}`), { status: r.status });
  if (r.status === 404 || r.status === 400) return null;
  if (!r.ok) throw Object.assign(new Error(`Kinopoisk API ${r.status}`), { status: r.status });
  return r.json();
}

const norm = (s) => String(s || "").toLowerCase().replace(/ё/g, "е").replace(/[^\p{L}\p{N}]+/gu, "");
const isSeries = (t) => /SERIES|MINI|TV_SHOW/.test(t || "");

// Поиск по названию и году — когда нет ни номера Кинопоиска, ни IMDb
async function byTitle(item, deadline) {
  const names = [item.title, item.original].map(norm).filter(Boolean);
  if (!names.length) return null;
  const y = Number(item.year) || 0;
  for (const kw of [item.original, item.title].filter(Boolean)) {
    const q = new URLSearchParams({ keyword: kw, order: "NUM_VOTE" });
    if (y) { q.set("yearFrom", String(y - 1)); q.set("yearTo", String(y + 1)); }
    const res = await get(`/api/v2.2/films?${q}`, deadline);
    const hit = ((res && res.items) || []).find((x) =>
      isSeries(x.type) === (item.kind === "tv") &&
      [x.nameRu, x.nameEn, x.nameOriginal].map(norm).some((n) => n && names.includes(n)));
    if (hit) return hit;
  }
  return null;
}

// item: { kind, kpId?, imdbId?, title, original, year } → { kpId, kpRating, imdbRating } или null
export async function fetchRatings(item, deadline = Date.now() + 8000) {
  if (!KEY) return null;
  let f = null;
  if (item.kpId) f = await get(`/api/v2.2/films/${Number(item.kpId)}`, deadline);
  if (!f && /^tt\d+$/.test(item.imdbId || "")) {
    const res = await get(`/api/v2.2/films?imdbId=${item.imdbId}`, deadline);
    const list = (res && res.items) || [];
    f = list.find((x) => isSeries(x.type) === (item.kind === "tv")) || list[0] || null;
  }
  if (!f) f = await byTitle(item, deadline);
  if (!f) return null;
  return {
    kpId: Number(f.kinopoiskId) || item.kpId || null,
    kpRating: num(f.ratingKinopoisk),
    imdbRating: num(f.ratingImdb),
  };
}
