/* End-to-end DOM tests for per-provider model preselection (all / selected-only mode). */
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
  const select = (id, value) => {
    const el = $(id);
    el.value = value;
    el.dispatchEvent(new window.Event('change', { bubbles: true }));
  };
  const click = id => $(id).click();
  const openSettings = () => { if (!$('settingsBackdrop').classList.contains('show')) { click('openSidebar'); click('sidebarSettings'); } };
  const saved = () => { window.onNativePersist(); return JSON.parse(mock.getState()); };
  const mode = () => $('modelFilterMode').querySelector('[aria-pressed="true"]').dataset.mode;
  const checkRows = () => [...$('modelCheckList').querySelectorAll('[data-select-model]')];
  const checkModel = (name, checked = true) => {
    const row = checkRows().find(r => r.dataset.selectModel === name);
    assert.ok(row, 'checkbox for ' + name + ' should exist');
    row.checked = checked;
    row.dispatchEvent(new window.Event('change', { bubbles: true }));
    return row;
  };
  const chips = () => [...$('modelChips').querySelectorAll('[data-model]')].map(b => b.dataset.model);
  const pickerModels = providerId => [...$('pickerList').querySelectorAll('[data-pick]')]
    .filter(b => b.dataset.provider === providerId).map(b => b.dataset.pick);
  return { dom, window, document: window.document, $, set, select, click, openSettings, saved, mock, mode, checkRows, checkModel, chips, pickerModels };
}
const provider = (id, name, baseUrl, apiKey, model, models = [], extras = {}) => ({
  id, name, baseUrl, apiKey, model, models, modelsBase: baseUrl, ...extras
});
function state2(providers, selectedId = providers[0].id, chats = []) {
  return { version: 2, settings: { systemPrompt: '', stream: true, customParams: false, temperature: '0.7', maxTokens: '', theme: 'system', selectedProviderId: selectedId }, providers, chats, activeId: chats[0]?.id || null };
}

test('legacy and version-1 data default to all mode with an explicit empty checked list', () => {
  const app = createApp({
    nativeState: {
      version: 1,
      settings: { baseUrl: 'https://a.example/v1', apiKey: 'sk-old', model: 'm1', models: ['m1', 'm2'] },
      chats: [], activeId: null
    }
  });
  const p = app.saved().providers[0];
  assert.equal(p.modelFilterMode, 'all');
  assert.deepEqual(p.selectedModels, []);
  assert.equal(app.saved().settings.modelFilterMode, 'all');
  assert.deepEqual(app.saved().settings.selectedModels, []);
  app.openSettings();
  assert.equal(app.mode(), 'all');
  assert.equal(app.$('modelFilterMode').querySelector('[data-mode="all"]').getAttribute('aria-pressed'), 'true');
  assert.equal(app.$('modelFilterMode').querySelector('[data-mode="selected"]').getAttribute('aria-pressed'), 'false');
  assert.deepEqual(app.chips(), ['m1', 'm2']);
  assert.deepEqual(app.checkRows().map(r => r.dataset.selectModel), ['m1', 'm2']);
  assert.ok(app.checkRows().every(r => r.checked === false), 'legacy data must not auto-check models');
  app.click('modelPicker');
  assert.deepEqual(app.pickerModels(p.id), ['m1', 'm2']);
  app.dom.window.close();
});

