// 1. URL и publishable key проекта Supabase
const SUPABASE_URL = "https://jokxppdmkxllbbnuvljv.supabase.co";
const SUPABASE_ANON_KEY = "sb_publishable_fN103AV8G4NLLgXEgmybWg_4OHCO9aB";
const BUCKET = "study-files";

const $ = id => document.getElementById(id);
const configured = SUPABASE_URL.startsWith("https://") && !SUPABASE_ANON_KEY.includes("ВСТАВЬ");

const DEFAULT_SETTINGS = () => ({
  wake: "08:00", bed: "23:30", afterWake: 30, beforeSleep: 60,
  blockMin: 60, breakMin: 15, dailyMax: 180,
  routine: [], planFocus: null, dayBlocked: [], adHocSessions: [], manualSessions: []
});
const freshState = () => ({ subjects: [], events: [], settings: DEFAULT_SETTINGS() });

let client = null, user = null, channel = null;
let state = freshState();
let loaded = false;            // пока данные не загружены, ничего не сохраняем
let dirty = false, lastStamp = 0, saveTimer = null, saveChain = Promise.resolve();
let currentDetailId = null, currentDayKey = null, planTab = "day";
let calCursor = null, planCursor = null, planSelected = null;

/* ================= Даты и время (всегда Москва) ================= */

function nowMoscow() {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Moscow", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23"
  }).formatToParts(new Date()).map(p => [p.type, p.value]));
  return { dateKey: `${parts.year}-${parts.month}-${parts.day}`, minutes: Number(parts.hour) * 60 + Number(parts.minute) };
}
const todayKey = () => nowMoscow().dateKey;
const keyToUtc = k => { const [y, m, d] = k.split("-").map(Number); return Date.UTC(y, m - 1, d); };
const utcToKey = t => new Date(t).toISOString().slice(0, 10);
const addDays = (k, n) => utcToKey(keyToUtc(k) + n * 86400000);
const diffDays = (a, b) => Math.round((keyToUtc(b) - keyToUtc(a)) / 86400000);
const weekday = k => new Date(keyToUtc(k)).getUTCDay();
const daysUntil = k => diffDays(todayKey(), k);
const fmt = (k, opts) => new Date(keyToUtc(k)).toLocaleDateString("ru-RU", { timeZone: "UTC", ...opts });
const fmtDate = k => fmt(k, { day: "numeric", month: "short" });

const timeToMin = t => { const [h, m] = (t || "00:00").split(":").map(Number); return (h || 0) * 60 + (m || 0); };
const formatMin = min => {
  min = ((min % 1440) + 1440) % 1440;
  return String(Math.floor(min / 60)).padStart(2, "0") + ":" + String(min % 60).padStart(2, "0");
};
const fmtDur = min => { const h = Math.floor(min / 60), m = min % 60; return (h ? h + " ч " : "") + (m || !h ? m + " мин" : "").trim(); };
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const uid = () => crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2);

/* ================= Интервалы ================= */

function mergeRanges(list) {
  const sorted = list.filter(([s, e]) => e > s).sort((a, b) => a[0] - b[0]);
  const out = [];
  for (const [s, e] of sorted) {
    const last = out[out.length - 1];
    if (last && s <= last[1]) last[1] = Math.max(last[1], e);
    else out.push([s, e]);
  }
  return out;
}
function subtractRanges(base, cut) {
  let ranges = mergeRanges(base);
  for (const [cs, ce] of mergeRanges(cut)) {
    const next = [];
    for (const [s, e] of ranges) {
      if (ce <= s || cs >= e) { next.push([s, e]); continue; }
      if (cs > s) next.push([s, cs]);
      if (ce < e) next.push([ce, e]);
    }
    ranges = next;
  }
  return ranges;
}
const overlaps = (s, e, ranges) => ranges.some(([a, b]) => a < e && b > s);

/* ================= Планировщик ================= */

const MIN_BLOCK = 25;          // короче этого занятие не ставим
const NOON = 12 * 60, EVENING = 17 * 60;
const PART_NAMES = ["Утро", "День", "Вечер"];
const partOf = start => start < NOON ? 0 : start < EVENING ? 1 : 2;

function dayBounds() {
  const st = state.settings;
  const wake = timeToMin(st.wake);
  let bed = timeToMin(st.bed);
  if (bed <= wake) bed += 1440;            // ложится после полуночи
  return { wake, bed, start: wake + Number(st.afterWake), end: bed - Number(st.beforeSleep) };
}

// Всё, что стоит в календаре/рутине на конкретную дату
function dayIntervals(key) {
  const personal = [], combine = [], routineBusy = [], routineCombine = [];
  const add = (k, shift) => {
    for (const e of state.events) {
      if (e.date !== k) continue;
      const s = timeToMin(e.startTime) + shift;
      const end = e.endTime ? timeToMin(e.endTime) + shift : s + 60;
      (e.type === "combine" ? combine : personal).push([s, end > s ? end : s + 60, e.name]);
    }
    for (const r of state.settings.routine) {
      if (!r.days.includes(weekday(k))) continue;
      const s = timeToMin(r.start) + shift;
      let end = timeToMin(r.end) + shift;
      if (end === s) continue;
      if (end < s) end += 1440;            // ночная смена
      (r.type === "combine" ? routineCombine : routineBusy).push([s, end, r.name]);
    }
  };
  add(key, 0);
  add(addDays(key, 1), 1440);
  add(addDays(key, -1), -1440);
  return { personal, combine, routineBusy, routineCombine };
}

function focusFor(key) {
  const f = state.settings.planFocus;
  if (!f || !f.subjectId || !f.startDate) return null;
  const i = diffDays(f.startDate, key);
  if (i < 0 || i >= (Number(f.days) || 1)) return null;
  const s = state.subjects.find(x => x.id === f.subjectId);
  return s && s.date >= key ? s : null;
}

// Свободное время дня: окна «совмещать» + обычное свободное время
function freeTime(key, fixed) {
  const { wake, bed, start, end } = dayBounds();
  const now = nowMoscow();
  const from = key === now.dateKey ? Math.ceil(now.minutes / 5) * 5 : 0;
  const iv = dayIntervals(key);
  const pad = Number(state.settings.breakMin);
  const fixedBusy = fixed.map(x => [x.start - pad, x.end + pad]);

  // Явно отмеченное «можно совмещать» событие важнее рутины.
  const combineEvents = iv.combine.map(x => [Math.max(x[0], wake), Math.min(x[1], bed)]);
  const routineBusy = subtractRanges(iv.routineBusy, combineEvents);
  const hard = [...iv.personal, ...routineBusy, ...fixedBusy, [-1440, from]];

  // Окна «совмещать» действуют с подъёма до сна, даже вне обычных буферов.
  const combineWin = subtractRanges(
    [...combineEvents, ...iv.routineCombine.map(x => [Math.max(x[0], wake), Math.min(x[1], bed)])], hard);
  const normal = end > start ? subtractRanges([[start, end]], [...hard, ...combineWin]) : [];
  return { combineWin, normal, iv };
}

