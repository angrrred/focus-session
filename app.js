// 1. Вставь URL и anon key своего проекта Supabase в эти две строки.
const SUPABASE_URL = "https://jokxppdmkxllbbnuvljv.supabase.co/rest/v1/";
const SUPABASE_ANON_KEY = "sb_publishable_fN103AV8G4NLLgXEgmybWg_4OHCO9aB";
const BUCKET = "study-files";

const $ = id => document.getElementById(id);
const configured = SUPABASE_URL.startsWith("https://") && !SUPABASE_ANON_KEY.includes("ВСТАВЬ");
let client = null, user = null, channel = null, state = {subjects:[],events:[],settings:{bed:"23:30",wake:"08:00"}};
let month = new Date(), currentDetailId = null, pendingUploads = [];
const today = new Date(); today.setHours(0,0,0,0);
const iso = d => {const x=new Date(d.getTime()-d.getTimezoneOffset()*60000);return x.toISOString().slice(0,10)};
const parseDate = s => new Date(s+"T00:00:00");
const daysUntil = s => Math.ceil((parseDate(s)-today)/86400000);
const fmtDate = s => parseDate(s).toLocaleDateString("ru-RU",{day:"numeric",month:"short"});
const esc = s => String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const uid = () => crypto.randomUUID ? crypto.randomUUID() : String(Date.now())+Math.random();

function setSync(text,kind=""){ $("syncState").textContent="● "+text; $("syncState").className="sync "+kind; }
function showAuth(message=""){ $("authView").classList.remove("hidden"); $("appView").classList.add("hidden"); $("authMessage").textContent=message; }
function showApp(){ $("authView").classList.add("hidden"); $("appView").classList.remove("hidden"); $("logoutBtn").classList.remove("hidden"); }
function notify(id,msg){$(id).textContent=msg;setTimeout(()=>{if($(id))$(id).textContent=""},3500);}

