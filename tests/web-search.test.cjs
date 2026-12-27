/* Regression coverage for persistent search modes, provider request/response formats and attachments. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require(require.resolve('jsdom', {
  paths: [process.cwd(), path.join(process.env.USERPROFILE || process.env.HOME || '', '.workbuddy/binaries/node/workspace')]
}));

const ASSETS = path.join(__dirname, '..', 'app', 'src', 'main', 'assets');
const htmlSource = fs.readFileSync(path.join(ASSETS, 'index.html'), 'utf8');
const cssSource = fs.readFileSync(path.join(ASSETS, 'style.css'), 'utf8');
const vendor = ['marked.min.js', 'purify.min.js', 'lucide.min.js', 'katex.min.js']
  .map(f => fs.readFileSync(path.join(ASSETS, 'vendor', f), 'utf8'));
const coreSource = fs.readFileSync(path.join(ASSETS, 'core.js'), 'utf8');
const appSource = fs.readFileSync(path.join(ASSETS, 'app.js'), 'utf8');
const mockBridge = fs.readFileSync(path.join(__dirname, 'mock-native.js'), 'utf8');
const C = require(path.join(ASSETS, 'core.js'));

const VERIFIED_BASE = 'https://ws_test123.cn-beijing.maas.aliyuncs.com/compatible-mode/v1';
const VERIFIED_MODEL = 'qwen3.8-max';
const ORDINARY_BASE = 'https://api.totokens.ai/v1';
const ORDINARY_MODEL = 'to-token-model';
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function waitFor(predicate, timeout = 2800, interval = 20) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await delay(interval);
  }
  return predicate();
}
const waitForFinal = app => waitFor(() => app.$('statusBar').textContent === '' && !app.$('sendButton').classList.contains('stop'));
const frame = obj => 'data: ' + JSON.stringify(obj) + '\n\n';
const saved = app => { app.window.onNativePersist(); return JSON.parse(app.mock.getState()); };
const completions = app => app.mock.requests.filter(r => r.url.endsWith('/chat/completions'));

function createApp(options = {}) {
  const dom = new JSDOM(htmlSource, {
    runScripts: 'outside-only', pretendToBeVisual: true, url: 'https://app.local/index.html'
  });
  const { window } = dom;
  window.matchMedia = query => ({
    media: query, matches: false,
    addEventListener() {}, addListener() {}, removeEventListener() {}, removeListener() {}
  });
  window.confirm = () => true;
  window.alert = () => {};
  window.open = () => {};
  Object.defineProperty(window.navigator, 'clipboard', { value: { writeText: async () => {} }, configurable: true });
  window.eval(mockBridge);
  const mock = window.__mock;
  if (options.nativeState) mock.setState(JSON.stringify(options.nativeState));
  if (options.onRequest) mock.onRequest = options.onRequest;
  vendor.forEach(code => window.eval(code));
  window.eval(coreSource);
  window.eval(appSource);
  const $ = id => window.document.getElementById(id);
  const set = (id, value) => {
    const el = $(id);
    el.value = value;
    el.dispatchEvent(new window.Event('input', { bubbles: true }));
  };
  const click = id => $(id).click();
  return { dom, window, document: window.document, $, set, click, mock };
}
const provider = (id, name, baseUrl, apiKey, model, extras = {}) => ({
  id, name, baseUrl, apiKey, model, models: [], modelsBase: baseUrl, ...extras
});
const state2 = (providers, selectedId = providers[0].id, chats = []) => ({
  version: 2,
  settings: { systemPrompt: '', stream: true, customParams: false, temperature: '0.7', maxTokens: '', theme: 'system', selectedProviderId: selectedId },
  providers, chats, activeId: chats[0]?.id || null
});
async function configure(app, overrides = {}) {
  app.click('openSidebar');
  app.click('sidebarSettings');
  if (overrides.usageEnabled === false) app.$('usageToggle').checked = false;
  app.set('apiBase', overrides.baseUrl ?? VERIFIED_BASE);
  app.set('apiKey', overrides.apiKey ?? 'sk-verified');
  app.set('modelInput', overrides.model ?? VERIFIED_MODEL);
  app.click('saveSettings');
  await delay(20);
}
const pill = app => app.$('webSearchPill');
const armed = app => pill(app).getAttribute('aria-pressed') === 'true';
const sendTurn = async (app, text) => {
  app.set('messageInput', text);
  app.click('sendButton');
  await waitForFinal(app);
};

test('supportsWebSearch allows any configured Chat Completions source/model; unconfigured rejected', () => {
  const cfg = (base, model) => ({ baseUrl: base, model, stream: true });
  for (const [base, model] of [
    [VERIFIED_BASE, VERIFIED_MODEL],
    [VERIFIED_BASE + '/', VERIFIED_MODEL],
    [VERIFIED_BASE + '/chat/completions', VERIFIED_MODEL],
    [ORDINARY_BASE, ORDINARY_MODEL],
    ['https://api.openai.com/v1', 'gpt-4o-mini'],
    ['https://dashscope.aliyuncs.com/compatible-mode/v1', 'qwen-plus'],
    ['http://127.0.0.1:11434/v1', 'llama3']
  ]) assert.equal(C.supportsWebSearch(cfg(base, model)), true, 'must allow ' + base + '/' + model);
  for (const bad of [
    { baseUrl: '', model: VERIFIED_MODEL },
    { baseUrl: 'not-a-url', model: VERIFIED_MODEL },
    { baseUrl: VERIFIED_BASE, model: '' },
    { baseUrl: VERIFIED_BASE, model: '   ' },
    { baseUrl: VERIFIED_BASE },
    null
  ]) assert.equal(C.supportsWebSearch(bad), false);
  assert.ok(C.SEARCH_READ_TIMEOUT_MS > 117900 && C.SEARCH_READ_TIMEOUT_MS <= 300000);
  assert.ok(C.SEARCH_STALL_THRESHOLD_MS >= C.SEARCH_READ_TIMEOUT_MS);
});

test('buildPayload adds verified search fields only when explicitly enabled and gated', () => {
  const cfg = { baseUrl: VERIFIED_BASE, model: VERIFIED_MODEL, stream: true, customParams: false };
  const ordinary = C.buildPayload(cfg, [{ role: 'user', content: 'hi' }]);
  assert.deepEqual(ordinary, {
    model: VERIFIED_MODEL, messages: [{ role: 'user', content: 'hi' }], stream: true,
    stream_options: { include_usage: true }
  });
  const enabled = C.buildPayload(cfg, [{ role: 'user', content: 'hi' }], { webSearch: true });
  assert.equal(enabled.enable_search, true);
  assert.equal(enabled.include_tool_usage, true);
  assert.deepEqual(enabled.search_options, { forced_search: true, enable_source: true });
  assert.deepEqual(enabled.stream_options, { include_usage: true });
  assert.equal('enable_citation' in enabled, false);
  assert.equal('citation_format' in enabled, false);
  assert.equal('search_strategy' in enabled.search_options, false);
  const anyProvider = C.buildPayload({ ...cfg, baseUrl: ORDINARY_BASE, model: ORDINARY_MODEL }, [{ role: 'user', content: 'hi' }], { webSearch: true });
  assert.equal(anyProvider.enable_search, true);
  assert.equal(anyProvider.include_tool_usage, true);
  assert.deepEqual(anyProvider.search_options, { forced_search: true, enable_source: true });
  assert.equal('enable_citation' in anyProvider, false);
  assert.equal('citation_format' in anyProvider.search_options, false);
  const unarmed = C.buildPayload({ ...cfg, baseUrl: ORDINARY_BASE, model: ORDINARY_MODEL }, [{ role: 'user', content: 'hi' }]);
  assert.equal('enable_search' in unarmed, false);
  assert.equal('include_tool_usage' in unarmed, false);
  assert.equal('search_options' in unarmed, false);
  const nonStream = C.buildPayload({ ...cfg, stream: false }, [{ role: 'user', content: 'hi' }], { webSearch: true });
  assert.equal(nonStream.enable_search, true);
  assert.equal('stream_options' in nonStream, false);
});

test('parseSearchEvidence accepts only bounded count and known structured sources', () => {
  assert.deepEqual(C.parseSearchEvidence({ choices: [], usage: { x_tools: { search: { count: 1 } } } }), { count: 1, sources: [] });
  assert.deepEqual(C.parseSearchEvidence({ x_tools: { search: { count: 0 } } }), { count: 0, sources: [] });
  assert.equal(C.parseSearchEvidence({ choices: [] }), null);
  assert.equal(C.parseSearchEvidence({ usage: { x_tools: { search: { count: 'many' } } } }), null);
  assert.equal(C.parseSearchEvidence({ usage: { x_tools: { search: { count: -1 } } } }), null);
  const structured = C.parseSearchEvidence({
    search_info: { search_results: [
      { title: ' NASA \u0007 ', url: 'https://example.com/a' },
      { title: 'bad', url: 'javascript:alert(1)' },
      { title: 'ok', url: 'http://example.org/b' },
      { title: 'no-url' }
    ] }
  });
  assert.deepEqual(structured.sources, [
    { title: 'NASA', url: 'https://example.com/a' },
    { title: 'ok', url: 'http://example.org/b' }
  ]);
  assert.equal(C.sanitizeSearch({ count: 0, sources: [] }), null);
  assert.deepEqual(C.sanitizeSearch({ count: 2, sources: [{ title: 'X', url: 'https://x.test' }] }),
    { count: 2, sources: [{ title: 'X', url: 'https://x.test/' }] });
  assert.equal(C.sanitizeSearch({ count: 0, sources: [{ title: 'X', url: 'javascript:alert(1)' }] }), null);
});

test('pill shows clear default/off/pressed/disabled states for any configured source', async t => {
  const ordinary = createApp();
  t.after(() => ordinary.dom.window.close());
  assert.equal(pill(ordinary).disabled, true);
  assert.equal(pill(ordinary).getAttribute('aria-disabled'), 'true');
  assert.equal(armed(ordinary), false);
  assert.match(pill(ordinary).textContent, /联网搜索/);
  // Real DOM: dispatching a click on a disabled button must not toggle it.
  pill(ordinary).dispatchEvent(new ordinary.window.MouseEvent('click', { bubbles: true }));
  assert.equal(armed(ordinary), false);

  await configure(ordinary, { baseUrl: ORDINARY_BASE, model: ORDINARY_MODEL });
  assert.equal(pill(ordinary).disabled, false);
  assert.equal(pill(ordinary).getAttribute('aria-disabled'), 'false');
  assert.equal(armed(ordinary), false);
  pill(ordinary).click();
  assert.equal(armed(ordinary), true);
  pill(ordinary).click();
  assert.equal(armed(ordinary), false);
});

test('Qwen search stays enabled across sends until explicitly turned off', async t => {
  const app = createApp({
    onRequest(req) {
      if (!req.url.endsWith('/chat/completions')) return;
      this.emit({ id: req.id, type: 'chunk', text: frame({ choices: [{ delta: { content: '答案' } }] }) + 'data: [DONE]\n\n' });
      this.emit({ id: req.id, type: 'end' });
    }
  });
  t.after(() => app.dom.window.close());
  await configure(app);
  pill(app).click();
  assert.equal(armed(app), true);
  await sendTurn(app, 'NASA 发射时间');
  const reqs = completions(app);
  assert.equal(reqs.length, 1);
  const body = JSON.parse(reqs[0].body);
  assert.equal(body.enable_search, true);
  assert.equal(body.include_tool_usage, true);
  assert.deepEqual(body.search_options, { forced_search: true, enable_source: true });
  assert.equal(reqs[0].webSearch, true, 'native bridge receives bounded search timeout option');
  assert.equal(saved(app).chats[0].messages[0].webSearch, true);
  assert.equal(armed(app), true);
  await sendTurn(app, '第二个联网问题');
  assert.equal(JSON.parse(completions(app)[1].body).enable_search, true);
  pill(app).click();
  await sendTurn(app, '普通问题');
  const all = completions(app);
  assert.equal(all.length, 3);
  const plain = JSON.parse(all[2].body);
  assert.equal('enable_search' in plain, false);
  assert.equal('include_tool_usage' in plain, false);
  assert.equal('search_options' in plain, false);
  assert.equal('webSearch' in all[2], false);
  assert.equal(saved(app).chats[0].messages[4].webSearch, undefined);
});

test('armed opt-in is not consumed by empty send and is cleared on chat/model/source/settings switches', async t => {
  const app = createApp({
    nativeState: state2([
      provider('v', '百炼', VERIFIED_BASE, 'sk-v', VERIFIED_MODEL),
      provider('o', '其他', 'https://api.totokens.ai/v1', 'sk-o', 'm1')
    ], 'v')
  });
  t.after(() => app.dom.window.close());
  pill(app).click();
  assert.equal(armed(app), true);
  app.click('sendButton'); // empty text: no send, opt-in stays armed
  assert.equal(armed(app), true);
  assert.equal(completions(app).length, 0);

  app.click('newChatTop');
  assert.equal(armed(app), false, 'new chat disarms');

  pill(app).click();
  assert.equal(armed(app), true);
  app.click('modelPicker');
  app.document.querySelector('[data-pick="m1"]').click();
  assert.equal(armed(app), false, 'model/source switch disarms');
  assert.equal(pill(app).disabled, false, 'pill remains accessible on any configured source');

  // Switching back to the other model must default the pill off.
  app.click('modelPicker');
  app.document.querySelector('[data-pick="' + VERIFIED_MODEL + '"]').click();
  assert.equal(pill(app).disabled, false);
  assert.equal(armed(app), false);

  pill(app).click();
  assert.equal(armed(app), true);
  app.click('openSidebar'); app.click('sidebarSettings'); app.click('saveSettings');
  await delay(20);
  assert.equal(armed(app), false, 'saving settings disarms');
});

test('source switching never leaks web-search fields to ordinary provider', async t => {
  const app = createApp({
    nativeState: state2([
      provider('v', '百炼', VERIFIED_BASE, 'sk-v', VERIFIED_MODEL),
      provider('o', '其他', 'https://api.totokens.ai/v1', 'sk-o', 'm1')
    ], 'v'),
    onRequest(req) {
      if (!req.url.endsWith('/chat/completions')) return;
      this.emit({ id: req.id, type: 'chunk', text: frame({ choices: [{ delta: { content: 'OK' } }] }) + 'data: [DONE]\n\n' });
      this.emit({ id: req.id, type: 'end' });
    }
  });
  t.after(() => app.dom.window.close());
  pill(app).click();
  await sendTurn(app, '联网问');
  assert.equal(JSON.parse(completions(app)[0].body).enable_search, true);

  app.click('modelPicker');
  app.document.querySelector('[data-pick="m1"]').click();
  assert.equal(pill(app).disabled, false);
  assert.equal(armed(app), false);
  await sendTurn(app, '普通问');
  assert.equal(completions(app).length, 2);
  assert.equal('enable_search' in JSON.parse(completions(app)[1].body), false);
  assert.equal(saved(app).chats[0].messages[2].webSearch, undefined);
  assert.equal('webSearch' in completions(app)[1], false);
});

test('retry reuses saved per-turn web search only when capability still holds', async t => {
  const app = createApp({
    nativeState: state2([
      provider('v', '百炼', VERIFIED_BASE, 'sk-v', VERIFIED_MODEL),
      provider('o', '其他', 'https://api.totokens.ai/v1', 'sk-o', 'm1')
    ], 'v'),
    onRequest(req) {
      if (!req.url.endsWith('/chat/completions')) return;
      this.emit({ id: req.id, type: 'chunk', text: frame({ choices: [{ delta: { content: '答' } }] }) + 'data: [DONE]\n\n' });
      this.emit({ id: req.id, type: 'end' });
    }
  });
  t.after(() => app.dom.window.close());
  pill(app).click();
  await sendTurn(app, '联网重试');
  assert.equal(JSON.parse(completions(app)[0].body).enable_search, true);

  // Deliberate retry of that user message keeps web search.
  app.document.querySelector('[data-retry]').click();
  await waitForFinal(app);
  assert.equal(completions(app).length, 2);
  assert.equal(JSON.parse(completions(app)[1].body).enable_search, true);
  assert.equal(completions(app)[1].webSearch, true);

  // A subsequent ordinary turn is not searched, and its retry does not search either.
  pill(app).click();
  await sendTurn(app, '普通重试');
  assert.equal('enable_search' in JSON.parse(completions(app)[2].body), false);
  app.document.querySelector('[data-retry]').click();
  await waitForFinal(app);
  assert.equal('enable_search' in JSON.parse(completions(app)[3].body), false);

  // A deliberate retry of a search turn keeps its saved opt-in on any configured source,
  // while an ordinary turn on that source still does not search.
  app.click('modelPicker');
  app.document.querySelector('[data-pick="m1"]').click();
  await sendTurn(app, '切换来源');
  assert.equal('enable_search' in JSON.parse(completions(app).at(-1).body), false);
  app.click('modelPicker');
  app.document.querySelector('[data-pick="' + VERIFIED_MODEL + '"]').click();
  pill(app).click();
  await sendTurn(app, '最后一个联网问题');
  const before = completions(app).length;
  app.click('modelPicker');
  app.document.querySelector('[data-pick="m1"]').click();
  app.document.querySelector('[data-retry]').click();
  await waitForFinal(app);
  assert.equal(completions(app).length, before + 1);
  assert.equal(JSON.parse(completions(app)[before].body).enable_search, true);
});

test('SSE usage-only search count and token usage are captured, displayed and persisted', async t => {
  const app = createApp({
    onRequest(req) {
      if (!req.url.endsWith('/chat/completions')) return;
      this.emit({ id: req.id, type: 'chunk', text:
        frame({ choices: [{ delta: { content: 'NASA 于 2026 年发射' } }] }) +
        frame({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 6, total_tokens: 16, x_tools: { search: { count: 1 } } } }) +
        'data: [DONE]\n\n' });
      this.emit({ id: req.id, type: 'end' });
    }
  });
  t.after(() => app.dom.window.close());
  await configure(app);
  pill(app).click();
  await sendTurn(app, 'NASA 最新时间');
  assert.match(app.document.querySelector('.message.assistant .usage-meta').textContent, /输入 10 · 输出 6 · 合计 16 tokens/);
  assert.match(app.document.querySelector('.message.assistant .search-meta').textContent, /已联网搜索 · 1 次/);
  assert.deepEqual(saved(app).chats[0].messages.at(-1).usage, { input: 10, output: 6, total: 16 });
  assert.deepEqual(saved(app).chats[0].messages.at(-1).search, { count: 1 });
  assert.equal(app.document.querySelectorAll('.search-sources a').length, 0, 'no fabricated citations');
});

test('missing or zero search count never claims a search happened', async t => {
  const run = async count => {
    const app = createApp({
      onRequest(req) {
        if (!req.url.endsWith('/chat/completions')) return;
        const usage = count === null ? {} : { x_tools: { search: { count } } };
        this.emit({ id: req.id, type: 'chunk', text:
          frame({ choices: [{ delta: { content: '回答' } }] }) +
          frame({ choices: [], usage }) + 'data: [DONE]\n\n' });
        this.emit({ id: req.id, type: 'end' });
      }
    });
    t.after(() => app.dom.window.close());
    await configure(app);
    pill(app).click();
    await sendTurn(app, '无计数');
    assert.equal(app.document.querySelector('.search-meta'), null);
    assert.equal(saved(app).chats[0].messages.at(-1).search, undefined);
    assert.equal(app.document.querySelectorAll('.search-sources a').length, 0);
  };
  await run(null);
  await run(0);
});

test('structured search_info renders sanitized source links without citation numbering', async t => {
  const app = createApp({
    onRequest(req) {
      if (!req.url.endsWith('/chat/completions')) return;
      this.emit({ id: req.id, type: 'chunk', text:
        frame({ search_info: { search_results: [
          { title: '来源 A', url: 'https://a.example/1' },
          { title: 'bad', url: 'javascript:alert(1)' }
        ] }, choices: [{ delta: { content: '回答' } }] }) +
        frame({ choices: [], usage: { x_tools: { search: { count: 1 } } } }) + 'data: [DONE]\n\n' });
      this.emit({ id: req.id, type: 'end' });
    }
  });
  t.after(() => app.dom.window.close());
  await configure(app);
  pill(app).click();
  await sendTurn(app, '来源测试');
  const links = [...app.document.querySelectorAll('.search-sources a')];
  assert.equal(links.length, 1);
  assert.equal(links[0].getAttribute('href'), 'https://a.example/1');
  assert.equal(links[0].textContent, '来源 A');
  links[0].click();
  assert.ok(app.mock.calls.some(c => c[0] === 'openLink' && c[1] === 'https://a.example/1'));
  assert.doesNotMatch(app.document.querySelector('.search-meta').textContent, /\[ref_|\[1\]/);
});

test('stream_options fallback preserves search fields; ambiguous errors never double-bill', async t => {
  let count = 0;
  const app = createApp({
    onRequest(req) {
      if (!req.url.endsWith('/chat/completions')) return;
      count++;
      if (count === 1) {
        this.emit({ id: req.id, type: 'response', status: 400, body: '{"error":{"message":"Unsupported parameter: stream_options.include_usage"}}' });
      } else {
        this.emit({ id: req.id, type: 'chunk', text: frame({ choices: [{ delta: { content: '降级用量但保留搜索' } }] }) + 'data: [DONE]\n\n' });
        this.emit({ id: req.id, type: 'end' });
      }
    }
  });
  t.after(() => app.dom.window.close());
  await configure(app);
  pill(app).click();
  await sendTurn(app, '兼容回退');
  assert.equal(count, 2);
  const first = JSON.parse(completions(app)[0].body), second = JSON.parse(completions(app)[1].body);
  assert.deepEqual(first.stream_options, { include_usage: true });
  assert.equal('stream_options' in second, false);
  assert.equal(second.enable_search, true, 'retry must not silently downgrade search');
  assert.deepEqual(second.search_options, { forced_search: true, enable_source: true });
  assert.equal(completions(app)[1].webSearch, true);

  let ambiguousCount = 0;
  const ambiguous = createApp({
    onRequest(req) {
      if (!req.url.endsWith('/chat/completions')) return;
      ambiguousCount++;
      this.emit({ id: req.id, type: 'response', status: 400, body: '{"error":{"message":"bad request"}}' });
    }
  });
  t.after(() => ambiguous.dom.window.close());
  await configure(ambiguous);
  pill(ambiguous).click();
  await sendTurn(ambiguous, '模糊错误');
  assert.equal(ambiguousCount, 1, 'ambiguous 400 with search on must never retry');
});

test('native bridge keeps strict boolean webSearch option and bounded read timeout', () => {
  const java = fs.readFileSync(path.join(__dirname, '..', 'app', 'src', 'main', 'java', 'cn', 'local', 'pocketchat', 'MainActivity.java'), 'utf8');
  assert.match(java, /SEARCH_READ_TIMEOUT_MS\s*=\s*180_000/);
  assert.match(java, /webSearch must be boolean/);
  assert.match(java, /READ_TIMEOUT_MS\s*=\s*90_000/);
  assert.match(java, /value < 20_000L \|\| value > MAX_REQUEST_READ_TIMEOUT_MS/);
  assert.match(java, /MAX_REQUEST_READ_TIMEOUT_MS\s*=\s*300_000L/);
});

test('persisted search opt-in and verified evidence survive reload; injected sources sanitized', () => {
  const state = state2([provider('v', '百炼', VERIFIED_BASE, 'sk-v', VERIFIED_MODEL)], 'v', [{
    id: 'c1', title: '历史', updatedAt: Date.now(), providerId: 'v', model: VERIFIED_MODEL,
    messages: [
      { id: 'u1', role: 'user', content: '联网', webSearch: true },
      { id: 'a1', role: 'assistant', content: '答', usage: { prompt_tokens: 2, completion_tokens: 3, total_tokens: 5 },
        search: { count: 1, sources: [{ title: '合法', url: 'https://ok.test' }, { title: '非法', url: 'javascript:alert(1)' }] } },
      { id: 'u2', role: 'user', content: '普通', webSearch: 'yes' },
      { id: 'a2', role: 'assistant', content: '无搜索', search: { count: 0, sources: [] } }
    ]
  }]);
  const app = createApp({ nativeState: state });
  const msgs = saved(app).chats[0].messages;
  assert.equal(msgs[0].webSearch, true);
  assert.deepEqual(msgs[1].search, { count: 1, sources: [{ title: '合法', url: 'https://ok.test/' }] });
  assert.equal(msgs[2].webSearch, undefined);
  assert.equal(msgs[3].search, undefined);
  assert.match(app.document.querySelector('.search-meta').textContent, /已联网搜索 · 1 次/);
  assert.equal(app.document.querySelectorAll('.search-sources a').length, 1);
  app.dom.window.close();
});

test('toggle stays in sync across re-renders, child SVG clicks and real disabled DOM behavior', async t => {
  const app = createApp({
    nativeState: state2([provider('t', 'ToTokens', ORDINARY_BASE, 'sk-t', ORDINARY_MODEL)], 't')
  });
  t.after(() => app.dom.window.close());
  const p = pill(app);
  assert.equal(p.disabled, false);
  assert.equal(p.getAttribute('aria-disabled'), 'false');
  assert.equal(armed(app), false);
  for (let i = 0; i < 3; i++) {
    p.click(); assert.equal(armed(app), true, 'click turns on #' + i);
    p.click(); assert.equal(armed(app), false, 'click turns off #' + i);
  }
  // A real tap usually lands on the inner svg/path; icon re-renders replace that child
  // repeatedly but must never break the pill's click listener or desync aria-pressed.
  p.click(); assert.equal(armed(app), true);
  for (let i = 0; i < 3; i++) {
    app.window.lucide.createIcons();
    const child = p.querySelector('svg path') || p.querySelector('svg');
    assert.ok(child, 'icon child exists after re-render #' + i);
    child.dispatchEvent(new app.window.MouseEvent('click', { bubbles: true }));
    assert.equal(armed(app), false, 'child tap turned off after re-render #' + i);
    child.dispatchEvent(new app.window.MouseEvent('click', { bubbles: true }));
    assert.equal(armed(app), true, 'child tap turned on after re-render #' + i);
  }
  // A full render (new chat) clears the opt-in but keeps the listener usable.
  app.click('newChatTop');
  assert.equal(armed(app), false);
  p.click(); assert.equal(armed(app), true);
  p.click(); assert.equal(armed(app), false);
});

test('pill disabled only when unconfigured or generating, with accurate titles', async t => {
  let pending = null;
  const app = createApp({
    onRequest(req) {
      if (!req.url.endsWith('/chat/completions')) return;
      pending = req;
    }
  });
  t.after(() => app.dom.window.close());
  assert.equal(pill(app).disabled, true, 'unconfigured: disabled');
  assert.match(pill(app).title, /请先配置/);
  pill(app).dispatchEvent(new app.window.MouseEvent('click', { bubbles: true }));
  assert.equal(armed(app), false, 'disabled click must not arm');
  assert.equal(completions(app).length, 0);

  await configure(app, { baseUrl: ORDINARY_BASE, model: ORDINARY_MODEL });
  assert.equal(pill(app).disabled, false, 'configured: accessible');
  pill(app).click();
  assert.equal(armed(app), true);
  assert.match(pill(app).title, /发送后保持开启/);
  app.set('messageInput', '生成中测试');
  app.click('sendButton');
  await waitFor(() => pending !== null);
  await delay(20);
  assert.equal(pill(app).disabled, true, 'generating: disabled');
  assert.equal(armed(app), true, 'generating preserves the selected mode');
  assert.match(pill(app).title, /生成中/);
  app.mock.emit({ id: pending.id, type: 'chunk', text: frame({ choices: [{ delta: { content: '完成' } }] }) + 'data: [DONE]\n\n' });
  app.mock.emit({ id: pending.id, type: 'end' });
  await waitForFinal(app);
  assert.equal(pill(app).disabled, false, 'after generation: accessible again');
  assert.equal(armed(app), true);
});

test('early generate validation failure keeps pill DOM in sync (no stuck pressed state)', async t => {
  const app = createApp({
    nativeState: {
      ...state2([provider('t', 'ToTokens', ORDINARY_BASE, 'sk-t', ORDINARY_MODEL)], 't'),
      settings: { systemPrompt: '', stream: true, customParams: true, temperature: '9', maxTokens: '', theme: 'system', selectedProviderId: 't' }
    }
  });
  t.after(() => app.dom.window.close());
  pill(app).click();
  assert.equal(armed(app), true);
  assert.equal(pill(app).getAttribute('aria-pressed'), 'true');
  app.set('messageInput', '触发校验早退');
  app.click('sendButton');
  await waitFor(() => /温度/.test(app.$('toast').textContent));
  assert.equal(armed(app), true);
  assert.equal(pill(app).getAttribute('aria-pressed'), 'true');
  assert.equal(app.$('messageInput').value, '触发校验早退');
  assert.equal(completions(app).length, 0);
  pill(app).click(); assert.equal(armed(app), false);
});

test('To-Tokens / arbitrary model sends search fields, shows raw API error without downgrade or extra request, and off is ordinary', async t => {
  let calls = 0;
  const app = createApp({
    nativeState: state2([provider('t', 'ToTokens', ORDINARY_BASE, 'sk-super-secret-token-9876', ORDINARY_MODEL)], 't'),
    onRequest(req) {
      if (!req.url.endsWith('/chat/completions')) return;
      calls++;
      const body = JSON.parse(req.body);
      if (body.enable_search) {
        this.emit({ id: req.id, type: 'response', status: 400,
          body: '{"error":{"message":"Unsupported parameter: enable_search (Authorization: Bearer sk-super-secret-token-9876)"}}' });
      } else {
        this.emit({ id: req.id, type: 'chunk', text: frame({ choices: [{ delta: { content: '普通回答' } }] }) + 'data: [DONE]\n\n' });
        this.emit({ id: req.id, type: 'end' });
      }
    }
  });
  t.after(() => app.dom.window.close());
  pill(app).click();
  assert.equal(armed(app), true);
  await sendTurn(app, '联网问');
  assert.equal(calls, 1, 'API rejection must not retry as ordinary chat or send extra real requests');
  assert.equal(completions(app).length, 1);
  const searched = completions(app)[0];
  const searchedBody = JSON.parse(searched.body);
  assert.equal(searchedBody.enable_search, true);
  assert.equal(searchedBody.include_tool_usage, true);
  assert.deepEqual(searchedBody.search_options, { forced_search: true, enable_source: true });
  assert.equal(searched.webSearch, true);
  const err = app.document.querySelector('.message-error').textContent;
  assert.match(err, /Unsupported parameter: enable_search/, 'original provider error is shown');
  assert.doesNotMatch(err, /sk-super-secret-token-9876/, 'credentials must never be leaked');
  assert.equal(app.document.querySelector('.search-meta'), null, 'no claim of search on failure');
  assert.equal(armed(app), true, 'a provider error does not turn off search');
  pill(app).click();

  await sendTurn(app, '关掉后的普通问题');
  assert.equal(calls, 2);
  assert.equal(completions(app).length, 2);
  const plain = completions(app)[1];
  const plainBody = JSON.parse(plain.body);
  assert.equal('enable_search' in plainBody, false);
  assert.equal('include_tool_usage' in plainBody, false);
  assert.equal('search_options' in plainBody, false);
  assert.equal('webSearch' in plain, false);
  const lastAssistant = [...app.document.querySelectorAll('.message.assistant')].at(-1);
  assert.equal(lastAssistant.querySelector('.message-error'), null);
  assert.match(lastAssistant.querySelector('.message-content').textContent, /普通回答/);
});

test('ChatGPT and Qwen buttons are exclusive; ChatGPT SSE uses Responses with evidence and no Bailian fields', async t => {
  const source = 'https://totokens.cc/v1';
  const app = createApp({ nativeState: state2([provider('g', 'To-Tokens', source, 'sk-demo', 'gpt-6.2-sol')]), onRequest(req) {
    const body = JSON.parse(req.body);
    if (!req.url.endsWith('/responses')) {
      this.emit({ id: req.id, type: 'chunk', text: frame({ choices: [{ delta: { content: '关' } }] }) + 'data: [DONE]\n\n' });
    } else {
      const search = { type: 'web_search_call', id: 'w1', status: 'completed' };
      this.emit({ id: req.id, type: 'chunk', text: frame({ type: 'response.output_item.done', item: search }) +
        frame({ type: 'response.output_text.delta', delta: '搜索结果' }) +
        frame({ type: 'response.completed', response: { status: 'completed', usage: { input_tokens: 9, output_tokens: 2, total_tokens: 11 }, output: [search, { type: 'message', content: [{ type: 'output_text', text: '搜索结果', annotations: [{ type: 'url_citation', title: '源', url: 'https://example.org/ref' }] }] }] } }) });
      assert.deepEqual(body.tools, [{ type: 'web_search' }]);
      assert.equal(body.enable_search, undefined);
      assert.equal(body.stream_options, undefined);
    }
    this.emit({ id: req.id, type: 'end' });
  }});
  t.after(() => app.dom.window.close());
  const gpt = app.$('gptSearchPill');
  gpt.click(); assert.equal(gpt.getAttribute('aria-pressed'), 'true');
  pill(app).click(); assert.equal(gpt.getAttribute('aria-pressed'), 'false'); assert.equal(armed(app), true);
  gpt.click(); assert.equal(armed(app), false);
  await sendTurn(app, '联网一');
  assert.equal(gpt.getAttribute('aria-pressed'), 'true');
  assert.equal(app.mock.requests[0].url, source + '/responses');
  assert.equal(saved(app).chats[0].messages.at(-1).content, '搜索结果');
  assert.equal(saved(app).chats[0].messages.at(-1).search.count, 1);
  assert.equal(app.document.querySelector('.search-sources a').href, 'https://example.org/ref');
  await sendTurn(app, '联网二');
  assert.equal(app.mock.requests[1].url, source + '/responses');
  gpt.click(); await sendTurn(app, '普通');
  assert.equal(app.mock.requests[2].url, source + '/chat/completions');
  assert.equal(JSON.parse(app.mock.requests[2].body).tools, undefined);
});

test('attachment-only send serializes images and files for both APIs; video is rejected and bytes never enter history', async t => {
  const picture = Buffer.from('89504e470d0a1a0a', 'hex');
  const pdf = Buffer.from('%PDF-1.7');
  for (const [model, resource] of [['qwen3.8-max', 'chat/completions'], ['gpt-6.2-sol', 'responses']]) {
    const cfg = state2([provider('x', '测试', VERIFIED_BASE, 'sk-x', model)]);
    cfg.settings.stream = false;
    const app = createApp({ nativeState: cfg, onRequest(req) {
      const json = resource === 'responses' ? { status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: '收到' }] }] } : { choices: [{ message: { content: '收到' } }] };
      this.emit({ id: req.id, type: 'response', status: 200, body: JSON.stringify(json) });
    }});
    t.after(() => app.dom.window.close());
    const pick = (mode, files) => {
      app.click('pickAttachments');
      assert.equal(app.$('pickAttachments').getAttribute('aria-expanded'), 'true');
      app.document.querySelector('[data-attachment-mode="' + mode + '"]').click();
      assert.equal(app.$('pickAttachments').getAttribute('aria-expanded'), 'false');
      const [, id, actualMode] = app.mock.calls.filter(x => x[0] === 'pickAttachments').at(-1);
      assert.equal(actualMode, mode);
      files.forEach(([name, mime, size, field, value], index) => {
        app.mock.emit({ id, type: 'attachment-entry', index, field, entry: { name, mime, size } });
        app.mock.emit({ id, type: 'attachment-part', index, part: value.slice(0, 2) });
        app.mock.emit({ id, type: 'attachment-part', index, part: value.slice(2) });
      });
      app.mock.emit({ id, type: 'attachment-selection' });
    };
    pick('camera', []); // Cancelling Android camera unlocks the picker.
    const files = [
      ['示例.png', 'image/png', picture.length, 'data', 'data:image/png;base64,' + picture.toString('base64')],
      ['证明.pdf', 'application/pdf', pdf.length, 'data', 'data:application/pdf;base64,' + pdf.toString('base64')],
      ['注释.txt', 'text/plain', 6, 'text', '附件'],
      ['video.mp4', 'video/mp4', 8, 'data', 'invalid']
    ];
    pick('photos', [files[0], files[1]]); // A document returned by a photo picker is rejected.
    pick('files', [...files.slice(1), files[0]]); // A photo returned by a document picker is rejected.
    assert.equal(app.$('attachmentDraft').children.length, 3);
    await sendTurn(app, '');
    const req = app.mock.requests[0];
    assert.ok(req.url.endsWith('/' + resource));
    assert.equal(req.readTimeoutMs, 300000);
    const body = JSON.parse(req.body);
    assert.deepEqual((body.input || body.messages).at(-1).content.map(p => p.type), resource === 'responses' ? ['input_image', 'input_file', 'input_text'] : ['image_url', 'file', 'text']);
    assert.match(req.body, /base64/);
    assert.doesNotMatch(req.body, /video\.mp4|web_search|enable_search/);
    assert.doesNotMatch(JSON.stringify(saved(app)), /base64/);
    assert.deepEqual(saved(app).chats[0].messages[0].attachmentNames, ['示例.png', '证明.pdf', '注释.txt']);
    assert.equal(saved(app).chats[0].messages[1].content, '收到');
    app.document.querySelector('[data-retry]').click();
    await waitForFinal(app);
    assert.equal(app.mock.requests.length, 2);
    assert.match(app.mock.requests[1].body, /base64/);
    await sendTurn(app, '继续');
    assert.doesNotMatch(app.mock.requests[2].body, /base64/);
  }
});

test('math typesets history and completed streamed replies without treating code or prices as math', async t => {
  const example = [
    '概率密度区域：$D={(x,y):|y|<x,\\ 0<x<1}$，面积为 $1$。',
    '1. 求 $E(X)$',
    '先求 $X$ 的边缘密度：当 $0<x<1$ 时',
    '$$f_X(x)=\\int_{-x}^{x}1,dy=2x.$$','于是',
    '$$E(X)=\\int_0^1 x\\cdot 2x,dx=\\frac{2}{3}.$$','2. 求 $E(Y)$',
    '$$E(Y)=\\int_{-1}^{1} y(1-|y|),dy=0.$$','3. 求 $\\operatorname{Cov}(X,Y)$',
    '$$\\boxed{E(X)=\\frac{2}{3},\\quad E(Y)=0,\\quad \\operatorname{Cov}(X,Y)=0.}$$',
    '', '另有 \\(a^2\\) 与：','\\[\\sqrt{2}\\]', '',
    '价格 $5 或 $10；代码 `$x$`；未完 $x+。', '', '```txt', '$$not_math$$', '```', '',
    '$\\notARealCommand{x}$', '', '$\\href{https://example.org}{禁用链接}$'
  ].join('\n');
  const app = createApp({ nativeState: state2([provider('v', '测试', VERIFIED_BASE, 'sk-v', VERIFIED_MODEL)], 'v', [{ id: 'c', title: '历史', providerId: 'v', model: VERIFIED_MODEL, messages: [{ role: 'assistant', content: example }] }]), onRequest(req) {
    const frame1 = frame({ choices: [{ delta: { content: '$$\\frac{1}' } }] });
    const frame2 = frame({ choices: [{ delta: { content: '{2}$$' } }] });
    this.emit({ id: req.id, type: 'chunk', text: frame1 + frame2 + 'data: [DONE]\n\n' });
    this.emit({ id: req.id, type: 'end' });
  } });
  t.after(() => app.dom.window.close());
  const old = app.document.querySelector('.message.assistant .message-content');
  assert.equal(old.querySelectorAll('.katex-display').length, 5);
  assert.equal(old.querySelectorAll('.katex').length, 14); // KaTeX renders the untrusted href command inertly.
  assert.ok(old.querySelector('.katex math'));
  assert.match(old.textContent, /价格 \$5 或 \$10/);
  assert.equal(old.querySelector('code:not(pre code)').textContent, '$x$');
  assert.match(old.querySelector('pre').textContent, /\$\$not_math\$\$/);
  assert.ok(old.textContent.includes('$\\notARealCommand{x}$'));
  assert.equal(old.querySelector('a'), null);
  await sendTurn(app, '继续');
  assert.ok(app.document.querySelector('.message.assistant:last-child .katex-display'));
  assert.equal(saved(app).chats[0].messages[0].content, example);
});

test('hidden chat persists the completed reply before releasing its background service lease', async t => {
  const app = createApp();
  t.after(() => app.window.close());
  await configure(app);
  const lifecycle = [];
  app.window.Android.beginBackgroundReply = id => lifecycle.push(['begin', id]);
  app.window.Android.endBackgroundReply = id => lifecycle.push(['end', id, JSON.parse(app.mock.getState())]);
  app.mock.onRequest = req => {
    Object.defineProperty(app.document, 'hidden', { configurable: true, value: true });
    app.document.dispatchEvent(new app.window.Event('visibilitychange'));
    const emit = event => app.window.NativeEvents({ id: req.id, ...event });
    setTimeout(() => {
      emit({ type: 'chunk', text: frame({ choices: [{ delta: { content: '后台回答已完成'.repeat(80) } }] }) });
      emit({ type: 'end' });
    }, 0);
  };
  app.set('messageInput', '继续回答');
  app.click('sendButton');
  assert.equal(await waitFor(() => lifecycle.length === 2, 600), true);
  assert.equal(lifecycle[0][0], 'begin');
  assert.equal(lifecycle[1][0], 'end');
  assert.equal(lifecycle[0][1], lifecycle[1][1]);
  const reply = lifecycle[1][2].chats[0].messages.at(-1);
  assert.equal(reply.pending, false);
  assert.equal(reply.content, '后台回答已完成'.repeat(80));
});

test('errorMessage surfaces original provider text and redacts credentials', () => {
  const msg = C.errorMessage(400, '{"error":{"message":"enable_search rejected; Bearer sk-abcdef123456"}}', 'sk-abcdef123456');
  assert.match(msg, /enable_search rejected/);
  assert.doesNotMatch(msg, /sk-abcdef123456/);
  assert.match(C.errorMessage(400, 'Unsupported parameter: enable_search', 'sk-abcdef123456'), /Unsupported parameter: enable_search/);
  assert.match(C.errorMessage(401, '{}'), /API Key/);
  assert.match(C.errorMessage(404, '<script>bad</script>'), /不存在/);
});

test('1.7.2 CSS visual guard: no sticky touch green hover, neutral off, pressed wins, focus-visible independent', () => {
  // Remove the only allowed hover block (fine-pointer only) and verify no other pill hover rule exists.
  const hoverBlocks = cssSource.match(/@media\(hover:hover\) and \(pointer:fine\)\{\.web-search-pill[^{}]*\{[^{}]*\}\}/g) || [];
  assert.equal(hoverBlocks.length, 1, 'only the fine-pointer hover block may style the pill on hover');
  assert.match(hoverBlocks[0], /:not\(\[aria-pressed=true\]\):hover/, 'hover must never apply to the pressed state');
  assert.doesNotMatch(hoverBlocks[0], /var\(--green\)|var\(--tint\)|#8cc7ae/, 'hover must not paint green/tint');
  const withoutFineHover = cssSource.replace(hoverBlocks[0], '');
  assert.doesNotMatch(withoutFineHover, /\.web-search-pill[^{}]*:hover/, 'no unconditional green hover rule may remain');

  // Base/off state is neutral; pressed state sets the solid green background.
  const base = cssSource.match(/\.web-search-pill\{([^}]*)\}/);
  assert.ok(base, 'pill base rule exists');
  assert.match(base[1], /background:var\(--surface\)/);
  assert.match(base[1], /color:var\(--muted\)/);
  const pressed = cssSource.match(/\.web-search-pill\[aria-pressed=true\]\{([^}]*)\}/);
  assert.ok(pressed, 'pressed rule exists');
  assert.match(pressed[1], /background:var\(--green\)/);
  assert.match(cssSource, /\.web-search-pill:focus-visible\{outline:2px solid #55bca0;outline-offset:2px\}/);
  assert.match(cssSource, /@media\(max-width:370px\)\{\.web-search-label\{display:none\}\}/);
});

test('1.7.2 visible on/off text stays in sync with stable accessible name across repeated toggles', async t => {
  const app = createApp();
  t.after(() => app.dom.window.close());
  const p = pill(app);
  const state = () => p.querySelector('.web-search-state');
  assert.equal(p.getAttribute('aria-label'), 'Qwen 联网搜索', 'stable accessible name');
  assert.equal(state().getAttribute('aria-hidden'), 'true', 'visible state text is excluded from accessible name');
  assert.equal(p.disabled, true);
  assert.equal(state().textContent, '已关', 'disabled state shows neutral off text');
  assert.equal(p.getAttribute('aria-label'), 'Qwen 联网搜索', 'disabled accessible name unchanged');

  await configure(app, { baseUrl: ORDINARY_BASE, model: ORDINARY_MODEL });
  assert.equal(p.disabled, false);
  assert.equal(state().textContent, '已关');
  assert.equal(p.getAttribute('aria-label'), 'Qwen 联网搜索');
  // Repeated on/off toggles (including the second tap) keep visible text, aria-pressed and accessible name aligned.
  for (let i = 0; i < 4; i++) {
    p.click();
    assert.equal(armed(app), true, 'on #' + i);
    assert.equal(p.getAttribute('aria-pressed'), 'true');
    assert.equal(state().textContent, '已开', 'visible on text #' + i);
    assert.equal(p.getAttribute('aria-label'), 'Qwen 联网搜索');
    p.click();
    assert.equal(armed(app), false, 'off #' + i);
    assert.equal(p.getAttribute('aria-pressed'), 'false');
    assert.equal(state().textContent, '已关', 'visible off text #' + i);
    assert.equal(p.getAttribute('aria-label'), 'Qwen 联网搜索');
  }
  // Icon re-render must not remove the state text node or desync aria.
  p.click();
  app.window.lucide.createIcons();
  assert.equal(state().textContent, '已开');
  assert.equal(armed(app), true);
  p.click();
  assert.equal(state().textContent, '已关');
  assert.equal(armed(app), false);
});

test('1.7.2 toggling web search off before sending produces an ordinary request without search params', async t => {
  const app = createApp({
    onRequest(req) {
      if (!req.url.endsWith('/chat/completions')) return;
      this.emit({ id: req.id, type: 'chunk', text: frame({ choices: [{ delta: { content: '普通回答' } }] }) + 'data: [DONE]\n\n' });
      this.emit({ id: req.id, type: 'end' });
    }
  });
  t.after(() => app.dom.window.close());
  await configure(app, { baseUrl: ORDINARY_BASE, model: ORDINARY_MODEL });
  pill(app).click();
  assert.equal(armed(app), true);
  assert.equal(pill(app).querySelector('.web-search-state').textContent, '已开');
  pill(app).click();
  assert.equal(armed(app), false);
  assert.equal(pill(app).querySelector('.web-search-state').textContent, '已关');

  await sendTurn(app, '关掉后发送');
  const reqs = completions(app);
  assert.equal(reqs.length, 1);
  const body = JSON.parse(reqs[0].body);
  assert.equal('enable_search' in body, false);
  assert.equal('include_tool_usage' in body, false);
  assert.equal('search_options' in body, false);
  assert.equal('webSearch' in reqs[0], false);
  assert.equal(saved(app).chats[0].messages[0].webSearch, undefined);
});