// Раскладываем блоки по дню: сначала окна «совмещать», потом поровну утро/день/вечер
function placeBlocks(key, budget, fixed) {
  const block = Number(state.settings.blockMin), pad = Number(state.settings.breakMin);
  let { combineWin, normal } = freeTime(key, fixed);
  const placed = [];
  const load = [0, 0, 0];
  for (const f of fixed) load[partOf(f.start)] += f.end - f.start;

  const take = (s, len, combine) => {
    placed.push({ start: s, end: s + len, combine });
    load[partOf(s)] += len;
    budget -= len;
    const cut = [[s - pad, s + len + pad]];
    combineWin = subtractRanges(combineWin, cut);
    normal = subtractRanges(normal, cut);
  };

  // 1. Окна, когда можно совмещать
  while (budget >= MIN_BLOCK) {
    const w = combineWin.find(([s, e]) => e - s >= MIN_BLOCK);
    if (!w) break;
    take(w[0], Math.min(block, budget, w[1] - w[0]), true);
  }

  // 2. Обычное свободное время. Порядок при равной загрузке: день, вечер, утро.
  const bounds = [[0, NOON], [NOON, EVENING], [EVENING, 2880]];
  const findIn = (part, len) => {
    const [ps, pe] = bounds[part];
    for (const [s, e] of normal) {
      const at = Math.max(s, ps);
      if (at < pe && e - at >= len) return at;
    }
    return null;
  };
  while (budget >= MIN_BLOCK) {
    const want = Math.min(block, budget);
    let done = false;
    const order = [1, 2, 0].sort((a, b) => load[a] - load[b]);
    for (const len of [want, MIN_BLOCK]) {
      for (const part of order) {
        const at = findIn(part, len);
        if (at === null) continue;
        let real = len;
        if (len < want) {                    // берём столько, сколько помещается
          const range = normal.find(([s, e]) => at >= s && at < e);
          real = Math.min(want, range[1] - at);
        }
        take(at, real, false);
        done = true;
        break;
      }
      if (done) break;
    }
    if (!done) break;
  }
  return placed.sort((a, b) => a.start - b.start);
}

function subjectWeight(s, key) {
  const left = Math.max(1, diffDays(key, s.date));
  const total = (s.tickets || []).length;
  const remaining = total ? s.tickets.filter(t => t.status !== "done").length : 10;
  const diff = { easy: 1, medium: 1.5, hard: 2 }[s.difficulty] || 1.5;
  return (remaining || 1.5) * diff / left;   // всё выучено → редкое повторение
}

// Строит план от сегодняшнего дня. Возвращает Map: дата -> данные дня.
function buildPlan(minDays = 62) {
  const today = todayKey();
  const lastExam = state.subjects.reduce((m, s) => s.date > m ? s.date : m, today);
  const horizon = Math.min(200, Math.max(minDays, diffDays(today, lastExam) + 1));
  const credit = {};
  const days = new Map();
  const names = Object.fromEntries(state.subjects.map(s => [s.id, s.name]));

  for (let i = 0; i < horizon; i++) {
    const key = addDays(today, i);
    const toFixed = (list, kind) => list.filter(a => a.date === key && names[a.subjectId]).map(a => {
      const start = timeToMin(a.startTime);
      let end = timeToMin(a.endTime);
      if (end <= start) end += 1440;
      return { id: a.id, kind, start, end, subjectId: a.subjectId, minutes: kind === "done" ? (a.minutes || end - start) : end - start };
    });
    const done = toFixed(state.settings.adHocSessions, "done");
    // своё занятие, уже отмеченное выполненным или полностью прошедшее, в план не идёт
    const manual = toFixed(state.settings.manualSessions, "manual")
      .filter(m => !(key === today && m.end <= nowMoscow().minutes));
    const fixed = [...done, ...manual];
    const blocked = state.settings.dayBlocked.includes(key);
    const focus = focusFor(key);
    const active = focus ? [focus] : state.subjects.filter(s => s.date > key);
    const used = fixed.reduce((n, f) => n + f.minutes, 0);
    const budget = Math.max(0, Number(state.settings.dailyMax) - used);
    const slots = blocked || !active.length ? [] : placeBlocks(key, budget, fixed);
    const iv = dayIntervals(key);

    const todayCount = {};
    for (const f of fixed) todayCount[f.subjectId] = (todayCount[f.subjectId] || 0) + 1;

    const sessions = slots.map(slot => {
      const weights = active.map(s => subjectWeight(s, key));
      const total = weights.reduce((a, b) => a + b, 0);
      active.forEach((s, n) => credit[s.id] = (credit[s.id] || 0) + weights[n] / total);
      // не больше двух блоков одного предмета в день, если есть другие
      let pool = active.filter(s => (todayCount[s.id] || 0) < 2);
      if (!pool.length) pool = active;
      const value = s => credit[s.id] - 0.6 * (todayCount[s.id] || 0);
      const s = pool.reduce((best, x) => value(x) > value(best) ? x : best);
      credit[s.id] -= 1;
      todayCount[s.id] = (todayCount[s.id] || 0) + 1;
      const comb = [...iv.combine, ...iv.routineCombine].find(c => c[0] < slot.end && c[1] > slot.start);
      return { kind: "auto", start: slot.start, end: slot.end, subjectId: s.id, combineWith: slot.combine && comb ? comb[2] : null };
    });

    const all = [...fixed, ...sessions].sort((a, b) => a.start - b.start);
    for (const x of all) { x.date = key; x.subjectName = names[x.subjectId]; x.focus = focus?.id === x.subjectId; }
    days.set(key, { key, blocked, focus, sessions: all, hasSubjects: active.length > 0, limitReached: budget < MIN_BLOCK });
  }
  assignTasks(days);
  return days;
}

// Распределяет невыученные билеты по запланированным занятиям
function assignTasks(days) {
  for (const s of state.subjects) {
    const list = [];
    for (const d of days.values()) for (const x of d.sessions)
      if (x.subjectId === s.id && x.kind !== "done" && x.date < s.date) list.push(x);
    const left = (s.tickets || []).map((t, i) => ({ t, n: i + 1 }))
      .filter(x => x.t.status !== "done")
      .sort((a, b) => (a.t.status === "progress" ? 0 : 1) - (b.t.status === "progress" ? 0 : 1) || a.n - b.n);
    // последнее занятие перед экзаменом оставляем на повторение
    const study = list.length > 1 ? list.length - 1 : list.length;
    let pos = 0;
    list.forEach((x, i) => {
      if (i >= study) x.task = "Повторение и самопроверка перед экзаменом";
      else if (left.length) {
        const count = Math.ceil((left.length - pos) / (study - i));
        const chunk = left.slice(pos, pos + count);
        pos += count;
        if (chunk.length) {
          const nums = chunk.map(c => c.n);
          const run = nums.length > 2 && nums.every((v, k) => !k || v === nums[k - 1] + 1);
          x.task = (nums.length > 1 ? "Билеты " : "Билет ") + (run ? `${nums[0]}–${nums[nums.length - 1]}` : nums.join(", "));
        } else x.task = "Повторение и самопроверка";
      } else x.task = (s.tickets || []).length ? "Повторение выученного" : "Изучение тем, конспект";
    });
  }
}

