/* Regression coverage for real per-request token usage (SSE / nonstream / missing / compatibility / history). */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require(require.resolve('jsdom', {
  paths: [process.cwd(), path.join(process.env.USERPROFILE || process.env.HOME || '', '.workbuddy/binaries/node/workspace')]
}));

const ASSETS = path.join(__dirname, '..', 'app', 'src', 'main', 'assets');
const htmlSource = fs.readFileSync(path.join(ASSETS, 'index.html'), 'utf8');
const vendor = ['marked.min.js', 'purify.min.js', 'lucide.min.js']
  .map(f => fs.readFileSync(path.join(ASSETS, 'vendor', f), 'utf8'));
const coreSource = fs.readFileSync(path.join(ASSETS, 'core.js'), 'utf8');
const appSource = fs.readFileSync(path.join(ASSETS, 'app.js'), 'utf8');
const mockBridge = fs.readFileSync(path.join(__dirname, 'mock-native.js'), 'utf8');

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

function createApp(options = {}) {
  const dom = new JSDOM(htmlSource, {
    runScripts: 'outside-only', pretendToBeVisual: true, url: 'https://app.local/index.html'
  });
  const { window } = dom;
  window.matchMedia = query => ({
    media: query, matches: query.includes('dark') ? !!options.dark : false,
    addEventListener() {}, addListener() {}, removeEventListener() {}, removeListener() {}
  });
  window.confirm = () => true;
  window.alert = () => {};
  window.open = () => {};
  Object.defineProperty(window.navigator, 'clipboard', { value: { writeText: async () => {} }, configurable: true });
  window.eval(mockBridge);
  if (options.nativeState) window.__mock.setState(JSON.stringify(options.nativeState));
  if (options.onRequest) window.__mock.onRequest = options.onRequest;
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
  const mock = window.__mock;
  return { dom, window, document: window.document, $, set, click, mock };
}

function provider(id, name, baseUrl, apiKey, model, usageEnabled = true) {
  return { id, name, baseUrl, apiKey, model, models: [], modelsBase: baseUrl, usageEnabled };
}
function state2(providers, selectedId = providers[0].id, chats = []) {
  return {
    version: 2,
    settings: { systemPrompt: '', stream: true, customParams: false, temperature: '0.7', maxTokens: '', theme: 'system', selectedProviderId: selectedId },
    providers, chats, activeId: chats[0]?.id || null
  };
}
async function configure(app, overrides = {}) {
  app.click('openSidebar');
  app.click('sidebarSettings');
  if (overrides.stream === false) app.$('streamToggle').checked = false;
  if (overrides.usageEnabled === false) app.$('usageToggle').checked = false;
  app.set('apiBase', overrides.baseUrl ?? 'https://mock.example/v1');
  app.set('apiKey', overrides.apiKey ?? 'sk-usage');
  app.set('modelInput', overrides.model ?? 'm1');
  app.click('saveSettings');
  await delay(20);
}
const frame = obj => 'data: ' + JSON.stringify(obj) + '\n\n';
const saved = app => { app.window.onNativePersist(); return JSON.parse(app.mock.getState()); };
const completions = app => app.mock.requests.filter(r => r.url.endsWith('/chat/completions'));
const usageLine = app => app.document.querySelector('.message.assistant .usage-meta')?.textContent || '';

test('SSE final usage-only chunk with empty choices is captured, displayed and persisted', async t => {
  const app = createApp({
    onRequest(req) {
      if (!req.url.endsWith('/chat/completions')) return;
      this.emit({ id: req.id, type: 'chunk', text:
        frame({ choices: [{ delta: { content: '你好', reasoning_content: '思考' } }] }) +
        frame({ choices: [], usage: { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 } }) +
        'data: [DONE]\n\n' });
      this.emit({ id: req.id, type: 'end' });
    }
  });
  t.after(() => app.dom.window.close());
  await configure(app);
  app.set('messageInput', '统计用量');
  app.click('sendButton');
  await waitForFinal(app);
  const body = JSON.parse(completions(app)[0].body);
  assert.deepEqual(body.stream_options, { include_usage: true });
  assert.match(usageLine(app), /输入 11 · 输出 7 · 合计 18 tokens/);
  assert.deepEqual(saved(app).chats[0].messages.at(-1).usage, { input: 11, output: 7, total: 18 });
  assert.equal(app.document.querySelector('.message-error'), null);
});