test('checking models then saving takes effect in picker without manually switching mode (v1.6.1 regression)', () => {
  const app = createApp({
    nativeState: {
      version: 2,
      settings: { systemPrompt: '', stream: true, customParams: false, temperature: '0.7', maxTokens: '', theme: 'system', selectedProviderId: 'p1' },
      providers: [provider('p1', 'A', 'https://a.example/v1', 'sk-a', 'm1', ['m1', 'm2', 'm3'])],
      chats: [], activeId: null
    }
  });
  app.click('modelPicker');
  assert.deepEqual(app.pickerModels('p1'), ['m1', 'm2', 'm3'], 'legacy all-mode source shows all models initially');
  app.click('closePicker');

  app.openSettings();
  assert.equal(app.mode(), 'all', 'UI defaults to all mode');
  app.checkModel('m1', true);
  assert.equal(app.mode(), 'selected', 'checking a model switches to selected mode automatically');
  app.checkModel('m3', true);
  assert.deepEqual(app.chips(), ['m1', 'm3']);
  app.click('saveSettings');
  const saved = app.saved();
  assert.equal(saved.providers[0].modelFilterMode, 'selected');
  assert.deepEqual(saved.providers[0].selectedModels, ['m1', 'm3']);
  assert.deepEqual(saved.providers[0].models, ['m1', 'm2', 'm3'], 'full cache preserved');

  app.click('modelPicker');
  assert.deepEqual(app.pickerModels('p1'), ['m1', 'm3'], 'picker shows only checked models without manual mode switch');
  app.dom.window.close();
});

test('mode and checked preferences are per provider id, independent even for same base with different keys', () => {
  const p1 = provider('p1', 'A', 'https://same.example/v1', 'sk-a', 'm1', ['m1', 'm2'],
    { modelFilterMode: 'selected', selectedModels: ['m1'] });
  const p2 = provider('p2', 'B', 'https://same.example/v1', 'sk-b', 'm2', ['m1', 'm2'],
    { modelFilterMode: 'all', selectedModels: [] });
  const app = createApp({ nativeState: state2([p1, p2], 'p1') });
  app.click('modelPicker');
  assert.deepEqual(app.pickerModels('p1'), ['m1'], 'p1 shows only checked model');
  assert.deepEqual(app.pickerModels('p2'), ['m1', 'm2'], 'p2 shows all models');
  app.click('closePicker');

  app.openSettings();
  assert.equal(app.mode(), 'selected');
  assert.deepEqual(app.chips(), ['m1']);
  assert.equal(app.checkRows().find(r => r.dataset.selectModel === 'm1').checked, true);
  assert.equal(app.checkRows().find(r => r.dataset.selectModel === 'm2').checked, false);
  app.checkModel('m2', true);
  app.select('providerSelect', 'p2');
  assert.equal(app.mode(), 'all', 'switching to same-base draft provider uses its own mode');
  assert.deepEqual(app.chips(), ['m1', 'm2']);
  assert.ok(app.checkRows().every(r => r.checked === false), 'p2 checks independent of p1');
  app.select('providerSelect', 'p1');
  assert.equal(app.mode(), 'selected', 'p1 draft mode preserved on switch back');
  assert.deepEqual(app.chips(), ['m1', 'm2'], 'p1 unsaved check preserved on switch back');
  assert.deepEqual(app.checkRows().filter(r => r.checked).map(r => r.dataset.selectModel), ['m1', 'm2']);

  app.click('cancelSettings');
  assert.deepEqual(app.saved().providers[0].selectedModels, ['m1'], 'cancel discards draft checks');
  assert.equal(app.saved().providers[1].modelFilterMode, 'all');

  app.openSettings();
  app.checkModel('m2', true);
  app.$('modelFilterMode').querySelector('[data-mode="all"]').click();
  app.click('saveSettings');
  const saved = app.saved();
  assert.equal(saved.providers[0].modelFilterMode, 'all');
  assert.deepEqual(saved.providers[0].selectedModels, ['m1', 'm2']);
  assert.equal(saved.providers[1].modelFilterMode, 'all');
  assert.deepEqual(saved.providers[1].selectedModels, []);
  assert.equal(saved.settings.modelFilterMode, 'all');
  assert.deepEqual(saved.settings.selectedModels, ['m1', 'm2']);
  // Underlying model cache is never replaced by the filter.
  assert.deepEqual(saved.providers[0].models, ['m1', 'm2']);
  app.dom.window.close();
});

