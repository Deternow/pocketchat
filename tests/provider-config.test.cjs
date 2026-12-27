/* End-to-end DOM tests for version2 multi-source provider configuration.
 * Reuses the mobile.test.cjs jsdom + mock Android bridge structure (no private eval hooks). */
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
function createApp(options = {}) {
  const dom = new JSDOM(htmlSource, {
    runScripts: 'outside-only',
    pretendToBeVisual: true,
    url: 'https://app.local/index.html'
  });
  const { window } = dom;
  window.matchMedia = query => ({
    media: query, matches: query.includes('dark') ? false : false,
    addEventListener() {}, addListener() {}, removeEventListener() {}, removeListener() {}
  });
  window.confirm = () => true;
  window.alert = () => {};
  window.open = () => {};
  Object.defineProperty(window.navigator, 'clipboard', { value: { writeText: async () => {} }, configurable: true });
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
  const select = (id, value) => {
    const el = $(id);
    el.value = value;
    el.dispatchEvent(new window.Event('change', { bubbles: true }));
  };
  const click = id => $(id).click();
  const openSettings = () => {
    if (!$('settingsBackdrop').classList.contains('show')) { click('openSidebar'); click('sidebarSettings'); }
  };
  const saved = () => { window.onNativePersist(); return JSON.parse(mock.getState()); };
  return { dom, window, document: window.document, $, set, select, click, openSettings, saved, mock };
}
const provider = (id, name, baseUrl, apiKey, model, models = []) => ({
  id, name, baseUrl, apiKey, model, models, modelsBase: baseUrl
});
const sseFrames = chunks => chunks.map(c => 'data: ' + JSON.stringify(c) + '\n\n').join('') + 'data: [DONE]\n\n';
function echoResponse(app, text = '收到') {
  app.mock.onRequest = req => {
    if (req.url.endsWith('/chat/completions')) {
      app.mock.emit({ id: req.id, type: 'chunk', text: sseFrames([{ choices: [{ delta: { content: text } }] }]) });
      app.mock.emit({ id: req.id, type: 'end' });
    }
  };
}
function state2(providers, selectedId = providers[0].id, chats = []) {
  return { version: 2, settings: { systemPrompt: '', stream: true, customParams: false, temperature: '0.7', maxTokens: '', theme: 'system', selectedProviderId: selectedId }, providers, chats, activeId: chats[0]?.id || null };
}

test('version1 migration preserves old key and history in a named version2 provider', () => {
  const app = createApp({
    nativeState: {
      version: 1,
      settings: { baseUrl: 'https://old.example/v1', apiKey: 'sk-old-secret', model: 'old-model', models: ['old-model', 42], theme: 'dark' },
      chats: [{ id: 'c1', title: '旧对话', updatedAt: Date.now(), messages: [
        { id: 'm1', role: 'user', content: '问题' },
        { id: 'm2', role: 'assistant', content: '回答', pending: true }
      ] }],
      activeId: 'c1'
    }
  });
  const s = app.saved();
  assert.equal(s.version, 2);
  assert.equal(s.providers.length, 1);
  assert.equal(s.providers[0].apiKey, 'sk-old-secret');
  assert.equal(s.providers[0].baseUrl, 'https://old.example/v1');
  assert.equal(s.providers[0].model, 'old-model');
  assert.deepEqual(s.providers[0].models, ['old-model']);
  assert.equal(s.settings.selectedProviderId, s.providers[0].id);
  assert.equal(s.settings.theme, 'dark');
  assert.equal(s.chats[0].providerId, s.providers[0].id);
  assert.equal(s.chats[0].model, 'old-model');
  assert.equal(s.chats[0].messages[1].interrupted, true);
  assert.equal(app.$('modelPickerLabel').textContent, 'old-model');
  app.openSettings();
  assert.equal(app.$('apiBase').value, 'https://old.example/v1');
  assert.equal(app.$('apiKey').value, 'sk-old-secret');
  assert.equal(app.$('providerName').value, '来源 1');
  app.dom.window.close();
});

