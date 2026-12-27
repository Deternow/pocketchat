/* End-to-end DOM tests for per-chat concurrent generation (runs) in app.js.
 * Self-contained jsdom + mock Android bridge setup (does not import mobile tests). */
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
async function waitFor(predicate, timeout = 4000, interval = 20) {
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
    media: query, matches: query.includes('dark') ? !!options.dark : false,
    addEventListener() {}, addListener() {}, removeEventListener() {}, removeListener() {}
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
  const select = (id, value) => {
    const el = $(id);
    el.value = value;
    el.dispatchEvent(new window.Event('change', { bubbles: true }));
  };
  const click = id => $(id).click();
  const openSettings = () => {
    if (!$('settingsBackdrop').classList.contains('show')) { click('openSidebar'); click('sidebarSettings'); }
  };
  const activate = id => window.document.querySelector('[data-chat="' + id + '"]').click();
  return { dom, window, document: window.document, $, set, select, click, openSettings, activate, mock };
}

function makeApp(t, options = {}) {
  const app = createApp(options);
  t.after(() => app.dom.window.close());
  return app;
}

const provider = (id, name, baseUrl, apiKey, model, models = []) => ({
  id, name, baseUrl, apiKey, model, models, modelsBase: baseUrl
});
function state2(providers, selectedId = providers[0].id, chats = []) {
  return {
    version: 2,
    settings: { systemPrompt: '', stream: true, customParams: false, temperature: '0.7', maxTokens: '', theme: 'system', selectedProviderId: selectedId },
    providers, chats, activeId: chats[0]?.id || null
  };
}
const sseFrame = text => 'data: ' + JSON.stringify({ choices: [{ delta: { content: text } }] }) + '\n\n';
const chunk = (app, req, text) => app.mock.emit({ id: req.id, type: 'chunk', text: sseFrame(text) });
const done = (app, req, text = '') => {
  app.mock.emit({ id: req.id, type: 'chunk', text: sseFrame(text) + 'data: [DONE]\n\n' });
  app.mock.emit({ id: req.id, type: 'end' });
};
const saved = app => { app.window.onNativePersist(); return JSON.parse(app.mock.getState()); };
const completions = app => app.mock.requests.filter(r => r.url.endsWith('/chat/completions'));
const assistantContent = app => app.document.querySelector('.message.assistant .message-content');
async function waitForIdle(app, timeout = 4000) {
  await waitFor(() => app.$('sendButton').getAttribute('aria-label') === '发送' && app.$('statusBar').textContent === '', timeout);
}
async function waitForRunBadgeGone(app, chatId, timeout = 4000) {
  await waitFor(() => {
    const row = app.document.querySelector('[data-chat="' + chatId + '"]');
    return row && !row.textContent.includes('生成中');
  }, timeout);
}

test('A generating then new B generating: A chunks/end never pollute B DOM or send stop state', async t => {
  const p1 = provider('p1', '来源 A', 'https://a.example/v1', 'sk-a', 'm1');
  const app = makeApp(t, { nativeState: state2([p1]) });
  app.set('messageInput', 'A 的问题');
  app.click('sendButton');
  await waitFor(() => completions(app).length === 1);
  const reqA = completions(app)[0];
  assert.equal(app.$('sendButton').getAttribute('aria-label'), '停止生成');
  chunk(app, reqA, 'A第一段');
  await waitFor(() => assistantContent(app)?.textContent.includes('A第一段'));

  app.click('newChatTop');
  assert.equal(app.$('sendButton').getAttribute('aria-label'), '发送', 'new chat has no active run');
  assert.equal(app.document.querySelector('.message.assistant'), null);
  app.set('messageInput', 'B 的问题');
  app.click('sendButton');
  await waitFor(() => completions(app).length === 2);
  const reqB = completions(app)[1];
  assert.equal(app.$('sendButton').getAttribute('aria-label'), '停止生成');

  const bContent = assistantContent(app);
  chunk(app, reqB, 'B内容');
  await waitFor(() => bContent.textContent.includes('B内容'));

  // Background A chunk must not touch B's DOM, status bar or stop button.
  chunk(app, reqA, 'A第二段');
  await delay(80);
  assert.equal(assistantContent(app), bContent, 'B content node identity preserved');
  assert.equal(app.$('messages').innerHTML.includes('A第一段'), false);
  assert.equal(app.$('messages').innerHTML.includes('A第二段'), false);
  assert.equal(app.$('sendButton').getAttribute('aria-label'), '停止生成', 'A chunk must not clear B stop state');
  assert.match(app.$('statusBar').textContent, /生成中|连接中/);

  // Background A end must not finalize B's running session.
  done(app, reqA, 'A第三段');
  const chatAId = saved(app).chats.find(c => c.title === 'A 的问题').id;
  await waitForRunBadgeGone(app, chatAId);
  assert.equal(app.$('sendButton').getAttribute('aria-label'), '停止生成', 'A end must not clear B stop state');
  assert.equal(assistantContent(app), bContent, 'A end must not repaint B');
  assert.equal(app.$('messages').innerHTML.includes('A第三段'), false);

  // B still completes with its own content only.
  done(app, reqB, 'B收尾');
  await waitFor(() => assistantContent(app)?.textContent.includes('B收尾'));
  await waitForIdle(app);
  assert.equal(app.document.querySelectorAll('.message.assistant').length, 1);
  assert.match(assistantContent(app).textContent, /B内容B收尾/);
  assert.equal(assistantContent(app).textContent.includes('A'), false);
});