test('SSE usage chunk delivered separately right before [DONE] is not finalized away', async t => {
  const app = createApp({
    onRequest(req) {
      if (!req.url.endsWith('/chat/completions')) return;
      this.emit({ id: req.id, type: 'chunk', text: frame({ choices: [{ delta: { content: '回答' } }] }) });
      setTimeout(() => this.emit({ id: req.id, type: 'chunk', text:
        frame({ choices: [], usage: { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 } }) }), 10);
      setTimeout(() => this.emit({ id: req.id, type: 'chunk', text: 'data: [DONE]\n\n' }), 20);
      setTimeout(() => this.emit({ id: req.id, type: 'end' }), 25);
    }
  });
  t.after(() => app.dom.window.close());
  await configure(app);
  app.set('messageInput', '分块用量');
  app.click('sendButton');
  await waitForFinal(app);
  assert.equal(app.document.querySelector('.message.assistant .message-content').textContent.trim(), '回答');
  assert.match(usageLine(app), /输入 3 · 输出 4 · 合计 7 tokens/);
});

test('non-stream JSON usage is captured and displayed', async t => {
  const app = createApp({
    onRequest(req) {
      if (!req.url.endsWith('/chat/completions')) return;
      this.emit({ id: req.id, type: 'response', status: 200, body: JSON.stringify({
        choices: [{ message: { content: '非流式回复' } }],
        usage: { prompt_tokens: 21, completion_tokens: 9, total_tokens: 30 }
      }) });
    }
  });
  t.after(() => app.dom.window.close());
  await configure(app, { stream: false });
  app.set('messageInput', '非流式');
  app.click('sendButton');
  await waitForFinal(app);
  assert.equal('stream_options' in JSON.parse(completions(app)[0].body), false);
  assert.match(usageLine(app), /输入 21 · 输出 9 · 合计 30 tokens/);
  assert.deepEqual(saved(app).chats[0].messages.at(-1).usage, { input: 21, output: 9, total: 30 });
});

test('missing or partial usage shows unavailable without fabricated numbers', async t => {
  const app = createApp({
    onRequest(req) {
      if (!req.url.endsWith('/chat/completions')) return;
      this.emit({ id: req.id, type: 'chunk', text: frame({ choices: [{ delta: { content: '没有用量' } }] }) + 'data: [DONE]\n\n' });
      this.emit({ id: req.id, type: 'end' });
    }
  });
  t.after(() => app.dom.window.close());
  await configure(app);
  app.set('messageInput', '缺用量');
  app.click('sendButton');
  await waitForFinal(app);
  assert.equal(usageLine(app), '用量不可用');
  assert.equal(saved(app).chats[0].messages.at(-1).usage, undefined);

  const partial = createApp({
    onRequest(req) {
      if (!req.url.endsWith('/chat/completions')) return;
      this.emit({ id: req.id, type: 'chunk', text:
        frame({ choices: [{ delta: { content: '部分用量' } }] }) +
        frame({ choices: [], usage: { prompt_tokens: 6, completion_tokens: 2 } }) + 'data: [DONE]\n\n' });
      this.emit({ id: req.id, type: 'end' });
    }
  });
  t.after(() => partial.dom.window.close());
  await configure(partial);
  partial.set('messageInput', '部分');
  partial.click('sendButton');
  await waitForFinal(partial);
  assert.match(usageLine(partial), /输入 6 · 输出 2 · 合计 不可用 tokens/);
  assert.deepEqual(saved(partial).chats[0].messages.at(-1).usage, { input: 6, output: 2, total: null });
});