test('browser preview clears every provider key on load, rewrite and snapshot', () => {
  const localState = {
    version: 2,
    settings: { apiKey: 'sk-settings-leak', selectedProviderId: 'p1' },
    providers: [
      provider('p1', '来源 A', 'https://a.example/v1', 'sk-a-leak', 'm1'),
      provider('p2', '来源 B', 'https://b.example/v1', 'sk-b-leak', 'm2')
    ],
    chats: [], activeId: null
  };
  const app = createApp({ native: false, localState });
  const raw = app.window.localStorage.getItem('pocketchat-preview');
  assert.equal(raw.includes('sk-settings-leak'), false);
  assert.equal(raw.includes('sk-a-leak'), false);
  assert.equal(raw.includes('sk-b-leak'), false);
  assert.equal(JSON.parse(raw).providers.length, 2);
  app.openSettings();
  assert.equal(app.$('apiKey').value, '');
  app.set('apiKey', 'sk-new-browser-secret');
  app.click('saveSettings');
  const after = app.window.localStorage.getItem('pocketchat-preview');
  assert.equal(after.includes('sk-new-browser-secret'), false);
  assert.equal(JSON.parse(after).providers.every(p => p.apiKey === ''), true);
  assert.equal(JSON.parse(after).settings.apiKey, '');
  app.dom.window.close();
});

test('add, duplicate, delete work transactionally with independent ids and distinct names', () => {
  const app = createApp({ nativeState: state2([provider('p1', '主来源', 'https://a.example/v1', 'sk-a', 'm-a')]) });
  app.openSettings();
  assert.equal(app.$('providerSelect').options.length, 1);
  assert.equal(app.$('deleteProvider').disabled, true);
  assert.equal(app.$('providerName').value, '主来源');
  assert.equal(app.$('apiKey').value, 'sk-a');

  app.click('addProvider');
  assert.equal(app.$('providerSelect').options.length, 2);
  assert.equal(app.$('providerName').value, '来源 2');
  assert.equal(app.$('apiKey').value, '');
  app.set('apiBase', 'https://a.example/v1'); // same URL, different key must not merge
  app.set('apiKey', 'sk-b');
  app.set('modelInput', 'm-b');
  app.select('providerSelect', 'p1');
  assert.equal(app.$('providerName').value, '主来源');
  assert.equal(app.$('apiKey').value, 'sk-a', 'unsaved draft of p1 preserved');
  app.select('providerSelect', [...app.$('providerSelect').options].find(o => o.textContent.includes('来源 2')).value);
  assert.equal(app.$('apiKey').value, 'sk-b', 'unsaved draft of new provider preserved');

  app.click('duplicateProvider');
  assert.equal(app.$('providerSelect').options.length, 3);
  assert.equal(app.$('apiKey').value, 'sk-b', 'duplicate copies key');
  assert.match(app.$('providerName').value, /副本/);
  assert.notEqual(app.$('providerName').value, '来源 2');

  app.click('cancelSettings');
  assert.equal(app.saved().providers.length, 1, 'cancel discards all draft providers');
  assert.equal(app.$('apiKey').value, '', 'closeSettings clears key DOM');

  app.openSettings();
  app.click('duplicateProvider');
  app.click('saveSettings');
  const saved = app.saved();
  assert.equal(saved.providers.length, 2);
  assert.notEqual(saved.providers[0].id, saved.providers[1].id);
  assert.equal(saved.providers[0].apiKey, saved.providers[1].apiKey, 'duplicate may copy key');
  assert.notEqual(saved.providers[0].name, saved.providers[1].name);
  assert.equal(saved.settings.selectedProviderId, saved.providers[1].id);

  app.openSettings();
  app.click('deleteProvider');
  assert.equal(app.$('confirmBackdrop').classList.contains('show'), true);
  app.click('confirmOk');
  assert.equal(app.$('providerSelect').options.length, 1);
  assert.equal(app.$('deleteProvider').disabled, true);
  app.click('saveSettings');
  assert.equal(app.saved().providers.length, 1);
  app.dom.window.close();
});

test('settings validate every draft provider, cap name at 80 chars and default empty names', () => {
  const app = createApp({ nativeState: state2([
    provider('p1', 'A', 'https://a.example/v1', 'sk-a', 'm-a'),
    provider('p2', 'B', 'https://b.example/v1', 'sk-b', 'm-b')
  ]) });
  app.openSettings();
  app.click('addProvider');
  const newId = [...app.$('providerSelect').options].map(o => o.value).find(v => v !== 'p1' && v !== 'p2');
  app.set('providerName', 'x'.repeat(120));
  app.set('apiBase', 'https://c.example/v1');
  app.set('apiKey', 'sk-c');
  app.set('modelInput', 'm-c');
  app.click('saveSettings');
  assert.equal(app.saved().providers.length, 3);
  assert.equal(app.saved().providers.find(p => p.id === newId).name.length, 80);

  app.openSettings();
  app.select('providerSelect', 'p2');
  app.set('modelInput', '');
  app.click('saveSettings');
  assert.match(app.$('toast').textContent, /模型/);
  assert.equal(app.$('settingsBackdrop').classList.contains('show'), true);
  assert.equal(app.saved().providers.length, 3, 'failed validation does not commit');
  app.set('modelInput', 'm-b');
  app.set('apiBase', 'bad-url');
  app.click('saveSettings');
  assert.match(app.$('toast').textContent, /地址格式不正确/);
  assert.equal(app.saved().providers.length, 3);

  app.set('apiBase', 'https://b.example/v1');
  app.set('providerName', '    ');
  app.click('saveSettings');
  assert.equal(app.saved().providers.find(p => p.id === 'p2').name, '来源 2');
  app.dom.window.close();
});