test('B completing or erroring never aborts or clears A request', async t => {
  for (const bError of [false, true]) {
    const p1 = provider('p1', '来源 A', 'https://a.example/v1', 'sk-a', 'm1');
    const app = makeApp(t, { nativeState: state2([p1]) });
    app.set('messageInput', 'A 先发');
    app.click('sendButton');
    await waitFor(() => completions(app).length === 1);
    const reqA = completions(app)[0];
    chunk(app, reqA, 'A进行中');
    app.click('newChatTop');
    app.set('messageInput', 'B 后发');
    app.click('sendButton');
    await waitFor(() => completions(app).length === 2);
    const reqB = completions(app)[1];
    if (bError) {
      app.mock.emit({ id: reqB.id, type: 'response', status: 401, body: '{"error":{"message":"bad key"}}' });
    } else {
      done(app, reqB, 'B完成');
    }
    await waitForIdle(app);
    assert.equal(app.mock.calls.some(c => c[0] === 'cancel' && c[1] === reqA.id), false, 'A request never cancelled when B ends');
    assert.equal(app.mock.calls.filter(c => c[0] === 'cancel').length, 0);
    if (bError) assert.match(app.document.querySelector('.message-error').textContent, /API Key 无效/);

    // A is still alive and responds after B finished/errored.
    done(app, reqA, 'A最终内容');
    const chatAId = saved(app).chats.find(c => c.title === 'A 先发').id;
    app.activate(chatAId);
    await waitFor(() => assistantContent(app)?.textContent.includes('A最终内容'));
    assert.equal(app.document.querySelector('.message-error'), null, 'B error must not leak into A');
    assert.match(app.document.querySelector('.message.user .message-content').textContent, /A 先发/);
  }
});

test('stop button only aborts the current session run', async t => {
  const p1 = provider('p1', '来源 A', 'https://a.example/v1', 'sk-a', 'm1');
  const app = makeApp(t, { nativeState: state2([p1]) });
  app.set('messageInput', 'A 长生成');
  app.click('sendButton');
  await waitFor(() => completions(app).length === 1);
  const reqA = completions(app)[0];
  app.click('newChatTop');
  app.set('messageInput', 'B 长生成');
  app.click('sendButton');
  await waitFor(() => completions(app).length === 2);
  const reqB = completions(app)[1];
  app.click('sendButton'); // stop active session (B)
  await waitFor(() => app.$('sendButton').getAttribute('aria-label') === '发送');
  const cancels = app.mock.calls.filter(c => c[0] === 'cancel').map(c => c[1]);
  assert.ok(cancels.includes(reqB.id), 'active B request cancelled');
  assert.equal(cancels.includes(reqA.id), false, 'background A request untouched');
  assert.match(app.document.querySelector('.message.assistant').textContent, /生成已中止/);

  done(app, reqA, 'A完整回复');
  const chatAId = saved(app).chats.find(c => c.title === 'A 长生成').id;
  app.activate(chatAId);
  await waitFor(() => assistantContent(app)?.textContent.includes('A完整回复'));
  assert.equal(app.document.querySelector('.message-error'), null);
});

