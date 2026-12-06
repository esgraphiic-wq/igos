import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js';
import {
  getAuth, GoogleAuthProvider, signInWithPopup, signInWithRedirect, getRedirectResult,
  onAuthStateChanged, signOut,
} from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js';
import {
  getFirestore, doc, getDoc, setDoc, deleteDoc, collection, getDocs, query, orderBy, limit,
} from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js';
import {
  pickMemory, buildSystemPrompt, splitMemoryNotes, renderMarkdown, speakable, readSSE,
  pickGemini, pickOpenRouter, defaultGeminiModel, isCore, LEARNED_FILE,
  COUNCIL_ID, groupModels, councilMembers, buildJudgePrompt, shortModel, guard,
} from './core.js';

// إعدادات مشروع Firebase (معرّفات عامة، مش أسرار).
const firebaseConfig = {
  apiKey: 'AIzaSyAldQJRvSugQi02-wAxb5S0gAPJDOlocIM',
  authDomain: 'igos-52972.firebaseapp.com',
  projectId: 'igos-52972',
  storageBucket: 'igos-52972.firebasestorage.app',
  messagingSenderId: '1024263640898',
  appId: '1:1024263640898:web:6f9d58f8cd65cb36c81adb',
};

const fb = initializeApp(firebaseConfig);
const auth = getAuth(fb);
const db = getFirestore(fb);

const $ = id => document.getElementById(id);
const MAX_SAVED_MESSAGES = 200;
const HISTORY_TO_SEND = 20;
const COUNCIL_MEMBER_TIMEOUT_MS = 45000;   // أقصى وقت لرد عضو المجلس كله
const JUDGE_IDLE_TIMEOUT_MS = 40000;       // أقصى سكوت للموديل اللي بيلخّص
const IDLE_TIMEOUT_MS = 60000;             // أقصى سكوت في الشات العادي

const state = {
  user: null,
  settings: { geminiKey: '', openrouterKey: '', model: '', autoSend: true, speak: false },
  memory: [],          // {id, name, content}
  chatId: null,
  messages: [],        // {role:'user'|'assistant', text, model}
  busy: false,
  models: [],          // {id, provider, label}
};

// ---------- أدوات صغيرة ----------
function toast(msg, ms = 2600) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.add('hidden'), ms);
}
const show = (el, on) => el.classList.toggle('hidden', !on);
const userDoc = (...p) => doc(db, 'users', state.user.uid, ...p);
const userCol = (...p) => collection(db, 'users', state.user.uid, ...p);
const memId = name => name.replace(/[^\p{L}\p{N}._-]/gu, '_').slice(0, 120);

// ---------- الدخول ----------
$('btnLogin').onclick = async () => {
  $('loginErr').textContent = '';
  const provider = new GoogleAuthProvider();
  try {
    await signInWithPopup(auth, provider);
  } catch (e) {
    if (e.code === 'auth/popup-blocked' || e.code === 'auth/operation-not-supported-in-this-environment') {
      await signInWithRedirect(auth, provider);
    } else if (e.code !== 'auth/popup-closed-by-user') {
      $('loginErr').textContent = 'الدخول منجحش: ' + (e.code || e.message);
    }
  }
};
getRedirectResult(auth).catch(e => { $('loginErr').textContent = 'الدخول منجحش: ' + (e.code || e.message); });
$('btnLogout').onclick = () => signOut(auth);

onAuthStateChanged(auth, async user => {
  state.user = user;
  show($('login'), !user);
  show($('app'), !!user);
  if (!user) return;
  try {
    await loadSettings();
    await loadMemory();
    await loadModels();
    newChat();
    if (!state.settings.geminiKey && !state.settings.openrouterKey) openSettings('حط مفتاح Gemini عشان نبدأ.');
  } catch (e) {
    if (e.code === 'permission-denied') {
      $('loginErr').textContent = 'الحساب ده مش مسموح له يدخل IGOS.';
      await signOut(auth);
    } else {
      toast('حصلت مشكلة في التحميل: ' + (e.code || e.message), 5000);
    }
  }
});