/* ================= Синхронизация и авторизация ================= */

function setSync(text, kind = "") { $("syncState").textContent = "● " + text; $("syncState").className = "sync " + kind; }
function showAuth(message = "") {
  $("authView").classList.remove("hidden"); $("appView").classList.add("hidden");
  $("logoutBtn").classList.add("hidden"); $("pomodoroBtn").classList.add("hidden");
  $("authMessage").textContent = message;
}
function showApp() {
  $("authView").classList.add("hidden"); $("appView").classList.remove("hidden");
  $("logoutBtn").classList.remove("hidden"); $("pomodoroBtn").classList.remove("hidden");
}
function notify(id, msg) { $(id).textContent = msg; setTimeout(() => { $(id).textContent = ""; }, 3500); }

function migrateState(data) {
  const subjects = (data.subjects || []).map(s => {
    const tickets = (s.tickets || []).map(t => ({ name: t.name, status: t.status || (t.done ? "done" : "new") }));
    return { ...s, tickets, ticketCount: s.ticketCount || tickets.length || 0, files: s.files || [] };
  });
  const events = (data.events || []).map(e => ({
    id: e.id || uid(), name: e.name || "", date: e.date,
    startTime: e.startTime || e.time || "10:00", endTime: e.endTime || "",
    type: e.type === "combine" ? "combine" : "personal"
  }));
  const settings = { ...DEFAULT_SETTINGS(), ...(data.settings || {}) };
  for (const k of ["routine", "dayBlocked", "adHocSessions", "manualSessions"])
    if (!Array.isArray(settings[k])) settings[k] = [];
  settings.routine = settings.routine.map(r => ({
    name: r.name ?? "Рутина", start: r.start || "09:00", end: r.end || "14:00",
    days: Array.isArray(r.days) ? r.days : [1, 2, 3, 4, 5, 6, 0],
    type: r.type === "combine" ? "combine" : "busy"
  }));
  return { subjects, events, settings };
}

async function init() {
  if (!configured) { setSync("нужна настройка", "bad"); showAuth("Сначала подключи Supabase."); return; }
  client = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
  // setTimeout: внутри этого обработчика supabase-js нельзя вызывать другие запросы напрямую
  client.auth.onAuthStateChange((_event, session) => setTimeout(() => handleSession(session), 0));
  const { data: { session } } = await client.auth.getSession();
  handleSession(session);
}

function handleSession(session) {
  if (session) { if (!user || user.id !== session.user.id) enter(session.user); return; }
  user = null; loaded = false; dirty = false; lastStamp = 0; state = freshState();
  clearTimeout(saveTimer); stopTimerInterval(); pomodoro = null;
  document.querySelectorAll("dialog[open]").forEach(d => d.close());
  showAuth(); setSync("не подключено");
}

async function enter(u) {
  user = u; loaded = false; showApp(); setSync("синхронизация…");
  const { data, error } = await client.from("planner_data").select("*").eq("user_id", u.id).maybeSingle();
  if (user?.id !== u.id) return;
  if (error) { setSync("ошибка загрузки", "bad"); alert("Не удалось загрузить данные: " + error.message + "\nОбнови страницу."); return; }
  loaded = true;
  if (data) { state = migrateState(data); lastStamp = Date.parse(data.updated_at) || 0; }
  else await saveState(false);
  refreshAll(); setSync("синхронизировано", "ok");
  restorePomodoro();
  if (channel) await client.removeChannel(channel);
  channel = client.channel("planner-" + u.id)
    .on("postgres_changes", { event: "UPDATE", schema: "public", table: "planner_data", filter: "user_id=eq." + u.id }, p => applyRemote(p.new))
    .subscribe();
}

// Изменения с другого устройства. Свои же сохранения и старые версии пропускаем.
function applyRemote(row) {
  const stamp = Date.parse(row?.updated_at) || 0;
  if (!loaded || dirty || stamp <= lastStamp || !row.settings) return;
  lastStamp = stamp;
  state = migrateState(row);
  refreshAll();
  if (currentDetailId && $("detailDialog").open) openDetail(currentDetailId);
  if (currentDayKey && $("dayDialog").open) openDay(currentDayKey);
  setSync("обновлено с другого устройства", "ok");
}

function saveState(showStatus = true) {
  clearTimeout(saveTimer);
  saveChain = saveChain.then(async () => {
    if (!user || !loaded) return;
    setSync("сохранение…");
    const stamp = Math.max(Date.now(), lastStamp + 1);
    const row = { user_id: user.id, subjects: state.subjects, events: state.events, settings: state.settings, updated_at: new Date(stamp).toISOString() };
    lastStamp = stamp; dirty = false;
    const { error } = await client.from("planner_data").upsert(row, { onConflict: "user_id" });
    if (error) { dirty = true; setSync("ошибка сохранения", "bad"); console.error(error); if (showStatus) alert("Ошибка синхронизации: " + error.message); return; }
    setSync("синхронизировано", "ok");
  }).catch(err => { dirty = true; console.error(err); setSync("нет связи", "bad"); });
  return saveChain;
}

function changed() { dirty = true; render(); clearTimeout(saveTimer); saveTimer = setTimeout(() => saveState(), 350); }

document.addEventListener("visibilitychange", async () => {
  if (document.visibilityState !== "visible" || !user || !loaded) return;
  if (dirty) await saveState(false);
  const { data } = await client.from("planner_data").select("*").eq("user_id", user.id).maybeSingle();
  if (data) applyRemote(data);
  render(); tickPomodoro();
});

async function auth(mode) {
  if (!client) { showAuth("Сначала настрой подключение Supabase."); return; }
  if (!$("authForm").reportValidity()) return;
  const email = $("authEmail").value.trim(), password = $("authPassword").value;
  $("authSubmit").disabled = true; $("authMessage").textContent = "Подождите…";
  const result = mode === "signup"
    ? await client.auth.signUp({ email, password })
    : await client.auth.signInWithPassword({ email, password });
  $("authSubmit").disabled = false;
  if (result.error) { $("authMessage").textContent = result.error.message; return; }
  if (mode === "signup" && !result.data.session) $("authMessage").textContent = "Аккаунт создан. Подтверди почту и войди.";
  else handleSession(result.data.session);
}

