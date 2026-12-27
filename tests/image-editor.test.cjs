/* Regression coverage for saved-screenshot import and copy-only image editing (flip / crop). */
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

const SIG = {
  'image/png': Buffer.from('89504e470d0a1a0a0000000d494844520000000100000001', 'hex'),
  'image/jpeg': Buffer.from('ffd8ffe000104a46494600010100000100010000ffd9', 'hex'),
  'image/webp': Buffer.from('5249464600000000574542505650382010000000', 'hex')
};
const dataUrlFor = (mime, extra = '') => 'data:' + mime + ';base64,' + (SIG[mime].toString('base64') + extra);
const pngData = dataUrlFor('image/png');
const pngAttachment = { name: '截图.png', kind: 'image', size: SIG['image/png'].length, data: pngData, mime: 'image/png' };
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function waitFor(predicate, timeout = 2000, interval = 15) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) { if (predicate()) return true; await delay(interval); }
  return predicate();
}

function createApp(options = {}) {
  const dom = new JSDOM(htmlSource, {
    runScripts: 'outside-only', pretendToBeVisual: true, url: 'https://app.local/index.html'
  });
  const { window } = dom;
  window.matchMedia = query => ({ media: query, matches: false, addEventListener() {}, addListener() {}, removeEventListener() {}, removeListener() {} });
  window.confirm = () => true;
  window.alert = () => {};
  window.open = () => {};
  Object.defineProperty(window.navigator, 'clipboard', { value: { writeText: async () => {} }, configurable: true });
  window.eval(mockBridge);
  const mock = window.__mock;
  if (options.nativeState) mock.setState(JSON.stringify(options.nativeState));
  vendor.forEach(code => window.eval(code));
  window.eval(coreSource);
  window.eval(appSource);
  const $ = id => window.document.getElementById(id);
  return { dom, window, document: window.document, $, click: id => $(id).click(), mock };
}

function fakeCanvas(log, encoder = mime => dataUrlFor(mime)) {
  return () => ({
    width: 0, height: 0,
    getContext: () => ({
      scale: (...a) => log.push(['scale', ...a]),
      setTransform: (...a) => log.push(['setTransform', ...a]),
      save: () => log.push(['save']),
      restore: () => log.push(['restore']),
      translate: (...a) => log.push(['translate', ...a]),
      drawImage: (...a) => log.push(['drawImage', ...a])
    }),
    toDataURL: (mime, q) => { log.push(['toDataURL', mime, q]); return encoder(mime, q); }
  });
}
const fakeLoader = img => async () => img;

test('crop geometry clamps to image bounds and supports aspect presets, move, resize and marquee', () => {
  assert.deepEqual(C.imageFullCrop(400, 200), { x: 0, y: 0, w: 400, h: 200 });
  assert.deepEqual(C.imageCropFromRect({ x: -20, y: 150, w: 500, h: 500 }, 400, 200), { x: 0, y: 0, w: 400, h: 200 });
  assert.deepEqual(C.imageCropFromRect({ x: 10, y: 10, w: 2, h: 2 }, 400, 200), { x: 10, y: 10, w: 8, h: 8 });
  assert.equal(C.imageCropFromRect(null, 400, 200), null);
  assert.deepEqual(C.imageAspectCrop(400, 200, 1), { x: 100, y: 0, w: 200, h: 200 });
  const wide = C.imageAspectCrop(400, 200, 16 / 9);
  assert.equal(wide.h, 200);
  assert.ok(Math.abs(wide.w / wide.h - 16 / 9) < 1e-9);
  assert.deepEqual(C.imageAspectCrop(400, 200, 0), C.imageFullCrop(400, 200));
  assert.deepEqual(C.imageMoveCrop({ x: 50, y: 40, w: 100, h: 80 }, 999, -999, 400, 200), { x: 300, y: 0, w: 100, h: 80 });
  assert.deepEqual(C.imageResizeCrop({ x: 50, y: 40, w: 100, h: 80 }, 'se', 40, 30, 400, 200), { x: 50, y: 40, w: 140, h: 110 });
  assert.deepEqual(C.imageResizeCrop({ x: 50, y: 40, w: 100, h: 80 }, 'nw', 999, 999, 400, 200), { x: 142, y: 112, w: 8, h: 8 });
  const square = C.imageResizeCrop({ x: 0, y: 0, w: 100, h: 100 }, 'se', 100, 0, 400, 200, 1);
  assert.equal(Math.round(square.w), Math.round(square.h));
  assert.deepEqual(C.imageRectFromPoints(120, 30, 20, 130, 400, 200), { x: 20, y: 30, w: 100, h: 100 });
  assert.deepEqual(C.imageOutputSize({ x: 0, y: 0, w: 5000, h: 3000 }), { width: 2400, height: 1440, scale: 2400 / 5000 });
  assert.deepEqual(C.imageOutputSize({ x: 0, y: 0, w: 100, h: 50 }), { width: 100, height: 50, scale: 1 });
});