test('model cache is isolated per source, invalidated on URL/key change and fetch guards stale responses', async () => {
  const pending = [];
  const app = createApp({
    nativeState: state2([
      provider('p1', 'A', 'https://a.example/v1', 'sk-a', 'm-a', ['m-a']),
      provider('p2', 'B', 'https://b.example/v1', 'sk-b', 'm-b', ['m-b'])
    ]),
    onRequest(req) {
      if (req.url.endsWith('/models')) pending.push(req);
    }
  });
  app.openSettings();
  app.select('providerSelect', 'p1');
  assert.deepEqual([...app.$('modelChips').querySelectorAll('button')].map(b => b.textContent), ['m-a']);
  app.select('providerSelect', 'p2');
  assert.deepEqual([...app.$('modelChips').querySelectorAll('button')].map(b => b.textContent), ['m-b']);
  assert.equal(app.$('apiKey').value, 'sk-b');

  app.click('fetchModels');
  await delay(20);
  assert.equal(pending.length, 1);
  assert.equal(pending[0].headers.Authorization, 'Bearer sk-b');
  assert.equal(pending[0].url, 'https://b.example/v1/models');

  // Switch source while p2's fetch is in flight; its response must be ignored.
  app.select('providerSelect', 'p1');
  app.click('fetchModels');
  await delay(20);
  assert.equal(pending.length, 2);
  assert.equal(pending[1].url, 'https://a.example/v1/models');
  app.mock.emit({ id: pending[0].id, type: 'response', status: 200, body: JSON.stringify({ data: [{ id: 'stale-model' }] }) });
  app.mock.emit({ id: pending[1].id, type: 'response', status: 200, body: JSON.stringify({ data: [{ id: 'fresh-a' }, { id: 'other-a' }] }) });
  await delay(30);
  assert.deepEqual([...app.$('modelChips').querySelectorAll('button')].map(b => b.textContent), ['fresh-a', 'other-a']);
  assert.equal(app.$('fetchResult').textContent.includes('stale-model'), false);
  assert.equal(app.$('fetchModels').disabled, false);

  // Changing key clears only this source's cache.
  app.set('apiKey', 'sk-a-rotated');
  assert.equal(app.$('modelChips').children.length, 0);
  assert.match(app.$('fetchResult').textContent, /重新获取模型/);
  app.select('providerSelect', 'p2');
  assert.deepEqual([...app.$('modelChips').querySelectorAll('button')].map(b => b.textContent), ['m-b'], 'p2 cache untouched');
  app.dom.window.close();
});

test('header and grouped picker reflect current chat with data-provider/data-pick and no key exposure', () => {
  const p1 = provider('p1', '来源 A', 'https://a.example/v1', 'sk-secret-a', 'gpt-4o', ['gpt-4o']);
  const p2 = provider('p2', '来源 B', 'https://b.example/v1', 'sk-secret-b', 'gpt-4o', ['gpt-4o', 'claude']);
  const chats = [
    { id: 'c1', title: '对话一', updatedAt: 200, messages: [{ id: 'm1', role: 'user', content: '一' }], providerId: 'p1', model: 'gpt-4o' },
    { id: 'c2', title: '对话二', updatedAt: 100, messages: [{ id: 'm2', role: 'user', content: '二' }], providerId: 'p2', model: 'claude' }
  ];
  const app = createApp({ nativeState: state2([p1, p2], 'p1', chats) });
  assert.equal(app.$('modelPickerLabel').textContent, 'gpt-4o');
  app.click('modelPicker');
  const html = app.$('pickerList').innerHTML;
  assert.equal(html.includes('sk-secret-a') || html.includes('sk-secret-b'), false);
  assert.match(html, /来源 A/);
  assert.match(html, /a\.example/);
  assert.match(html, /来源 B/);
  assert.match(html, /b\.example/);
  assert.equal(app.$('pickerList').querySelectorAll('[data-pick="gpt-4o"]').length, 2, 'same model name under two providers');
  const btn = [...app.$('pickerList').querySelectorAll('[data-pick]')].find(b => b.dataset.provider === 'p2' && b.dataset.pick === 'gpt-4o');
  btn.click();
  assert.equal(app.saved().chats.find(c => c.id === 'c1').providerId, 'p2');
  assert.equal(app.saved().chats.find(c => c.id === 'c1').model, 'gpt-4o');
  assert.equal(app.saved().chats.find(c => c.id === 'c2').providerId, 'p2');
  assert.equal(app.saved().chats.find(c => c.id === 'c2').model, 'claude', 'other chat keeps its own provider/model');
  app.dom.window.close();
});