/* ================= Общий рендер ================= */

// Перерисовка всего, что зависит от данных (поля ввода настроек и рутины не трогаем)
function render() {
  const subjects = state.subjects.slice().sort((a, b) => a.date.localeCompare(b.date));
  $("statSubjects").textContent = subjects.length;
  $("statExams").textContent = subjects.filter(s => daysUntil(s.date) >= 0).length;
  $("statProgress").textContent = subjects.length ? Math.round(subjects.reduce((n, s) => n + progress(s), 0) / subjects.length) + "%" : "0%";
  $("subjectsList").innerHTML = subjects.length ? subjects.map(card).join("") : '<div class="empty">Пока нет предметов.</div>';
  $("homeSubjects").innerHTML = subjects.length ? subjects.map(card).join("") : '<div class="empty">Здесь появится прогресс.</div>';
  document.querySelectorAll(".subject-card").forEach(el => el.onclick = () => openDetail(el.dataset.open));

  const today = todayKey();
  const items = [
    ...state.subjects.map(s => ({ date: s.date, time: "", name: "Экзамен: " + s.name, type: "exam" })),
    ...state.events.map(e => ({ date: e.date, time: e.startTime, name: e.name, type: e.type }))
  ].filter(x => x.date >= today).sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time)).slice(0, 6);
  $("upcoming").className = items.length ? "" : "empty";
  $("upcoming").innerHTML = items.length
    ? items.map(x => `<div class="upcoming-row"><div class="row-date">${fmtDate(x.date)}<br>${x.time || "Экзамен"}</div><div class="row-info"><b>${esc(x.name)}</b><small>${typeLabel(x.type)}</small></div></div>`).join("")
    : "Пока нет ближайших событий.";

  renderFocus();
  renderPlan();
  renderCalendar();
}

function refreshAll() { fillSettings(); renderRoutine(); render(); }
const typeLabel = t => ({ exam: "Экзамен", personal: "Занят в это время", combine: "Можно совмещать" }[t] || "Событие");

function navigate(page) {
  document.querySelectorAll(".nav").forEach(b => b.classList.toggle("active", b.dataset.page === page));
  document.querySelectorAll(".page").forEach(p => p.classList.toggle("active", p.id === "page-" + page));
  if (loaded) render();
}

/* ================= Предметы и билеты ================= */

function syncTicketsToCount(s) {
  const target = Math.max(0, Number(s.ticketCount) || 0);
  s.tickets = s.tickets || [];
  for (let i = s.tickets.length + 1; i <= target; i++) s.tickets.push({ name: `Билет ${i}`, status: "new" });
  s.tickets = s.tickets.slice(0, target);
}

function progress(s) {
  const ts = s.tickets || []; if (!ts.length) return 0;
  const done = ts.filter(t => t.status === "done").length;
  const prog = ts.filter(t => t.status === "progress").length;
  return Math.round((done + prog * 0.5) / ts.length * 100);
}

function card(s) {
  const p = progress(s), left = daysUntil(s.date);
  const when = left > 0 ? `через ${left} дн.` : left === 0 ? "сегодня" : "дата прошла";
  return `<article class="subject-card" data-open="${esc(s.id)}"><h3>${esc(s.name)}</h3><p>Экзамен: ${fmtDate(s.date)} · ${when}</p><span class="tag ${s.difficulty}">${{ easy: "Легко", medium: "Средне", hard: "Сложно" }[s.difficulty]}</span><span class="tag">${p}% готово</span><div class="progress-track"><div class="progress-fill" style="width:${p}%"></div></div><p>${(s.tickets || []).length} билетов · ${s.files?.length || 0} файлов</p></article>`;
}

function openSubject(id = null) {
  $("subjectForm").reset(); $("subjectId").value = ""; $("fileList").innerHTML = "";
  $("subjectDialogTitle").textContent = id ? "Изменить предмет" : "Новый предмет";
  if (id) {
    const s = state.subjects.find(x => x.id === id); if (!s) return;
    $("subjectId").value = id;
    $("subjectName").value = s.name; $("subjectDate").value = s.date;
    $("subjectDifficulty").value = s.difficulty;
    $("ticketCount").value = s.ticketCount || s.tickets?.length || 0;
    $("fileList").innerHTML = (s.files || []).map(f => `<div class="file-item">📎 ${esc(f.name)}</div>`).join("");
  }
  $("subjectDialog").showModal();
}

async function uploadFiles(s, files) {
  for (const file of files) {
    const path = `${user.id}/${s.id}/${uid()}-${file.name.replace(/[^\w.\-]/g, "_")}`;
    const { error } = await client.storage.from(BUCKET).upload(path, file, { upsert: false });
    if (error) { alert("Не удалось загрузить " + file.name + ": " + error.message); continue; }
    s.files.push({ name: file.name, path });
  }
}

async function submitSubject(e) {
  e.preventDefault();
  const button = e.submitter; if (button) button.disabled = true;
  const id = $("subjectId").value || uid();
  const old = state.subjects.find(s => s.id === id);
  const s = {
    id, name: $("subjectName").value.trim(), date: $("subjectDate").value,
    difficulty: $("subjectDifficulty").value,
    ticketCount: Math.max(0, Math.min(500, Number($("ticketCount").value) || 0)),
    tickets: old?.tickets ? old.tickets.map(t => ({ ...t })) : [],
    files: old?.files ? [...old.files] : []
  };
  syncTicketsToCount(s);
  await uploadFiles(s, [...$("subjectFiles").files]);
  state.subjects = old ? state.subjects.map(x => x.id === id ? s : x) : [...state.subjects, s];
  if (button) button.disabled = false;
  $("subjectDialog").close();
  changed();
}

function openDetail(id) {
  currentDetailId = id;
  const s = state.subjects.find(x => x.id === id); if (!s) return;
  $("detailTitle").textContent = s.name;
  $("detailMeta").textContent = `Экзамен ${fmtDate(s.date)} · сложность: ${{ easy: "легко", medium: "средне", hard: "сложно" }[s.difficulty]}`;
  $("detailProgress").style.width = progress(s) + "%";
  renderTickets(s);
  renderDetailFiles(s);
  if (!$("detailDialog").open) $("detailDialog").showModal();
}

