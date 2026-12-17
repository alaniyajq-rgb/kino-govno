// Киновечер — клиент. Без сборки и фреймворков.
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// ---------- Локальные настройки ----------
const LS = {
  get(k, d = null) { try { return JSON.parse(localStorage.getItem("kv_" + k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem("kv_" + k, JSON.stringify(v)); } catch {} },
};
// Кто за этим устройством: ID одного из двух людей, выбирается один раз.
// Сервер знает список (GET /api/room → members); старый ID из прошлой версии сайта подходит, если совпадает.
let ME = LS.get("member");

// ---------- Состояние ----------
const state = {
  room: null,
  tab: "queue",
  kind: "all",
  sort: LS.get("sort", "added"),
  pick: null,
  openKey: null,
  results: [],
};

// ---------- API ----------
async function api(path, opts = {}) {
  const headers = { "x-pin": LS.get("pin", "") };
  if (opts.body) headers["content-type"] = "application/json";
  const r = await fetch(path, {
    method: opts.body ? "POST" : "GET",
    headers,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  let data = {};
  try { data = await r.json(); } catch {}
  if (!r.ok) {
    const e = new Error(data.error || "Сервер не ответил, попробуйте ещё раз");
    e.status = r.status;
    if (data.pin) { stopPolling(); showPin(); }
    throw e;
  }
  return data;
}
const act = (body) => api("/api/room", { body: { member: ME, ...body } });

// ---------- Мелочи интерфейса ----------
function toast(t) {
  const el = $("#toast");
  el.textContent = t;
  el.hidden = false;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => (el.hidden = true), 2400);
}
const img = (p, size = "w342") => (p ? `/api/img?s=${size}&p=${encodeURIComponent(p)}` : null);
const kindLabel = (k) => (k === "tv" ? "Сериал" : "Фильм");
const COLORS = ["#e07a5f", "#5b8def", "#9b6bd6", "#3fa98a", "#d9677f", "#c99a2e"];
const colorFor = (id) => state.room?.members.find((m) => m.id === id)?.color || COLORS[[...id].reduce((s, c) => s + c.charCodeAt(0), 0) % COLORS.length];
const nameOf = (id) => {
  if (id === ME) return "Вы";
  const m = state.room?.members.find((m) => m.id === id);
  return m ? m.name : "Кто-то";
};
function posterHTML(item, size, extra = "") {
  const src = img(item.poster, size);
  return `<div class="poster">${src
    ? `<img src="${src}" alt="Постер: ${esc(item.title)}" loading="lazy" decoding="async">`
    : `<div class="noimg">${esc(item.title)}</div>`}${extra}</div>`;
}
const ratingsOf = (key) => (state.room?.ratings || []).filter((r) => r.item === key);
const avgOf = (key) => {
  const rs = ratingsOf(key);
  return rs.length ? rs.reduce((s, r) => s + r.score, 0) / rs.length : null;
};
const metaLine = (i) => [i.year, kindLabel(i.kind), ...(i.genres || []).slice(0, 2)].filter(Boolean).join(" · ");

// ---------- Экраны ----------
function show(id) {
  for (const s of ["pin", "who", "app"]) $("#" + s).hidden = s !== id;
}

async function boot() {
  // Старые ссылки вида /?r=КОД больше не нужны — убираем хвост из адреса
  if (location.search) history.replaceState(null, "", "/");
  try {
    state.room = await api("/api/room");
  } catch (e) {
    if (!(e.status === 401 && !LS.get("pin"))) toast(e.message);
    if (!e.status || e.status >= 500) setTimeout(boot, 4000);
    return;
  }
  if (state.room.members.some((m) => m.id === ME)) enterRoom();
  else showWho();
}

function showPin() {
  if (!$("#pin").hidden) return;
  $("#pinInput").value = "";
  show("pin");
  $("#pinInput").focus();
}
$("#pinForm").addEventListener("submit", (e) => {
  e.preventDefault();
  LS.set("pin", $("#pinInput").value.trim());
  $("#pin").hidden = true;
  boot();
});

function showWho() {
  $("#whoList").innerHTML = state.room.members
    .map((m) => `<button class="who-btn" data-who="${esc(m.id)}"><span class="avatar" style="background:${colorFor(m.id)}">${esc(m.name.slice(0, 1))}</span>${esc(m.name)}</button>`)
    .join("");
  show("who");
}
$("#whoList").addEventListener("click", (e) => {
  const b = e.target.closest("[data-who]");
  if (!b) return;
  ME = b.dataset.who;
  LS.set("member", ME);
  enterRoom();
  toast(`Привет, ${state.room.members.find((m) => m.id === ME).name}!`);
});

function enterRoom() {
  $("#sort").value = state.sort;
  show("app");
  render();
  startPolling();
  fillKinopoisk().then(fillRatings);
}

// Подтянуть оценки КП и IMDb для фильмов, где их ещё нет (порциями по 8)
const RATINGS_TTL = 14 * 24 * 3600 * 1000;
let ratingsAsked = false;
async function fillRatings() {
  if (ratingsAsked) return;
  ratingsAsked = true;
  for (let n = 0; n < 8; n++) {
    const stale = () => state.room.items.filter((i) => !(i.ratingsAt > Date.now() - RATINGS_TTL)).length;
    const before = stale();
    if (!before) return;
    try {
      state.room = await act({ action: "ratings" });
    } catch { return; }
    render();
    if ($("#sheet").open) renderSheet();
    if (stale() >= before) return; // ключа нет или лимит исчерпан
  }
}

// Один раз досчитать номера Кинопоиска для старых фильмов
let kpAsked = false;
async function fillKinopoisk() {
  if (kpAsked || !state.room.items.some((i) => i.kpId === undefined)) return;
  kpAsked = true;
  try {
    state.room = await act({ action: "kp" });
    render();
    if ($("#sheet").open) renderSheet();
  } catch {}
}

// ---------- Отрисовка комнаты ----------
function render() {
  const room = state.room;
  if (!room) return;

  const meName = room.members.find((m) => m.id === ME)?.name || "";
  setHTML($("#members"), room.members
    .map((m) => `<span class="avatar${m.id === ME ? " me" : ""}" style="background:${colorFor(m.id)}">${esc(m.name.slice(0, 1))}</span>`)
    .join("") + `<span class="me-name">${esc(meName)}</span>`);
  $("#members").setAttribute("aria-label", `Вы — ${meName}. Нажмите, чтобы сменить`);

  const queue = room.items.filter((i) => i.status !== "watched");
  const watched = room.items.filter((i) => i.status === "watched");
  $("#cQueue").textContent = queue.length;
  $("#cWatched").textContent = watched.length;
  $("#tabQueue").setAttribute("aria-pressed", state.tab === "queue");
  $("#tabWatched").setAttribute("aria-pressed", state.tab === "watched");
  document.querySelectorAll(".seg button").forEach((b) => b.setAttribute("aria-pressed", b.dataset.k === state.kind));
  $("#randomBtn").hidden = state.tab !== "queue";

  let list = (state.tab === "queue" ? queue : watched).filter((i) => state.kind === "all" || i.kind === state.kind);
  const by = {
    added: (a, b) => (state.tab === "watched" ? (b.watchedAt || 0) - (a.watchedAt || 0) : (b.addedAt || 0) - (a.addedAt || 0)),
    tmdb: (a, b) => mainRating(b) - mainRating(a),
    ours: (a, b) => (avgOf(b.key) ?? -1) - (avgOf(a.key) ?? -1),
    year: (a, b) => (b.year || 0) - (a.year || 0),
  };
  list.sort(by[state.sort] || by.added);

  const grid = $("#grid");
  const empty = $("#empty");
  if (!list.length) {
    grid.replaceChildren();
    empty.hidden = false;
    empty.innerHTML = state.tab === "queue"
      ? (queue.length
        ? `<strong>Здесь пусто</strong>Под этот фильтр ничего не подходит.`
        : `<strong>Очередь пока пустая</strong>Найдите фильм или сериал в строке поиска сверху и нажмите «В список». Второй увидит его сразу.`)
      : `<strong>Тут будут просмотренные</strong>Откройте фильм из очереди, нажмите «Посмотрели» и поставьте оценку.`;
    return;
  }
  empty.hidden = true;
  patchGrid(grid, list);
}

// Меняем только те карточки, что изменились: иначе постеры перезагружаются и список мигает
function setHTML(el, html) {
  if (el._html !== html) { el.innerHTML = html; el._html = html; }
}
function patchGrid(grid, list) {
  const old = new Map([...grid.children].map((el) => [el.dataset.open, el]));
  const tpl = document.createElement("template");
  let prev = null;
  for (const i of list) {
    const html = cardHTML(i);
    let el = old.get(i.key);
    old.delete(i.key);
    if (!el || el._html !== html) {
      tpl.innerHTML = html.trim();
      const fresh = tpl.content.firstElementChild;
      fresh._html = html;
      if (el) {
        // постер тот же — переносим уже загруженную картинку, чтобы не мигала
        const a = el.querySelector(".poster img"), b = fresh.querySelector(".poster img");
        if (a && b && a.getAttribute("src") === b.getAttribute("src")) b.replaceWith(a);
        el.replaceWith(fresh);
      }
      el = fresh;
    }
    const want = prev ? prev.nextElementSibling : grid.firstElementChild;
    if (want !== el) grid.insertBefore(el, want);
    prev = el;
  }
  old.forEach((el) => el.remove());
}

// Рейтинги на постере: Кинопоиск и IMDb, а если их нет — TMDB
const mainRating = (i) => i.kpRating || i.imdbRating || i.vote || 0;
function ratingBadges(i) {
  const rs = [
    i.kpRating && `<span class="badge kp" title="Рейтинг Кинопоиска"><i>КП</i>${i.kpRating.toFixed(1)}</span>`,
    i.imdbRating && `<span class="badge imdb" title="Рейтинг IMDb"><i>IMDb</i>${i.imdbRating.toFixed(1)}</span>`,
  ].filter(Boolean);
  if (!rs.length && i.vote) rs.push(`<span class="badge" title="Рейтинг TMDB">${i.vote.toFixed(1)}</span>`);
  return rs.length ? `<span class="badges">${rs.join("")}</span>` : "";
}

function cardHTML(i) {
  const avg = avgOf(i.key);
  const watched = i.status === "watched";
  const badges =
    ratingBadges(i) +
    (watched && avg !== null ? `<span class="badge ours" title="Наша оценка">★ ${avg.toFixed(1)}</span>` : "") +
    `<span class="kind-tag">${kindLabel(i.kind)}</span>`;
  const who = watched
    ? ratingsOf(i.key).map((r) => `<span>${esc(nameOf(r.member))}: <b>${r.score}</b></span>`).join("") || `<span>Оценок ещё нет</span>`
    : `<span>Добавил: ${esc(nameOf(i.addedBy))}</span>`;
  return `<button class="card${state.pick === i.key ? " pick" : ""}" data-open="${i.key}" id="card-${i.key}">
    ${posterHTML(i, "w342", badges)}
    <span class="card-title">${esc(i.title)}</span>
    <span class="card-meta">${esc(metaLine(i))}</span>
    <span class="card-who">${who}</span>
  </button>`;
}

// ---------- Карточка фильма ----------
function openSheet(key) {
  state.openKey = key;
  renderSheet();
  const d = $("#sheet");
  if (!d.open) d.showModal();
}
function renderSheet() {
  const i = state.room?.items.find((x) => x.key === state.openKey);
  if (!i) { if ($("#sheet").open) $("#sheet").close(); return; }
  const watched = i.status === "watched";
  const rs = ratingsOf(i.key);
  const mine = rs.find((r) => r.member === ME)?.score || 0;
  const avg = avgOf(i.key);
  const facts = [
    i.year && `<span>${i.year}</span>`,
    `<span>${kindLabel(i.kind)}</span>`,
    i.seasons && `<span>${i.seasons} ${plural(i.seasons, "сезон", "сезона", "сезонов")}</span>`,
    i.runtime && `<span>${i.runtime} мин${i.kind === "tv" ? " / серия" : ""}</span>`,
    i.kpRating && `<span class="rt kp">Кинопоиск ${i.kpRating.toFixed(1)}</span>`,
    i.imdbRating && `<span class="rt imdb">IMDb ${i.imdbRating.toFixed(1)}</span>`,
    i.vote && `<span class="rt">TMDB ${i.vote.toFixed(1)}</span>`,
    ...(i.genres || []).map((g) => `<span>${esc(g)}</span>`),
  ].filter(Boolean).join("");
  // Прямая ссылка на страницу фильма открывается в приложении Кинопоиска, если оно установлено.
  // Если номер не нашёлся — поиск на сайте.
  const kp = i.kpId
    ? `https://www.kinopoisk.ru/${i.kind === "tv" ? "series" : "film"}/${i.kpId}/`
    : `https://www.kinopoisk.ru/index.php?kp_query=${encodeURIComponent(i.title + (i.year ? " " + i.year : ""))}`;
  const tmdbUrl = `https://www.themoviedb.org/${i.kind}/${i.tmdbId}?language=ru-RU`;

  setHTML($("#sheetBody"), `
    <button class="sheet-close" data-close aria-label="Закрыть">×</button>
    ${posterHTML(i, "w500")}
    <div>
      <h2 id="sheetTitle">${esc(i.title)}</h2>
      ${i.original && i.original !== i.title ? `<div class="orig">${esc(i.original)}</div>` : ""}
      <div class="facts">${facts}</div>
      <p class="overview">${esc(i.overview || "Описания пока нет.")}</p>
    </div>
    <div class="sheet-full">
      ${watched ? `
      <div class="rating-box">
        <div class="rating-head">
          <h3>Ваша оценка</h3>
          ${avg !== null ? `<span class="avg">★ ${avg.toFixed(1)}</span>` : ""}
        </div>
        <div class="scale" role="group" aria-label="Ваша оценка от 1 до 10">
          ${Array.from({ length: 10 }, (_, n) => n + 1).map((n) => `<button data-rate="${n}" class="${mine === n ? "on" : ""}" aria-pressed="${mine === n}">${n}</button>`).join("")}
        </div>
        <div class="scores">${rs.length ? rs.map((r) => `<span>${esc(nameOf(r.member))}: <b>${r.score}</b></span>`).join("") : "Пока никто не оценил"}
          ${mine ? `<button class="link" data-rate="0">Убрать мою оценку</button>` : ""}</div>
      </div>` : ""}
      <div class="actions">
        ${watched
          ? `<button class="btn small" data-status="queue">Вернуть в очередь</button>`
          : `<button class="btn primary" data-status="watched">Посмотрели</button>`}
        <button class="btn small danger" data-remove>Удалить</button>
        <span class="spacer"></span>
        <a class="ext" href="${kp}" target="_blank" rel="noopener">Кинопоиск ↗</a>
        <a class="ext" href="${tmdbUrl}" target="_blank" rel="noopener">TMDB ↗</a>
      </div>
      <div class="added-by">Добавил: ${esc(nameOf(i.addedBy))}</div>
    </div>`);
}
const plural = (n, a, b, c) => (n % 10 === 1 && n % 100 !== 11 ? a : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? b : c);

$("#sheet").addEventListener("click", async (e) => {
  const d = $("#sheet");
  if (e.target === d || e.target.closest("[data-close]")) return d.close();
  const key = state.openKey;
  const rate = e.target.closest("[data-rate]");
  const status = e.target.closest("[data-status]");
  const remove = e.target.closest("[data-remove]");
  try {
    if (rate) {
      state.room = await act({ action: "rate", key, score: Number(rate.dataset.rate) });
    } else if (status) {
      state.room = await act({ action: "status", key, status: status.dataset.status });
      if (status.dataset.status === "watched") toast("Отмечено. Теперь поставьте оценку");
      else toast("Вернули в очередь");
    } else if (remove) {
      if (!remove.dataset.armed) {
        remove.dataset.armed = "1";
        remove.textContent = "Точно удалить?";
        setTimeout(() => { if (remove.isConnected) { delete remove.dataset.armed; remove.textContent = "Удалить"; } }, 3000);
        return;
      }
      state.room = await act({ action: "remove", key });
      d.close();
      toast("Удалено из списка");
    } else return;
    render();
    if (d.open) renderSheet();
  } catch (err) { toast(err.message); }
});
$("#sheet").addEventListener("close", () => (state.openKey = null));

// ---------- Поиск ----------
let searchTimer = null;
let searchSeq = 0;
$("#q").addEventListener("input", () => {
  const q = $("#q").value.trim();
  $("#clearSearch").hidden = !q;
  clearTimeout(searchTimer);
  if (q.length < 2) { closeResults(); return; }
  searchTimer = setTimeout(() => runSearch(q), 350);
});
$("#searchForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const q = $("#q").value.trim();
  if (q.length >= 2) { clearTimeout(searchTimer); runSearch(q); }
});
$("#clearSearch").addEventListener("click", () => { $("#q").value = ""; $("#clearSearch").hidden = true; closeResults(); $("#q").focus(); });
$("#closeResults").addEventListener("click", closeResults);
function closeResults() { $("#resultsWrap").hidden = true; state.results = []; }

async function runSearch(q) {
  const seq = ++searchSeq;
  $("#resultsWrap").hidden = false;
  $("#resultsTitle").textContent = `Ищу «${q}»…`;
  $("#results").innerHTML = Array.from({ length: 6 }, () => `<div class="res"><div class="poster skeleton"></div></div>`).join("");
  try {
    const { results } = await api(`/api/search?q=${encodeURIComponent(q)}`);
    if (seq !== searchSeq) return;
    state.results = results;
    $("#resultsTitle").textContent = results.length ? `Нашлось по «${q}»` : `По «${q}» ничего`;
    renderResults();
  } catch (e) {
    if (seq !== searchSeq) return;
    $("#resultsTitle").textContent = "Поиск не сработал";
    $("#results").innerHTML = `<div class="res-note">${esc(e.message)}</div>`;
  }
}
function renderResults() {
  if (!state.results.length) {
    $("#results").innerHTML = `<div class="res-note">Попробуйте другое написание или оригинальное название.</div>`;
    return;
  }
  const have = new Set(state.room.items.map((i) => i.key));
  $("#results").innerHTML = state.results.map((r) => `
    <div class="res">
      ${posterHTML(r, "w185", r.vote && r.votes > 20 ? `<span class="badge">${r.vote.toFixed(1)}</span>` : "")}
      <span class="res-title">${esc(r.title)}</span>
      <span class="res-meta">${esc([r.year, kindLabel(r.kind)].filter(Boolean).join(" · "))}</span>
      ${have.has(r.key)
        ? `<button class="btn small" disabled>В списке</button>`
        : `<button class="btn small primary" data-add="${r.key}">В список</button>`}
    </div>`).join("");
}
$("#results").addEventListener("click", async (e) => {
  const b = e.target.closest("[data-add]");
  if (!b) return;
  b.disabled = true;
  b.textContent = "Добавляю…";
  try {
    state.room = await act({ action: "add", key: b.dataset.add });
    state.tab = "queue";
    render();
    renderResults();
    toast("Добавлено в очередь");
  } catch (err) {
    toast(err.message);
    b.disabled = false;
    b.textContent = "В список";
  }
});

// ---------- Фильтры и прочее ----------
$("#grid").addEventListener("click", (e) => {
  const c = e.target.closest("[data-open]");
  if (c) openSheet(c.dataset.open);
});
$("#tabQueue").onclick = () => { state.tab = "queue"; render(); };
$("#tabWatched").onclick = () => { state.tab = "watched"; state.pick = null; render(); };
document.querySelectorAll(".seg button").forEach((b) => (b.onclick = () => { state.kind = b.dataset.k; render(); }));
$("#sort").onchange = (e) => { state.sort = e.target.value; LS.set("sort", state.sort); render(); };
$("#randomBtn").onclick = () => {
  const pool = state.room.items.filter((i) => i.status !== "watched" && (state.kind === "all" || i.kind === state.kind));
  if (!pool.length) return toast("В очереди пока нечего выбирать");
  const p = pool[Math.floor(Math.random() * pool.length)];
  state.pick = p.key;
  render();
  const el = document.getElementById("card-" + p.key);
  el?.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "center" });
  toast(`Сегодня смотрим: ${p.title}`);
};
$("#members").onclick = () => {
  const other = state.room.members.find((m) => m.id !== ME);
  if (!other || !confirm(`Переключиться на ${other.name}?`)) return;
  ME = other.id;
  LS.set("member", ME);
  render();
  if ($("#sheet").open) renderSheet();
  toast(`Теперь вы — ${other.name}`);
};

// ---------- Синхронизация ----------
let pollTimer = null;
async function refresh() {
  if (!state.room || $("#app").hidden || document.hidden) return;
  try {
    const room = await api("/api/room");
    if (JSON.stringify(room) !== JSON.stringify(state.room)) {
      state.room = room;
      render();
      if ($("#sheet").open) renderSheet();
      if (!$("#resultsWrap").hidden && state.results.length) renderResults();
    }
  } catch {}
}
function startPolling() { stopPolling(); pollTimer = setInterval(refresh, 8000); }
function stopPolling() { clearInterval(pollTimer); }
document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh(); });

boot();