// ---------- الإعدادات ----------
async function loadSettings() {
  const snap = await getDoc(userDoc('private', 'settings'));
  if (snap.exists()) Object.assign(state.settings, snap.data());
  $('btnSpeak').classList.toggle('on', !!state.settings.speak);
}
async function saveSettings() {
  await setDoc(userDoc('private', 'settings'), state.settings);
}
function openSettings(msg = '') {
  $('kGemini').value = state.settings.geminiKey || '';
  $('kOpenrouter').value = state.settings.openrouterKey || '';
  $('optAutoSend').checked = !!state.settings.autoSend;
  $('optSpeak').checked = !!state.settings.speak;
  $('setMsg').textContent = msg;
  fillCouncilSelects();
  renderMemList();
  $('dlgSettings').showModal();
}
$('btnSettings').onclick = () => openSettings();
$('btnSaveSettings').onclick = async () => {
  state.settings.geminiKey = $('kGemini').value.trim();
  state.settings.openrouterKey = $('kOpenrouter').value.trim();
  state.settings.autoSend = $('optAutoSend').checked;
  state.settings.speak = $('optSpeak').checked;
  state.settings.council = ['c1', 'c2', 'c3'].map(id => $(id).value).filter(Boolean);
  $('btnSpeak').classList.toggle('on', state.settings.speak);
  try {
    await saveSettings();
    await loadModels();
    fillCouncilSelects();
    $('setMsg').textContent = 'اتحفظ.';
  } catch (e) {
    $('setMsg').textContent = 'الحفظ منجحش: ' + (e.code || e.message);
  }
};
$('btnSpeak').onclick = async () => {
  state.settings.speak = !state.settings.speak;
  $('btnSpeak').classList.toggle('on', state.settings.speak);
  if (!state.settings.speak) speechSynthesis.cancel();
  toast(state.settings.speak ? 'الرد بالصوت شغّال' : 'الرد بالصوت مقفول');
  saveSettings().catch(() => {});
};

// ---------- الذاكرة ----------
async function loadMemory() {
  const snap = await getDocs(userCol('memory'));
  state.memory = snap.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => a.name.localeCompare(b.name));
}
async function putMemoryFile(name, content) {
  const id = memId(name);
  await setDoc(userDoc('memory', id), { name, content, updatedAt: Date.now() });
  const i = state.memory.findIndex(f => f.id === id);
  if (i >= 0) state.memory[i] = { id, name, content }; else state.memory.push({ id, name, content });
  state.memory.sort((a, b) => a.name.localeCompare(b.name));
}
async function learn(note) {
  const f = state.memory.find(x => x.name === LEARNED_FILE);
  const date = new Date().toLocaleDateString('en-CA');
  const head = '# حاجات IGOS اتعلمها من الكلام مع إسلام\n';
  await putMemoryFile(LEARNED_FILE, `${f ? f.content.trimEnd() : head}\n- (${date}) ${note}\n`);
}
function renderMemList() {
  const box = $('memList');
  box.innerHTML = '';
  if (!state.memory.length) { box.textContent = 'مفيش ملفات ذاكرة لسه.'; return; }
  for (const f of state.memory) {
    const row = document.createElement('div');
    row.className = 'mem-row';
    const name = document.createElement('span');
    name.textContent = `${isCore(f.name) ? '★ ' : ''}${f.name} (${Math.round(f.content.length / 1024 * 10) / 10}KB)`;
    const del = document.createElement('button');
    del.type = 'button'; del.className = 'ghost small'; del.textContent = 'مسح';
    del.onclick = async () => {
      if (del.dataset.sure !== '1') { del.dataset.sure = '1'; del.textContent = 'متأكد؟'; return; }
      await deleteDoc(userDoc('memory', f.id));
      state.memory = state.memory.filter(x => x.id !== f.id);
      renderMemList();
    };
    row.append(name, del);
    box.append(row);
  }
}
$('memFiles').onchange = async ev => {
  const files = [...ev.target.files];
  let n = 0;
  try {
    for (const file of files) {
      if (/\.zip$/i.test(file.name)) {
        const zip = await window.JSZip.loadAsync(file);
        for (const entry of Object.values(zip.files)) {
          if (entry.dir || !/\.(md|txt)$/i.test(entry.name)) continue;
          await putMemoryFile(entry.name.split('/').pop(), await entry.async('string'));
          n++;
        }
      } else {
        await putMemoryFile(file.name, await file.text());
        n++;
      }
    }
    $('setMsg').textContent = `اترفع ${n} ملف ذاكرة.`;
  } catch (e) {
    $('setMsg').textContent = 'الرفع وقف: ' + (e.code || e.message);
  }
  ev.target.value = '';
  renderMemList();
};