function renderTickets(s) {
  const ts = s.tickets || [];
  if (!ts.length) {
    $("ticketList").innerHTML = '<p class="muted">Укажи количество билетов при редактировании — они появятся здесь.</p>';
    $("ticketSummary").textContent = ""; return;
  }
  const done = ts.filter(t => t.status === "done").length;
  const prog = ts.filter(t => t.status === "progress").length;
  $("ticketSummary").textContent = `${done} выучено · ${prog} в процессе · ${ts.length - done - prog} не начато`;
  $("ticketList").innerHTML = ts.map((t, i) => `
    <div class="ticket-row ${t.status === "done" ? "done" : ""}">
      <span class="ticket-num">${i + 1}.</span>
      <input type="text" class="ticket-name" data-ticket-name="${i}" value="${esc(t.name)}">
      <select class="ticket-status" data-ticket-status="${i}">
        <option value="new" ${t.status === "new" ? "selected" : ""}>Не начат</option>
        <option value="progress" ${t.status === "progress" ? "selected" : ""}>В процессе</option>
        <option value="done" ${t.status === "done" ? "selected" : ""}>Выучен</option>
      </select>
    </div>`).join("");
  $("ticketList").querySelectorAll("[data-ticket-status]").forEach(el => el.onchange = () => {
    s.tickets[Number(el.dataset.ticketStatus)].status = el.value;
    changed(); renderTickets(s); $("detailProgress").style.width = progress(s) + "%";
  });
  $("ticketList").querySelectorAll("[data-ticket-name]").forEach(el => el.onchange = () => {
    s.tickets[Number(el.dataset.ticketName)].name = el.value; changed();
  });
}

function renderDetailFiles(s) {
  const files = s.files || [];
  $("detailFiles").innerHTML = files.length
    ? files.map((f, i) => `<div class="file-item"><span>📎 ${esc(f.name)}</span><button type="button" class="btn light small" data-download="${i}">Открыть</button></div>`).join("")
    : '<p class="muted">Файлов пока нет.</p>';
  $("detailFiles").querySelectorAll("[data-download]").forEach(b => b.onclick = async () => {
    const tab = window.open("", "_blank");       // открываем сразу, иначе телефон заблокирует
    const { data, error } = await client.storage.from(BUCKET).createSignedUrl(s.files[Number(b.dataset.download)].path, 60);
    if (error) { tab?.close(); alert(error.message); return; }
    if (tab) { tab.opener = null; tab.location = data.signedUrl; } else location.href = data.signedUrl;
  });
}

/* ================= События, календарь, день ================= */

function openEvent(id = null, date = null) {
  $("eventForm").reset(); $("eventId").value = "";
  $("eventDialogTitle").textContent = id ? "Изменить событие" : "Новое событие";
  const ev = id && state.events.find(x => x.id === id);
  $("eventId").value = ev ? ev.id : "";
  $("eventName").value = ev ? ev.name : "";
  $("eventDate").value = ev ? ev.date : (date || todayKey());
  $("eventStart").value = ev ? ev.startTime : "16:00";
  $("eventEnd").value = ev ? ev.endTime : "17:00";
  $("eventType").value = ev ? ev.type : "personal";
  $("eventDialog").showModal();
}

function submitEvent(e) {
  e.preventDefault();
  const id = $("eventId").value || uid();
  const ev = {
    id, name: $("eventName").value.trim(), date: $("eventDate").value,
    startTime: $("eventStart").value || "00:00", endTime: $("eventEnd").value, type: $("eventType").value
  };
  if (ev.endTime && ev.endTime !== "00:00" && ev.endTime <= ev.startTime) { alert("Время окончания должно быть позже начала."); return; }
  if (ev.endTime === "00:00") ev.endTime = "23:59";
  state.events = state.events.some(x => x.id === id) ? state.events.map(x => x.id === id ? ev : x) : [...state.events, ev];
  $("eventDialog").close();
  changed();
}

const monthShift = (ym, n) => { const [y, m] = ym.split("-").map(Number); return utcToKey(Date.UTC(y, m - 1 + n, 1)).slice(0, 7); };
const monthTitle = ym => fmt(ym + "-01", { month: "long", year: "numeric" });

function monthGrid(ym, cell) {
  const first = ym + "-01", start = addDays(first, -((weekday(first) + 6) % 7));
  let html = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"].map(x => `<div class="weekday">${x}</div>`).join("");
  for (let i = 0; i < 42; i++) {
    const key = addDays(start, i);
    html += cell(key, key.slice(0, 7) !== ym);
  }
  return html;
}

function renderCalendar() {
  calCursor = calCursor || todayKey().slice(0, 7);
  $("monthTitle").textContent = monthTitle(calCursor);
  $("calendarGrid").innerHTML = monthGrid(calCursor, (key, dim) => {
    const blocked = state.settings.dayBlocked.includes(key);
    const evs = [
      ...state.subjects.filter(s => s.date === key).map(s => ({ name: "Экз. " + s.name, cls: "", time: "" })),
      ...state.events.filter(e => e.date === key).sort((a, b) => a.startTime.localeCompare(b.startTime))
        .map(e => ({ name: e.name, cls: e.type, time: e.startTime + " " }))
    ];
    const list = evs.slice(0, 3).map(e => `<div class="cal-event ${e.cls}" title="${esc(e.name)}">${esc(e.time + e.name)}</div>`).join("");
    const more = evs.length > 3 ? `<div class="cal-event more">+${evs.length - 3}</div>` : "";
    return `<div class="cal-day ${dim ? "dim" : ""} ${key === todayKey() ? "today" : ""} ${blocked ? "blocked-day" : ""}" data-cal-day="${key}"><div class="cal-num">${Number(key.slice(8))}</div>${blocked ? '<div class="cal-event blocked">Занят</div>' : ""}${list}${more}</div>`;
  });
  $("calendarGrid").querySelectorAll("[data-cal-day]").forEach(el => el.onclick = () => openDay(el.dataset.calDay));
}

function openDay(key) {
  currentDayKey = key;
  $("dayTitle").textContent = fmt(key, { weekday: "long", day: "numeric", month: "long" });
  $("dayBlockedCheck").checked = state.settings.dayBlocked.includes(key);
  const evs = [
    ...state.subjects.filter(s => s.date === key).map(s => ({ name: "Экзамен: " + s.name, startTime: "", endTime: "", type: "exam" })),
    ...state.events.filter(e => e.date === key)
  ].sort((a, b) => a.startTime.localeCompare(b.startTime));
  $("dayMeta").textContent = evs.length ? `Событий: ${evs.length}` : "Событий пока нет";
  $("dayEvents").innerHTML = evs.map(e => {
    const time = e.startTime ? e.startTime + (e.endTime ? "–" + e.endTime : "") : "Весь день";
    const actions = e.id ? `<button type="button" class="btn light small" data-edit-event="${esc(e.id)}">✎</button><button type="button" class="btn danger small" data-del-event="${esc(e.id)}">×</button>` : "";
    return `<div class="event-row"><div class="event-time">${time}</div><div class="event-info"><b>${esc(e.name)}</b><small>${typeLabel(e.type)}</small></div>${actions}</div>`;
  }).join("");
  $("dayEvents").querySelectorAll("[data-edit-event]").forEach(b => b.onclick = () => { $("dayDialog").close(); openEvent(b.dataset.editEvent); });
  $("dayEvents").querySelectorAll("[data-del-event]").forEach(b => b.onclick = () => {
    if (!confirm("Удалить событие?")) return;
    state.events = state.events.filter(e => e.id !== b.dataset.delEvent);
    changed(); openDay(key);
  });
  if (!$("dayDialog").open) $("dayDialog").showModal();
}