test('returning to a background-completed chat shows its full content', async t => {
  const p1 = provider('p1', '来源 A', 'https://a.example/v1', 'sk-a', 'm1');
  const app = makeApp(t, { nativeState: state2([p1]) });
  app.set('messageInput', 'A 完整内容');
  app.click('sendButton');
  await waitFor(() => completions(app).length === 1);
  const reqA = completions(app)[0];
  const parts = Array.from({ length: 40 }, (_, i) => '段' + i + '。');
  const full = parts.join('');

  app.click('newChatTop');
  app.set('messageInput', 'B 占位');
  app.click('sendButton');
  await waitFor(() => completions(app).length === 2);
  const chatBId = saved(app).activeId;
  const reqB = completions(app)[1];
  done(app, reqB, 'B回答');
  await waitFor(() => assistantContent(app)?.textContent.includes('B回答'));
  await waitForIdle(app);

  // A finishes entirely in background while B is visible.
  parts.forEach(p => chunk(app, reqA, p));
  done(app, reqA);
  const chatAId = saved(app).chats.find(c => c.title === 'A 完整内容').id;
  await waitForRunBadgeGone(app, chatAId);
  assert.equal(app.$('sendButton').getAttribute('aria-label'), '发送');
  assert.equal(app.$('messages').innerHTML.includes('B回答'), true, 'B visible DOM intact');

  app.activate(chatAId);
  await waitFor(() => assistantContent(app)?.textContent.trim() === full);
  assert.equal(app.document.querySelectorAll('.message.assistant').length, 1);
  assert.equal(app.document.querySelector('.message-error'), null);
  assert.notEqual(chatAId, chatBId);
});

test('text drafts are isolated across chat switches and new chat', async t => {
  const p1 = provider('p1', '来源 A', 'https://a.example/v1', 'sk-a', 'm1');
  const chats = [
    { id: 'cA', title: 'A', updatedAt: 200, messages: [], providerId: 'p1', model: 'm1' },
    { id: 'cB', title: 'B', updatedAt: 100, messages: [], providerId: 'p1', model: 'm1' }
  ];
  const app = makeApp(t, { nativeState: state2([p1], 'p1', chats) });
  app.set('messageInput', 'A 的草稿');
  assert.equal(app.$('messageInput').value, 'A 的草稿');

  app.activate('cB');
  assert.equal(app.$('messageInput').value, '');
  app.set('messageInput', 'B 的草稿');

  app.activate('cA');
  assert.equal(app.$('messageInput').value, 'A 的草稿');
  app.activate('cB');
  assert.equal(app.$('messageInput').value, 'B 的草稿');

  app.click('newChatTop');
  assert.equal(app.$('messageInput').value, '');
  app.activate('cA');
  assert.equal(app.$('messageInput').value, 'A 的草稿');
});

test('background completion does not repaint active DOM (node identity preserved)', async t => {
  const p1 = provider('p1', '来源 A', 'https://a.example/v1', 'sk-a', 'm1');
  const app = makeApp(t, { nativeState: state2([p1]) });
  app.set('messageInput', 'A 后台生成');
  app.click('sendButton');
  await waitFor(() => completions(app).length === 1);
  const reqA = completions(app)[0];

  app.click('newChatTop');
  app.set('messageInput', 'B 已完成的对话');
  app.click('sendButton');
  await waitFor(() => completions(app).length === 2);
  const reqB = completions(app)[1];
  done(app, reqB, 'B 的完整回答');
  await waitForIdle(app);

  const bNodes = [...app.document.querySelectorAll('.message')];
  const bContents = bNodes.map(n => n.querySelector('.message-content'));
  const bHtml = app.$('messages').innerHTML;
  assert.equal(bNodes.length, 2);

  const parts = Array.from({ length: 30 }, (_, i) => '后台' + i + '。');
  parts.forEach(p => chunk(app, reqA, p));
  done(app, reqA);
  const chatAId = saved(app).chats.find(c => c.title === 'A 后台生成').id;
  await waitForRunBadgeGone(app, chatAId);
  await delay(120);

  const nowNodes = [...app.document.querySelectorAll('.message')];
  assert.equal(nowNodes.length, bNodes.length);
  nowNodes.forEach((node, i) => {
    assert.equal(node, bNodes[i], 'message node identity preserved');
    assert.equal(node.querySelector('.message-content'), bContents[i], 'content node identity preserved');
  });
  assert.equal(app.$('messages').innerHTML, bHtml, 'active messages DOM was not repainted');
});