test('drawImageTransform applies crop translation then horizontal/vertical mirror', () => {
  const log = [];
  const ctx = {
    save: () => log.push('save'), restore: () => log.push('restore'),
    translate: (...a) => log.push(['translate', ...a]),
    scale: (...a) => log.push(['scale', ...a]),
    drawImage: (...a) => log.push(['drawImage', ...a])
  };
  C.drawImageTransform(ctx, {}, 200, 100, { flipH: true, flipV: true, crop: { x: 20, y: 10, w: 80, h: 60 } });
  assert.deepEqual(log, ['save', ['translate', -20, -10], ['translate', 200, 100], ['scale', -1, -1], ['drawImage', {}, 0, 0, 200, 100], 'restore']);
  log.length = 0;
  C.drawImageTransform(ctx, {}, 200, 100, {});
  assert.deepEqual(log, ['save', ['translate', 0, 0], ['translate', 0, 0], ['scale', 1, 1], ['drawImage', {}, 0, 0, 200, 100], 'restore']);
});

test('buildImageAttachment validates mime, size and magic bytes and keeps valid edited copies', () => {
  const png = C.buildImageAttachment('截图.png', 'image/png', pngData);
  assert.ok(png);
  assert.equal(png.name, '截图-编辑.png');
  assert.equal(png.size, SIG['image/png'].length);
  assert.deepEqual(C.cleanAttachment(png), png);
  const jpg = C.buildImageAttachment('拍照-123.jpg', 'image/jpeg', dataUrlFor('image/jpeg'));
  assert.equal(jpg.name, '拍照-123-编辑.jpg');
  assert.equal(C.buildImageAttachment('截图.png', 'image/jpeg', pngData), null, 'mismatched mime rejected');
  assert.equal(C.buildImageAttachment('截图.png', 'image/png', 'data:image/png;base64,AAAA'), null, 'invalid signature rejected');
  assert.equal(C.buildImageAttachment('截图.png', 'image/png', pngData + 'A'.repeat(9_000_000)), null, 'oversized copy rejected');
  assert.equal(C.dataUrlInfo('data:text/html;base64,AAAA'), null);
});

test('renderEditedImage produces a validated copy without mutating the original attachment', async () => {
  const original = structuredClone(pngAttachment);
  const img = { naturalWidth: 200, naturalHeight: 100 };
  const log = [];
  const result = await C.renderEditedImage(original, { flipH: true, flipV: false, crop: { x: 10, y: 5, w: 100, h: 50 } }, {
    loadImage: fakeLoader(img), createCanvas: fakeCanvas(log)
  });
  assert.deepEqual(original, pngAttachment, 'original attachment stays untouched');
  assert.equal(result.name, '截图-编辑.png');
  assert.equal(result.size, SIG['image/png'].length);
  assert.ok(log.some(x => x[0] === 'translate' && x[1] === 200 && x[2] === 0), 'horizontal flip applied');
  assert.ok(log.some(x => x[0] === 'scale' && x[1] === -1 && x[2] === 1), 'horizontal mirror scale applied');
  assert.ok(log.some(x => x[0] === 'translate' && x[1] === -10 && x[2] === -5), 'crop offset applied');
  assert.ok(log.some(x => x[0] === 'toDataURL' && x[1] === 'image/png'));
  await assert.rejects(() => C.renderEditedImage({ name: 'a.txt', kind: 'text', size: 1, text: 'x' }, {}, { loadImage: fakeLoader(img), createCanvas: fakeCanvas(log) }), /仅支持编辑图片附件/);
});

test('renderEditedImage falls back to JPEG when WebP encoding is unavailable', async () => {
  const original = { name: '相册.webp', kind: 'image', size: SIG['image/webp'].length, data: dataUrlFor('image/webp'), mime: 'image/webp' };
  const log = [];
  const encoder = mime => mime === 'image/webp' ? pngData : dataUrlFor('image/jpeg');
  const result = await C.renderEditedImage(original, { flipH: false, flipV: true }, {
    loadImage: fakeLoader({ naturalWidth: 100, naturalHeight: 100 }),
    createCanvas: fakeCanvas(log, encoder)
  });
  assert.equal(result.name, '相册-编辑.jpg');
  assert.equal(C.imageMime(result.name), 'image/jpeg');
  assert.equal(C.cleanAttachment(result).name, result.name);
  assert.ok(log.some(x => x[0] === 'scale' && x[1] === 1 && x[2] === -1), 'vertical flip applied');
});