test('explicit stream_options rejection before content retries once without it; ambiguous 400 never retries', async t => {
  let count = 0;
  const rejectBody = JSON.stringify({ error: { message: "Unsupported parameter: stream_options.include_usage" } });
  const app = createApp({
    onRequest(req) {
      if (!req.url.endsWith('/chat/completions')) return;
      count++;
      if (count === 1) {
        this.emit({ id: req.id, type: 'response', status: 400, body: rejectBody });
      } else {
        this.emit({ id: req.id, type: 'chunk', text: frame({ choices: [{ delta: { content: '兼容成功' } }] }) + 'data: [DONE]\n\n' });
        this.emit({ id: req.id, type: 'end' });
      }
    }
  });
  t.after(() => app.dom.window.close());
  await configure(app);
  app.set('messageInput', '兼容回退');
  app.click('sendButton');
  await waitForFinal(app);
  assert.equal(count, 2);
  assert.deepEqual(JSON.parse(completions(app)[0].body).stream_options, { include_usage: true });
  assert.equal('stream_options' in JSON.parse(completions(app)[1].body), false);
  assert.equal(app.document.querySelectorAll('.message.assistant').length, 1, 'retry reuses the same assistant node');
  assert.match(app.document.querySelector('.message.assistant .message-content').textContent, /兼容成功/);
  assert.equal(usageLine(app), '用量不可用');

  const ambiguous = createApp({
    onRequest(req) {
      this.emit({ id: req.id, type: 'response', status: 400, body: JSON.stringify({ error: { message: 'bad model' } }) });
    }
  });
  t.after(() => ambiguous.dom.window.close());
  await configure(ambiguous);
  ambiguous.set('messageInput', '模糊错误');
  ambiguous.click('sendButton');
  await waitForFinal(ambiguous);
  assert.equal(completions(ambiguous).length, 1, 'ambiguous failures must never be retried');
  assert.match(ambiguous.document.querySelector('.message-error').textContent, /bad model/);
});

test('explicit rejection after content or on 401 never retries', async t => {
  let count = 0;
  const app = createApp({
    onRequest(req) {
      count++;
      this.emit({ id: req.id, type: 'chunk', text: frame({ choices: [{ delta: { content: '已输出' } }] }) });
      this.emit({ id: req.id, type: 'response', status: 400, body: '{"error":{"message":"stream_options invalid"}}' });
    }
  });
  t.after(() => app.dom.window.close());
  await configure(app);
  app.set('messageInput', '内容后报错');
  app.click('sendButton');
  await waitFor(() => app.$('sendButton').getAttribute('aria-label') === '发送');
  assert.equal(count, 1, 'must not retry once content has started');

  const unauth = createApp({
    onRequest(req) {
      count++;
      this.emit({ id: req.id, type: 'response', status: 401, body: '{"error":{"message":"stream_options rejected"}}' });
    }
  });
  t.after(() => unauth.dom.window.close());
  await configure(unauth);
  unauth.set('messageInput', '401');
  unauth.click('sendButton');
  await waitForFinal(unauth);
  assert.equal(count, 2, 'one request for unauth app, total still 2');
});

