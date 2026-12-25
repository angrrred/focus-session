// 1. URL и anon key проекта Supabase
const SUPABASE_URL = "https://jokxppdmkxllbbnuvljv.supabase.co";
const SUPABASE_ANON_KEY = "sb_publishable_fN103AV8G4NLLgXEgmybWg_4OHCO9aB";
const BUCKET = "study-files";

const $ = id => document.getElementById(id);
const configured = SUPABASE_URL.startsWith("https://") && !SUPABASE_ANON_KEY.includes("ВСТАВЬ");
let client = null, user = null, channel = null;
let state = { subjects: [], events: [], settings: { bed: "23:30", wake: "08:00" } };
let month = new Date(), currentDetailId = null, currentDayKey = null;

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
    // Если ticketCount=0, но билеты есть — синхронизируем
    const ticketCount = s.ticketCount || tickets.length || 0;
    return { ...s, tickets, ticketCount };
  });
  const events = (data.events || []).map(e => ({
    id: e.id || uid(),
    name: e.name || "",
    date: e.date,
    startTime: e.startTime || e.time || "10:00",
    endTime: e.endTime || "",
    type: e.type || "personal"
  }));
  const settings = { bed: "23:30", wake: "08:00", ...(data.settings || {}) };
  return { subjects, events, settings };
}

async function init() {
  if (!configured) { setSync("нужна настройка", "bad"); showAuth("Сначала подключи Supabase: открой app.js и заполни URL и anon key."); return; }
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
      if (currentDetailId) openDetail(currentDetailId);
      if (currentDayKey) openDay(currentDayKey);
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

$("quickAdd").onclick = $("addSubject").onclick = () => openSubject();
$("quickEvent").onclick = $("addEvent").onclick = () => openEvent();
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
    // удаляем с конца, чтобы сохранить статусы первых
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
  if (currentDayKey === ev.date) openDay(ev.date);
  if (currentDayKey) renderCalendar();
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
  const items = [
    ...state.subjects.map(s => ({ date: s.date, time: "", name: "Экзамен: " + s.name, type: "exam" })),
    ...state.events.map(e => ({ date: e.date, time: e.startTime || e.time || "", name: e.name, type: e.type }))
  ].filter(x => daysUntil(x.date) >= 0).sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time)).slice(0, 6);
  $("upcoming").innerHTML = items.length ? items.map(x => `<div class="upcoming-row"><div class="row-date">${fmtDate(x.date)}<br>${x.time || "Экзамен"}</div><div class="row-info"><b>${esc(x.name)}</b><small>${x.type === "exam" ? "Экзамен" : { personal: "Личное событие", blocked: "Занят весь день", combine: "Можно совмещать" }[x.type] || "Событие"}</small></div></div>`).join("") : '<div class="empty">Пока нет ближайших событий.</div>';
  $("bedtime").value = state.settings.bed || "23:30";
  $("waketime").value = state.settings.wake || "08:00";
  document.querySelectorAll("[data-open]").forEach(el => el.onclick = e => { e.stopPropagation(); openDetail(el.dataset.open); });
}

