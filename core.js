// منطق IGOS اللي مالوش علاقة بالمتصفح ولا Firebase: اختيار الذاكرة، بناء التعليمات، وتنسيق النص.
// مفصول في ملف لوحده عشان يتجرّب لوحده.

export const CORE_PREFIXES = ['00', '99'];
export const LEARNED_FILE = '99-learned.md';
export const MAX_EXTRA_FILES = 2;
export const MEMORY_TAG = /\[\[\s*حفظ\s*:\s*([\s\S]*?)\]\]/g;

export function isCore(name) {
  return CORE_PREFIXES.some(p => name.startsWith(p));
}

const STOP = new Set(('في من على عن الى إلى اللي ده دي دا هو هي انا أنا انت إنت مع بس كده ايه إيه ازاي إزاي ' +
  'عايز عاوز ممكن لو ان إن او أو يا ما مش هل كان كل اي أي و مين كام فين امتي ' +
  'صباح مساء الخير النور اهلا ازيك شكرا تمام اسلام the a an of to in is for and or').split(' ').map(w => w
  .replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه')));

export function normalize(s) {
  return (s || '').toLowerCase()
    .replace(/[ً-ْـ]/g, '')   // التشكيل والتطويل
    .replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ');
}

// تجذير خفيف: بيشيل السوابق (و، ال، بال، لل) واللواحق الشائعة عشان "والطباعه" تطابق "الطباعة" و"المذكره" تطابق "المذكرات".
export function stem(w) {
  let s = w;
  if (s.length > 4 && /^[وفبلك]ال/.test(s)) s = s.slice(3);
  else if (s.length > 4 && s.startsWith('لل')) s = s.slice(2);
  else if (s.length > 3 && s.startsWith('ال')) s = s.slice(2);
  else if (s.length > 4 && s.startsWith('و')) s = s.slice(1);
  for (const suf of ['ات', 'ين', 'ون', 'ها', 'ه', 'ي']) {
    if (s.endsWith(suf) && s.length - suf.length >= 3) { s = s.slice(0, -suf.length); break; }
  }
  return s;
}

export function tokens(s) {
  return normalize(s).split(/\s+/).filter(w => w.length > 2 && !STOP.has(w)).map(stem).filter(w => w.length > 2);
}

// بيرجّع ملفات الذاكرة اللي تتبعت مع السؤال: الأساسية دايمًا + أقرب ملفين للموضوع.
export function pickMemory(files, query) {
  const core = files.filter(f => isCore(f.name));
  const rest = files.filter(f => !isCore(f.name));
  const q = [...new Set(tokens(query))];
  if (!q.length) return { core, extra: [] };
  const bodies = rest.map(f => normalize(f.name + ' ' + f.content));
  const counts = bodies.map(body => q.map(w => body.split(w).length - 1));
  // الكلمة اللي موجودة في ملفات كتير وزنها أقل (idf)، والملف القصير اللي الكلمة متكررة فيه وزنه أعلى.
  const idf = q.map((_, i) => {
    const df = counts.filter(c => c[i] > 0).length;
    return df ? Math.log(1 + rest.length / df) : 0;
  });
  const scored = rest.map((f, k) => {
    const norm = Math.sqrt(Math.max(bodies[k].length, 500) / 1000);
    let score = 0;
    q.forEach((_, i) => { if (counts[k][i]) score += idf[i] * (1 + Math.min(counts[k][i], 8) / norm * 0.3); });
    return { f, score };
  }).filter(x => x.score > 0).sort((a, b) => b.score - a.score);
  if (!scored.length) return { core, extra: [] };
  const top = scored[0].score;
  // الملف التاني يتفتح بس لو قريب من الأول في الأهمية.
  return { core, extra: scored.slice(0, MAX_EXTRA_FILES).filter(x => x.score >= top * 0.6).map(x => x.f) };
}

export function buildSystemPrompt(picked, now = new Date()) {
  const parts = [
    'إنت IGOS، الإيجنت الشخصي لإسلام. رد بالمصري، باختصار ووضوح، وابدأ بالمهم.',
    'الملفات اللي تحت هي ذاكرتك عن إسلام وشغله. استخدمها كسياق مرجعي، ومتجيبش سيرة تفصيلة منها غير لما تفيد الرد.',
    'لو معلومة مش موجودة في الذاكرة قول إنك مش متأكد واسأل، ومتخترعش ملفات أو روابط أو أرقام.',
    'لو إسلام قال معلومة جديدة ثابتة عنه أو عن شغله، أو صحّح معلومة، اكتب في آخر ردّك سطر بالشكل ده بالظبط: [[حفظ: المعلومة في جملة واحدة]]. متكتبش السطر ده لأي حاجة مؤقتة أو لمعلومة موجودة أصلًا.',
    `التاريخ والوقت دلوقتي: ${now.toLocaleString('ar-EG', { dateStyle: 'full', timeStyle: 'short' })}.`,
  ];
  for (const f of [...picked.core, ...picked.extra]) {
    parts.push(`\n===== ملف: ${f.name} =====\n${f.content}`);
  }
  return parts.join('\n');
}

// بيفصل سطور [[حفظ: ...]] عن نص الرد.
export function splitMemoryNotes(text) {
  const notes = [];
  const clean = (text || '').replace(MEMORY_TAG, (_, n) => {
    const t = n.trim();
    if (t) notes.push(t);
    return '';
  }).trim();
  return { clean, notes };
}

export function escapeHtml(s) {
  return s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// ماركداون بسيط وآمن: كل النص بيتعمله escape الأول.
export function renderMarkdown(src) {
  const blocks = [];
  let s = escapeHtml(src || '').replace(/```([\s\S]*?)```/g, (_, code) => {
    blocks.push(`<pre><code>${code.replace(/^\w*\n/, '')}</code></pre>`);
    return `\u0000${blocks.length - 1}\u0000`;
  });
  const lines = s.split('\n');
  const out = [];
  let list = null;
  const closeList = () => { if (list) { out.push(`</${list}>`); list = null; } };
  const inline = t => t
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
  for (const raw of lines) {
    const line = raw.trimEnd();
    let m;
    if ((m = line.match(/^\s*[-*•]\s+(.*)/))) {
      if (list !== 'ul') { closeList(); out.push('<ul>'); list = 'ul'; }
      out.push(`<li>${inline(m[1])}</li>`);
    } else if ((m = line.match(/^\s*\d+[.)]\s+(.*)/))) {
      if (list !== 'ol') { closeList(); out.push('<ol>'); list = 'ol'; }
      out.push(`<li>${inline(m[1])}</li>`);
    } else if ((m = line.match(/^#{1,4}\s+(.*)/))) {
      closeList(); out.push(`<h4>${inline(m[1])}</h4>`);
    } else if (!line.trim()) {
      closeList();
    } else {
      closeList(); out.push(`<p>${inline(line)}</p>`);
    }
  }
  closeList();
  return out.join('').replace(/\u0000(\d+)\u0000/g, (_, i) => blocks[+i]);
}

// نص نضيف للقراءة بالصوت.
export function speakable(text) {
  return (text || '').replace(/```[\s\S]*?```/g, ' ').replace(/[*_`#>|]/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/\s+/g, ' ').trim();
}

// بيقرا ستريم SSE ويطلّع كل حتة نص. pick بتاخد الـ JSON وترجّع النص.
export async function readSSE(response, pick, onText) {
  const reader = response.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (!data || data === '[DONE]') continue;
      try {
        const t = pick(JSON.parse(data));
        if (t) onText(t);
      } catch { /* سطر ناقص، بنكمّل */ }
    }
  }
}

export const pickGemini = j => (j.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('');
export const pickOpenRouter = j => j.choices?.[0]?.delta?.content || '';

// ---------- المجلس ----------
export const COUNCIL_ID = 'council';
export const COUNCIL_SIZE = 3;

// بيقسّم الموديلات لمجموعات للقايمة: Gemini، OpenRouter المجاني، OpenRouter المدفوع.
export function groupModels(models) {
  return [
    { label: 'Gemini', items: models.filter(m => m.provider === 'gemini') },
    { label: 'OpenRouter · مجاني', items: models.filter(m => m.provider === 'openrouter' && m.id.endsWith(':free')) },
    { label: 'OpenRouter · مدفوع', items: models.filter(m => m.provider === 'openrouter' && !m.id.endsWith(':free')) },
  ].filter(g => g.items.length);
}

// حجم الموديل بالمليار باراميتر من اسمه (مثلًا "31b" = 31). لو مش مكتوب بيرجّع 0.
export function modelSize(id) {
  const sizes = [...id.matchAll(/(?:^|[-_/])(\d+(?:\.\d+)?)b(?=[-_:]|$)/g)].map(m => +m[1]);
  return sizes.length ? Math.max(...sizes) : 0;
}

// أعضاء المجلس الافتراضيين: Gemini المفضّل + أكبر موديلين مجانيين، كل واحد من شركة مختلفة.
export function defaultCouncil(models) {
  const picks = [];
  const gem = models.find(m => m.preferred) || models.find(m => m.provider === 'gemini');
  if (gem) picks.push(gem.id);
  const free = models
    .filter(m => m.provider === 'openrouter' && m.id.endsWith(':free'))
    .map(m => ({ id: m.id, vendor: m.id.slice(3).split('/')[0].replace(/^~/, ''), size: modelSize(m.id) }))
    .sort((a, b) => b.size - a.size);
  const vendors = new Set();
  for (const m of free) {
    if (picks.length >= COUNCIL_SIZE) break;
    if (m.vendor === 'openrouter' || vendors.has(m.vendor)) continue;
    vendors.add(m.vendor);
    picks.push(m.id);
  }
  return picks;
}

// الأعضاء الفعليين: المحفوظين لو لسه موجودين في القايمة، وإلا الافتراضيين.
export function councilMembers(saved, models) {
  const ids = new Set(models.map(m => m.id));
  const valid = [...new Set((saved || []).filter(id => ids.has(id)))];
  return valid.length >= 2 ? valid.slice(0, COUNCIL_SIZE) : defaultCouncil(models);
}

export function buildJudgePrompt(question, answers) {
  const parts = [
    'سؤال إسلام:', question, '',
    'دي ردود أعضاء المجلس على السؤال. كل عضو رد لوحده ومشافش رد التاني:',
  ];
  answers.forEach((a, i) => parts.push(`\n--- العضو ${i + 1} (${shortModel(a.model)}) ---\n${a.text}`));
  parts.push(
    '\nالمطلوب: اكتب لإسلام إجابة واحدة نهائية بالمصري، تاخد أحسن ما في الردود وتصحّح أي غلط.',
    'لو الأعضاء اختلفوا في نقطة مهمة، قول الاختلاف في سطر واحد وقول إنت مع مين وليه.',
    'متقولش "العضو الأول قال" في كل جملة، ومتكررش الردود. ابدأ بالإجابة على طول.',
  );
  return parts.join('\n');
}

export const shortModel = id => (id || '').replace(/^(gemini|or):/, '').replace(/:free$/, '');

// بيختار موديل Gemini افتراضي من القائمة اللي راجعة من جوجل.
// الأولوية للموديل الخفيف (lite) لأنه بيرد في ثواني على الباقة المجانية، والأتقل ساعات بيتأخر دقيقة.
export function defaultGeminiModel(ids) {
  const usable = ids.filter(id => /gemini/.test(id) && !/(image|tts|live|embedding|audio|vision|robotics|computer|omni)/.test(id));
  return usable.find(id => /flash-lite-latest$/.test(id))
    || usable.find(id => /flash-latest$/.test(id))
    || usable.find(id => /flash/.test(id) && !/preview|exp/.test(id))
    || usable.find(id => /flash/.test(id))
    || usable[0] || '';
}

// حارس وقت: بيلغي الطلب لو الموديل سكت أكتر من ms، أو لو المستخدم داس إيقاف.
// touch() بتصفّر العدّاد مع كل حتة نص توصل.
export function guard(ms, outer) {
  const ctl = new AbortController();
  const g = { signal: ctl.signal, timedOut: false, touch() {}, done() {} };
  let t;
  const arm = () => { clearTimeout(t); t = setTimeout(() => { g.timedOut = true; ctl.abort(); }, ms); };
  const onOuter = () => ctl.abort();
  if (outer) { if (outer.aborted) ctl.abort(); else outer.addEventListener('abort', onOuter, { once: true }); }
  g.touch = arm;
  g.done = () => { clearTimeout(t); outer?.removeEventListener('abort', onOuter); };
  arm();
  return g;
}