test('new chats inherit default source; running request uses captured config and other chats can switch', async () => {
  const p1 = provider('p1', 'A', 'https://a.example/v1', 'sk-a', 'm1', ['m1']);
  const p2 = provider('p2', 'B', 'https://b.example/v1', 'sk-b', 'm2', ['m2']);
  let req = null;
  const app = createApp({
    nativeState: state2([p1, p2], 'p1'),
    onRequest(r) { if (r.url.endsWith('/chat/completions')) req = r; }
  });
  // New chat inherits selected default p1/m1.
  app.set('messageInput', '第一条');
  app.click('sendButton');
  await waitFor(() => !!req);
  assert.equal(req.url, 'https://a.example/v1/chat/completions');
  assert.equal(req.headers.Authorization, 'Bearer sk-a');
  assert.equal(JSON.parse(req.body).model, 'm1');
  assert.equal(app.$('modelPickerLabel').textContent, 'm1');

  // Currently generating chat cannot switch model; saving settings does not disturb its run.
  app.click('modelPicker');
  assert.equal(app.$('pickerBackdrop').classList.contains('show'), false);
  app.openSettings();
  app.select('providerSelect', 'p2');
  app.click('saveSettings');
  assert.equal(app.$('modelPickerLabel').textContent, 'm1');
  assert.equal(app.saved().settings.selectedProviderId, 'p2');
  app.mock.emit({ id: req.id, type: 'chunk', text: sseFrames([{ choices: [{ delta: { content: '完成' } }] }]) });
  app.mock.emit({ id: req.id, type: 'end' });
  await waitFor(() => app.$('sendButton').getAttribute('aria-label') === '发送');

  // A second chat created after the save inherits p2/m2.
  app.click('newChatTop');
  assert.equal(app.$('modelPickerLabel').textContent, 'm2');
  app.set('messageInput', '第二条');
  app.click('sendButton');
  await waitFor(() => app.mock.requests.length >= 2);
  const req2 = app.mock.requests[1];
  assert.equal(req2.url, 'https://b.example/v1/chat/completions');
  assert.equal(req2.headers.Authorization, 'Bearer sk-b');
  assert.equal(JSON.parse(req2.body).model, 'm2');
  app.mock.emit({ id: req2.id, type: 'chunk', text: sseFrames([{ choices: [{ delta: { content: '完成2' } }] }]) });
  app.mock.emit({ id: req2.id, type: 'end' });
  await waitFor(() => app.$('sendButton').getAttribute('aria-label') === '发送');
  app.dom.window.close();
});

test('deleting a source keeps chats but forces re-selection instead of sending history to default', async () => {
  const p1 = provider('p1', 'A', 'https://a.example/v1', 'sk-a', 'm1');
  const p2 = provider('p2', 'B', 'https://b.example/v1', 'sk-b', 'm2');
  const chats = [{ id: 'c1', title: '旧对话', updatedAt: Date.now(), messages: [{ id: 'm1', role: 'user', content: '机密' }], providerId: 'p2', model: 'm2' }];
  const app = createApp({ nativeState: state2([p1, p2], 'p1', chats) });
  echoResponse(app);
  app.openSettings();
  app.select('providerSelect', 'p2');
  app.click('deleteProvider');
  app.click('confirmOk');
  app.click('saveSettings');
  assert.equal(app.saved().providers.length, 1);
  assert.equal(app.saved().chats.length, 1, 'chat not deleted');
  assert.equal(app.$('modelPickerLabel').textContent, '选择模型');

  app.set('messageInput', '不能发给默认来源');
  app.click('sendButton');
  assert.equal(app.$('settingsBackdrop').classList.contains('show'), true, 'must prompt to pick a source');
  assert.match(app.$('toast').textContent, /重新选择来源/);
  assert.equal(app.mock.requests.length, 0, 'history must not be sent to default source');
  assert.equal(app.saved().chats[0].messages.length, 1, 'user message not appended');

  // Re-select via picker rebinds the chat to p1 and allows sending.
  app.click('cancelSettings');
  app.click('modelPicker');
  app.$('pickerList').querySelector('[data-pick]').click();
  assert.equal(app.saved().chats[0].providerId, 'p1');
  app.set('messageInput', '重新绑定后发送');
  app.click('sendButton');
  await waitFor(() => app.mock.requests.length === 1);
  assert.equal(app.mock.requests[0].headers.Authorization, 'Bearer sk-a');
  app.dom.window.close();
});