test('fetch full list then search and check with keyboard-friendly controls without losing checks', async () => {
  const app = createApp({
    onRequest(req) {
      if (req.url.endsWith('/models')) {
        this.emit({ id: req.id, type: 'response', status: 200,
          body: JSON.stringify({ data: [{ id: 'alpha-1' }, { id: 'alpha-2' }, { id: 'beta-1' }, { id: 'gamma-1' }] }) });
      }
    }
  });
  app.openSettings();
  app.set('apiBase', 'https://a.example/v1');
  app.set('apiKey', 'sk-a');
  app.click('fetchModels');
  await waitFor(() => app.checkRows().length === 4);
  assert.deepEqual(app.checkRows().map(r => r.dataset.selectModel), ['alpha-1', 'alpha-2', 'beta-1', 'gamma-1']);
  assert.ok(app.checkRows().every(r => r.tagName === 'INPUT' && r.type === 'checkbox'), 'real checkboxes are keyboard operable');
  assert.deepEqual(app.$('modelFilterMode').querySelectorAll('button').length, 2);
  assert.equal(app.$('modelSearchInput').type, 'search');

  app.checkModel('alpha-1', true);
  app.checkModel('beta-1', true);
  app.set('modelSearchInput', 'alpha');
  assert.deepEqual(app.checkRows().map(r => r.dataset.selectModel), ['alpha-1', 'alpha-2']);
  assert.equal(app.checkRows().find(r => r.dataset.selectModel === 'alpha-1').checked, true, 'filter keeps checked state');
  app.checkModel('alpha-2', true);
  app.set('modelSearchInput', 'nomatch');
  assert.equal(app.checkRows().length, 0);
  assert.match(app.$('modelCheckList').textContent, /没有匹配/);
  app.set('modelSearchInput', '');
  assert.deepEqual(app.checkRows().filter(r => r.checked).map(r => r.dataset.selectModel), ['alpha-1', 'alpha-2', 'beta-1'], 'hidden checks survive filtering');

  app.$('modelFilterMode').querySelector('[data-mode="selected"]').click();
  assert.equal(app.mode(), 'selected');
  assert.deepEqual(app.chips(), ['alpha-1', 'alpha-2', 'beta-1']);
  app.click('saveSettings');
  const p = app.saved().providers[0];
  assert.equal(p.modelFilterMode, 'selected');
  assert.deepEqual(p.selectedModels, ['alpha-1', 'alpha-2', 'beta-1']);
  assert.deepEqual(p.models, ['alpha-1', 'alpha-2', 'beta-1', 'gamma-1'], 'full cache preserved');
  app.dom.window.close();
});

test('refresh keeps check preferences, hides vanished models, never auto-adds new models', async () => {
  const app = createApp({
    nativeState: state2([provider('p1', 'A', 'https://a.example/v1', 'sk-a', 'm1',
      ['m1', 'm2', 'm3'], { modelFilterMode: 'selected', selectedModels: ['m1', 'm2'] })]),
    onRequest(req) {
      if (req.url.endsWith('/models')) {
        this.emit({ id: req.id, type: 'response', status: 200,
          body: JSON.stringify({ data: [{ id: 'm2' }, { id: 'm3' }, { id: 'm4' }] }) });
      }
    }
  });
  app.click('modelPicker');
  assert.deepEqual(app.pickerModels('p1'), ['m1', 'm2']);
  app.click('closePicker');
  app.openSettings();
  assert.deepEqual(app.chips(), ['m1', 'm2']);
  app.click('fetchModels');
  await waitFor(() => app.$('fetchResult').textContent.includes('获取到 3 个模型'));
  assert.deepEqual(app.chips(), ['m2'], 'vanished m1 hidden; new m4 not auto-added');
  assert.equal(app.checkRows().find(r => r.dataset.selectModel === 'm1'), undefined, 'm1 no longer in current list');
  assert.equal(app.checkRows().find(r => r.dataset.selectModel === 'm4').checked, false, 'new model unchecked');
  assert.deepEqual(app.checkRows().map(r => r.dataset.selectModel), ['m2', 'm3', 'm4']);
  app.checkModel('m4', true);
  assert.deepEqual(app.chips(), ['m2', 'm4'], 'explicit check promotes new model');
  app.click('saveSettings');
  const saved = app.saved().providers[0];
  assert.deepEqual(saved.models, ['m2', 'm3', 'm4'], 'cache is the full refreshed list');
  assert.deepEqual([...saved.selectedModels].sort(), ['m1', 'm2', 'm4'], 'vanished m1 check preference retained');
  assert.equal(saved.modelFilterMode, 'selected');
  app.click('modelPicker');
  assert.deepEqual(app.pickerModels('p1'), ['m2', 'm4'], 'm1 stays hidden in picker');
  app.dom.window.close();
});

