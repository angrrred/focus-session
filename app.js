// 1. URL и anon key проекта Supabase
const SUPABASE_URL = "https://jokxppdmkxllbbnuvljv.supabase.co";
const SUPABASE_ANON_KEY = "sb_publishable_fN103AV8G4NLLgXEgmybWg_4OHCO9aB";
const BUCKET = "study-files";

const $ = id => document.getElementById(id);
const configured = SUPABASE_URL.startsWith("https://") && !SUPABASE_ANON_KEY.includes("ВСТАВЬ");
let client = null, user = null, channel = null;
let state = {
  subjects: [], events: [], settings: { bed: "23:30", wake: "08:00", routine: [], planFocus: null, dayBlocked: [] }
};
let month = new Date(), currentDetailId = null, currentDayKey = null;
let planTab = "day";

const today = new Date(); today.setHours(0, 0, 0, 0);

const iso = d => { const x = new Date(d.getTime() - d.getTimezoneOffset() * 60000); return x.toISOString().slice(0, 10); };
const parseDate = s => new Date(s + "T00:00:00");
const daysUntil = s => Math.ceil((parseDate(s) - today) / 86400000);
const fmtDate = s => parseDate(s).toLocaleDateString("ru-RU", { day: "numeric", month: "short" });
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const uid = () => crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random();

const timeToMin = t => { const [h, m] = (t || "00:00").split(":").map(Number); return (h || 0) * 60 + (m || 0); };
const formatMin = min => {
  min = ((min % 1440) + 1440) % 1440;
  const h = Math.floor(min / 60), m = min % 60;
  return String(h).padStart(2, "0") + ":" + String(m).padStart(2, "0");
};

/* ---------- Синхронизация / авторизация ---------- */

function setSync(text, kind = "") { $("syncState").textContent = "● " + text; $("syncState").className = "sync " + kind; }
function showAuth(message = "") { $("authView").classList.remove("hidden"); $("appView").classList.add("hidden"); $("authMessage").textContent = message; }
function showApp() { $("authView").classList.add("hidden"); $("appView").classList.remove("hidden"); $("logoutBtn").classList.remove("hidden"); }
function notify(id, msg) { $(id).textContent = msg; setTimeout(() => { if ($(id)) $(id).textContent = ""; }, 3500); }

function migrateState(data) {
  const subjects = (data.subjects || []).map(s => {
    const tickets = (s.tickets || []).map(t => {
      if (typeof t.done === "boolean") return { name: t.name, status: t.done ? "done" : "new" };
      return { name: t.name, status: t.status || "new" };
    });
    const ticketCount = s.ticketCount || tickets.length || 0;
    return { ...s, tickets, ticketCount };
  });
  const events = (data.events || []).map(e => ({
    id: e.id || uid(),
    name: e.name || "",
    date: e.date,
    startTime: e.startTime || e.time || "10:00",
    endTime: e.endTime || "",
    type: e.type === "blocked" ? "personal" : (e.type || "personal")
  }));
  const settings = {
    bed: "23:30", wake: "08:00", routine: [], planFocus: null, dayBlocked: [],
    ...(data.settings || {})
  };
  if (!Array.isArray(settings.routine)) settings.routine = [];
  if (!Array.isArray(settings.dayBlocked)) settings.dayBlocked = [];
  return { subjects, events, settings };
}

async function init() {
  if (!configured) { setSync("нужна настройка", "bad"); showAuth("Сначала подключи Supabase."); return; }
  client = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
  const { data: { session } } = await client.auth.getSession();
  if (session) await enter(session.user); else showAuth();
  client.auth.onAuthStateChange(async (_event, session) => {
    if (session && (!user || user.id !== session.user.id)) await enter(session.user);
    else if (!session) { user = null; showAuth(); setSync("не подключено"); }
  });
}

async function enter(u) {
  user = u; showApp(); setSync("синхронизация…");
  const { data, error } = await client.from("planner_data").select("*").eq("user_id", user.id).maybeSingle();
  if (error) { setSync("ошибка загрузки", "bad"); alert("Не удалось загрузить данные: " + error.message); return; }
  if (data) state = migrateState(data);
  else await saveState(false);
  render(); setSync("синхронизировано", "ok");
  if (channel) await client.removeChannel(channel);
  channel = client.channel("planner-" + user.id).on("postgres_changes", { event: "UPDATE", schema: "public", table: "planner_data", filter: "user_id=eq." + user.id }, payload => {
    if (payload.new.updated_at !== window._lastSavedAt) {
      state = migrateState(payload.new); render();
      if (currentDetailId && $("detailDialog").open) openDetail(currentDetailId);
      if (currentDayKey && $("dayDialog").open) openDay(currentDayKey);
      setSync("обновлено с другого устройства", "ok");
    }
  }).subscribe();
}

async function saveState(showStatus = true) {
  if (!user) return;
  setSync("сохранение…");
  const row = { user_id: user.id, subjects: state.subjects, events: state.events, settings: state.settings, updated_at: new Date().toISOString() };
  const { error } = await client.from("planner_data").upsert(row, { onConflict: "user_id" });
  if (error) { setSync("ошибка сохранения", "bad"); console.error(error); if (showStatus) alert("Ошибка синхронизации: " + error.message); return; }
  window._lastSavedAt = row.updated_at; setSync("синхронизировано", "ok");
}

