// Номер фильма на Кинопоиске по ID из TMDB или IMDb — из Wikidata (бесплатно, без ключа).
// Свойства Wikidata: P2603 — Kinopoisk film ID, P4947 — TMDB movie ID, P4983 — TMDB TV series ID, P345 — IMDb ID.
const ENDPOINT = "https://query.wikidata.org/sparql";
const TMDB_PROP = { movie: "P4947", tv: "P4983" };

const lit = (s) => `"${String(s).replace(/[^\w-]/g, "")}"`;

// items: [{ key, kind, tmdbId, imdbId }] → Map(key → номер на Кинопоиске)
export async function lookupKp(items) {
  const found = new Map();
  const list = items.filter((i) => TMDB_PROP[i.kind] && i.tmdbId);
  if (!list.length) return found;

  const parts = [];
  for (const kind of ["movie", "tv"]) {
    const ids = list.filter((i) => i.kind === kind).map((i) => lit(i.tmdbId));
    if (ids.length) parts.push(`{ VALUES ?tmdb { ${ids.join(" ")} } ?f wdt:${TMDB_PROP[kind]} ?tmdb . BIND("${kind}" AS ?kind) }`);
  }
  const imdb = list.filter((i) => /^tt\d+$/.test(i.imdbId || "")).map((i) => lit(i.imdbId));
  if (imdb.length) parts.push(`{ VALUES ?imdb { ${imdb.join(" ")} } ?f wdt:P345 ?imdb . }`);

  const query = `SELECT ?kind ?tmdb ?imdb ?kp WHERE { ${parts.join(" UNION ")} ?f wdt:P2603 ?kp . }`;
  const r = await fetch(ENDPOINT, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      accept: "application/sparql-results+json",
      "user-agent": "kinovecher/1.0 (https://github.com/alaniyajq-rgb/kino-govno)",
    },
    body: new URLSearchParams({ query }),
    signal: AbortSignal.timeout(8000),
  });
  if (!r.ok) throw new Error(`Wikidata ${r.status}`);
  const rows = (await r.json()).results?.bindings || [];

  for (const row of rows) {
    const kp = Number(row.kp?.value);
    if (!Number.isInteger(kp) || kp <= 0) continue;
    const hit = row.tmdb
      ? list.find((i) => i.kind === row.kind?.value && String(i.tmdbId) === row.tmdb.value)
      : list.find((i) => i.imdbId === row.imdb?.value);
    // Совпадение по TMDB важнее совпадения по IMDb
    if (hit && (!found.has(hit.key) || row.tmdb)) found.set(hit.key, kp);
  }
  return found;
}