test('hand-typed default model is a check candidate and enters slim list only when explicitly checked', () => {
  const app = createApp({
    nativeState: state2([provider('p1', 'A', 'https://a.example/v1', 'sk-a', 'custom-x',
      ['m1', 'm2'], { modelFilterMode: 'selected', selectedModels: ['m1'] })])
  });
  app.openSettings();
  assert.equal(app.$('modelInput').value, 'custom-x');
  assert.deepEqual(app.checkRows().map(r => r.dataset.selectModel), ['m1', 'm2', 'custom-x']);
  assert.equal(app.checkRows().find(r => r.dataset.selectModel === 'custom-x').checked, false);
  assert.deepEqual(app.chips(), ['m1'], 'hand-typed default excluded until checked');
  app.checkModel('custom-x', true);
  assert.deepEqual(app.chips(), ['m1', 'custom-x']);
  app.click('saveSettings');
  assert.equal(app.saved().providers[0].model, 'custom-x', 'default model unchanged by filter');
  app.click('modelPicker');
  assert.deepEqual(app.pickerModels('p1'), ['m1', 'custom-x']);
  app.click('closePicker');

  app.openSettings();
  app.checkModel('custom-x', false);
  assert.deepEqual(app.chips(), ['m1']);
  app.click('saveSettings');
  assert.equal(app.saved().providers[0].model, 'custom-x');
  app.dom.window.close();
});

test('explicit empty checked list shows clear empty states with working entry points', () => {
  const app = createApp({
    nativeState: state2([provider('p1', 'A', 'https://a.example/v1', 'sk-a', 'm1',
      ['m1', 'm2'], { modelFilterMode: 'selected', selectedModels: [] })])
  });
  app.click('modelPicker');
  assert.match(app.$('pickerList').textContent, /仅显示已选/);
  assert.ok(app.$('pickerEmptySettings'), 'picker empty state has a settings entry');
  app.click('pickerEmptySettings');
  assert.equal(app.$('settingsBackdrop').classList.contains('show'), true, 'picker empty state opens settings');
  assert.equal(app.$('pickerBackdrop').classList.contains('show'), false);
  assert.equal(app.mode(), 'selected');
  assert.equal(app.chips().length, 0);
  assert.match(app.$('modelChips').textContent, /仅显示已选.*为空/);
  assert.equal(app.$('modelChipsShowAll'), app.$('modelChips').querySelector('#modelChipsShowAll'));
  app.click('modelChipsShowAll');
  assert.equal(app.mode(), 'all', 'empty state entry switches to all mode');
  assert.deepEqual(app.chips(), ['m1', 'm2']);
  app.dom.window.close();
});

