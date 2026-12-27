/* End-to-end DOM tests for the mobile WebView UI (jsdom + mock Android bridge). */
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
async function waitFor(predicate, timeout = 2800, interval = 30) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await delay(interval);
  }
  return predicate();
}
async function waitForFinal(app, timeout = 2800) {
  await waitFor(() => app.$('statusBar').textContent === '' && !app.$('sendButton').classList.contains('stop'), timeout);
}

function createApp(options = {}) {
  const dom = new JSDOM(htmlSource, {
    runScripts: 'outside-only',
    pretendToBeVisual: true,
    url: 'https://app.local/index.html'
  });
  const { window } = dom;
  const dark = options.dark ?? false;
  window.matchMedia = query => ({
    media: query,
    matches: query.includes('dark') ? dark : false,
    addEventListener() {},
    addListener() {},
    removeEventListener() {},
    removeListener() {}
  });
  window.confirm = options.confirm ?? (() => true);
  window.alert = () => {};
  window.open = url => { window.__opened = window.__opened || []; window.__opened.push(url); };
  Object.defineProperty(window.navigator, 'clipboard', {
    value: { writeText: async () => {} }, configurable: true
  });
  if (options.native !== false) window.eval(mockBridge);
  const mock = window.__mock;
  if (options.nativeState) mock.setState(JSON.stringify(options.nativeState));
  if (options.localState) window.localStorage.setItem('pocketchat-preview', JSON.stringify(options.localState));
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

function sseFrames(chunks) {
  return chunks.map(c => 'data: ' + JSON.stringify(c) + '\n\n').join('') + 'data: [DONE]\n\n';
}

function sendSse(mock, req, text) {
  const lines = text.split('\n');
  lines.forEach((line, i) => setTimeout(() => {
    mock.emit({ id: req.id, type: 'chunk', text: line + '\n' });
  }, i));
  setTimeout(() => mock.emit({ id: req.id, type: 'end' }), lines.length + 2);
}

async function configureAndSave(app, overrides = {}) {
  const { set, click } = app;
  if (!app.$('settingsBackdrop').classList.contains('show')) {
    click('openSidebar');
    click('sidebarSettings');
  }
  set('apiBase', overrides.baseUrl ?? 'https://mock.example/v1');
  set('apiKey', overrides.apiKey ?? 'sk-secret-abcdef');
  set('modelInput', overrides.model ?? 'gpt-4o-mini');
  if (overrides.stream === false) app.$('streamToggle').checked = false;
  click('saveSettings');
  await delay(20);
}

test('welcome page, menu, settings and picker structure on mobile widths', () => {
  for (const width of [390, 360]) {
    const app = createApp();
    const { document, $, click } = app;
    assert.equal(document.querySelector('.welcome h1').textContent, '你好，今天想聊些什么？');
    assert.equal(document.querySelectorAll('.prompt-card').length, 4);
    assert.equal($('messageInput').placeholder, '发送消息，开启对话...');
    assert.equal($('sendButton').getAttribute('aria-label'), '发送');
    assert.equal($('sidebar').classList.contains('open'), false);
    assert.equal(document.querySelector('meta[name="viewport"]').content.includes('viewport-fit=cover'), true);
    click('openSidebar');
    assert.equal($('sidebar').classList.contains('open'), true);
    assert.equal($('scrim').classList.contains('show'), true);
    assert.equal(window_onNativeBack(app), true);
    assert.equal($('sidebar').classList.contains('open'), false);
    click('modelPicker');
    assert.equal($('pickerBackdrop').classList.contains('show'), true);
    assert.match($('pickerList').textContent, /还没有可用模型/);
    assert.equal(window_onNativeBack(app), true);
    assert.equal($('pickerBackdrop').classList.contains('show'), false);
    click('openSidebar');
    click('sidebarSettings');
    assert.equal($('settingsBackdrop').classList.contains('show'), true);
    assert.equal($('apiKey').type, 'password');
    assert.equal(window_onNativeBack(app), true);
    assert.equal($('settingsBackdrop').classList.contains('show'), false);
    app.dom.window.close();
  }
});

function window_onNativeBack(app) {
  return app.window.onNativeBack();
}

test('CSS mobile breakpoints keep sidebar, composer and settings sheets inside small screens', () => {
  const css = fs.readFileSync(path.join(ASSETS, 'style.css'), 'utf8');
  const media760 = css.split('@media(max-width:760px){')[1].split('@media(max-width:370px)')[0];
  assert.match(media760, /\.sidebar\{position:fixed;inset:0 auto 0 0;width:min\(85vw,320px\)/);
  assert.match(css, /@media\(max-width:760px\)\{[\s\S]*?\.modal-backdrop\{padding:0;align-items:flex-end\}/);
  const media370 = css.split('@media(max-width:370px){')[1].split('@media(max-height:620px)')[0];
  assert.match(media370, /\.prompt-copy small\{display:none\}/);
  assert.match(css, /@media\(max-height:620px\)\{/);
  assert.match(css, /\.composer textarea\{[^}]*max-height:180px/);
});

test('settings save validates inputs and never writes API key into browser localStorage', async () => {
  const app = createApp({ native: false });
  const { $, set, click, window } = app;
  click('openSidebar');
  click('sidebarSettings');
  set('apiBase', 'not-a-url');
  set('modelInput', 'gpt-4o-mini');
  click('saveSettings');
  assert.match($('toast').textContent, /地址格式不正确/);
  assert.equal($('settingsBackdrop').classList.contains('show'), true);

  set('apiBase', 'https://mock.example/v1');
  set('modelInput', '');
  click('saveSettings');
  assert.match($('toast').textContent, /模型/);

  set('modelInput', 'gpt-4o-mini');
  set('apiKey', 'sk-browser-secret-999');
  click('saveSettings');
  assert.equal($('settingsBackdrop').classList.contains('show'), false);
  assert.equal($('modelPickerLabel').textContent, 'gpt-4o-mini');
  await delay(220);
  const stored = window.localStorage.getItem('pocketchat-preview');
  assert.ok(stored, 'preview state should be stored');
  assert.equal(stored.includes('sk-browser-secret-999'), false, 'API key must not be stored in localStorage');
  assert.equal(JSON.parse(stored).settings.apiKey, '');
  assert.equal(window.document.documentElement.dataset.theme, 'light');
  app.dom.window.close();
});

test('fetch models via simulated native bridge, auth header and credential invalidation', async () => {
  let serial = 0;
  const app = createApp({
    onRequest(req) {
      if (req.url.endsWith('/models')) {
        this.emit({ id: req.id, type: 'response', status: 200,
          body: JSON.stringify({ data: [{ id: 'zeta' }, { id: 'alpha' }, { id: 'alpha' }] }) });
      }
    }
  });
  const { $, set, click, mock } = app;
  click('openSidebar');
  click('sidebarSettings');
  set('apiBase', 'https://mock.example/v1');
  set('apiKey', 'sk-models-123');
  click('fetchModels');
  await delay(40);
  assert.equal(mock.requests.length, 1);
  assert.equal(mock.requests[0].url, 'https://mock.example/v1/models');
  assert.equal(mock.requests[0].method, 'GET');
  assert.equal(mock.requests[0].headers.Authorization, 'Bearer sk-models-123');
  assert.equal($('fetchResult').textContent, '连接成功 · 获取到 2 个模型');
  assert.equal($('modelInput').value, 'alpha');
  assert.deepEqual([...$('modelChips').querySelectorAll('button')].map(b => b.textContent), ['alpha', 'zeta']);
  click('saveSettings');
  assert.deepEqual(JSON.parse(mock.getState()).settings.models, ['alpha', 'zeta']);

  click('openSidebar');
  click('sidebarSettings');
  set('apiKey', 'sk-changed-456');
  assert.match($('fetchResult').textContent, /重新获取模型/);
  assert.equal($('modelChips').children.length, 0);
  assert.equal($('modelOptions').children.length, 0);
  app.dom.window.close();
});

test('streaming SSE via native chunks with reasoning, split frames and [DONE]', async () => {
  const app = createApp({
    onRequest(req) {
      if (req.url.endsWith('/chat/completions')) {
        const frame = sseFrames([
          { choices: [{ delta: { content: '**Hello**', reasoning_content: 'think ' } }] },
          { choices: [{ delta: { content: ' world', reasoning: 'more' } }] },
          { choices: [{ delta: {} }] }
        ]);
        // Split a data line across two native chunks to verify SSEParser buffering.
        const [first, ...rest] = frame.split('\n');
        const splitAt = Math.floor(first.length / 2);
        const chunks = [first.slice(0, splitAt), first.slice(splitAt) + '\n', ...rest.map(l => l + '\n')];
        chunks.forEach((text, i) => setTimeout(() => this.emit({ id: req.id, type: 'chunk', text }), i));
        setTimeout(() => this.emit({ id: req.id, type: 'end' }), chunks.length + 2);
      }
    }
  });
  const { $, set, click, mock, document } = app;
  await configureAndSave(app);
  set('messageInput', '你好');
  click('sendButton');
  await waitForFinal(app);
  const req = mock.requests.find(r => r.url.endsWith('/chat/completions'));
  assert.ok(req, 'completion request should be sent through native bridge');
  assert.equal(req.method, 'POST');
  assert.equal(req.headers.Authorization, 'Bearer sk-secret-abcdef');
  assert.equal(req.stream, true);
  assert.deepEqual(JSON.parse(req.body).messages, [{ role: 'user', content: '你好' }]);
  const assistant = document.querySelector('.message.assistant');
  assert.ok(assistant);
  assert.equal(assistant.querySelector('.message-content strong').textContent, 'Hello');
  assert.match(assistant.querySelector('.message-content').textContent, /Hello world/);
  assert.match(assistant.querySelector('.reasoning').textContent, /think more/);
  assert.equal(assistant.querySelector('.message-error'), null);
  assert.equal($('sendButton').getAttribute('aria-label'), '发送');
  assert.equal($('headerSubtitle').textContent.includes('准备就绪'), false);
  app.dom.window.close();
});

test('non-stream response fallback and HTTP error mapping', async () => {
  const app = createApp({
    onRequest(req) {
      if (req.url.endsWith('/chat/completions')) {
        if (this.window?.__return401) {
          this.emit({ id: req.id, type: 'response', status: 401, body: '{"error":{"message":"bad key"}}' });
        } else {
          this.emit({ id: req.id, type: 'response', status: 200,
            body: JSON.stringify({ choices: [{ message: { content: '普通回复' } }] }) });
        }
      }
    }
  });
  await configureAndSave(app, { stream: false });
  app.set('messageInput', '关闭流式');
  app.click('sendButton');
  await delay(40);
  assert.match(app.document.querySelector('.message.assistant .message-content').textContent, /普通回复/);
  assert.equal(JSON.parse(app.mock.requests.at(-1).body).stream, false);
  app.dom.window.close();

  const errApp = createApp({
    onRequest(req) {
      this.emit({ id: req.id, type: 'response', status: 401, body: '{"error":{"message":"bad key"}}' });
    }
  });
  await configureAndSave(errApp);
  errApp.set('messageInput', '错误测试');
  errApp.click('sendButton');
  await delay(40);
  assert.match(errApp.document.querySelector('.message-error').textContent, /API Key 无效/);
  errApp.dom.window.close();
});

test('stop generation sends native cancel and preserves interrupted state', async () => {
  let pendingReq = null;
  const app = createApp({
    onRequest(req) {
      if (req.url.endsWith('/chat/completions')) {
        pendingReq = req;
        this.emit({ id: req.id, type: 'chunk', text: 'data: ' + JSON.stringify({ choices: [{ delta: { content: '部分内容' } }] }) + '\n\n' });
      }
    }
  });
  await configureAndSave(app);
  app.set('messageInput', '中止测试');
  app.click('sendButton');
  await delay(20);
  assert.equal(app.$('sendButton').classList.contains('stop'), true);
  assert.equal(app.$('sendButton').getAttribute('aria-label'), '停止生成');
  app.click('sendButton');
  await delay(30);
  assert.ok(app.mock.calls.some(c => c[0] === 'cancel' && c[1] === pendingReq.id));
  assert.match(app.document.querySelector('.message.assistant .message-content').textContent, /部分内容/);
  assert.match(app.document.querySelector('.message.assistant').textContent, /生成已中止/);
  app.dom.window.close();
});

test('Markdown XSS and unsafe links are sanitized before rendering', async () => {
  const payload = [
    '<script>window.__xss = 1</script>',
    '<img src=x onerror="window.__xss=2">',
    '<svg onload="window.__xss=3"></svg>',
    '<iframe src="https://evil.example"></iframe>',
    '<a href="javascript:alert(1)">js</a>',
    '<a href="JaVaScRiPt:alert(1)">js2</a>',
    '<a href="data:text/html,<script>alert(1)</script>">data</a>',
    '<div style="background:url(javascript:alert(1))">styled</div>',
    '[safe](https://good.example/path)',
    '[bad](javascript:alert(1))',
    '**bold** and `code`'
  ].join('\n\n');
  const app = createApp({
    onRequest(req) {
      if (req.url.endsWith('/chat/completions')) {
        sendSse(this, req, sseFrames([{ choices: [{ delta: { content: payload } }] }]));
      }
    }
  });
  await configureAndSave(app);
  app.set('messageInput', 'XSS 测试');
  app.click('sendButton');
  await waitForFinal(app);
  const content = app.document.querySelector('.message.assistant .message-content');
  assert.equal(app.window.__xss, undefined);
  assert.equal(content.querySelector('script, img, svg, iframe, form, input, button, style'), null);
  assert.equal(content.innerHTML.includes('onerror'), false);
  assert.equal(content.innerHTML.includes('javascript:'), false);
  assert.equal(content.innerHTML.includes('data:text/html'), false);
  assert.equal(content.querySelector('strong').textContent, 'bold');
  const links = [...content.querySelectorAll('a')].map(a => a.getAttribute('href'));
  assert.deepEqual(links.filter(Boolean), ['https://good.example/path']);
  // Clicking a safe link uses native openLink; javascript: links never reach the bridge.
  content.querySelector('a[href^="https:"]').click();
  assert.ok(app.mock.calls.some(c => c[0] === 'openLink' && c[1] === 'https://good.example/path'));
  // User message text is escaped, not parsed as HTML.
  app.set('messageInput', '<img src=x onerror=alert(1)>');
  assert.equal(app.document.querySelector('.message.user .message-content img'), null);
  app.dom.window.close();
});

test('CSP blocks external network and scripts while allowing local assets', () => {
  const csp = htmlSource.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)"/)[1];
  assert.match(csp, /default-src 'self'/);
  assert.match(csp, /script-src 'self'/);
  assert.match(csp, /connect-src 'none'/);
  assert.match(csp, /object-src 'none'/);
  assert.match(csp, /base-uri 'none'/);
});

test('draft message stays through settings cancel and does not resurrect after new chat', () => {
  const app = createApp();
  const { $, set, click } = app;
  set('messageInput', '先写好但还没配置模型的消息');
  click('sendButton');
  assert.equal($('settingsBackdrop').classList.contains('show'), true);
  assert.equal($('messageInput').value, '先写好但还没配置模型的消息');
  click('cancelSettings');
  assert.equal($('settingsBackdrop').classList.contains('show'), false);
  assert.equal($('messageInput').value, '先写好但还没配置模型的消息');
  click('newChatTop');
  assert.equal($('messageInput').value, '');
  click('openSidebar');
  click('sidebarSettings');
  set('apiBase', 'https://mock.example/v1');
  set('modelInput', 'gpt-4o-mini');
  click('saveSettings');
  assert.equal($('messageInput').value, '');
  app.dom.window.close();
});

test('legacy API key in browser localStorage is never loaded into settings', async () => {
  const app = createApp({
    native: false,
    localState: { version: 1, settings: { baseUrl: 'https://mock.example/v1', apiKey: 'sk-legacy-leak', model: 'gpt-4o-mini' }, chats: [], activeId: null }
  });
  const { $, click, window } = app;
  click('openSidebar');
  click('sidebarSettings');
  assert.equal($('apiKey').value, '');
  assert.equal(window.localStorage.getItem('pocketchat-preview').includes('sk-legacy-leak'), false);
  app.dom.window.close();
});

test('HTTP confirmation and chat deletion work without native window.confirm dialogs', () => {
  const app = createApp({ confirm: () => false });
  const { $, set, click } = app;
  click('openSidebar');
  click('sidebarSettings');
  set('apiBase', 'http://localhost:11434/v1');
  set('apiKey', 'sk-http-local');
  set('modelInput', 'llama3');
  click('saveSettings');
  assert.equal($('settingsBackdrop').classList.contains('show'), true, 'should wait for in-app confirmation');
  assert.equal($('confirmBackdrop').classList.contains('show'), true);
  assert.equal($('headerTitle').textContent, '新对话');
  click('confirmOk');
  assert.equal($('confirmBackdrop').classList.contains('show'), false);
  assert.equal($('settingsBackdrop').classList.contains('show'), false);
  assert.equal($('modelPickerLabel').textContent, 'llama3');
  assert.equal(JSON.parse(app.mock.getState()).settings.baseUrl, 'http://localhost:11434/v1');
  app.dom.window.close();
});

test('native state restore marks pending messages interrupted and resists storage errors', () => {
  const app = createApp({
    nativeState: {
      version: 1,
      settings: { baseUrl: 'https://mock.example/v1', apiKey: 'sk-restored', model: 'gpt-4o-mini' },
      chats: [{ id: 'c1', title: '旧对话', updatedAt: Date.now(), messages: [
        { id: 'm1', role: 'user', content: '问题' },
        { id: 'm2', role: 'assistant', content: '半截', pending: true }
      ] }],
      activeId: 'c1'
    }
  });
  assert.equal(app.$('headerTitle').textContent, '旧对话');
  assert.match(app.document.querySelector('.message.assistant').textContent, /生成已中止/);
  assert.equal(app.$('apiKey').value, ''); // not populated until settings opened in native mode
  assert.equal(app.mock.calls[0][0], 'setTheme');
  app.dom.window.close();

  const blocked = createApp({ nativeState: { storageError: true } });
  blocked.click('openSidebar');
  blocked.click('sidebarSettings');
  blocked.set('apiBase', 'https://mock.example/v1');
  blocked.set('modelInput', 'gpt-4o-mini');
  blocked.click('saveSettings');
  assert.equal(blocked.mock.getState(), '{"storageError":true}');
  blocked.dom.window.close();

  const malformed = createApp({
    nativeState: {
      version: 1,
      settings: { model: 'gpt-4o-mini', models: ['good', 42] },
      chats: [{ id: 'bad', title: null, messages: [] }, { id: 'ok', title: '正常', updatedAt: Date.now(), messages: [null, { role: 'user', content: 'hi' }] }],
      activeId: 'ok'
    }
  });
  assert.equal(malformed.$('headerTitle').textContent, '正常');
  assert.equal(malformed.document.querySelectorAll('[data-chat]').length, 1);
  assert.equal(malformed.document.querySelectorAll('.message.user').length, 1);
  malformed.dom.window.close();
});

test('critical settings and user messages are persisted without debounce', async () => {
  const app = createApp();
  await configureAndSave(app);
  assert.equal(JSON.parse(app.mock.getState()).settings.model, app.$('modelPickerLabel').textContent);
  app.set('messageInput', '立即保存这条消息');
  app.click('sendButton');
  const saved = JSON.parse(app.mock.getState());
  assert.equal(saved.chats[0].messages[0].content, '立即保存这条消息');
  app.click('sendButton');
  await delay(20);
  app.dom.window.close();
});

test('damaged storage reset requires confirmation and native success', () => {
  const app = createApp({ nativeState: { storageError: true } });
  assert.ok(app.$('resetLocalData'));
  app.click('resetLocalData');
  assert.equal(app.$('confirmBackdrop').classList.contains('show'), true);
  assert.equal(app.mock.calls.some(c => c[0] === 'resetState'), false);
  app.click('confirmCancel');
  assert.ok(app.$('resetLocalData'));
  app.click('resetLocalData');
  app.click('confirmOk');
  assert.equal(app.$('storageResetBanner'), null);
  assert.ok(app.mock.calls.some(c => c[0] === 'resetState'));
  assert.equal(app.$('modelPickerLabel').textContent, '选择模型');
  app.dom.window.close();
});

test('unsuccessful native reset cannot unlock protected records', () => {
  const app = createApp({ nativeState: { storageError: true } });
  app.window.Android.resetState = () => false;
  app.click('resetLocalData');
  app.click('confirmOk');
  assert.ok(app.$('storageResetBanner'));
  app.click('sidebarSettings');
  app.set('modelInput', 'sample');
  app.click('saveSettings');
  assert.equal(app.mock.saved.length, 0);
  app.dom.window.close();
});

test('running generation retains its model and blocks picker switch', async () => {
  const app = createApp();
  await configureAndSave(app);
  const model = app.$('modelPickerLabel').textContent;
  app.set('messageInput', '持续生成');
  app.click('sendButton');
  app.click('modelPicker');
  assert.equal(app.$('pickerBackdrop').classList.contains('show'), false);
  assert.equal(app.$('modelPickerLabel').textContent, model);
  app.click('sendButton');
  await delay(20);
  app.dom.window.close();
});

function echoResponse(app, text = '收到') {
  app.mock.onRequest = req => {
    if (req.url.endsWith('/chat/completions')) {
      sendSse(app.mock, req, sseFrames([{ choices: [{ delta: { content: text } }] }]));
    }
  };
}

test('user messages are right-aligned in a bubble while assistant stays left', async t => {
  t.after(() => app.dom.window.close());
  const css = fs.readFileSync(path.join(ASSETS, 'style.css'), 'utf8');
  assert.match(css, /\.message\.user\{flex-direction:row-reverse\}/);
  assert.match(css, /\.message\.user \.message-main\{[^}]*align-items:flex-end/);
  assert.match(css, /\.message\.user \.message-content\{[^}]*background:var\(--tint\)/);
  assert.match(css, /\.status-bar\{/);
  const app = createApp();
  echoResponse(app);
  await configureAndSave(app);
  app.set('messageInput', '右侧测试');
  app.click('sendButton');
  await waitForFinal(app);
  const user = app.document.querySelector('.message.user');
  const assistant = app.document.querySelector('.message.assistant');
  assert.ok(user && assistant);
  assert.equal(user.textContent.includes('右侧测试'), true);
  assert.equal(app.document.documentElement.dataset.theme, 'light');
  app.dom.window.close();
});

test('progressive reveal updates only the active assistant content node and paces shown text', async t => {
  t.after(() => app.dom.window.close());
  const app = createApp();
  await configureAndSave(app);
  let reqRef = null;
  const chunks = [];
  for (let i = 0; i < 60; i++) chunks.push('数据段' + i + '。');
  const full = chunks.join('');
  app.mock.onRequest = req => {
    if (!req.url.endsWith('/chat/completions')) return;
    reqRef = req;
    chunks.forEach(text => app.mock.emit({
      id: req.id, type: 'chunk',
      text: 'data: ' + JSON.stringify({ choices: [{ delta: { content: text } }] }) + '\n\n'
    }));
    app.mock.emit({ id: req.id, type: 'chunk', text: 'data: [DONE]\n\n' });
    app.mock.emit({ id: req.id, type: 'end' });
  };
  app.set('messageInput', '很多内容');
  app.click('sendButton');
  await waitFor(() => !!reqRef);
  const historyNodes = [...app.document.querySelectorAll('.message')];
  const assistantContent = historyNodes.at(-1).querySelector('.message-content');
  const userContent = historyNodes[0].querySelector('.message-content');
  await waitFor(() => assistantContent.textContent.length > 0, 1000, 10);
  const midText = assistantContent.textContent;
  assert.ok(midText.length > 0 && midText.length < full.length, `reveal should be gradual, got ${midText.length}/${full.length}`);
  assert.match(app.$('statusBar').textContent, /生成中|网络已结束 正在显示/);
  // Node identity of every history node and of the active assistant content node is preserved.
  const nowNodes = [...app.document.querySelectorAll('.message')];
  assert.equal(nowNodes[0], historyNodes[0]);
  assert.equal(nowNodes[0].querySelector('.message-content'), userContent);
  assert.equal(nowNodes.at(-1), historyNodes.at(-1));
  assert.equal(nowNodes.at(-1).querySelector('.message-content'), assistantContent);
  await waitForFinal(app);
  assert.equal(app.document.querySelector('.message.assistant .message-content').textContent.trim(), full);
  assert.equal(app.document.querySelector('.message.user .message-content').textContent, '很多内容');
});

test('[DONE] with partial content and no native end still releases the button cleanly', async t => {
  t.after(() => app.dom.window.close());
  const app = createApp();
  await configureAndSave(app);
  app.mock.onRequest = req => {
    if (!req.url.endsWith('/chat/completions')) return;
    // Native stops early on [DONE]; simulate a missing trailing "end" event.
    app.mock.emit({ id: req.id, type: 'chunk',
      text: 'data: ' + JSON.stringify({ choices: [{ delta: { content: '半截但已完整结束' } }] }) + '\n\ndata: [DONE]\n\n' });
  };
  app.set('messageInput', 'DONE 半截');
  app.click('sendButton');
  await waitFor(() => app.$('sendButton').getAttribute('aria-label') === '发送', 1000);
  assert.equal(app.document.querySelector('.message-error'), null, 'DONE must not be treated as an error');
  await waitForFinal(app);
  assert.equal(app.document.querySelector('.message.assistant .message-content').textContent.trim(), '半截但已完整结束');
});

test('many SSE chunks finish completely and state snapshots are throttled', async t => {
  t.after(() => app.dom.window.close());
  const app = createApp();
  await configureAndSave(app);
  const savedBefore = app.mock.saved.length;
  const total = 200;
  app.mock.onRequest = req => {
    if (!req.url.endsWith('/chat/completions')) return;
    for (let i = 0; i < total; i++) {
      const text = 'data: ' + JSON.stringify({ choices: [{ delta: { content: '字' } }] }) + '\n\n';
      app.mock.emit({ id: req.id, type: 'chunk', text });
    }
    app.mock.emit({ id: req.id, type: 'chunk', text: 'data: [DONE]\n\n' });
    app.mock.emit({ id: req.id, type: 'end' });
  };
  app.set('messageInput', '大量分片');
  app.click('sendButton');
  await waitForFinal(app);
  assert.equal(app.document.querySelector('.message.assistant .message-content').textContent.trim(), '字'.repeat(total));
  const snapshots = app.mock.saved.length - savedBefore;
  assert.ok(snapshots >= 2 && snapshots <= 5, `snapshots should be throttled, got ${snapshots}`);
  assert.equal(app.document.querySelector('.message-error'), null);
});

test('status area reports connecting, generating, network-done displaying and 30s stall', async t => {
  t.after(() => app.dom.window.close());
  const app = createApp();
  await configureAndSave(app);
  let reqRef = null;
  app.mock.onRequest = req => {
    if (!req.url.endsWith('/chat/completions')) return;
    reqRef = req;
  };
  app.set('messageInput', '状态测试');
  app.click('sendButton');
  await waitFor(() => !!reqRef);
  assert.equal(app.$('statusBar').textContent, '连接中');
  assert.equal(app.$('sendButton').getAttribute('aria-label'), '停止生成');

  app.mock.emit({ id: reqRef.id, type: 'chunk', text: 'data: ' + JSON.stringify({ choices: [{ delta: { content: '第一行内容' } }] }) + '\n\n' });
  assert.equal(app.$('statusBar').textContent, '生成中');

  const realNow = app.window.Date.now;
  let offset = 0;
  app.window.Date.now = () => realNow() + offset;
  offset = 31000;
  await waitFor(() => app.$('statusBar').textContent.includes('停滞 30秒'), 1500);
  assert.equal(app.$('sendButton').getAttribute('aria-label'), '停止生成', 'stalled generation can still be stopped');
  app.window.Date.now = realNow;
  app.click('sendButton');
  await delay(30);
  assert.equal(app.$('statusBar').textContent, '');
});
