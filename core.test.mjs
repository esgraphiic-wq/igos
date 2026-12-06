import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  pickMemory, buildSystemPrompt, splitMemoryNotes, renderMarkdown, speakable,
  readSSE, pickGemini, pickOpenRouter, defaultGeminiModel, isCore,
} from './core.js';

const files = [
  { name: '00-igos-core.md', content: 'إسلام صابر من المنصورة' },
  { name: '04-ajdad-orders.md', content: 'قواعد إصدار البوليصات. طلبات لوجستي تتحول لسحاب. التحويل البنكي مايتصدرش.' },
  { name: '09-islam-graphic-shop.md', content: 'تسعير الطباعة. كرتونة الفور 550 جنيه. المذكرات.' },
  { name: '99-learned.md', content: '- معلومة' },
];

test('core files are always included', () => {
  const p = pickMemory(files, 'صباح الخير');
  assert.deepEqual(p.core.map(f => f.name), ['00-igos-core.md', '99-learned.md']);
  assert.equal(p.extra.length, 0);
});

test('picks the file that matches the topic', () => {
  const p = pickMemory(files, 'إيه قواعد إصدار البوليصات للتحويل البنكي؟');
  assert.equal(p.extra[0].name, '04-ajdad-orders.md');
  const q = pickMemory(files, 'سعر كرتونة الفور كام');
  assert.equal(q.extra[0].name, '09-islam-graphic-shop.md');
});

test('arabic letter variants still match', () => {
  const p = pickMemory(files, 'المذكرة والطباعه');
  assert.equal(p.extra[0]?.name, '09-islam-graphic-shop.md');
});

test('isCore', () => {
  assert.ok(isCore('00-x.md')); assert.ok(isCore('99-learned.md')); assert.ok(!isCore('04-a.md'));
});

test('system prompt contains picked files only', () => {
  const s = buildSystemPrompt(pickMemory(files, 'البوليصات'), new Date('2026-12-06T12:00:00Z'));
  assert.match(s, /ملف: 00-igos-core\.md/);
  assert.match(s, /ملف: 04-ajdad-orders\.md/);
  assert.doesNotMatch(s, /ملف: 09-islam-graphic-shop\.md/);
});

test('memory notes are split out of the reply', () => {
  const r = splitMemoryNotes('تمام يا إسلام.\n[[حفظ: فرع الكنافة الجديد في بريدة]]');
  assert.equal(r.clean, 'تمام يا إسلام.');
  assert.deepEqual(r.notes, ['فرع الكنافة الجديد في بريدة']);
  assert.deepEqual(splitMemoryNotes('رد عادي').notes, []);
  assert.deepEqual(splitMemoryNotes('أ [[حفظ: واحد]] ب [[ حفظ : اتنين ]]').notes, ['واحد', 'اتنين']);
});

test('markdown is escaped and formatted', () => {
  const h = renderMarkdown('<script>alert(1)</script>\n**مهم**\n- أ\n- ب\n1. واحد\n`x<y`');
  assert.doesNotMatch(h, /<script>/);
  assert.match(h, /&lt;script&gt;/);
  assert.match(h, /<strong>مهم<\/strong>/);
  assert.match(h, /<ul><li>أ<\/li><li>ب<\/li><\/ul>/);
  assert.match(h, /<ol><li>واحد<\/li><\/ol>/);
  assert.match(h, /<code>x&lt;y<\/code>/);
});

test('markdown links only allow http(s)', () => {
  assert.match(renderMarkdown('[جوجل](https://google.com)'), /<a href="https:\/\/google\.com"/);
  assert.doesNotMatch(renderMarkdown('[x](javascript:alert(1))'), /<a /);
});

test('code blocks keep their content', () => {
  const h = renderMarkdown('```js\nconst a = 1 < 2;\n```');
  assert.match(h, /<pre><code>const a = 1 &lt; 2;\n<\/code><\/pre>/);
});

test('speakable strips markup', () => {
  assert.equal(speakable('**أهلًا** `كود` [لينك](https://a.b)'), 'أهلًا كود لينك');
});

function sseResponse(chunks) {
  const enc = new TextEncoder();
  return { body: new ReadableStream({ start(c) { for (const x of chunks) c.enqueue(enc.encode(x)); c.close(); } }) };
}

test('reads a Gemini SSE stream split across chunks', async () => {
  const a = JSON.stringify({ candidates: [{ content: { parts: [{ text: 'أهلًا ' }] } }] });
  const b = JSON.stringify({ candidates: [{ content: { parts: [{ text: 'يا إسلام' }] } }] });
  const raw = `data: ${a}\r\n\r\ndata: ${b}\r\n\r\n`;
  let out = '';
  await readSSE(sseResponse([raw.slice(0, 25), raw.slice(25)]), pickGemini, t => { out += t; });
  assert.equal(out, 'أهلًا يا إسلام');
});

test('reads an OpenRouter SSE stream with comments and DONE', async () => {
  const raw = ': OPENROUTER PROCESSING\n\ndata: {"choices":[{"delta":{"content":"تم"}}]}\n\ndata: {"choices":[{"delta":{}}]}\n\ndata: [DONE]\n\n';
  let out = '';
  await readSSE(sseResponse([raw]), pickOpenRouter, t => { out += t; });
  assert.equal(out, 'تم');
});