// ---------- الموديلات ----------
async function loadModels() {
  const models = [];
  const { geminiKey, openrouterKey } = state.settings;
  if (geminiKey) {
    try {
      const r = await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=200', {
        headers: { 'x-goog-api-key': geminiKey },
      });
      if (!r.ok) throw new Error('Gemini ' + r.status);
      const j = await r.json();
      const ids = (j.models || [])
        .filter(m => (m.supportedGenerationMethods || []).includes('generateContent'))
        .map(m => m.name.replace(/^models\//, ''));
      const def = defaultGeminiModel(ids);
      for (const id of ids.filter(i => /gemini/.test(i))) {
        models.push({ id: 'gemini:' + id, provider: 'gemini', preferred: id === def });
      }
    } catch (e) { toast('مقدرتش أجيب موديلات Gemini (' + e.message + ')', 4000); }
  }
  if (openrouterKey) {
    try {
      const r = await fetch('https://openrouter.ai/api/v1/models');
      if (!r.ok) throw new Error('OpenRouter ' + r.status);
      const j = await r.json();
      const list = (j.data || []).map(m => m.id).sort((a, b) => {
        const fa = a.endsWith(':free') ? 0 : 1, fbb = b.endsWith(':free') ? 0 : 1;
        return fa - fbb || a.localeCompare(b);
      });
      for (const id of list) {
        models.push({ id: 'or:' + id, provider: 'openrouter' });
      }
    } catch (e) { toast('مقدرتش أجيب موديلات OpenRouter (' + e.message + ')', 4000); }
  }
  state.models = models;
  const sel = $('modelSel');
  sel.innerHTML = '';
  if (!models.length) {
    sel.append(new Option('مفيش موديل، حط مفتاح من الإعدادات', ''));
    return;
  }
  if (models.length >= 2) sel.append(new Option('🏛 المجلس (كذا موديل يردوا وواحد يلخّص)', COUNCIL_ID));
  fillModelOptions(sel);
  const saved = state.settings.model === COUNCIL_ID && models.length >= 2
    ? { id: COUNCIL_ID } : models.find(m => m.id === state.settings.model);
  sel.value = (saved || models.find(m => m.preferred) || models[0]).id;
  state.settings.model = sel.value;
}
// بيملا قايمة بالموديلات مقسّمة مجموعات.
function fillModelOptions(sel) {
  for (const g of groupModels(state.models)) {
    const og = document.createElement('optgroup');
    og.label = `${g.label} (${g.items.length})`;
    for (const m of g.items) og.append(new Option(shortModel(m.id), m.id));
    sel.append(og);
  }
}
function fillCouncilSelects() {
  const members = councilMembers(state.settings.council, state.models);
  ['c1', 'c2', 'c3'].forEach((id, i) => {
    const sel = $(id);
    sel.innerHTML = '';
    sel.append(new Option('بدون', ''));
    fillModelOptions(sel);
    sel.value = members[i] || '';
  });
}
$('modelSel').onchange = () => {
  state.settings.model = $('modelSel').value;
  saveSettings().catch(() => {});
};

// ---------- المحادثات ----------
function newChat() {
  state.chatId = 'c' + Date.now();
  state.messages = [];
  renderMessages();
  $('usedMem').textContent = '';
}
async function saveChat() {
  const first = state.messages.find(m => m.role === 'user');
  await setDoc(userDoc('chats', state.chatId), {
    title: (first?.text || 'محادثة').slice(0, 60),
    updatedAt: Date.now(),
    messages: state.messages.slice(-MAX_SAVED_MESSAGES),
  });
}
async function openDrawer() {
  show($('drawer'), true); show($('scrim'), true);
  const box = $('chatList');
  box.textContent = 'بحمّل...';
  try {
    const snap = await getDocs(query(userCol('chats'), orderBy('updatedAt', 'desc'), limit(40)));
    box.innerHTML = '';
    if (snap.empty) box.textContent = 'مفيش محادثات لسه.';
    snap.forEach(d => {
      const b = document.createElement('button');
      b.className = 'chat-item';
      b.textContent = d.data().title || 'محادثة';
      b.onclick = () => {
        state.chatId = d.id;
        state.messages = d.data().messages || [];
        renderMessages();
        closeDrawer();
      };
      box.append(b);
    });
  } catch (e) { box.textContent = 'مقدرتش أحمّل المحادثات.'; }
}
function closeDrawer() { show($('drawer'), false); show($('scrim'), false); }
$('btnMenu').onclick = openDrawer;
$('scrim').onclick = closeDrawer;
$('btnNew').onclick = () => { newChat(); closeDrawer(); };