async function init(){
  if(!configured){setSync("нужна настройка","bad");showAuth("Сначала подключи Supabase: открой app.js и заполни URL и anon key. Инструкция — в README.md.");return;}
  client=window.supabase.createClient(SUPABASE_URL,SUPABASE_ANON_KEY);
  const {data:{session}}=await client.auth.getSession();
  if(session) await enter(session.user); else showAuth();
  client.auth.onAuthStateChange(async(_event,session)=>{if(session && (!user || user.id!==session.user.id)) await enter(session.user);else if(!session){user=null;showAuth();setSync("не подключено");}});
}
async function enter(u){
  user=u;showApp();setSync("синхронизация…");
  const {data,error}=await client.from("planner_data").select("*").eq("user_id",user.id).maybeSingle();
  if(error){setSync("ошибка загрузки","bad");alert("Не удалось загрузить данные: "+error.message);return;}
  if(data) state={subjects:data.subjects||[],events:data.events||[],settings:data.settings||{bed:"23:30",wake:"08:00"}};
  else await saveState(false);
  render();setSync("синхронизировано","ok");
  if(channel) await client.removeChannel(channel);
  channel=client.channel("planner-"+user.id).on("postgres_changes",{event:"UPDATE",schema:"public",table:"planner_data",filter:"user_id=eq."+user.id},payload=>{
    if(payload.new.updated_at!==window._lastSavedAt){state={subjects:payload.new.subjects||[],events:payload.new.events||[],settings:payload.new.settings||state.settings};render();setSync("обновлено с другого устройства","ok");}
  }).subscribe();
}
async function saveState(showStatus=true){
  if(!user)return;
  setSync("сохранение…");
  const row={user_id:user.id,subjects:state.subjects,events:state.events,settings:state.settings,updated_at:new Date().toISOString()};
  const {error}=await client.from("planner_data").upsert(row,{onConflict:"user_id"});
  if(error){setSync("ошибка сохранения","bad");console.error(error);if(showStatus)alert("Ошибка синхронизации: "+error.message);return;}
  window._lastSavedAt=row.updated_at;setSync("синхронизировано","ok");
}
let saveTimer;
function changed(){render();clearTimeout(saveTimer);saveTimer=setTimeout(()=>saveState(),350);}
async function auth(mode){
  if(!client){showAuth("Сначала настрой подключение Supabase по инструкции в README.md.");return;}
  const email=$("authEmail").value.trim(),password=$("authPassword").value;
  $("authSubmit").disabled=true;$("authMessage").textContent="Подождите…";
  const result=mode==="signup"?await client.auth.signUp({email,password}):await client.auth.signInWithPassword({email,password});
  $("authSubmit").disabled=false;
  if(result.error){$("authMessage").textContent=result.error.message;return;}
  if(mode==="signup"&&!result.data.session){$("authMessage").textContent="Аккаунт создан. Проверь почту и подтверди адрес, затем войди.";}
  else if(result.data.user) await enter(result.data.user);
}
$("authForm").addEventListener("submit",e=>{e.preventDefault();auth("login")});
$("registerBtn").onclick=()=>auth("signup");
$("logoutBtn").onclick=()=>client.auth.signOut();
document.querySelectorAll(".nav").forEach(b=>b.onclick=()=>navigate(b.dataset.page));
function navigate(page){document.querySelectorAll(".nav").forEach(b=>b.classList.toggle("active",b.dataset.page===page));document.querySelectorAll(".page").forEach(p=>p.classList.toggle("active",p.id==="page-"+page));if(page==="calendar")renderCalendar();if(page==="planner")renderPlan();}
$("quickAdd").onclick=$("addSubject").onclick=()=>openSubject();
$("quickEvent").onclick=$("addEvent").onclick=()=>openEvent();
document.querySelectorAll("[data-close]").forEach(b=>b.onclick=()=>$(b.dataset.close).close());
function openSubject(id=null){
  $("subjectForm").reset();$("subjectId").value="";pendingUploads=[];$("fileList").innerHTML="";
  $("subjectDialogTitle").textContent=id?"Изменить предмет":"Новый предмет";
  if(id){const s=state.subjects.find(x=>x.id===id);$("subjectId").value=id;$("subjectName").value=s.name;$("subjectDate").value=s.date;$("subjectDifficulty").value=s.difficulty;$("ticketCount").value=s.ticketCount||0;renderFileNames(s);}
  $("subjectDialog").showModal();
}
function renderFileNames(s){$("fileList").innerHTML=(s?.files||[]).map(f=>`<div class="file-item">📎 ${esc(f.name)}</div>`).join("");}
$("subjectForm").onsubmit=async e=>{
  e.preventDefault();const id=$("subjectId").value||uid();let old=state.subjects.find(s=>s.id===id);
  const s={id,name:$("subjectName").value.trim(),date:$("subjectDate").value,difficulty:$("subjectDifficulty").value,ticketCount:Number($("ticketCount").value)||0,tickets:old?.tickets||[],files:old?.files||[]};
  for(const file of [...$("subjectFiles").files]){
    const path=`${user.id}/${id}/${uid()}-${file.name.replace(/[^\w.\-() ]/g,"_")}`;
    const {error}=await client.storage.from(BUCKET).upload(path,file,{upsert:false});
    if(error){alert("Не удалось загрузить "+file.name+": "+error.message);continue;}
    s.files.push({name:file.name,path});
  }
  if(old)state.subjects=state.subjects.map(x=>x.id===id?s:x);else state.subjects.push(s);
  $("subjectDialog").close();changed();await saveState();
};
function openEvent(){$("eventForm").reset();$("eventDate").value=iso(today);$("eventDialog").showModal();}
$("eventForm").onsubmit=e=>{e.preventDefault();state.events.push({id:uid(),name:$("eventName").value.trim(),date:$("eventDate").value,time:$("eventTime").value,type:$("eventType").value});$("eventDialog").close();changed();};
function progress(s){const ts=s.tickets||[];return ts.length?Math.round(ts.filter(t=>t.done).length/ts.length*100):0;}
function card(s){const p=progress(s);return `<article class="subject-card" data-open="${s.id}"><h3>${esc(s.name)}</h3><p>Экзамен: ${fmtDate(s.date)} · ${daysUntil(s.date)>=0?"через "+daysUntil(s.date)+" дн.":"дата прошла"}</p><span class="tag ${s.difficulty}">${({easy:"Легко",medium:"Средне",hard:"Сложно"})[s.difficulty]}</span><span class="tag">${p}% готово</span><div class="progress-track"><div class="progress-fill" style="width:${p}%"></div></div><p>${(s.tickets||[]).length} билетов отмечено · ${s.files?.length||0} файлов</p></article>`;}
function render(){
  const future=state.subjects.filter(s=>daysUntil(s.date)>=0).sort((a,b)=>a.date.localeCompare(b.date));
  $("statSubjects").textContent=state.subjects.length;$("statExams").textContent=future.length;
  $("statProgress").textContent=state.subjects.length?Math.round(state.subjects.reduce((n,s)=>n+progress(s),0)/state.subjects.length)+"%":"0%";
  $("subjectsList").innerHTML=state.subjects.length?state.subjects.slice().sort((a,b)=>a.date.localeCompare(b.date)).map(card).join(""):'<div class="empty">Пока нет предметов. Добавь первый!</div>';
  $("homeSubjects").innerHTML=state.subjects.length?state.subjects.map(card).join(""):'<div class="empty">Здесь появится прогресс по предметам.</div>';
  const items=[...state.subjects.map(s=>({date:s.date,time:"",name:"Экзамен: "+s.name,type:"exam"})),...state.events.map(e=>({date:e.date,time:e.time,name:e.name,type:e.type}))].filter(x=>daysUntil(x.date)>=0).sort((a,b)=>(a.date+a.time).localeCompare(b.date+b.time)).slice(0,6);
  $("upcoming").innerHTML=items.length?items.map(x=>`<div class="upcoming-row"><div class="row-date">${fmtDate(x.date)}<br>${x.time||"Экзамен"}</div><div class="row-info"><b>${esc(x.name)}</b><small>${x.type==="exam"?"Экзамен":"Личное событие"}</small></div></div>`).join(""):'<div class="empty">Пока нет ближайших событий.</div>';
  $("bedtime").value=state.settings.bed||"23:30";$("waketime").value=state.settings.wake||"08:00";
  document.querySelectorAll("[data-open]").forEach(el=>el.onclick=()=>openDetail(el.dataset.open));
}
document.addEventListener("click",e=>{const el=e.target.closest("[data-open]");if(el)openDetail(el.dataset.open);});
async function openDetail(id){
  currentDetailId=id;const s=state.subjects.find(x=>x.id===id);if(!s)return;
  $("detailTitle").textContent=s.name;$("detailMeta").textContent=`Экзамен ${fmtDate(s.date)} · сложность: ${{easy:"легко",medium:"средне",hard:"сложно"}[s.difficulty]}`;
  $("detailProgress").style.width=progress(s)+"%";renderTickets(s);renderDetailFiles(s);$("detailDialog").showModal();
}
function renderTickets(s){
  $("ticketList").innerHTML=(s.tickets||[]).length?s.tickets.map((t,i)=>`<div class="ticket-row ${t.done?"done":""}"><input type="checkbox" data-ticket="${i}" ${t.done?"checked":""}><span>${esc(t.name)}</span><button class="icon-btn" data-remove-ticket="${i}">×</button></div>`).join(""):'<p class="muted">Пока нет билетов. Добавь их вручную — отмечай по мере изучения.</p>';
  $("ticketList").querySelectorAll("[data-ticket]").forEach(el=>el.onchange=()=>{s.tickets[Number(el.dataset.ticket)].done=el.checked;changed();openDetail(s.id);});
  $("ticketList").querySelectorAll("[data-remove-ticket]").forEach(el=>el.onclick=()=>{s.tickets.splice(Number(el.dataset.removeTicket),1);changed();openDetail(s.id);});
}
$("addTicket").onclick=()=>{const name=prompt("Название или номер билета:");if(!name?.trim())return;const s=state.subjects.find(x=>x.id===currentDetailId);s.tickets=s.tickets||[];s.tickets.push({name:name.trim(),done:false});changed();openDetail(s.id);};
async function renderDetailFiles(s){
  $("detailFiles").innerHTML=(s.files||[]).length?(s.files.map((f,i)=>`<div class="file-item"><span>📎 ${esc(f.name)}</span><button class="btn light small" data-download="${i}">Открыть</button></div>`).join("")):'<p class="muted">Файлов пока нет. Добавь их через редактирование предмета.</p>';
  $("detailFiles").querySelectorAll("[data-download]").forEach(b=>b.onclick=async()=>{const f=s.files[Number(b.dataset.download)];const {data,error}=await client.storage.from(BUCKET).createSignedUrl(f.path,60);if(error)alert(error.message);else window.open(data.signedUrl,"_blank","noopener");});
}
$("detailTitle").ondblclick=()=>{if(currentDetailId){$("detailDialog").close();openSubject(currentDetailId);}};
$("deleteSubject").onclick=async()=>{if(!confirm("Удалить предмет и загруженные файлы?"))return;const s=state.subjects.find(x=>x.id===currentDetailId);if(s?.files?.length)await client.storage.from(BUCKET).remove(s.files.map(f=>f.path));state.subjects=state.subjects.filter(x=>x.id!==currentDetailId);$("detailDialog").close();changed();};
$("saveSettings").onclick=()=>{state.settings={bed:$("bedtime").value,wake:$("waketime").value};changed();notify("settingsMessage","Сохранено и синхронизировано ✓");};
$("prevMonth").onclick=()=>{month.setMonth(month.getMonth()-1);renderCalendar();};$("nextMonth").onclick=()=>{month.setMonth(month.getMonth()+1);renderCalendar();};
function renderCalendar(){
  const y=month.getFullYear(),m=month.getMonth(),first=new Date(y,m,1),offset=(first.getDay()+6)%7,days=new Date(y,m+1,0).getDate(),prev=new Date(y,m,0).getDate();
  $("monthTitle").textContent=month.toLocaleDateString("ru-RU",{month:"long",year:"numeric"});
  let html=["Пн","Вт","Ср","Чт","Пт","Сб","Вс"].map(x=>`<div class="weekday">${x}</div>`).join("");
  for(let i=0;i<42;i++){let n=i-offset+1,d,dim=false;if(n<1){d=new Date(y,m-1,prev+n);dim=true}else if(n>days){d=new Date(y,m+1,n-days);dim=true}else d=new Date(y,m,n);const key=iso(d),ev=[...state.subjects.filter(s=>s.date===key).map(s=>({name:"Экз. "+s.name,type:"exam"})),...state.events.filter(e=>e.date===key).map(e=>({name:(e.time?e.time+" ":"")+e.name,type:e.type}))];html+=`<div class="cal-day ${dim?"dim":""} ${key===iso(today)?"today":""}"><div class="cal-num">${d.getDate()}</div>${ev.map(e=>`<div class="cal-event ${e.type==="personal"?"personal":""}" title="${esc(e.name)}">${esc(e.name)}</div>`).join("")}</div>`;}
  $("calendarGrid").innerHTML=html;
}
function renderPlan(){
  const future=state.subjects.filter(s=>daysUntil(s.date)>=0).sort((a,b)=>a.date.localeCompare(b.date));
  if(!future.length){$("planList").innerHTML='<div class="empty">Добавь предметы с будущими датами экзаменов.</div>';return;}
  const result=[];const weights={easy:1,medium:2,hard:3};
  for(let offset=0;offset<14;offset++){
    const d=new Date(today);d.setDate(d.getDate()+offset);const key=iso(d);
    if(state.events.some(e=>e.date===key&&e.type==="blocked"))continue;
    const available=future.filter(s=>daysUntil(s.date)>=offset).sort((a,b)=>(weights[b.difficulty]/Math.max(1,daysUntil(b.date)-offset+1))-(weights[a.difficulty]/Math.max(1,daysUntil(a.date)-offset+1)));
    if(!available.length)continue;
    const chosen=available.slice(0,offset%3===2?2:1);
    chosen.forEach((s,i)=>result.push({date:key,time:i===0?"10:00–12:00":"14:00–15:30",name:s.name,task:daysUntil(s.date)-offset<=1?"Повторение и самопроверка":s.difficulty==="hard"?"Разобрать сложные темы и практику":s.difficulty==="medium"?"Изучить темы и сделать конспект":"Повторить материал"}));
  }
  $("planList").innerHTML=result.length?result.map(r=>`<div class="plan-row"><div class="row-date">${fmtDate(r.date)}<br>${r.time}</div><div class="row-info"><b>${esc(r.name)}</b><small>${r.task}</small></div></div>`).join(""):'<div class="empty">Нет свободных слотов на ближайшие дни.</div>';
}
$("rebuildPlan").onclick=renderPlan;
$("exportData").onclick=()=>{const blob=new Blob([JSON.stringify(state,null,2)],{type:"application/json"});const a=document.createElement("a");a.href=URL.createObjectURL(blob);a.download="focus-session-backup.json";a.click();URL.revokeObjectURL(a.href);};
init();