let saveTimer;
function changed() { render(); clearTimeout(saveTimer); saveTimer = setTimeout(() => saveState(), 350); }

async function auth(mode) {
  if (!client) { showAuth("Сначала настрой подключение Supabase."); return; }
  const email = $("authEmail").value.trim(), password = $("authPassword").value;
  $("authSubmit").disabled = true; $("authMessage").textContent = "Подождите…";
  const result = mode === "signup"
    ? await client.auth.signUp({ email, password })
    : await client.auth.signInWithPassword({ email, password });
  $("authSubmit").disabled = false;
  if (result.error) { $("authMessage").textContent = result.error.message; return; }
  if (mode === "signup" && !result.data.session) { $("authMessage").textContent = "Аккаунт создан. Подтверди почту и войди."; }
  else if (result.data.user) await enter(result.data.user);
}

$("authForm").addEventListener("submit", e => { e.preventDefault(); auth("login"); });
$("registerBtn").onclick = () => auth("signup");
$("logoutBtn").onclick = () => client.auth.signOut();

document.querySelectorAll(".nav").forEach(b => b.onclick = () => navigate(b.dataset.page));
function navigate(page) {
  document.querySelectorAll(".nav").forEach(b => b.classList.toggle("active", b.dataset.page === page));
  document.querySelectorAll(".page").forEach(p => p.classList.toggle("active", p.id === "page-" + page));
  if (page === "calendar") renderCalendar();
  if (page === "planner") renderPlan();
}

$("quickAdd").onclick = () => openSubject();
$("addSubject").onclick = () => openSubject();
$("quickEvent").onclick = () => openEvent();
$("addEvent").onclick = () => openEvent();

document.querySelectorAll("[data-close]").forEach(b => b.onclick = () => $(b.dataset.close).close());

/* ---------- Билеты ---------- */

function syncTicketsToCount(s) {
  const target = Math.max(0, Number(s.ticketCount) || 0);
  s.tickets = s.tickets || [];
  if (s.tickets.length < target) {
    for (let i = s.tickets.length + 1; i <= target; i++) {
      s.tickets.push({ name: `Билет ${i}`, status: "new" });
    }
  } else if (s.tickets.length > target) {
    s.tickets = s.tickets.slice(0, target);
  }
}

function progress(s) {
  const ts = s.tickets || [];
  if (!ts.length) return 0;
  const done = ts.filter(t => t.status === "done").length;
  const prog = ts.filter(t => t.status === "progress").length;
  return Math.round((done + prog * 0.5) / ts.length * 100);
}

function remainingTickets(s) {
  const ts = s.tickets || [];
  if (!ts.length) return s.ticketCount || 0;
  return ts.filter(t => t.status !== "done").length;
}

/* ---------- Предметы ---------- */

function openSubject(id = null) {
  $("subjectForm").reset(); $("subjectId").value = "";
  $("subjectDialogTitle").textContent = id ? "Изменить предмет" : "Новый предмет";
  if (id) {
    const s = state.subjects.find(x => x.id === id);
    if (!s) return;
    $("subjectId").value = id;
    $("subjectName").value = s.name;
    $("subjectDate").value = s.date;
    $("subjectDifficulty").value = s.difficulty;
    $("ticketCount").value = s.ticketCount || (s.tickets?.length || 0);
    $("fileList").innerHTML = (s.files || []).map(f => `<div class="file-item">📎 ${esc(f.name)}</div>`).join("");
  } else {
    $("fileList").innerHTML = "";
  }
  $("subjectDialog").showModal();
}

$("subjectForm").onsubmit = async e => {
  e.preventDefault();
  const id = $("subjectId").value || uid();
  const old = state.subjects.find(s => s.id === id);
  const s = {
    id,
    name: $("subjectName").value.trim(),
    date: $("subjectDate").value,
    difficulty: $("subjectDifficulty").value,
    ticketCount: Number($("ticketCount").value) || 0,
    tickets: old?.tickets ? old.tickets.map(t => ({ ...t })) : [],
    files: old?.files ? [...old.files] : []
  };
  syncTicketsToCount(s);
  for (const file of [...$("subjectFiles").files]) {
    const path = `${user.id}/${id}/${uid()}-${file.name.replace(/[^\w.\-() ]/g, "_")}`;
    const { error } = await client.storage.from(BUCKET).upload(path, file, { upsert: false });
    if (error) { alert("Не удалось загрузить " + file.name + ": " + error.message); continue; }
    s.files.push({ name: file.name, path });
  }
  if (old) state.subjects = state.subjects.map(x => x.id === id ? s : x);
  else state.subjects.push(s);
  $("subjectDialog").close();
  changed(); await saveState();
};

/* ---------- События ---------- */