test('screenshot shortcut uses saved-file picker mode and never requests screen capture', () => {
  const app = createApp();
  const shortcut = app.document.querySelector('[data-attachment-mode="screenshot"]');
  assert.ok(shortcut, 'distinct screenshot shortcut exists');
  assert.match(shortcut.getAttribute('title'), /已保存的截图/);
  assert.match(shortcut.getAttribute('aria-label'), /不会截取屏幕/);
  assert.match(htmlSource, /id="screenshotInput"[^>]*accept="image\/png,image\/jpeg,image\/webp"/);
  assert.doesNotMatch(htmlSource, /getDisplayMedia|MediaProjection|SCREEN_CAPTURE|createScreenCaptureIntent/i);
  assert.doesNotMatch(appSource, /getDisplayMedia|MediaProjection|createScreenCaptureIntent/i);
  app.click('pickAttachments');
  shortcut.click();
  const [, id, mode] = app.mock.calls.filter(x => x[0] === 'pickAttachments').at(-1);
  assert.equal(mode, 'photos', 'native photos mode is reused for saved screenshots');
  app.mock.emit({ id, type: 'attachment-selection' });
  assert.doesNotMatch(app.mock.calls.map(x => x[0]).join(','), /capture|screen/i);
  app.dom.window.close();
});

test('image editor preview flips, crops and applies a fresh copy while leaving original bytes out of history', async () => {
  const app = createApp();
  const { window } = app;
  window.Image = class {
    set src(value) { this._src = value; setTimeout(() => { this.naturalWidth = 200; this.naturalHeight = 100; this.onload?.(); }, 0); }
  };
  const log = [];
  window.HTMLCanvasElement.prototype.getContext = () => ({
    setTransform: (...a) => log.push(['setTransform', ...a]),
    scale: (...a) => log.push(['scale', ...a]),
    save: () => log.push('save'), restore: () => log.push('restore'),
    translate: (...a) => log.push(['translate', ...a]),
    drawImage: (...a) => log.push(['drawImage', ...a])
  });
  window.HTMLCanvasElement.prototype.toDataURL = mime => dataUrlFor(mime);

  app.click('pickAttachments');
  app.document.querySelector('[data-attachment-mode="screenshot"]').click();
  const [, id] = app.mock.calls.filter(x => x[0] === 'pickAttachments').at(-1);
  app.mock.emit({ id, type: 'attachment-entry', index: 0, field: 'data', entry: { name: pngAttachment.name, mime: pngAttachment.mime, size: pngAttachment.size } });
  app.mock.emit({ id, type: 'attachment-part', index: 0, part: pngData.slice(0, 20) });
  app.mock.emit({ id, type: 'attachment-part', index: 0, part: pngData.slice(20) });
  app.mock.emit({ id, type: 'attachment-selection' });
  assert.equal(app.$('attachmentDraft').children.length, 1);
  assert.ok(app.$('attachmentDraft').querySelector('[data-edit-attachment="0"]'), 'image chip has an edit button');

  assert.ok(await waitFor(() => app.$('imageEditorBackdrop').classList.contains('show')), 'screenshot auto-opens preview editor');
  assert.equal(app.$('imageEditorFlipH').getAttribute('aria-pressed'), 'false');
  app.$('imageEditorFlipH').click();
  app.$('imageEditorFlipV').click();
  assert.equal(app.$('imageEditorFlipH').getAttribute('aria-pressed'), 'true');
  assert.equal(app.$('imageEditorFlipV').getAttribute('aria-pressed'), 'true');
  app.document.querySelector('[data-crop-aspect="1:1"]').click();
  assert.equal(app.document.querySelector('[data-crop-aspect="1:1"]').getAttribute('aria-pressed'), 'true');
  assert.ok(log.some(x => x[0] === 'scale' && x[1] === -1 && x[2] === -1), 'both flips drawn in preview');

  app.$('imageEditorReset').click();
  assert.equal(app.$('imageEditorFlipH').getAttribute('aria-pressed'), 'false');
  assert.equal(app.document.querySelector('[data-crop-aspect="original"]').getAttribute('aria-pressed'), 'true');
  app.$('imageEditorFlipH').click();
  app.$('imageEditorApply').click();
  assert.ok(await waitFor(() => !app.$('imageEditorBackdrop').classList.contains('show')));
  assert.match(app.$('attachmentDraft').textContent, /截图-编辑\.png/);
  assert.equal(app.$('attachmentDraft').querySelector('[data-edit-attachment="0"]') !== null, true, 'edited copy remains editable');

  // Escape/back closes the editor without applying changes.
  app.$('attachmentDraft').querySelector('[data-edit-attachment="0"]').click();
  assert.ok(await waitFor(() => app.$('imageEditorBackdrop').classList.contains('show')));
  assert.equal(window.onNativeBack(), true);
  assert.equal(app.$('imageEditorBackdrop').classList.contains('show'), false);
  assert.match(app.$('attachmentDraft').textContent, /截图-编辑\.png/);
  assert.match(cssSource, /\.image-editor-crop\{[^}]*box-shadow/);
  assert.match(cssSource, /\.attachment-chip \.attachment-edit/);
  app.dom.window.close();
});
