const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../app/src/main/assets/core.js');

const settings = { model: 'sample', stream: true, customParams: false };

test('no media generation or file export helpers remain exported', () => {
  for (const key of ['OUTPUT_FORMATS', 'outputInstruction', 'generatedFile']) {
    assert.equal(C[key], undefined, key + ' must be removed');
  }
});

test('normalize base URL and endpoint', () => {
  assert.equal(C.normalizeBase('https://api.openai.com'), 'https://api.openai.com/v1');
  assert.equal(C.normalizeBase(' https://example.org/openai/v1/ '), 'https://example.org/openai/v1');
  assert.equal(C.normalizeBase('https://example.org/v1/chat/completions'), 'https://example.org/v1');
  assert.equal(C.endpoint('http://localhost:1234/v1/', 'models'), 'http://localhost:1234/v1/models');
  assert.throws(() => C.normalizeBase('ftp://server/'), /仅支持/);
  assert.throws(() => C.normalizeBase('https://name:pass@example.com/v1'), /用户名/);
  assert.throws(() => C.normalizeBase('https://example.com/v1?key=secret'), /查询参数/);
});
test('model discovery variants and missing list', () => {
  assert.deepEqual(C.parseModels(JSON.stringify({data:[{id:'zeta'},{id:'alpha'},{id:'alpha'}]})), ['alpha','zeta']);
  assert.deepEqual(C.parseModels(JSON.stringify({models:[{name:'one'},'two']})), ['one','two']);
  assert.throws(() => C.parseModels('{}'), /手动填写/);
});
test('payload adds best-effort stream_options only for stream and opt-in', () => {
  const config = { model:'sample', stream:true, systemPrompt:'You are helpful.', customParams:false };
  const payload = C.buildPayload(config, [{role:'user',content:'Question'},{role:'assistant',content:'',error:'Failed'}]);
  assert.deepEqual(payload, {
    model:'sample', stream:true, stream_options:{include_usage:true},
    messages:[{role:'system',content:'You are helpful.'},{role:'user',content:'Question'}]
  });
  assert.equal('stream_options' in C.buildPayload(config, [{role:'user',content:'hi'}], { includeUsage: false }), false);
  assert.equal('stream_options' in C.buildPayload({ ...config, stream: false }, [{role:'user',content:'hi'}]), false);
  assert.equal(C.buildPayload({...config,customParams:true,temperature:'0.4',maxTokens:'512'},[{role:'user',content:'hi'}]).max_tokens,512);
  assert.throws(() => C.buildPayload({...config,customParams:true,temperature:'2.5'},[]), /温度/);
});
test('parseUsage accepts real server usage and never fabricates missing fields', () => {
  assert.deepEqual(C.parseUsage({ prompt_tokens: 12, completion_tokens: 34, total_tokens: 46 }), { input: 12, output: 34, total: 46 });
  assert.deepEqual(C.parseUsage({ input_tokens: 8, output_tokens: 9 }), { input: 8, output: 9, total: null });
  assert.deepEqual(C.parseUsage({ prompt_tokens: 5, completion_tokens: -1, total_tokens: 'bad' }), { input: 5, output: null, total: null });
  assert.equal(C.parseUsage(null), null);
  assert.equal(C.parseUsage({}), null);
  assert.deepEqual(C.parseUsage({ prompt_tokens: 1.5, completion_tokens: 2, total_tokens: 3 }), { input: null, output: 2, total: 3 });
  assert.equal(C.parseUsage('12'), null);
});

test('SSE accepts split and multiline CRLF frames', () => {
  const data=[]; const parser=new C.SSEParser(x=>data.push(x));
  parser.push('data: first');
  parser.push(' part\r\n\r\ndata: second\r\ndata: line\r\n\r\ndata: [DONE]\n\n');
  parser.finish();
  assert.deepEqual(data,['first part','second\nline']);
});
test('error messages and content segments', () => {
  assert.match(C.errorMessage(401, '{}'), /API Key/);
  assert.match(C.errorMessage(302, ''), /重定向/);
  assert.match(C.errorMessage(404, '<script>bad</script>'), /不存在/);
  assert.equal(C.contentText([{text:'a'},{text:'b'}]), 'ab');
});