test('per-source usage opt-out omits stream_options and is isolated across providers', async t => {
  const p1 = provider('p1', '来源 A', 'https://a.example/v1', 'sk-a', 'm1', false);
  const p2 = provider('p2', '来源 B', 'https://b.example/v1', 'sk-b', 'm2', true);
  const app = createApp({
    nativeState: state2([p1, p2], 'p1'),
    onRequest(req) {
      if (!req.url.endsWith('/chat/completions')) return;
      this.emit({ id: req.id, type: 'chunk', text:
        frame({ choices: [{ delta: { content: '回复' } }] }) +
        frame({ choices: [], usage: { prompt_tokens: 2, completion_tokens: 3, total_tokens: 5 } }) + 'data: [DONE]\n\n' });
      this.emit({ id: req.id, type: 'end' });
    }
  });
  t.after(() => app.dom.window.close());
  app.set('messageInput', 'A 关闭统计');
  app.click('sendButton');
  await waitForFinal(app);
  assert.equal('stream_options' in JSON.parse(completions(app)[0].body), false);
  // Real server-reported usage is still honored even when the source opted out of stream_options.
  assert.match(usageLine(app), /输入 2 · 输出 3 · 合计 5 tokens/);

  // Switch to B (usage enabled) within a fresh chat so its provider config is used.
  app.click('newChatTop');
  app.click('modelPicker');
  app.document.querySelector('[data-pick="m2"]').click();
  app.set('messageInput', 'B 开启统计');
  app.click('sendButton');
  await waitForFinal(app);
  assert.deepEqual(JSON.parse(completions(app)[1].body).stream_options, { include_usage: true });
  assert.match(usageLine(app), /输入 2 · 输出 3 · 合计 5 tokens/);
  assert.deepEqual(saved(app).chats.find(c => c.title === 'B 开启统计').messages.at(-1).usage, { input: 2, output: 3, total: 5 });
});

test('legacy history with media/attachments is migrated to text while usage is sanitized', () => {
  const legacy = {
    version: 2,
    settings: { selectedProviderId: 'p1', model: 'm1', apiKey: 'sk-old' },
    providers: [provider('p1', '来源', 'https://a.example/v1', 'sk-old', 'm1', false)],
    chats: [{ id: 'c1', title: '旧对话', updatedAt: Date.now(), providerId: 'p1', model: 'm1', messages: [
      { id: 'u1', role: 'user', content: [
        { type: 'text', text: '历史文本' },
        { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } }
      ], attachments: [{ kind: 'image', name: 'a.png' }], outputMode: 'image' },
      { id: 'a1', role: 'assistant', content: '历史回答', usage: { prompt_tokens: 9, completion_tokens: 4, total_tokens: 13 },
        media: { kind: 'video', status: 'succeeded', outputs: [] }, generatedFile: { name: 'x.json' } },
      { id: 'a2', role: 'assistant', content: '坏用量', usage: { prompt_tokens: 'oops', total_tokens: -3 } }
    ] }],
    activeId: 'c1'
  };
  const app = createApp({ nativeState: legacy });
  const s = saved(app);
  const msgs = s.chats[0].messages;
  assert.equal(msgs[0].content, '历史文本');
  assert.equal(msgs[0].attachments, undefined);
  assert.equal(msgs[0].outputMode, undefined);
  assert.equal(msgs[1].content, '历史回答');
  assert.deepEqual(msgs[1].usage, { input: 9, output: 4, total: 13 });
  assert.equal(msgs[1].media, undefined);
  assert.equal(msgs[1].generatedFile, undefined);
  assert.equal(msgs[2].usage, undefined);
  assert.match(app.document.querySelector('.message.assistant .usage-meta').textContent, /输入 9 · 输出 4 · 合计 13 tokens/);
  assert.equal(s.providers[0].usageEnabled, false);
  app.dom.window.close();
});

test('removed native bridge methods and UI controls are absent', () => {
  const app = createApp();
  for (const id of ['addAttachment', 'attachmentList', 'outputMode', 'mediaParams', 'mediaViewerBackdrop']) {
    assert.equal(app.$(id), null, id + ' must not exist');
  }
  for (const method of ['chooseFiles', 'saveTextFile', 'saveMedia', 'cacheMedia']) {
    assert.equal(app.window.Android[method], undefined, method + ' must not be exposed');
  }
  assert.equal(htmlSource.includes('media.js'), false);
  assert.equal(htmlSource.includes('CREATE_DOCUMENT') || htmlSource.includes('OPEN_DOCUMENT'), false);
  assert.ok(app.$('usageToggle'), 'per-source usage opt-out checkbox must exist');
  app.dom.window.close();
});