test('base change, same-source draft switching and stale responses never corrupt preselection', async () => {
  const pending = [];
  const app = createApp({
    nativeState: state2([
      provider('p1', 'A', 'https://a.example/v1', 'sk-a', 'a1', ['a1', 'a2'],
        { modelFilterMode: 'selected', selectedModels: ['a1'] }),
      provider('p2', 'B', 'https://b.example/v1', 'sk-b', 'b1', ['b1', 'b2'],
        { modelFilterMode: 'selected', selectedModels: ['b1'] })
    ]),
    onRequest(req) { if (req.url.endsWith('/models')) pending.push(req); }
  });
  app.openSettings();
  // Base change clears cache but preserves check preference; vanished models become hidden.
  app.set('apiBase', 'https://a2.example/v1');
  assert.equal(app.mode(), 'selected');
  assert.deepEqual(app.chips(), ['a1'], 'hand-typed default a1 remains a candidate because it is checked');
  app.set('modelInput', 'a2');
  assert.deepEqual(app.chips(), [], 'unchecked hand-typed default is hidden');
  assert.deepEqual(app.checkRows().map(r => r.dataset.selectModel), ['a2']);
  app.set('modelInput', 'a1');
  assert.equal(app.checkRows().find(r => r.dataset.selectModel === 'a1').checked, true, 'check preference retained');

  // Start an in-flight fetch for p1, then switch draft provider while it is pending.
  app.click('fetchModels');
  await waitFor(() => pending.length === 1);
  app.select('providerSelect', 'p2');
  assert.equal(app.mode(), 'selected');
  assert.deepEqual(app.chips(), ['b1']);
  app.click('fetchModels');
  await waitFor(() => pending.length === 2);
  app.mock.emit({ id: pending[0].id, type: 'response', status: 200,
    body: JSON.stringify({ data: [{ id: 'stale-a' }] }) });
  await delay(20);
  assert.deepEqual(app.chips(), ['b1'], 'stale p1 response does not touch p2 UI');
  app.mock.emit({ id: pending[1].id, type: 'response', status: 200,
    body: JSON.stringify({ data: [{ id: 'fresh-b' }, { id: 'other-b' }] }) });
  await waitFor(() => app.checkRows().some(r => r.dataset.selectModel === 'fresh-b'));
  assert.equal(app.checkRows().find(r => r.dataset.selectModel === 'stale-a'), undefined);
  assert.deepEqual(app.chips(), [], 'refresh does not auto-check any model');
  assert.equal(app.checkRows().find(r => r.dataset.selectModel === 'b1'), undefined, 'b1 vanished from refreshed list');
  assert.equal(app.$('modelInput').value, 'fresh-b', 'existing default-model refresh behavior preserved');

  // Switch back to p1 draft: its own mode, checks and search are intact.
  app.set('modelSearchInput', 'fresh');
  app.select('providerSelect', 'p1');
  assert.equal(app.mode(), 'selected');
  assert.equal(app.$('modelSearchInput').value, '', 'search reset on provider switch');
  assert.deepEqual(app.checkRows().filter(r => r.checked).map(r => r.dataset.selectModel), ['a1']);
  app.select('providerSelect', 'p2');
  assert.deepEqual(app.checkRows().map(r => r.dataset.selectModel), ['fresh-b', 'other-b'], 'p2 search state kept');
  app.dom.window.close();
});

test('preselection filter never changes bound chats, default model or an in-flight request', async () => {
  const p1 = provider('p1', 'A', 'https://a.example/v1', 'sk-a', 'default-m',
    ['default-m', 'other-m'], { modelFilterMode: 'selected', selectedModels: [] });
  const chats = [{ id: 'c1', title: '旧对话', updatedAt: 200,
    messages: [{ id: 'm1', role: 'user', content: '你好' }], providerId: 'p1', model: 'bound-m' }];
  let req = null;
  const app = createApp({
    nativeState: state2([p1], 'p1', chats),
    onRequest(r) { if (r.url.endsWith('/chat/completions')) req = r; }
  });
  assert.equal(app.$('modelPickerLabel').textContent, 'bound-m');
  app.click('modelPicker');
  assert.equal(app.$('pickerList').querySelectorAll('[data-pick]').length, 0, 'empty selected list in picker');
  app.click('pickerEmptySettings');
  app.click('cancelSettings');

  app.set('messageInput', '继续对话');
  app.click('sendButton');
  await waitFor(() => !!req);
  assert.equal(JSON.parse(req.body).model, 'bound-m', 'bound chat model still used despite empty selected list');
  assert.equal(app.saved().chats[0].model, 'bound-m');
  assert.equal(app.saved().providers[0].model, 'default-m');
  app.mock.emit({ id: req.id, type: 'chunk', text: 'data: ' + JSON.stringify({ choices: [{ delta: { content: '完成' } }] }) + '\n\ndata: [DONE]\n\n' });
  app.mock.emit({ id: req.id, type: 'end' });
  await waitFor(() => app.$('sendButton').getAttribute('aria-label') === '发送');
  app.dom.window.close();
});