test('SSE [DONE] fires onDone immediately once and ignores subsequent chunks', () => {
  const data = [];
  let doneCount = 0;
  const parser = new C.SSEParser(x => data.push(x), () => doneCount++);
  parser.push('data: {"a":1}\n\n');
  parser.push('data: [DONE]\n\n');
  assert.equal(doneCount, 1, 'onDone must fire on [DONE] without finish()');
  assert.equal(parser.ended, true);
  assert.deepEqual(data, ['{"a":1}']);
  parser.push('data: {"a":2}\n\n');
  parser.push('data: [DONE]\n\n');
  parser.finish();
  assert.equal(doneCount, 1);
  assert.deepEqual(data, ['{"a":1}']);
});
test('SSE handles CR-only and CRLF split across chunks', () => {
  const data = [];
  let done = 0;
  const parser = new C.SSEParser(x => data.push(x), () => done++);
  parser.push('data: one\r');
  parser.push('\r');       // CR-only blank line, must not be confused with CRLF
  parser.push('data: two\r');
  parser.push('\n\r\n');   // completes CRLF plus blank line
  assert.deepEqual(data, ['one', 'two']);
  parser.push('data: three\r\rdata: [DONE]\r');
  parser.push('\r');
  assert.equal(done, 1);
  assert.equal(parser.ended, true);
  assert.deepEqual(data, ['one', 'two', 'three']);
});
test('SSE finish flushes frame without trailing blank line', () => {
  const data = [];
  let done = 0;
  const parser = new C.SSEParser(x => data.push(x), () => done++);
  parser.push('data: alpha\n\ndata: beta');
  parser.finish();
  assert.deepEqual(data, ['alpha', 'beta']);
  assert.equal(done, 0);
  const cr = [];
  const p2 = new C.SSEParser(x => cr.push(x), () => done++);
  p2.push('data: gamma\r');
  p2.finish();
  assert.deepEqual(cr, ['gamma']);

  let eofDone = 0;
  const p3 = new C.SSEParser(() => {}, () => eofDone++);
  p3.push('data: [DONE]');
  p3.finish();
  assert.equal(eofDone, 1);
});
test('SSE guards huge residual lines and events with clear errors', () => {
  const p1 = new C.SSEParser(() => {});
  assert.throws(() => p1.push('data: ' + 'x'.repeat(1024 * 1024 + 10)), /1MB/);
  const p2 = new C.SSEParser(() => {});
  assert.throws(() => p2.push('data: ' + 'a'.repeat(600 * 1024) + '\ndata: ' + 'b'.repeat(600 * 1024) + '\n\n'), /1MB/);
});

test('RevealBuffer paces at charsPerSecond and adapts to large backlog within ~2s', () => {
  const buffer = new C.RevealBuffer();
  assert.equal(buffer.charsPerSecond, 120);
  buffer.append('x'.repeat(120));
  assert.equal(buffer.advance(0), '');
  assert.equal(buffer.advance(500).length, 60);
  assert.equal(buffer.advance(1000), 'x'.repeat(120));
  assert.equal(buffer.backlog, 0);

  const large = new C.RevealBuffer({ charsPerSecond: 120, maxCatchUpMs: 2000 });
  large.append('a'.repeat(12000)); // 100s at base speed
  large.advance(0);
  large.advance(1000);
  assert.ok(large.backlog > 0, 'should not dump everything instantly');
  large.advance(2000);
  assert.equal(large.backlog, 0, 'large backlog should be caught up within ~2s');
  assert.equal(large.visible().length, 12000);

  const custom = new C.RevealBuffer(60);
  custom.append('abcdef');
  custom.advance(0);
  assert.equal(custom.advance(50), 'abc');
});
test('RevealBuffer keeps surrogate pairs intact, finish does not flush, flush/stop shows all', () => {
  const text = '😀😁😂😃😄';
  const buffer = new C.RevealBuffer({ charsPerSecond: 100 });
  buffer.append(text);
  buffer.finish();
  buffer.advance(0);
  let seen = '';
  for (let t = 10; t <= 500; t += 10) {
    const visible = buffer.advance(t);
    assert.equal((visible.match(/[\uD800-\uDBFF]/g) || []).length, (visible.match(/[\uDC00-\uDFFF]/g) || []).length, 'no lone surrogate in visible text');
    assert.ok(text.startsWith(visible));
    seen = visible;
  }
  assert.equal(seen, text);
  assert.equal(buffer.done, true);
  assert.equal(buffer.backlog, 0);

  const late = new C.RevealBuffer({ charsPerSecond: 10 });
  late.append('hello world');
  late.finish();
  assert.equal(late.advance(0), '');
  assert.equal(late.advance(50), '');
  assert.equal(late.done, false);
  assert.equal(late.flush(), 'hello world');
  assert.equal(late.done, true);
  assert.equal(late.backlog, 0);

  const stopped = new C.RevealBuffer({ charsPerSecond: 10 });
  stopped.append('abc');
  stopped.stop();
  assert.equal(stopped.visible(), 'abc');
  stopped.append('def');
  assert.equal(stopped.visible(), 'abcdef');
});