// ---------- عرض الرسائل ----------
function bubble(m) {
  const el = document.createElement('div');
  el.className = 'msg ' + m.role;
  const body = document.createElement('div');
  body.className = 'body';
  body.innerHTML = m.role === 'assistant' ? renderMarkdown(m.text) : '';
  if (m.role === 'user') body.textContent = m.text;
  el.append(body);
  if (m.role === 'assistant' && m.parts?.length) el.append(councilDetails(m.parts));
  if (m.role === 'assistant' && m.model) {
    const tag = document.createElement('div');
    tag.className = 'tag';
    tag.textContent = m.model === COUNCIL_ID ? 'المجلس' : shortModel(m.model);
    el.append(tag);
  }
  return el;
}
// ردود أعضاء المجلس، مقفولة تحت الرد النهائي وتتفتح بالضغط.
function councilDetails(parts) {
  const wrap = document.createElement('div');
  wrap.className = 'council';
  for (const p of parts) {
    const d = document.createElement('details');
    const s = document.createElement('summary');
    s.textContent = (p.error ? '✕ ' : '') + shortModel(p.model);
    const body = document.createElement('div');
    body.className = 'body';
    if (p.error) body.textContent = p.error; else body.innerHTML = renderMarkdown(p.text);
    d.append(s, body);
    wrap.append(d);
  }
  return wrap;
}
function renderMessages() {
  const box = $('msgs');
  box.innerHTML = '';
  if (!state.messages.length) {
    const hi = document.createElement('div');
    hi.className = 'empty';
    hi.innerHTML = '<img src="icon.svg" alt=""><p>أهلًا يا إسلام. قول أو اكتب اللي محتاجه.</p>';
    box.append(hi);
    return;
  }
  for (const m of state.messages) box.append(bubble(m));
  box.scrollTop = box.scrollHeight;
}
function noteChip(note) {
  const chip = document.createElement('div');
  chip.className = 'chip';
  const txt = document.createElement('span');
  txt.textContent = 'أحفظ دي في الذاكرة؟ ' + note;
  const yes = document.createElement('button');
  yes.textContent = 'احفظ';
  const no = document.createElement('button');
  no.textContent = 'لأ';
  yes.onclick = async () => {
    try { await learn(note); chip.textContent = 'اتحفظت: ' + note; }
    catch (e) { toast('الحفظ منجحش'); }
  };
  no.onclick = () => chip.remove();
  chip.append(txt, yes, no);
  return chip;
}