test('deleting another idle chat does not finalize the active request', async t => {
  const p1 = provider('p1', '来源 A', 'https://a.example/v1', 'sk-a', 'm1');
  const chats = [
    { id: 'cActive', title: '正在生成', updatedAt: 200, messages: [], providerId: 'p1', model: 'm1' },
    { id: 'cIdle', title: '闲置对话', updatedAt: 100, messages: [], providerId: 'p1', model: 'm1' }
  ];
  const app = makeApp(t, { nativeState: state2([p1], 'p1', chats) });
  app.set('messageInput', '继续生成');
  app.click('sendButton');
  await waitFor(() => completions(app).length === 1);
  const req = completions(app)[0];
  chunk(app, req, '前半');
  await waitFor(() => assistantContent(app)?.textContent.includes('前半'));

  app.document.querySelector('[data-delete="cIdle"]').click();
  assert.equal(app.$('confirmBackdrop').classList.contains('show'), true);
  app.click('confirmOk');
  assert.equal(app.$('sendButton').getAttribute('aria-label'), '停止生成', 'active run still running');
  assert.equal(app.mock.calls.some(c => c[0] === 'cancel' && c[1] === req.id), false);

  done(app, req, '后半');
  await waitFor(() => assistantContent(app)?.textContent.includes('后半'));
  await waitForIdle(app);
  assert.equal(saved(app).chats.length, 1);
  assert.equal(app.document.querySelectorAll('.message.assistant').length, 1);
});

test('same chat cannot start two concurrent generations', async t => {
  const p1 = provider('p1', '来源 A', 'https://a.example/v1', 'sk-a', 'm1');
  const app = makeApp(t, { nativeState: state2([p1]) });
  app.set('messageInput', '第一条');
  app.click('sendButton');
  await waitFor(() => completions(app).length === 1);
  const req = completions(app)[0];
  assert.equal(app.document.querySelectorAll('.message.assistant').length, 1);

  // Repeated sends during generation only stop that run, never create a second run.
  app.click('sendButton');
  await delay(30);
  app.click('sendButton');
  await delay(30);
  assert.equal(completions(app).length, 1, 'no second completion request for same chat');
  assert.equal(app.document.querySelectorAll('.message.assistant').length, 1, 'no second assistant message');
  assert.match(app.document.querySelector('.message.assistant').textContent, /生成已中止/);
  assert.ok(app.mock.calls.some(c => c[0] === 'cancel' && c[1] === req.id));
  await waitForIdle(app);

  // After the run is finalized, a fresh send is allowed once.
  app.set('messageInput', '第二条');
  app.click('sendButton');
  await waitFor(() => completions(app).length === 2);
  done(app, completions(app)[1], '第二条回复');
  const lastAssistant = () => [...app.document.querySelectorAll('.message.assistant .message-content')].at(-1);
  await waitFor(() => lastAssistant()?.textContent.includes('第二条回复'));
  await waitForIdle(app);
  assert.equal(app.document.querySelectorAll('.message.user').length, 2);
  assert.equal(app.document.querySelectorAll('.message.assistant').length, 2);
});

test('fetching models does not end current generation', async t => {
  const p1 = provider('p1', '来源 A', 'https://a.example/v1', 'sk-a', 'm1');
  const app = makeApp(t, {
    nativeState: state2([p1]),
    onRequest(req) {
      if (req.url.endsWith('/models')) {
        app.mock.emit({ id: req.id, type: 'response', status: 200,
          body: JSON.stringify({ data: [{ id: 'm2' }, { id: 'm1' }] }) });
      }
    }
  });
  app.set('messageInput', '生成中获取模型');
  app.click('sendButton');
  await waitFor(() => completions(app).length === 1);
  const reqA = completions(app)[0];
  chunk(app, reqA, '生成中');

  app.openSettings();
  app.click('fetchModels');
  await waitFor(() => app.$('fetchResult').textContent.includes('连接成功'));
  assert.equal(app.$('sendButton').getAttribute('aria-label'), '停止生成', 'fetchModels must not end A run');
  assert.equal(app.mock.calls.some(c => c[0] === 'cancel' && c[1] === reqA.id), false);
  assert.equal(app.$('modelPickerLabel').textContent, 'm1');
  app.click('cancelSettings');

  done(app, reqA, '完成');
  await waitFor(() => assistantContent(app)?.textContent.includes('完成'));
  await waitForIdle(app);
  assert.equal(app.document.querySelector('.message-error'), null);
});