test('default Gemini model prefers the fast lite alias, then flash', () => {
  assert.equal(defaultGeminiModel(['gemini-pro-latest', 'gemini-flash-latest', 'gemini-flash-lite-latest']), 'gemini-flash-lite-latest');
  assert.equal(defaultGeminiModel(['gemini-flash-latest', 'gemini-3-flash']), 'gemini-flash-latest');
  assert.equal(defaultGeminiModel(['gemini-3-pro', 'gemini-3-flash-image', 'gemini-omni-flash-preview', 'gemini-3-flash']), 'gemini-3-flash');
  assert.equal(defaultGeminiModel(['gemini-3-flash-preview']), 'gemini-3-flash-preview');
  assert.equal(defaultGeminiModel([]), '');
});

import { groupModels, defaultCouncil, councilMembers, buildJudgePrompt, shortModel, COUNCIL_SIZE, modelSize } from './core.js';

const catalog = [
  { id: 'gemini:gemini-flash-latest', provider: 'gemini', preferred: true },
  { id: 'gemini:gemini-pro-latest', provider: 'gemini' },
  { id: 'or:google/gemma-x:free', provider: 'openrouter' },
  { id: 'or:meta-llama/llama-x:free', provider: 'openrouter' },
  { id: 'or:meta-llama/llama-y:free', provider: 'openrouter' },
  { id: 'or:deepseek/deepseek-x:free', provider: 'openrouter' },
  { id: 'or:anthropic/claude-x', provider: 'openrouter' },
];

test('models are grouped and empty groups dropped', () => {
  const g = groupModels(catalog);
  assert.deepEqual(g.map(x => [x.label, x.items.length]), [['Gemini', 2], ['OpenRouter · مجاني', 4], ['OpenRouter · مدفوع', 1]]);
  assert.equal(groupModels(catalog.slice(0, 2)).length, 1);
});

test('default council takes the largest free model per vendor', () => {
  const live = ['~recursive/flint-latest', 'baidu/ernie-5.5-flash-preview', 'google/gemma-4-26b-a4b-it', 'google/gemma-4-31b-it',
    'liquid/lfm-3-1.7b', 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning', 'nvidia/nemotron-3-ultra-550b-a55b', 'scaledown/toolcall']
    .map(id => ({ id: `or:${id}:free`, provider: 'openrouter' }));
  const all = [{ id: 'gemini:gemini-flash-latest', provider: 'gemini', preferred: true }, ...live];
  assert.deepEqual(defaultCouncil(all), ['gemini:gemini-flash-latest', 'or:nvidia/nemotron-3-ultra-550b-a55b:free', 'or:google/gemma-4-31b-it:free']);
  assert.deepEqual(defaultCouncil(catalog.slice(0, 2)), ['gemini:gemini-flash-latest']);
  assert.equal(defaultCouncil(catalog).length, 3);
});

test('modelSize reads the parameter count from the id', () => {
  assert.equal(modelSize('or:nvidia/nemotron-3-ultra-550b-a55b:free'), 550);
  assert.equal(modelSize('or:liquid/lfm-3-1.7b:free'), 1.7);
  assert.equal(modelSize('or:baidu/ernie-5.5-flash-preview:free'), 0);
});

test('saved council is used only while its models still exist', () => {
  const saved = ['or:anthropic/claude-x', 'gemini:gemini-pro-latest'];
  assert.deepEqual(councilMembers(saved, catalog), saved);
  assert.deepEqual(councilMembers(['or:gone/model', 'or:anthropic/claude-x'], catalog), defaultCouncil(catalog));
  assert.deepEqual(councilMembers(undefined, catalog), defaultCouncil(catalog));
  assert.ok(councilMembers([...saved, ...saved, 'gemini:gemini-flash-latest', 'or:deepseek/deepseek-x:free'], catalog).length <= COUNCIL_SIZE);
});

test('judge prompt carries the question and every answer', () => {
  const p = buildJudgePrompt('أسعّر إزاي؟', [{ model: 'gemini:a', text: 'رد أ' }, { model: 'or:x/b:free', text: 'رد ب' }]);
  assert.match(p, /أسعّر إزاي؟/);
  assert.match(p, /العضو 1 \(a\)[\s\S]*رد أ/);
  assert.match(p, /العضو 2 \(x\/b\)[\s\S]*رد ب/);
  assert.equal(shortModel('or:x/b:free'), 'x/b');
});

import { guard } from './core.js';
const sleep = ms => new Promise(r => setTimeout(r, ms));

test('guard aborts after silence and marks it as a timeout', async () => {
  const g = guard(30);
  await sleep(60);
  assert.ok(g.signal.aborted); assert.ok(g.timedOut);
});

test('guard stays alive while chunks keep arriving', async () => {
  const g = guard(40);
  for (let i = 0; i < 4; i++) { await sleep(20); g.touch(); }
  assert.ok(!g.signal.aborted);
  g.done(); await sleep(60);
  assert.ok(!g.signal.aborted);
});

test('guard follows the stop signal without calling it a timeout', async () => {
  const stop = new AbortController();
  const g = guard(1000, stop.signal);
  stop.abort();
  assert.ok(g.signal.aborted); assert.ok(!g.timedOut);
  g.done();
  const already = guard(1000, stop.signal);
  assert.ok(already.signal.aborted);
  already.done();
});