test('explicit all-mode button and empty-state entry restore all models after auto-switch', () => {
  const app = createApp({ nativeState: state2([provider('p1', 'A', 'https://a.example/v1', 'sk-a', 'm1', ['m1', 'm2'])]) });
  app.openSettings();
  app.checkModel('m1', true);
  assert.equal(app.mode(), 'selected');
  app.$('modelFilterMode').querySelector('[data-mode="all"]').click();
  assert.equal(app.mode(), 'all', 'explicit all button overrides auto-switch');
  assert.deepEqual(app.chips(), ['m1', 'm2'], 'all models restored in settings');
  app.click('saveSettings');
  assert.equal(app.saved().providers[0].modelFilterMode, 'all');
  assert.deepEqual(app.saved().providers[0].selectedModels, ['m1'], 'checked preferences retained');
  app.click('modelPicker');
  assert.deepEqual(app.pickerModels('p1'), ['m1', 'm2'], 'picker shows all');
  app.click('closePicker');

  // Unchecking everything while in all mode must not auto-switch; explicit selected mode shows empty entry.
  app.openSettings();
  app.checkModel('m1', false);
  assert.equal(app.mode(), 'all', 'unchecking in all mode does not auto-switch');
  app.$('modelFilterMode').querySelector('[data-mode="selected"]').click();
  assert.equal(app.mode(), 'selected');
  assert.equal(app.chips().length, 0);
  assert.ok(app.$('modelChipsShowAll'), 'empty state offers a restore-all entry');
  app.click('modelChipsShowAll');
  assert.equal(app.mode(), 'all');
  assert.deepEqual(app.chips(), ['m1', 'm2']);
  app.dom.window.close();
});

test('cancel discards auto-switched mode; auto-switch is isolated per source', () => {
  const p1 = provider('p1', 'A', 'https://same.example/v1', 'sk-a', 'm1', ['m1', 'm2']);
  const p2 = provider('p2', 'B', 'https://same.example/v1', 'sk-b', 'm2', ['m1', 'm2']);
  const app = createApp({ nativeState: state2([p1, p2], 'p1') });
  app.openSettings();
  app.checkModel('m1', true);
  assert.equal(app.mode(), 'selected');
  app.click('cancelSettings');
  assert.equal(app.saved().providers[0].modelFilterMode, 'all', 'cancel does not save auto-switched mode');
  assert.deepEqual(app.saved().providers[0].selectedModels, []);
  app.click('modelPicker');
  assert.deepEqual(app.pickerModels('p1'), ['m1', 'm2']);
  assert.deepEqual(app.pickerModels('p2'), ['m1', 'm2']);
  app.click('closePicker');

  app.openSettings();
  app.checkModel('m1', true);
  assert.equal(app.mode(), 'selected');
  app.select('providerSelect', 'p2');
  assert.equal(app.mode(), 'all', 'checking p1 does not switch p2');
  assert.ok(app.checkRows().every(r => r.checked === false));
  app.click('saveSettings');
  const saved = app.saved();
  assert.equal(saved.providers[0].modelFilterMode, 'selected');
  assert.deepEqual(saved.providers[0].selectedModels, ['m1']);
  assert.equal(saved.providers[1].modelFilterMode, 'all', 'p2 legacy all mode untouched');
  assert.deepEqual(saved.providers[1].selectedModels, []);
  app.click('modelPicker');
  assert.deepEqual(app.pickerModels('p1'), ['m1']);
  assert.deepEqual(app.pickerModels('p2'), ['m1', 'm2']);
  app.dom.window.close();
});