function openEvent(id = null) {
  $("eventForm").reset(); $("eventId").value = "";
  $("eventDialogTitle").textContent = id ? "Изменить событие" : "Новое событие";
  if (id) {
    const ev = state.events.find(x => x.id === id);
    if (!ev) return;
    $("eventId").value = id;
    $("eventName").value = ev.name;
    $("eventDate").value = ev.date;
    $("eventStart").value = ev.startTime || "10:00";
    $("eventEnd").value = ev.endTime || "";
    $("eventType").value = ev.type || "personal";
  } else {
    $("eventDate").value = currentDayKey || iso(today);
    $("eventStart").value = "16:00";
    $("eventEnd").value = "";
    $("eventType").value = "personal";
  }
  $("eventDialog").showModal();
}

$("eventForm").onsubmit = e => {
  e.preventDefault();
  const id = $("eventId").value || uid();
  const ev = {
    id,
    name: $("eventName").value.trim(),
    date: $("eventDate").value,
    startTime: $("eventStart").value,
    endTime: $("eventEnd").value,
    type: $("eventType").value
  };
  const exists = state.events.some(x => x.id === id);
  state.events = exists ? state.events.map(x => x.id === id ? ev : x) : [...state.events, ev];
  $("eventDialog").close();
  changed();
  if (currentDayKey && $("dayDialog").open && currentDayKey === ev.date) openDay(ev.date);
};

/* ---------- Детали предмета ---------- */

function card(s) {
  const p = progress(s);
  return `<article class="subject-card" data-open="${s.id}"><h3>${esc(s.name)}</h3><p>Экзамен: ${fmtDate(s.date)} · ${daysUntil(s.date) >= 0 ? "через " + daysUntil(s.date) + " дн." : "дата прошла"}</p><span class="tag ${s.difficulty}">${{ easy: "Легко", medium: "Средне", hard: "Сложно" }[s.difficulty]}</span><span class="tag">${p}% готово</span><div class="progress-track"><div class="progress-fill" style="width:${p}%"></div></div><p>${(s.tickets || []).length} билетов · ${s.files?.length || 0} файлов</p></article>`;
}

function render() {
  const future = state.subjects.filter(s => daysUntil(s.date) >= 0).sort((a, b) => a.date.localeCompare(b.date));
  $("statSubjects").textContent = state.subjects.length;
  $("statExams").textContent = future.length;
  $("statProgress").textContent = state.subjects.length ? Math.round(state.subjects.reduce((n, s) => n + progress(s), 0) / state.subjects.length) + "%" : "0%";
  $("subjectsList").innerHTML = state.subjects.length ? state.subjects.slice().sort((a, b) => a.date.localeCompare(b.date)).map(card).join("") : '<div class="empty">Пока нет предметов. Добавь первый!</div>';
  $("homeSubjects").innerHTML = state.subjects.length ? state.subjects.map(card).join("") : '<div class="empty">Здесь появится прогресс по предметам.</div>';

  // Привязка кликов к карточкам напрямую (без делегирования)
  document.querySelectorAll(".subject-card").forEach(el => {
    el.onclick = () => openDetail(el.dataset.open);
  });

  const items = [
    ...state.subjects.map(s => ({ date: s.date, time: "", name: "Экзамен: " + s.name, type: "exam" })),
    ...state.events.map(e => ({ date: e.date, time: e.startTime || e.time || "", name: e.name, type: e.type }))
  ].filter(x => daysUntil(x.date) >= 0).sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time)).slice(0, 6);
  $("upcoming").innerHTML = items.length ? items.map(x => `<div class="upcoming-row"><div class="row-date">${fmtDate(x.date)}<br>${x.time || "Экзамен"}</div><div class="row-info"><b>${esc(x.name)}</b><small>${x.type === "exam" ? "Экзамен" : { personal: "Занят в это время", combine: "Можно совмещать" }[x.type] || "Событие"}</small></div></div>`).join("") : '<div class="empty">Пока нет ближайших событий.</div>';
  $("bedtime").value = state.settings.bed || "23:30";
  $("waketime").value = state.settings.wake || "08:00";
}

async function openDetail(id) {
  currentDetailId = id;
  const s = state.subjects.find(x => x.id === id); if (!s) return;
  $("detailTitle").textContent = s.name;
  $("detailMeta").textContent = `Экзамен ${fmtDate(s.date)} · сложность: ${{ easy: "легко", medium: "средне", hard: "сложно" }[s.difficulty]}`;
  $("detailProgress").style.width = progress(s) + "%";
  renderTickets(s);
  await renderDetailFiles(s);
  if (!$("detailDialog").open) $("detailDialog").showModal();
}

function renderTickets(s) {
  const ts = s.tickets || [];
  if (!ts.length) {
    $("ticketList").innerHTML = '<p class="muted">Укажи количество билетов при редактировании предмета — они появятся здесь.</p>';
    $("ticketSummary").textContent = "";
    return;
  }
  const done = ts.filter(t => t.status === "done").length;
  const prog = ts.filter(t => t.status === "progress").length;
  $("ticketSummary").textContent = `${done} выучено · ${prog} в процессе · ${ts.length - done - prog} не начато`;
  $("ticketList").innerHTML = ts.map((t, i) => `
    <div class="t