test('concurrent requests on different sources keep their own credentials and history', async t => {
  const p1 = provider('p1', '来源 A', 'https://a.example/v1', 'sk-a', 'm1');
  const p2 = provider('p2', '来源 B', 'https://b.example/v1', 'sk-b', 'm2');
  const chats = [
    { id: 'cA', title: 'A', updatedAt: 200, messages: [], providerId: 'p1', model: 'm1' },
    { id: 'cB', title: 'B', updatedAt: 100, messages: [], providerId: 'p2', model: 'm2' }
  ];
  const app = makeApp(t, { nativeState: state2([p1, p2], 'p1', chats) });
  app.set('messageInput', '发给 A');
  app.click('sendButton');
  await waitFor(() => completions(app).length === 1);
  app.activate('cB');
  app.set('messageInput', '发给 B');
  app.click('sendButton');
  await waitFor(() => completions(app).length === 2);
  const [reqA, reqB] = completions(app);
  assert.equal(reqA.url, 'https://a.example/v1/chat/completions');
  assert.equal(reqA.headers.Authorization, 'Bearer sk-a');
  assert.equal(JSON.parse(reqA.body).model, 'm1');
  assert.deepEqual(JSON.parse(reqA.body).messages, [{ role: 'user', content: '发给 A' }]);
  assert.equal(reqB.url, 'https://b.example/v1/chat/completions');
  assert.equal(reqB.headers.Authorization, 'Bearer sk-b');
  assert.equal(JSON.parse(reqB.body).model, 'm2');
  assert.deepEqual(JSON.parse(reqB.body).messages, [{ role: 'user', content: '发给 B' }]);

  chunk(app, reqA, 'A-1');
  chunk(app, reqB, 'B-1');
  done(app, reqB, 'B-2');
  await waitFor(() => assistantContent(app)?.textContent.includes('B-2'));
  assert.equal(app.$('sendButton').getAttribute('aria-label'), '发送');
  done(app, reqA, 'A-2');
  app.activate('cA');
  await waitFor(() => assistantContent(app)?.textContent.includes('A-2'));
  assert.equal(assistantContent(app).textContent.includes('B'), false);
});

test('same source with rotated key: in-flight request keeps its captured credential snapshot', async t => {
  const p1 = provider('p1', '来源 A', 'https://a.example/v1', 'sk-old', 'm1');
  const app = makeApp(t, { nativeState: state2([p1]) });
  app.set('messageInput', '旧 key 生成');
  app.click('sendButton');
  await waitFor(() => completions(app).length === 1);
  const reqOld = completions(app)[0];
  assert.equal(reqOld.headers.Authorization, 'Bearer sk-old');

  // Rotate the key of the same source while A is generating.
  app.openSettings();
  app.set('apiKey', 'sk-new');
  app.click('saveSettings');
  assert.equal(app.$('sendButton').getAttribute('aria-label'), '停止生成', 'saving settings does not end A');
  assert.equal(app.mock.calls.some(c => c[0] === 'cancel' && c[1] === reqOld.id), false);

  app.click('newChatTop');
  app.set('messageInput', '新 key 生成');
  app.click('sendButton');
  await waitFor(() => completions(app).length === 2);
  const reqNew = completions(app)[1];
  assert.equal(reqNew.url, reqOld.url, 'same source endpoint');
  assert.equal(reqNew.headers.Authorization, 'Bearer sk-new');
  assert.equal(reqOld.headers.Authorization, 'Bearer sk-old', 'in-flight snapshot unchanged');

  chunk(app, reqOld, '旧key回复');
  done(app, reqNew, '新key回复');
  await waitFor(() => assistantContent(app)?.textContent.includes('新key回复'));
  done(app, reqOld);
  const chatOldId = saved(app).chats.find(c => c.title === '旧 key 生成').id;
  app.activate(chatOldId);
  await waitFor(() => assistantContent(app)?.textContent.includes('旧key回复'));
  assert.equal(assistantContent(app).textContent.includes('新key回复'), false);
});