test('auto-switch keeps refresh non-auto-adding', async () => {
  const app = createApp({
    nativeState: state2([provider('p1', 'A', 'https://a.example/v1', 'sk-a', 'm1', ['m1', 'm2'])]),
    onRequest(r) {
      if (r.url.endsWith('/models')) {
        this.emit({ id: r.id, type: 'response', status: 200,
          body: JSON.stringify({ data: [{ id: 'm2' }, { id: 'm3' }] }) });
      }
    }
  });
  app.openSettings();
  app.checkModel('m1', true);
  assert.equal(app.mode(), 'selected');
  app.click('fetchModels');
  await waitFor(() => app.$('fetchResult').textContent.includes('获取到 2 个模型'));
  assert.deepEqual(app.chips(), [], 'vanished m1 hidden; new m3 not auto-checked');
  assert.equal(app.checkRows().find(r => r.dataset.selectModel === 'm3').checked, false);
  assert.equal(app.checkRows().find(r => r.dataset.selectModel === 'm1'), undefined);
  app.checkModel('m3', true);
  app.click('saveSettings');
  const saved = app.saved();
  assert.equal(saved.providers[0].modelFilterMode, 'selected');
  assert.deepEqual(saved.providers[0].models, ['m2', 'm3']);
  assert.deepEqual([...saved.providers[0].selectedModels].sort(), ['m1', 'm3']);
  app.dom.window.close();
});

test('auto-switch by checking models leaves bound chats and default model unchanged', async () => {
  const p1 = provider('p1', 'A', 'https://a.example/v1', 'sk-a', 'default-m', ['default-m', 'other-m']);
  const chats = [{ id: 'c1', title: '旧对话', updatedAt: 200,
    messages: [{ id: 'm1', role: 'user', content: '你好' }], providerId: 'p1', model: 'bound-m' }];
  let req = null;
  const app = createApp({
    nativeState: state2([p1], 'p1', chats),
    onRequest(r) { if (r.url.endsWith('/chat/completions')) req = r; }
  });
  app.openSettings();
  app.checkModel('default-m', true);
  assert.equal(app.mode(), 'selected');
  app.click('saveSettings');
  assert.equal(app.saved().chats[0].model, 'bound-m', 'bound chat model unchanged');
  assert.equal(app.saved().providers[0].model, 'default-m', 'default model unchanged');
  assert.equal(app.saved().providers[0].modelFilterMode, 'selected');

  app.set('messageInput', '继续');
  app.click('sendButton');
  await waitFor(() => !!req);
  assert.equal(JSON.parse(req.body).model, 'bound-m', 'bound chat still sends its own model');
  app.mock.emit({ id: req.id, type: 'chunk', text: 'data: ' + JSON.stringify({ choices: [{ delta: { content: '完成' } }] }) + '\n\ndata: [DONE]\n\n' });
  app.mock.emit({ id: req.id, type: 'end' });
  await waitFor(() => app.$('sendButton').getAttribute('aria-label') === '发送');
  app.dom.window.close();
});

test('preselection hint explains auto-effect and restore-all entry', () => {
  const html = fs.readFileSync(path.join(ASSETS, 'index.html'), 'utf8');
  assert.match(html, /勾选后自动仅显示已选/);
  assert.match(html, /「全部」可恢复显示所有模型/);
  assert.match(html, /data-mode="all" aria-pressed="true"/, 'UI still defaults to all mode');
});

test('model preselection UI mobile scrolling limits and dark theme integration', () => {
  const css = fs.readFileSync(path.join(ASSETS, 'style.css'), 'utf8');
  assert.match(css, /\.model-check-list\{[^}]*max-height:168px[^}]*overflow-y:auto/);
  assert.match(css.split('@media(max-width:760px){').at(-1), /\.model-check-list\{max-height:140px\}/);
  assert.match(css, /\.model-filter-modes button\[aria-pressed=true\]/);
  assert.match(css, /:root\[data-theme=dark\] \.model-filter-modes button\[aria-pressed=true\]/);
});