test('deleting an idle chat does not finalize the active running request', async () => {
  const p1 = provider('p1', 'A', 'https://a.example/v1', 'sk-a', 'm1');
  const chats = [
    { id: 'c1', title: '正在生成', updatedAt: 200, messages: [{ id: 'm1', role: 'user', content: '一' }], providerId: 'p1', model: 'm1' },
    { id: 'c2', title: '闲置对话', updatedAt: 100, messages: [], providerId: 'p1', model: 'm1' }
  ];
  let pendingReq = null;
  const app = createApp({
    nativeState: state2([p1], 'p1', chats),
    onRequest(req) { if (req.url.endsWith('/chat/completions')) pendingReq = req; }
  });
  app.set('messageInput', '继续生成');
  app.click('sendButton');
  await waitFor(() => !!pendingReq);
  assert.equal(app.$('sendButton').getAttribute('aria-label'), '停止生成');
  const del = app.document.querySelector('[data-delete="c2"]');
  del.click();
  app.click('confirmOk');
  assert.equal(app.$('sendButton').getAttribute('aria-label'), '停止生成', 'deleting another idle chat must not finalize active run');
  assert.equal(app.saved().chats.length, 1);
  app.mock.emit({ id: pendingReq.id, type: 'chunk', text: sseFrames([{ choices: [{ delta: { content: '仍在生成' } }] }]) });
  app.mock.emit({ id: pendingReq.id, type: 'end' });
  await waitFor(() => app.document.querySelector('.message.assistant .message-content')?.textContent.trim() === '仍在生成');
  app.dom.window.close();
});

test('saving settings without an intentional model change never overwrites a bound chat model', async () => {
  const p1 = provider('p1', 'A', 'https://a.example/v1', 'sk-a', 'm1', ['m1', 'm2']);
  const chats = [{ id: 'c1', title: '旧对话', updatedAt: 200,
    messages: [{ id: 'm1', role: 'user', content: '你好' }], providerId: 'p1', model: 'bound-m' }];
  const app = createApp({
    nativeState: state2([p1], 'p1', chats),
    onRequest(req) {
      if (req.url.endsWith('/models')) {
        this.emit({ id: req.id, type: 'response', status: 200,
          body: JSON.stringify({ data: [{ id: 'x1' }, { id: 'x2' }] }) });
      }
    }
  });
  // Plain settings save must not replace the chat's bound model with the default.
  app.click('openSidebar'); app.click('sidebarSettings');
  app.click('saveSettings');
  assert.equal(app.saved().chats[0].model, 'bound-m');
  app.click('openSidebar'); app.click('sidebarSettings');

  // Fetching a refreshed list auto-selects models[0] for the default input; that must not rebind the chat either.
  app.click('fetchModels');
  await waitFor(() => app.$('fetchResult').textContent.includes('获取到 2 个模型'));
  assert.equal(app.$('modelInput').value, 'x1', 'existing default-model refresh behavior preserved');
  app.click('saveSettings');
  assert.equal(app.saved().chats[0].model, 'bound-m', 'refreshed default model does not overwrite bound chat model');
  assert.equal(app.saved().providers[0].model, 'x1');

  // An explicit model change in settings still updates the chat that opened the dialog.
  app.click('openSidebar'); app.click('sidebarSettings');
  app.set('modelInput', 'x2');
  app.click('saveSettings');
  assert.equal(app.saved().chats[0].model, 'x2', 'intentional model change still applies');

  app.click('openSidebar'); app.click('sidebarSettings');
  app.$('modelChips').querySelector('[data-model="x1"]').click();
  app.click('saveSettings');
  assert.equal(app.saved().chats[0].model, 'x1', 'intentional chip selection still applies');
  app.dom.window.close();
});