async function openDetail(id) {
  currentDetailId = id;
  const s = state.subjects.find(x => x.id === id); if (!s) return;
  $("detailTitle").textContent = s.name;
  $("detailMeta").textContent = `Экзамен ${fmtDate(s.date)} · сложность: ${{ easy: "легко", medium: "средне", hard: "сложно" }[s.difficulty]}`;
  $("detailProgress").style.width = progress(s) + "%";
  renderTickets(s);
  await renderDetailFiles(s);
  $("detailDialog").showModal();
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
    <div class="ticket-row ${t.status === "done" ? "done" : ""}">
      <span class="ticket-num">${i + 1}.</span>
      <input type="text" class="ticket-name" data-ticket-name="${i}" value="${esc(t.name)}">
      <select class="ticket-status" data-ticket-status="${i}">
        <option value="new" ${t.status === "new" ? "selected" : ""}>Не начат</option>
        <option value="progress" ${t.status === "progress" ? "selected" : ""}>В процессе</option>
        <option value="done" ${t.status === "done" ? "selected" : ""}>Выучен</option>
      </select>
    </div>`).join("");

  $("ticketList").querySelectorAll("[data-ticket-status]").forEach(el => {
    el.onchange = () => {
      s.tickets[Number(el.dataset.ticketStatus)].status = el.value;
      changed();
      openDetail(s.id);
    };
  });
  $("ticketList").querySelectorAll("[data-ticket-name]").forEach(el => {
    el.onchange = () => {
      s.tickets[Number(el.dataset.ticketName)].name = el.value;
      changed();
    };
  });
}

async function renderDetailFiles(s) {
  const files = s.files || [];
  $("detailFiles").innerHTML = files.length
    ? files.map((f, i) => `<div class="file-item"><span>📎 ${esc(f.name)}</span><button type="button" class="btn light small" data-download="${i}">Открыть</button></div>`).join("")
    : '<p class="muted">Файлов пока нет.</p>';
  $("detailFiles").querySelectorAll("[data-download]").forEach(b => b.onclick = async () => {
    const f = s.files[Number(b.dataset.download)];
    const { data, error } = await client.storage.from(BUCKET).createSignedUrl(f.path, 60);
    if (error) alert(error.message);
    else window.open(data.signedUrl, "_blank", "noopener");
  });
}

$("detailFileInput").onchange = async e => {
  const s = state.subjects.find(x => x.id === currentDetailId);
  if (!s) return;
  for (const file of [...e.target.files]) {
    const path = `${user.id}/${s.id}/${uid()}-${file.name.replace(/[^\w.\-() ]/g, "_")}`;
    const { error } = await client.storage.from(BUCKET).upload(path, file, { upsert: false });
    if (error) { alert("Не удалось загрузить " + file.name + ": " + error.message); continue; }
    s.files.push({ name: file.name, path });
  }
  e.target.value = "";
  await saveState();
  await openDetail(s.id);
  changed();
};

$("editSubject").onclick = () => { const id = currentDetailId; $("detailDialog").close(); openSubject(id); };
$("deleteSubject").onclick = async () => {
  if (!confirm("Удалить предмет и загруженные файлы?")) return;
  const s = state.subjects.find(x => x.id === currentDetailId);
  if (s?.files?.length) await client.storage.from(BUCKET).remove(s.files.map(f => f.path));
  state.subjects = state.subjects.filter(x => x.id !== currentDetailId);
  $("detailDialog").close();
  changed(); await saveState();
};
$("detailForm").addEventListener("submit", e => e.preventDefault());

/* ---------- Настройки ---------- */

$("saveSettings").onclick = () => {
  state.settings = { ...state.settings, bed: $("bedtime").value, wake: $("waketime").value };
  changed();
  notify("settingsMessage", "Сохранено и синхронизировано ✓");
  renderPlan();
};

/* ---------- Календарь ---------- */

$("prevMonth").onclick = () => { month.setMonth(month.getMonth() - 1); renderCalendar(); };
$("nextMonth").onclick = () => { month.setMonth(month.getMonth() + 1); renderCalendar(); };

function renderCalendar() {
  const y = month.getFullYear(), m = month.getMonth();
  const first = new Date(y, m, 1), offset = (first.getDay() + 6) % 7;
  const days = new Date(y, m + 1, 0).getDate(), prev = new Date(y, m, 0).getDate();
  $("monthTitle").textContent = month.toLocaleDateString("ru-RU", { month: "long", year: "numeric" });
  let html = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"].map(x => `<div class="weekday">${x}</div>`).join("");
  for (let i = 0; i < 42; i++) {
    let n = i - offset + 1, d, dim = false;
    if (n < 1) { d = new Date(y, m - 1, prev + n); dim = true; }
    else if (n > days) { d = new Date(y, m + 1, n - days); dim = true; }
    else d = new Date(y, m, n);
    const key = iso(d);
    const evs = [
      ...state.subjects.filter(s => s.date === key).map(s => ({ name: "Экз. " + s.name, type: "exam", startTime: "", endTime: "" })),
      ...state.events.filter(e => e.date === key).map(e => ({ name: e.name, type: e.type, startTime: e.startTime || e.time || "", endTime: e.endTime || "" }))
    ];
    const evHtml = evs.slice(0, 3).map(e => {
      const cls = e.type === "exam" ? "" : (e.type === "blocked" ? "blocked" : (e.type === "combine" ? "combine" : "personal"));
      const t = e.startTime ? (e.startTime + (e.endTime ? "–" + e.endTime : "") + " ") : "";
      return `<div class="cal-event ${cls}" title="${esc(e.name)}">${esc(t + e.name)}</div>`;
    }).join("");
    const more = evs.length > 3 ? `<div class="cal-event" style="background:#f0f0f5;color:#666">+${evs.length - 3}</div>` : "";
    html += `<div class="cal-day ${dim ? "dim" : ""} ${key === iso(today) ? "today" : ""}" data-cal-day="${key}">
      <div class="cal-num">${d.getDate()}</div>${evHtml}${more}
    </div>`;
  }
  $("calendarGrid").innerHTML = html;
  $("calendarGrid").querySelectorAll("[data-cal-day]").forEach(el => {
    el.onclick = () => openDay(el.dataset.calDay);
  });
}

function openDay(key) {
  currentDayKey = key;
  const d = parseDate(key);
  $("dayTitle").textContent = d.toLocaleDateString("ru-RU", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
  const evs = [
    ...state.subjects.filter(s => s.date === key).map(s => ({ kind: "exam", id: null, name: "Экзамен: " + s.name, startTime: "", endTime: "", type: "exam" })),
    ...state.events.filter(e => e.date === key).map(e => ({ kind: "event", id: e.id, name: e.name, startTime: e.startTime || e.time || "", endTime: e.endTime || "", type: e.type }))
  ].sort((a, b) => (a.startTime || "").localeCompare(b.startTime || ""));
  $("dayMeta").textContent = evs.length ? `Событий: ${evs.length}` : "Событий пока нет";
  $("dayEvents").innerHTML = evs.length ? evs.map(e => {
    const time = e.startTime ? (e.startTime + (e.endTime ? "–" + e.endTime : "")) : "Весь день";
    const typeLabel = e.type === "exam" ? "Экзамен" : { personal: "Личное", blocked: "Занят весь день", combine: "Можно совмещать" }[e.type] || "Событие";
    const actions = e.kind === "event"
      ? `<button type="button" class="btn light small" data-edit-event="${e.id}">✎</button><button type="button" class="btn danger small" data-del-event="${e.id}">×</button>`
      : "";
    return `<div class="event-row"><div class="event-time">${esc(time)}</div><div class="event-info"><b>${esc(e.name)}</b><small>${typeLabel}</small></div>${actions}</div>`;
  }).join("") : '<p class="muted">Нажми «Добавить событие», чтобы что-то запланировать.</p>';

  $("dayEvents").querySelectorAll("[data-edit-event]").forEach(b => b.onclick = () => {
    $("dayDialog").close(); openEvent(b.dataset.editEvent);
  });
  $("dayEvents").querySelectorAll("[data-del-event]").forEach(b => b.onclick = () => {
    if (!confirm("Удалить событие?")) return;
    state.events = state.events.filter(e => e.id !== b.dataset.delEvent);
    changed();
    openDay(key);
  });

  $("dayAddEvent").onclick = () => {
    $("dayDialog").close();
    currentDayKey = key;
    openEvent();
  };

  $("dayDialog").showModal();
}

/* ---------- План подготовки ---------- */

function slotFreeMinutes(slot, events) {
  const blocking = events.filter(e => e.type === "blocked" || e.type === "personal");
  const intervals = blocking.map(e => {
    const s = timeToMin(e.startTime || e.time || "00:00");
    const en = e.endTime ? timeToMin(e.endTime) : s + 60;
    return [Math.max(slot.start, s), Math.min(slot.end, en)];
  }).filter(([s, e]) => e > s);
  intervals.sort((a, b) => a[0] - b[0]);
  const merged = [];
  for (const [s, e] of intervals) {
    if (merged.length && s <= merged[merged.length - 1][1]) {
      merged[merged.length - 1][1] = Math.max(merged[merged.length - 1][1], e);
    } else merged.push([s, e]);
  }
  let blockedMin = 0;
  for (const [s, e] of merged) blockedMin += e - s;
  return (slot.end - slot.start) - blockedMin;
}

function renderPlan() {
  // Заполняем селектор фокуса
  const focusSel = $("focusSelect");
  const curFocus = state.settings.planFocus;
  const isToday = curFocus && curFocus.date === iso(today);
  focusSel.innerHTML = '<option value="">Без фокуса</option>' +
    state.subjects.filter(s => daysUntil(s.date) >= 0)
      .sort((a, b) => a.date.localeCompare(b.date))
      .map(s => `<option value="${s.id}" ${isToday && curFocus.subjectId === s.id ? "selected" : ""}>${esc(s.name)} (${daysUntil(s.date)} дн.)</option>`)
      .join("");

  const future = state.subjects.filter(s => daysUntil(s.date) >= 0).sort((a, b) => a.date.localeCompare(b.date));
  if (!future.length) { $("planList").innerHTML = '<div class="empty">Добавь предметы с будущими датами экзаменов.</div>'; return; }

  const wake = timeToMin(state.settings.wake || "08:00");
  let bed = timeToMin(state.settings.bed || "23:30");
  if (bed <= wake) bed += 24 * 60;
  const noon = 12 * 60, evening = 18 * 60;
  const slots = [
    { name: "morning", label: "Утро", start: wake, end: Math.min(noon, bed) },
    { name: "afternoon", label: "День", start: Math.max(wake, noon), end: Math.min(evening, bed) },
    { name: "evening", label: "Вечер", start: Math.max(wake, evening), end: bed }
  ].filter(s => s.end - s.start >= 60);

  const weights = { easy: 1, medium: 2, hard: 3 };
  const result = [];
  const focusId = isToday ? curFocus.subjectId : null;

  for (let offset = 0; offset < 14; offset++) {
    const d = new Date(today); d.setDate(d.getDate() + offset);
    const key = iso(d);
    const dayEvents = state.events.filter(e => e.date === key);
    if (dayEvents.some(e => e.type === "blocked")) continue;

    const daySlots = slots.filter(sl => slotFreeMinutes(sl, dayEvents) >= 60);
    if (!daySlots.length) continue;

    const candidates = future
      .filter(s => daysUntil(s.date) >= offset)
      .map(s => {
        const daysLeft = Math.max(1, daysUntil(s.date) - offset);
        const remaining = remainingTickets(s);
        if (remaining === 0 && (s.tickets || []).length > 0) {
          // всё выучено — только повторение, приоритет низкий
          return { s, score: 0.5, daysLeft, remaining, review: true };
        }
        const diff = weights[s.difficulty] || 2;
        const urgency = daysLeft <= 2 ? 3 : daysLeft <= 5 ? 2 : 1;
        let score = (remaining + 1) * diff * urgency / (daysLeft + 1);
        if (focusId && s.id === focusId) score *= 3;
        return { s, score, daysLeft, remaining, review: false };
      })
      .sort((a, b) => b.score - a.score);

    if (!candidates.length) continue;

    // сколько слотов использовать: 1, максимум 2
    const used = Math.min(daySlots.length, candidates.length, offset % 3 === 2 ? 2 : 1);
    for (let i = 0; i < used; i++) {
      const slot = daySlots[i];
      const cand = candidates[i];
      if (!cand) break;
      const s = cand.s;
      let task;
      if (cand.review) task = "Повторение изученного материала";
      else if (cand.daysLeft <= 1) task = "Повторение и самопроверка";
      else if (s.difficulty === "hard") task = "Разобрать сложные темы, практика";
      else if (s.difficulty === "medium") task = "Изучить темы, сделать конспект";
      else task = "Повторить материал";
      result.push({
        date: key,
        time: `${formatMin(slot.start)}–${formatMin(slot.end)}`,
        slotLabel: slot.label,
        name: s.name,
        task,
        subjectId: s.id
      });
    }
  }

  $("planList").innerHTML = result.length ? result.map(r => `
    <div class="plan-row">
      <div class="row-date">${fmtDate(r.date)}<br>${r.slotLabel} · ${r.time}</div>
      <div class="row-info"><b>${esc(r.name)}</b><small>${r.task}</small></div>
    </div>`).join("") : '<div class="empty">Нет свободных слотов на ближайшие дни.</div>';
}

$("focusSelect").onchange = e => {
  if (e.target.value) state.settings.planFocus = { date: iso(today), subjectId: e.target.value };
  else state.settings.planFocus = null;
  changed();
  renderPlan();
};

$("rebuildPlan").onclick = renderPlan;
$("exportData").onclick = () => {
  const blob = new Blob([JSON.stringify(state, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "focus-session-backup.json";
  a.click();
  URL.revokeObjectURL(a.href);
};

init();