/* ================= Настройки, рутина, фокус ================= */

function fillSettings() {
  const s = state.settings;
  $("waketime").value = s.wake; $("bedtime").value = s.bed;
  $("afterWake").value = s.afterWake; $("beforeSleep").value = s.beforeSleep;
  $("blockMin").value = s.blockMin; $("breakMin").value = s.breakMin;
  $("dailyHours").value = s.dailyMax / 60;
}

function saveSettings() {
  const num = (id, min, max, def) => { const v = $(id).value === "" ? def : Number($(id).value); return Math.max(min, Math.min(max, Number.isFinite(v) ? v : def)); };
  Object.assign(state.settings, {
    wake: $("waketime").value || "08:00", bed: $("bedtime").value || "23:30",
    afterWake: num("afterWake", 0, 240, 30), beforeSleep: num("beforeSleep", 0, 240, 60),
    blockMin: num("blockMin", MIN_BLOCK, 120, 60), breakMin: num("breakMin", 0, 120, 15),
    dailyMax: Math.round(num("dailyHours", 0.5, 8, 3) * 60)
  });
  fillSettings(); changed();
  notify("settingsMessage", "Сохранено ✓ План пересчитан");
}

const WEEKDAYS = [[1, "Пн"], [2, "Вт"], [3, "Ср"], [4, "Чт"], [5, "Пт"], [6, "Сб"], [0, "Вс"]];

function renderRoutine() {
  const routine = state.settings.routine;
  $("routineList").innerHTML = routine.length ? routine.map((r, i) => `
    <div class="routine-row" data-routine="${i}">
      <input type="text" data-field="name" value="${esc(r.name)}" placeholder="Название">
      <input type="time" data-field="start" value="${esc(r.start)}" aria-label="Начало">
      <input type="time" data-field="end" value="${esc(r.end)}" aria-label="Конец">
      <select data-field="type">
        <option value="busy" ${r.type === "busy" ? "selected" : ""}>Занята</option>
        <option value="combine" ${r.type === "combine" ? "selected" : ""}>Можно совмещать</option>
      </select>
      <div class="routine-days">${WEEKDAYS.map(([v, l]) => `<button type="button" class="day-btn ${r.days.includes(v) ? "on" : ""}" data-day="${v}">${l}</button>`).join("")}</div>
      <button type="button" class="btn danger small" data-del>Удалить</button>
    </div>`).join("") : '<p class="muted">Пока нет рутины. Нажми «＋ Интервал».</p>';

  $("routineList").querySelectorAll("[data-routine]").forEach(row => {
    const r = state.settings.routine[Number(row.dataset.routine)];
    row.querySelectorAll("[data-field]").forEach(el => el.onchange = () => { if (el.value || el.dataset.field === "name") { r[el.dataset.field] = el.value; changed(); } });
    row.querySelectorAll("[data-day]").forEach(b => b.onclick = () => {
      const d = Number(b.dataset.day);
      r.days = r.days.includes(d) ? r.days.filter(x => x !== d) : [...r.days, d];
      b.classList.toggle("on"); changed();
    });
    row.querySelector("[data-del]").onclick = () => {
      state.settings.routine.splice(Number(row.dataset.routine), 1); renderRoutine(); changed();
    };
  });
}

function renderFocus() {
  const sel = $("focusSelect"), keep = sel.value;
  const list = state.subjects.filter(s => daysUntil(s.date) >= 0).sort((a, b) => a.date.localeCompare(b.date));
  sel.innerHTML = '<option value="">— выбери предмет —</option>' + list.map(s => `<option value="${esc(s.id)}">${esc(s.name)} (${daysUntil(s.date)} дн.)</option>`).join("");
  const f = state.settings.planFocus;
  const s = f && state.subjects.find(x => x.id === f.subjectId);
  const until = s ? addDays(f.startDate, f.days - 1) : null;
  const on = s && until >= todayKey() && s.date >= todayKey();
  sel.value = list.some(x => x.id === keep) ? keep : "";
  $("focusStatus").textContent = on
    ? `Сейчас фокус: «${s.name}» — ${until === todayKey() ? "только сегодня" : "до " + fmtDate(until) + " включительно"}.`
    : "Фокус не включён: время делится между всеми предметами.";
  $("focusClear").classList.toggle("hidden", !on);
}

function setFocus() {
  const subjectId = $("focusSelect").value;
  if (!subjectId) { alert("Выбери предмет."); return; }
  const days = Math.max(1, Math.min(90, Math.round(Number($("focusDays").value) || 1)));
  state.settings.planFocus = { subjectId, days, startDate: todayKey() };
  changed();
}

/* ================= Отрисовка плана ================= */

function sessionRow(x, editable = true) {
  const time = `${formatMin(x.start)}–${formatMin(x.end)}`;
  const note = x.kind === "done" ? `✓ Сделано · ${fmtDur(x.minutes)}` : [x.task, x.kind === "manual" ? "добавлено вручную" : "", x.focus ? "фокус" : "", x.combineWith ? "совмещаем: " + x.combineWith : ""].filter(Boolean).join(" · ");
  const ref = `data-date="${x.date}" data-start="${x.start}" data-end="${x.end}" data-subject="${esc(x.subjectId)}" data-kind="${x.kind}" data-id="${esc(x.id || "")}"`;
  let actions = "";
  if (editable && x.kind === "done") actions = `<button type="button" class="btn light small" data-act="undo" ${ref} title="Убрать отметку">×</button>`;
  else if (editable) actions = (x.date === todayKey() ? `<button type="button" class="btn light small" data-act="done" ${ref} title="Отметить сделанным">✓</button>` : "") + `<button type="button" class="btn light small" data-act="edit" ${ref} title="Изменить">✎</button>`;
  return `<div class="plan-row ${x.kind === "done" ? "is-done" : ""}"><div class="row-date">${PART_NAMES[partOf(x.start)]}<br>${time}</div><div class="row-info"><b>${esc(x.subjectName)}</b><small>${esc(note)}</small></div><div class="row-actions">${actions}</div></div>`;
}

function emptyReason(d) {
  if (d.blocked) return "Весь день занят — подготовка не планируется.";
  if (!d.hasSubjects) return "Нет предметов с экзаменом впереди.";
  if (d.limitReached) return "Дневная норма выполнена 🎉";
  return d.key === todayKey()
    ? "На сегодня свободного времени уже не осталось (учтены текущее время, сон, рутина и события)."
    : "Нет свободного времени из-за рутины и событий.";
}