// ---------- الإرسال ----------
async function callModel(modelId, system, history, onText, signal) {
  const msgs = history.slice(-HISTORY_TO_SEND);
  if (modelId.startsWith('gemini:')) {
    const model = modelId.slice(7);
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`, {
      method: 'POST', signal,
      headers: { 'content-type': 'application/json', 'x-goog-api-key': state.settings.geminiKey },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: msgs.map(m => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.text }] })),
      }),
    });
    if (!r.ok) throw new Error(await errText(r));
    await readSSE(r, pickGemini, onText);
  } else {
    const model = modelId.slice(3);
    const r = await fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST', signal,
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer ' + state.settings.openrouterKey,
        'x-title': 'IGOS',
      },
      body: JSON.stringify({
        model, stream: true,
        messages: [{ role: 'system', content: system }, ...msgs.map(m => ({ role: m.role, content: m.text }))],
      }),
    });
    if (!r.ok) throw new Error(await errText(r));
    await readSSE(r, pickOpenRouter, onText);
  }
}
async function errText(r) {
  let detail = '';
  try { const j = await r.json(); detail = j.error?.message || ''; } catch { /* مفيش تفاصيل */ }
  if (r.status === 429) return 'وصلت للحد المسموح للموديل ده دلوقتي. جرّب موديل تاني أو استنى شوية.';
  if (r.status === 401 || r.status === 403) return 'المفتاح مرفوض. راجعه من الإعدادات.';
  return `الموديل رجّع خطأ ${r.status}. ${detail}`.trim();
}

// المجلس: الأعضاء يردوا مع بعض، وبعدين موديل واحد يطلّع الإجابة النهائية.
// بيرجّع ردود الأعضاء، و final لو الإجابة النهائية اتاخدت من عضو مباشرة.
async function runCouncil(system, question, statusEl, onChunk, stop) {
  const members = councilMembers(state.settings.council, state.models);
  if (members.length < 2) throw new Error('المجلس محتاج موديلين على الأقل. اختارهم من الإعدادات.');
  let done = 0;
  const status = () => { statusEl.textContent = `المجلس بيرد: ${done} من ${members.length}`; };
  status();
  const parts = await Promise.all(members.map(async model => {
    let text = '';
    const g = guard(COUNCIL_MEMBER_TIMEOUT_MS, stop);   // من غير touch: ده حد أقصى للعضو كله
    try {
      await callModel(model, system, state.messages, c => { text += c; }, g.signal);
      text = splitMemoryNotes(text).clean;
      return text ? { model, text } : { model, error: 'مرجّعش رد' };
    } catch (e) {
      // العضو البطيء مايعطّلش المجلس: لو كتب حاجة قبل ما الوقت يخلص بناخدها، وإلا بنعدّيه.
      if (g.signal.aborted) {
        text = splitMemoryNotes(text).clean;
        return text ? { model, text } : { model, error: 'اتأخر في الرد فاتعدّى' };
      }
      return { model, error: e.message || 'حصلت مشكلة' };
    } finally { g.done(); done++; status(); }
  }));
  const ok = parts.filter(p => !p.error);
  if (stop.aborted) throw new DOMException('stopped', 'AbortError');
  if (!ok.length) throw new Error('ولا عضو في المجلس رد. ' + parts[0].error);
  const longest = ok.reduce((x, y) => (y.text.length > x.text.length ? y : x));
  if (ok.length === 1) return { parts, final: longest.text };
  statusEl.textContent = 'بلخّص ردود المجلس…';
  const judge = (state.models.find(m => m.preferred && ok.some(p => p.model === m.id)) || {}).id || ok[0].model;
  const history = [...state.messages.slice(0, -1), { role: 'user', text: buildJudgePrompt(question, ok) }];
  const g = guard(JUDGE_IDLE_TIMEOUT_MS, stop);
  try {
    await callModel(judge, system, history, c => { g.touch(); onChunk(c); }, g.signal);
    return { parts };
  } catch (e) {
    if (stop.aborted) throw e;
    // لو التلخيص وقع أو اتأخر، نعرض أكمل رد من الأعضاء بدل ما نضيّع الشغل.
    return { parts, final: longest.text, note: 'التلخيص اتأخر، فده أكمل رد من الأعضاء.' };
  } finally { g.done(); }
}

async function send() {
  const text = $('inp').value.trim();
  if (!text || state.busy) return;
  const modelId = state.settings.model;
  if (!modelId) { openSettings('حط مفتاح الأول.'); return; }
  state.busy = true;
  state.stop = new AbortController();
  setSendButton(true);
  $('inp').value = ''; autoGrow();
  speechSynthesis.cancel();

  if (!state.messages.length) $('msgs').innerHTML = '';
  state.messages.push({ role: 'user', text });
  $('msgs').append(bubble({ role: 'user', text }));

  const recent = state.messages.filter(m => m.role === 'user').slice(-2).map(m => m.text).join(' ');
  const picked = pickMemory(state.memory, recent);
  $('usedMem').textContent = picked.extra.length ? 'فتحت من الذاكرة: ' + picked.extra.map(f => f.name).join('، ') : '';
  const system = buildSystemPrompt(picked);

  const reply = { role: 'assistant', text: '', model: modelId };
  const el = bubble(reply);
  el.classList.add('typing');
  $('msgs').append(el);
  const body = el.querySelector('.body');
  const box = $('msgs');
  box.scrollTop = box.scrollHeight;

  const finish = () => {
    const { clean, notes } = splitMemoryNotes(reply.text);
    reply.text = clean || '(الموديل مرجّعش رد)';
    body.innerHTML = renderMarkdown(reply.text);
    state.messages.push(reply);
    for (const n of notes) box.append(noteChip(n));
    box.scrollTop = box.scrollHeight;
    saveChat().catch(() => toast('المحادثة متحفظتش'));
  };
  const g = guard(IDLE_TIMEOUT_MS, state.stop.signal);
  try {
    const onChunk = chunk => {
      g.touch();
      reply.text += chunk;
      body.innerHTML = renderMarkdown(splitMemoryNotes(reply.text).clean);
      box.scrollTop = box.scrollHeight;
    };
    if (modelId === COUNCIL_ID) {
      g.done();   // المجلس له حدود وقت خاصة بكل مرحلة
      const res = await runCouncil(system, text, body, onChunk, state.stop.signal);
      reply.parts = res.parts;
      if (res.final) reply.text = res.final;
      if (res.note) toast(res.note, 4000);
      el.insertBefore(councilDetails(reply.parts), el.querySelector('.tag'));
    } else {
      await callModel(modelId, system, state.messages, onChunk, g.signal);
    }
    finish();
    if (state.settings.speak) speak(reply.text);
  } catch (e) {
    const stopped = state.stop.signal.aborted;
    if ((stopped || g.timedOut) && splitMemoryNotes(reply.text).clean) {
      // فيه جزء من الرد وصل: نحتفظ بيه بدل ما نرميه.
      finish();
      toast(stopped ? 'وقّفت الرد.' : 'الموديل وقف في النص، ده اللي وصل.', 4000);
    } else {
      el.classList.add('error');
      body.textContent = stopped ? 'وقّفت الرد.'
        : g.timedOut ? 'الموديل اتأخر قوي ومردّش. جرّب تاني أو اختار موديل تاني.'
        : (e.message || 'حصلت مشكلة في الاتصال.');
      state.messages.pop();           // نشيل سؤال المستخدم عشان يعيد المحاولة
      $('inp').value = text; autoGrow();
    }
  } finally {
    g.done();
    el.classList.remove('typing');
    state.busy = false;
    setSendButton(false);
  }
}
// زرار الإرسال بيتحول لزرار إيقاف طول ما الموديل بيرد.
function setSendButton(busy) {
  const b = $('btnSend');
  b.classList.toggle('stop', busy);
  b.textContent = busy ? '■' : '➤';
  b.title = busy ? 'إيقاف' : 'إرسال';
  b.setAttribute('aria-label', b.title);
}
$('btnSend').onclick = () => { if (state.busy) state.stop?.abort(); else send(); };

$('inp').addEventListener('keydown', e => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); }
});
function autoGrow() {
  const t = $('inp');
  t.style.height = 'auto';
  t.style.height = Math.min(t.scrollHeight, 160) + 'px';
}
$('inp').addEventListener('input', autoGrow);

// ---------- الصوت ----------
function speak(text) {
  if (!('speechSynthesis' in window)) return;
  const u = new SpeechSynthesisUtterance(speakable(text).slice(0, 1500));
  const voices = speechSynthesis.getVoices();
  u.voice = voices.find(v => v.lang === 'ar-EG') || voices.find(v => v.lang.startsWith('ar')) || null;
  u.lang = u.voice?.lang || 'ar-EG';
  speechSynthesis.speak(u);
}
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
let rec = null, listening = false, baseText = '';
$('btnMic').onclick = () => {
  if (!SR) { toast('المتصفح ده مش بيدعم الكلام. جرّب كروم.', 4000); return; }
  if (listening) { rec.stop(); return; }
  speechSynthesis.cancel();
  rec = new SR();
  rec.lang = 'ar-EG';
  rec.interimResults = true;
  rec.continuous = false;
  baseText = $('inp').value ? $('inp').value + ' ' : '';
  rec.onresult = e => {
    let t = '';
    for (const r of e.results) t += r[0].transcript;
    $('inp').value = baseText + t; autoGrow();
  };
  rec.onerror = e => { if (e.error !== 'no-speech' && e.error !== 'aborted') toast('المايك: ' + e.error); };
  rec.onend = () => {
    listening = false;
    $('btnMic').classList.remove('on');
    if (state.settings.autoSend && $('inp').value.trim() && $('inp').value !== baseText) send();
  };
  listening = true;
  $('btnMic').classList.add('on');
  rec.start();
};

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
