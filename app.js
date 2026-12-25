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
      renderTickets(s);
      $("detailProgress").style.width = progress(s) + "%";
    };
  });
  $("ticketList").querySelectorAll("[data-ticket-name]").forEach(el => {
    el.onchange = () => { s.tickets[Number(el.dataset.ticketName)].name = el.value; changed(); };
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
  await renderDetailFiles(s);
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
    const blocked = (state.settings.dayBlocked || []).includes(key);
    const evs = [
      ...state.subjects.filter(s => s.date === key).map(s => ({ name: "Экз. " + s.name, type: "exam", startTime: "", endTime: "" })),
      ...state.events.filter(e => e.date === key).map(e => ({ name: e.name, type: e.type, startTime: e.startTime || e.time || "", endTime: e.endTime || "" }))
    ];
    const evHtml = evs.slice(0, 3).map(e => {
      const cls = e.type === "exam" ? "" : (e.type === "combine" ? "combine" : "personal");
      const t = e.startTime ? (e.startTime + (e.endTime ? "–" + e.endTime : "") + " ") : "";
      return `<div class="cal-event ${cls}" title="${esc(e.name)}">${esc(t + e.name)}</div>`;
    }).join("");
    const more = evs.length > 3 ? `<div class="cal-event" style="background:#f0f0f5;color:#666">+${evs.length - 3}</div>` : "";
    const blockedBadge = blocked ? `<div class="cal-event blocked">Занят весь день</div>` : "";
    html += `<div class="cal-day ${dim ? "dim" : ""} ${key === iso(today) ? "today" : ""} ${blocked ? "blocked-day" : ""}" data-cal-day="${key}">
      <div class="cal-num">${d.getDate()}</div>${blockedBadge}${evHtml}${more}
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
  $("dayBlockedCheck").checked = (state.settings.dayBlocked || []).includes(key);
  const evs = [
    ...state.subjects.filter(s => s.date === key).map(s => ({ kind: "exam", id: null, name: "Экзамен: " + s.name, startTime: "", endTime: "", type: "exam" })),
    ...state.events.filter(e => e.date === key).map(e => ({ kind: "event", id: e.id, name: e.name, startTime: e.startTime || e.time || "", endTime: e.endTime || "", type: e.type }))
  ].sort((a, b) => (a.startTime || "").localeCompare(b.startTime || ""));
  $("dayMeta").textContent = evs.length ? `Событий: ${evs.length}` : "Событий пока нет";
  $("dayEvents").innerHTML = evs.length ? evs.map(e => {
    const time = e.startTime ? (e.startTime + (e.endTime ? "–" + e.endTime : "")) : "Весь день";
    const typeLabel = e.type === "exam" ? "Экзамен" : { personal: "Занят в это время", combine: "Можно совмещать" }[e.type] || "Событие";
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

  $("dayAddEvent").onclick = () => { $("dayDialog").close(); currentDayKey = key; openEvent(); };
  $("dayBlockedCheck").onchange = () => {
    const arr = new Set(state.settings.dayBlocked || []);
    if ($("dayBlockedCheck").checked) arr.add(key); else arr.delete(key);
    state.settings.dayBlocked = [...arr];
    changed();
  };

  if (!$("dayDialog").open) $("dayDialog").showModal();
}

/* ---------- Рутина ---------- */

function renderRoutine() {
  const routine = state.settings.routine || [];
  $("routineList").innerHTML = routine.length ? routine.map((r, i) => `
    <div class="routine-row">
      <input type="text" data-routine-name="${i}" value="${esc(r.name)}" placeholder="Название">
      <input type="time" data-routine-start="${i}" value="${r.start}">
      <input type="time" data-routine-end="${i}" value="${r.end}">
      <button type="button" class="btn danger small" data-routine-del="${i}">×</button>
    </div>`).join("") : '<p class="muted">Пока нет рутины. Нажми «＋ Интервал».</p>';

  $("routineList").querySelectorAll("[data-routine-name]").forEach(el => el.onchange = () => {
    state.settings.routine[Number(el.dataset.routineName)].name = el.value; changed();
  });
  $("routineList").querySelectorAll("[data-routine-start]").forEach(el => el.onchange = () => {
    state.settings.routine[Number(el.dataset.routineStart)].start = el.value; changed();
  });
  $("routineList").querySelectorAll("[data-routine-end]").forEach(el => el.onchange = () => {
    state.settings.routine[Number(el.dataset.routineEnd)].end = el.value; changed();
  });
  $("routineList").querySelectorAll("[data-routine-del]").forEach(b => b.onclick = () => {
    state.settings.routine.splice(Number(b.dataset.routineDel), 1); changed();
  });
}
$("addRoutine").onclick = () => {
  state.settings.routine = state.settings.routine || [];
  state.settings.routine.push({ name: "Учёба", start: "09:00", end: "14:00" });
  changed();
  renderRoutine();
};

/* ---------- План подготовки: расчёт ---------- */

// Возвращает список занятых интервалов на день (в минутах) для "нельзя учиться"
function busyIntervals(key) {
  const events = state.events.filter(e => e.date === key && e.type === "personal");
  const routine = state.settings.routine || [];
  const arr = [];
  for (const e of events) {
    const s = timeToMin(e.startTime || "00:00");
    const en = e.endTime ? timeToMin(e.endTime) : s + 60;
    if (en > s) arr.push([s, en]);
  }
  for (const r of routine) {
    const s = timeToMin(r.start); const en = timeToMin(r.end);
    if (en > s) arr.push([s, en]);
  }
  return arr;
}

function freeRanges(start, end, busy) {
  // busy: array [s, e] — вырезаем из [start, end]
  let ranges = [[start, end]];
  for (const [bs, be] of busy) {
    const next = [];
    for (const [rs, re] of ranges) {
      if (be <= rs || bs >= re) { next.push([rs, re]); continue; }
      if (bs > rs) next.push([rs, Math.min(bs, re)]);
      if (be < re) next.push([Math.max(be, rs), re]);
    }
    ranges = next;
  }
  return ranges.filter(([s, e]) => e - s >= 30);
}

const SESSION_MIN = 90; // длительность сессии
const MIN_GAP = 60;      // минимум между сессиями

// Строит слоты дня: [{label,start,end}]
function daySlots(key) {
  if ((state.settings.dayBlocked || []).includes(key)) return [];
  const wake = timeToMin(state.settings.wake || "08:00");
  let bed = timeToMin(state.settings.bed || "23:30");
  if (bed <= wake) bed += 24 * 60;
  // Последний час перед сном — отдых
  const studyEnd = bed - 60;
  const noon = Math.max(12 * 60, wake + 60);
  const eveningStart = Math.min(17 * 60, studyEnd - 60);
  const parts = [
    { label: "Утро", start: wake, end: noon },
    { label: "День", start: noon, end: eveningStart },
    { label: "Вечер", start: eveningStart, end: studyEnd }
  ].filter(p => p.end - p.start >= SESSION_MIN);
  const busy = busyIntervals(key);
  const result = [];
  for (const p of parts) {
    const ranges = freeRanges(p.start, p.end, busy);
    for (const [rs, re] of ranges) {
      // разбиваем длинный диапазон на сессии по SESSION_MIN с паузами
      let cursor = rs;
      while (re - cursor >= SESSION_MIN) {
        result.push({ label: p.label, start: cursor, end: cursor + SESSION_MIN });
        cursor += SESSION_MIN + MIN_GAP;
      }
    }
  }
  return result;
}

function scoreCandidate(s, offset, isFocus) {
  const daysLeft = Math.max(1, daysUntil(s.date) - offset);
  const remaining = remainingTickets(s);
  const weights = { easy: 1, medium: 2, hard: 3 };
  if (remaining === 0 && (s.tickets || []).length > 0) {
    // всё выучено — низкий приоритет, но повторение полезно
    return { score: 0.4, mode: "review" };
  }
  const diff = weights[s.difficulty] || 2;
  const urgency = daysLeft <= 2 ? 3 : daysLeft <= 5 ? 2 : 1;
  let score = (remaining + 1) * diff * urgency / (daysLeft + 1);
  if (isFocus) score *= 5;
  return { score, mode: "study" };
}

function buildPlan(offsetStart, offsetEnd) {
  const future = state.subjects.filter(s => daysUntil(s.date) >= offsetStart);
  if (!future.length) return { sessions: [], subjectsById: {} };

  const focus = state.settings.planFocus;
  const focusIsToday = focus && focus.date === iso(today);

  const sessions = [];
  for (let offset = offsetStart; offset <= offsetEnd; offset++) {
    const d = new Date(today); d.setDate(d.getDate() + offset);
    const key = iso(d);
    const slots = daySlots(key);
    if (!slots.length) continue;

    // Кандидаты на этот день
    let candidates = future
      .filter(s => daysUntil(s.date) >= offset)
      .map(s => {
        const isFocus = offset === 0 && focusIsToday && focus.subjectId === s.id;
        const { score, mode } = scoreCandidate(s, offset, isFocus);
        return { s, score, mode, isFocus };
      })
      .sort((a, b) => b.score - a.score);

    // Если фокус на сегодня — только он
    if (offset === 0 && focusIsToday && focus.subjectId) {
      candidates = candidates.filter(c => c.s.id === focus.subjectId);
    }
    if (!candidates.length) continue;

    // Максимум 2 сессии в день
    const used = Math.min(slots.length, candidates.length, 2);
    for (let i = 0; i < used; i++) {
      const slot = slots[i];
      const cand = candidates[i];
      let task;
      if (cand.mode === "review") task = "Повторение изученного материала";
      else {
        const dl = daysUntil(cand.s.date) - offset;
        if (dl <= 1) task = "Повторение и самопроверка";
        else if (cand.s.difficulty === "hard") task = "Сложные темы + практика";
        else if (cand.s.difficulty === "medium") task = "Изучение тем, конспект";
        else task = "Повторение материала";
      }
      sessions.push({
        date: key, dateObj: d, offset,
        time: `${formatMin(slot.start)}–${formatMin(slot.end)}`,
        slotLabel: slot.label,
        subjectId: cand.s.id,
        subjectName: cand.s.name,
        task
      });
    }
  }
  return { sessions };
}

/* ---------- План: рендер ---------- */

function renderPlan() {
  const focusSel = $("focusSelect");
  const curFocus = state.settings.planFocus;
  const isToday = curFocus && curFocus.date === iso(today);
  focusSel.innerHTML = '<option value="">Без фокуса</option>' +
    state.subjects.filter(s => daysUntil(s.date) >= 0)
      .sort((a, b) => a.date.localeCompare(b.date))
      .map(s => `<option value="${s.id}" ${isToday && curFocus.subjectId === s.id ? "selected" : ""}>${esc(s.name)} (${daysUntil(s.date)} дн.)</option>`)
      .join("");

  renderRoutine();

  const future = state.subjects.filter(s => daysUntil(s.date) >= 0).sort((a, b) => a.date.localeCompare(b.date));
  if (!future.length) {
    $("planContent").innerHTML = '<div class="empty">Добавь предметы с будущими датами экзаменов.</div>';
    return;
  }

  if (planTab === "day") renderPlanDay();
  else if (planTab === "week") renderPlanWeek();
  else renderPlanMonth();
}

function renderPlanDay() {
  const key = iso(today);
  const { sessions } = buildPlan(0, 0);
  const daySessions = sessions.filter(s => s.date === key);
  const slots = daySlots(key);
  const blocked = (state.settings.dayBlocked || []).includes(key);

  let html = "";
  if (blocked) html += `<div class="callout" style="background:var(--red);color:#ae4d5c">Этот день отмечен как «занят весь день» — подготовка не планируется.</div>`;
  else if (!slots.length) html += `<div class="callout" style="background:var(--orange);color:#9a681f">Свободных слотов ≥ 90 минут нет. Попробуй изменить рутину или события.</div>`;
  else html += `<p class="muted" style="margin-bottom:10px">Свободные слоты: ${slots.map(s => `${s.label} ${formatMin(s.start)}–${formatMin(s.end)}`).join(" · ")}</p>`;

  html += daySessions.length
    ? daySessions.map(r => `<div class="plan-row"><div class="row-date">${r.slotLabel}<br>${r.time}</div><div class="row-info"><b>${esc(r.subjectName)}</b><small>${r.task}</small></div></div>`).join("")
    : (blocked || !slots.length ? "" : '<div class="empty">Сегодня сессий не запланировано.</div>');
  $("planContent").innerHTML = html;
}

function renderPlanWeek() {
  const { sessions } = buildPlan(0, 6);
  if (!sessions.length) { $("planContent").innerHTML = '<div class="empty">На неделю сессий не запланировано.</div>'; return; }
  // группируем по дням
  const byDay = {};
  for (const s of sessions) (byDay[s.date] = byDay[s.date] || []).push(s);
  const keys = Object.keys(byDay).sort();
  $("planContent").innerHTML = keys.map(key => {
    const d = parseDate(key);
    const label = d.toLocaleDateString("ru-RU", { weekday: "short", day: "numeric", month: "short" });
    const rows = byDay[key].map(s => `<div class="plan-row"><div class="row-date">${s.slotLabel}<br>${s.time}</div><div class="row-info"><b>${esc(s.subjectName)}</b><small>${s.task}</small></div></div>`).join("");
    return `<div class="plan-day-group"><h3>${label}</h3>${rows}</div>`;
  }).join("");
}

function renderPlanMonth() {
  const { sessions } = buildPlan(0, 29);
  const y = today.getFullYear(), m = today.getMonth();
  // календарь на текущий месяц + следующий (если сегодня конец месяца)
  const startDay = new Date(y, m, 1);
  const firstOffset = (startDay.getDay() + 6) % 7;
  const daysInMonth = new Date(y, m + 1, 0).getDate();
  const prevDays = new Date(y, m, 0).getDate();
  const sessionsByKey = {};
  for (const s of sessions) (sessionsByKey[s.date] = sessionsByKey[s.date] || []).push(s);

  let html = `<div class="month-title">${today.toLocaleDateString("ru-RU", { month: "long", year: "numeric" })}</div>`;
  html += '<div class="calendar plan-calendar">';
  html += ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"].map(x => `<div class="weekday">${x}</div>`).join("");
  for (let i = 0; i < 42; i++) {
    const n = i - firstOffset + 1;
    let d, dim = false;
    if (n < 1) { d = new Date(y, m - 1, prevDays + n); dim = true; }
    else if (n > daysInMonth) { d = new Date(y, m + 1, n - daysInMonth); dim = true; }
    else d = new Date(y, m, n);
    const key = iso(d);
    const list = sessionsByKey[key] || [];
    const blocked = (state.settings.dayBlocked || []).includes(key);
    const dots = list.map(s => `<div class="cal-event ${s.slotLabel === "Утро" ? "combine" : (s.slotLabel === "День" ? "" : "personal")}" title="${esc(s.subjectName)} · ${s.time}">${esc(s.slotLabel)}: ${esc(s.subjectName)}</div>`).join("");
    html += `<div class="cal-day ${dim ? "dim" : ""} ${key === iso(today) ? "today" : ""} ${blocked ? "blocked-day" : ""}">
      <div class="cal-num">${d.getDate()}</div>${blocked ? '<div class="cal-event blocked">Занят</div>' : ""}${dots}
    </div>`;
  }
  html += "</div>";
  $("planContent").innerHTML = html;
}

$("focusSelect").onchange = e => {
  if (e.target.value) state.settings.planFocus = { date: iso(today), subjectId: e.target.value };
  else state.settings.planFocus = null;
  changed();
};

document.querySelectorAll("[data-plan-tab]").forEach(b => b.onclick = () => {
  planTab = b.dataset.planTab;
  document.querySelectorAll("[data-plan-tab]").forEach(x => x.classList.toggle("active", x === b));
  renderPlan();
});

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