function dayBlockHtml(d) {
  const total = d.sessions.reduce((n, x) => n + (x.kind === "done" ? x.minutes : x.end - x.start), 0);
  const exams = state.subjects.filter(s => s.date === d.key).map(s => `<div class="exam-mark">Экзамен: ${esc(s.name)}</div>`).join("");
  const body = d.sessions.length ? d.sessions.map(x => sessionRow(x)).join("") : "";
  const why = d.sessions.some(x => x.kind !== "done") ? "" : `<p class="muted">${emptyReason(d)}</p>`;
  return `<div class="plan-day-group"><h3>${fmt(d.key, { weekday: "long", day: "numeric", month: "long" })}${total ? ` · ${fmtDur(total)}` : ""}</h3>${exams}${body}${why}</div>`;
}

function renderPlan() {
  if (!loaded) return;
  const box = $("planContent");
  box.className = "";
  if (!state.subjects.some(s => daysUntil(s.date) >= 0)) { box.innerHTML = '<div class="empty">Добавь предметы с будущими датами экзаменов.</div>'; return; }
  const days = buildPlan();
  const today = todayKey();
  let html = "";

  const missed = state.subjects.filter(s => s.date > today && ![...days.values()].some(d => d.key < s.date && d.sessions.some(x => x.subjectId === s.id)));
  if (missed.length) html += `<div class="callout warn">Не нашлось времени до экзамена: ${missed.map(s => esc(s.name)).join(", ")}. Проверь рутину, фокус или увеличь дневную норму.</div>`;

  if (planTab === "day") html += dayBlockHtml(days.get(today));
  else if (planTab === "week") for (let i = 0; i < 7; i++) html += dayBlockHtml(days.get(addDays(today, i)));
  else {
    planCursor = planCursor || today.slice(0, 7);
    planSelected = planSelected || today;
    html += `<div class="calendar-head"><button type="button" class="btn light" data-month="-1">←</button><div class="month-title">${monthTitle(planCursor)}</div><button type="button" class="btn light" data-month="1">→</button></div>`;
    html += '<div class="calendar plan-calendar">' + monthGrid(planCursor, (key, dim) => {
      const d = days.get(key);
      const chips = (d?.sessions || []).map(x => `<div class="cal-event ${["combine", "", "personal"][partOf(x.start)]}" title="${esc(x.subjectName)}">${x.kind === "done" ? "✓ " : ""}${formatMin(x.start)} ${esc(x.subjectName)}</div>`).join("");
      const exams = state.subjects.filter(s => s.date === key).map(s => `<div class="cal-event blocked">Экз. ${esc(s.name)}</div>`).join("");
      return `<div class="cal-day ${dim ? "dim" : ""} ${key === today ? "today" : ""} ${d?.blocked ? "blocked-day" : ""} ${key === planSelected ? "selected" : ""}" data-plan-day="${key}"><div class="cal-num">${Number(key.slice(8))}</div>${exams}${chips}</div>`;
    }) + "</div>";
    html += days.has(planSelected) ? dayBlockHtml(days.get(planSelected)) : '<p class="muted">Нажми на сегодняшний или будущий день, чтобы увидеть занятия.</p>';
  }
  box.innerHTML = html;

  box.querySelectorAll("[data-month]").forEach(b => b.onclick = () => { planCursor = monthShift(planCursor, Number(b.dataset.month)); renderPlan(); });
  box.querySelectorAll("[data-plan-day]").forEach(el => el.onclick = () => { planSelected = el.dataset.planDay; renderPlan(); });
  box.querySelectorAll("[data-act]").forEach(b => b.onclick = () => sessionAction(b.dataset));
}

function sessionAction({ act, date, start, end, subject, kind, id }) {
  const st = state.settings;
  if (act === "edit") return openSession({ date, start: Number(start), minutes: end - start, subjectId: subject, id: kind === "manual" ? id : "" });
  if (act === "undo") st.adHocSessions = st.adHocSessions.filter(a => a.id !== id);
  if (act === "done") {
    st.adHocSessions.push({ id: uid(), date, startTime: formatMin(+start), endTime: formatMin(+end), minutes: end - start, subjectId: subject });
    st.manualSessions = st.manualSessions.filter(a => a.id !== id);
  }
  changed();
}

/* ---------- Свой график: добавить или передвинуть занятие ---------- */

function openSession(x = null) {
  const list = state.subjects.filter(s => daysUntil(s.date) >= 0);
  if (!list.length) { alert("Сначала добавь предмет."); return; }
  $("sessionSubject").innerHTML = list.map(s => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join("");
  const now = nowMoscow();
  $("sessionDialogTitle").textContent = x ? "Изменить занятие" : "Своё занятие";
  $("sessionId").value = x?.id || "";
  $("sessionSubject").value = x?.subjectId || list[0].id;
  $("sessionDate").value = x?.date || now.dateKey;
  $("sessionStart").value = x ? formatMin(x.start) : formatMin(Math.min(1380, Math.ceil(now.minutes / 30) * 30));
  $("sessionMinutes").value = x?.minutes || state.settings.blockMin;
  $("sessionDelete").classList.toggle("hidden", !x?.id);
  $("sessionDialog").showModal();
}

function submitSession(e) {
  e.preventDefault();
  const id = $("sessionId").value || uid();
  const start = timeToMin($("sessionStart").value);
  const minutes = Math.max(10, Math.min(240, Number($("sessionMinutes").value) || 60));
  const item = { id, date: $("sessionDate").value, startTime: formatMin(start), endTime: formatMin(start + minutes), subjectId: $("sessionSubject").value };
  const now = nowMoscow();
  if (item.date < now.dateKey || (item.date === now.dateKey && start + minutes <= now.minutes)) { alert("Это время уже прошло. Для прошедшей подготовки используй «Подготовка сейчас» или отметку ✓."); return; }
  state.settings.manualSessions = [...state.settings.manualSessions.filter(a => a.id !== id), item];
  $("sessionDialog").close();
  changed();
}

/* ================= «Подготовка сейчас» (таймер) ================= */

let pomodoro = null, pomodoroInterval = null;
const pomodoroKey = () => "focusPomodoro:" + user?.id;
const storePomodoro = () => { try { pomodoro ? localStorage.setItem(pomodoroKey(), JSON.stringify(pomodoro)) : localStorage.removeItem(pomodoroKey()); } catch (_) {} };
function stopTimerInterval() { clearInterval(pomodoroInterval); pomodoroInterval = null; }

function showPomodoroUi() {
  const running = !!pomodoro;
  $("pomodoroSetup").classList.toggle("hidden", running);
  $("pomodoroStart").classList.toggle("hidden", running);
  $("pomodoroTimer").classList.toggle("hidden", !running);
  if (!running) $("pomodoroBtn").textContent = "▶ Подготовка сейчас";
}

function openPomodoro() {
  const list = state.subjects.slice().sort((a, b) => a.date.localeCompare(b.date));
  $("pomodoroSubject").innerHTML = list.length
    ? list.map(s => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join("")
    : '<option value="">— нет предметов —</option>';
  showPomodoroUi(); tickPomodoro();
  $("pomodoroDialog").showModal();
}

function startPomodoro() {
  const subjectId = $("pomodoroSubject").value;
  if (!subjectId) { alert("Сначала добавь предмет."); return; }
  const minutes = Math.max(1, Math.min(240, Math.round(Number($("pomodoroMinutes").value) || 25)));
  const now = nowMoscow();
  pomodoro = { subjectId, minutes, startedAt: Date.now(), dateKey: now.dateKey, startMin: now.minutes };
  storePomodoro(); runPomodoro();
}

function runPomodoro() {
  const s = state.subjects.find(x => x.id === pomodoro.subjectId);
  $("pomodoroCurrentSubject").textContent = (s ? s.name : "") + " · " + pomodoro.minutes + " мин";
  showPomodoroUi(); stopTimerInterval();
  pomodoroInterval = setInterval(tickPomodoro, 500);
  tickPomodoro();
}

function restorePomodoro() {
  try { pomodoro = JSON.parse(localStorage.getItem(pomodoroKey())); } catch (_) { pomodoro = null; }
  if (pomodoro) runPomodoro(); else showPomodoroUi();
}

function tickPomodoro() {
  if (!pomodoro) return;
  const left = Math.max(0, pomodoro.startedAt + pomodoro.minutes * 60000 - Date.now());
  const sec = Math.ceil(left / 1000);
  const text = `${String(Math.floor(sec / 60)).padStart(2, "0")}:${String(sec % 60).padStart(2, "0")}`;
  $("pomodoroDisplay").textContent = text;
  $("pomodoroBtn").textContent = "⏱ " + text;
  if (!left) { finishPomodoro(pomodoro.minutes); alert("Время вышло! Занятие учтено в плане."); }
}

function finishPomodoro(minutes) {
  const p = pomodoro;
  pomodoro = null; storePomodoro(); stopTimerInterval(); showPomodoroUi();
  if (minutes >= 1) {
    state.settings.adHocSessions.push({
      id: uid(), date: p.dateKey, startTime: formatMin(p.startMin), endTime: formatMin(p.startMin + minutes),
      minutes, subjectId: p.subjectId
    });
    changed();
  }
  if ($("pomodoroDialog").open) $("pomodoroDialog").close();
}

function stopPomodoro() {
  if (!pomodoro) return;
  const spent = Math.min(pomodoro.minutes, Math.floor((Date.now() - pomodoro.startedAt) / 60000));
  if (spent >= 1 && confirm(`Учесть в плане ${spent} мин подготовки?\nОК — учесть, Отмена — не учитывать.`)) finishPomodoro(spent);
  else finishPomodoro(0);
}

/* ================= Привязка кнопок и старт ================= */

$("authForm").onsubmit = e => { e.preventDefault(); auth("login"); };
$("registerBtn").onclick = () => auth("signup");
$("logoutBtn").onclick = () => client.auth.signOut();
document.querySelectorAll(".nav").forEach(b => b.onclick = () => navigate(b.dataset.page));
document.querySelectorAll("[data-close]").forEach(b => b.onclick = () => $(b.dataset.close).close());

$("quickAdd").onclick = () => openSubject();
$("addSubject").onclick = () => openSubject();
$("quickEvent").onclick = () => openEvent();
$("addEvent").onclick = () => openEvent();
$("subjectForm").onsubmit = submitSubject;
$("eventForm").onsubmit = submitEvent;
$("sessionForm").onsubmit = submitSession;
$("detailForm").onsubmit = e => e.preventDefault();

$("detailFileInput").onchange = async e => {
  const s = state.subjects.find(x => x.id === currentDetailId); if (!s) return;
  await uploadFiles(s, [...e.target.files]);
  e.target.value = ""; renderDetailFiles(s); changed();
};
$("editSubject").onclick = () => { const id = currentDetailId; $("detailDialog").close(); openSubject(id); };
$("deleteSubject").onclick = async () => {
  if (!confirm("Удалить предмет и файлы?")) return;
  const s = state.subjects.find(x => x.id === currentDetailId);
  if (s?.files?.length) await client.storage.from(BUCKET).remove(s.files.map(f => f.path));
  state.subjects = state.subjects.filter(x => x.id !== currentDetailId);
  $("detailDialog").close(); changed();
};

$("prevMonth").onclick = () => { calCursor = monthShift(calCursor, -1); renderCalendar(); };
$("nextMonth").onclick = () => { calCursor = monthShift(calCursor, 1); renderCalendar(); };
$("dayAddEvent").onclick = () => { $("dayDialog").close(); openEvent(null, currentDayKey); };
$("dayBlockedCheck").onchange = () => {
  const set = new Set(state.settings.dayBlocked);
  if ($("dayBlockedCheck").checked) set.add(currentDayKey); else set.delete(currentDayKey);
  state.settings.dayBlocked = [...set];
  changed();
};

$("saveSettings").onclick = saveSettings;
$("addRoutine").onclick = () => {
  state.settings.routine.push({ name: "Учёба", start: "09:00", end: "14:00", days: [1, 2, 3, 4, 5], type: "busy" });
  renderRoutine(); changed();
};
$("focusSet").onclick = setFocus;
$("focusClear").onclick = () => { state.settings.planFocus = null; changed(); };
$("addSession").onclick = () => openSession();
$("sessionDelete").onclick = () => {
  state.settings.manualSessions = state.settings.manualSessions.filter(a => a.id !== $("sessionId").value);
  $("sessionDialog").close(); changed();
};
document.querySelectorAll("[data-plan-tab]").forEach(b => b.onclick = () => {
  planTab = b.dataset.planTab;
  document.querySelectorAll("[data-plan-tab]").forEach(x => x.classList.toggle("active", x === b));
  renderPlan();
});
$("rebuildPlan").onclick = () => { renderPlan(); notify("rebuildMessage", "Пересчитано ✓"); };

$("pomodoroBtn").onclick = openPomodoro;
$("pomodoroStart").onclick = startPomodoro;
$("pomodoroStop").onclick = stopPomodoro;
document.querySelectorAll("[data-minutes]").forEach(b => b.onclick = () => { $("pomodoroMinutes").value = b.dataset.minutes; });

$("exportData").onclick = () => {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([JSON.stringify(state, null, 2)], { type: "application/json" }));
  a.download = "focus-session-backup.json"; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
};

// раз в минуту сдвигаем план вслед за временем
setInterval(() => { if (user && loaded && !document.querySelector("dialog[open]")) renderPlan(); }, 60000);

init();
