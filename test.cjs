'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict');
const fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path');
const { parse, snapshot, compare, region, security } = require('./nodes.cjs');
const { metrics, evaluate, pick } = require('./evaluate.cjs');
const { run } = require('./check.cjs');
const raw = (name = '🇺🇸 A', port = 443) =>
  JSON.stringify({
    proxies: [
      {
        name,
        type: 'anytls',
        server: 'test.invalid',
        port,
        sni: 'test.invalid',
        password: 'fictional-only',
      },
      { name: '🇯🇵 B', type: 'anytls', server: 'other.invalid', port: 443, sni: 'other.invalid' },
    ],
  });
const diff = (a, b) => compare(snapshot(parse(a)), snapshot(parse(b)));
const pause = async () => {};
const make = (key, area, ms) => {
  const samples = Array.isArray(ms) ? ms : Array(8).fill(ms);
  return { id: key, key, area, name: key, security: 'TLS', penalty: 0, samples, m: metrics(samples) };
};
test('pure rename keeps identity', () =>
  assert.deepEqual(diff(raw(), raw('🇺🇸 New')), { added: 0, removed: 0, renamed: 1, changed: 0 }));
test('parameter change, removal, addition and reordering', () => {
  assert.equal(diff(raw(), raw('🇺🇸 A', 8443)).changed, 1);
  const obj = JSON.parse(raw());
  obj.proxies.reverse();
  assert.ok(!Object.values(diff(raw(), JSON.stringify(obj))).some(Boolean));
  obj.proxies.pop();
  assert.equal(diff(raw(), JSON.stringify(obj)).removed, 1);
  assert.equal(diff(JSON.stringify(obj), raw()).added, 1);
});
test('malformed or duplicate data cannot become a baseline', () => {
  for (const x of ['proxies: [', 'proxies: []', raw('🇯🇵 B')]) assert.throws(() => parse(x));
});
test('region labels and verification checks', () => {
  assert.equal(region('美国 东部'), 'US');
  assert.equal(region('🇯🇵 Tokyo'), 'JP');
  assert.equal(region('unknown'), '');
  assert.equal(security({ type: 'anytls', sni: 'example.invalid', 'skip-cert-verify': true }), '');
  assert.equal(security({ type: 'vless', tls: false }), '');
  assert.ok(security({ type: 'anytls', sni: 'test.invalid' }));
});
test('median and jitter separate two destinations', () => {
  const m = metrics([100, 300, 100, 300, 100, 300, 100, 300]);
  assert.equal(m.med, 200);
  assert.equal(m.jitter, 0);
});
test('same region first, small differences suppressed', () => {
  const a = make('a', 'US', 300),
    near = make('b', 'US', 210),
    far = make('c', 'JP', 110);
  assert.equal(pick(a, [a, near, far]).best.key, 'b');
  assert.equal(pick(a, [a, make('b', 'US', 260), make('c', 'JP', 170)]), null);
  assert.equal(pick(a, [a, far]).best.key, 'c');
});
test('failures, high jitter, past problems and unknown location block suggestions', () => {
  const a = make('a', 'US', 400);
  for (const b of [
    make('b', 'US', [30, 30, 0, 30, 30, 30, 30, 30]),
    make('b', 'US', [30, 40, 200, 220, 30, 40, 200, 220]),
    { ...make('b', 'US', 80), badHistory: true },
    make('b', '', 70),
    { ...make('b', 'US', 70), security: '' },
  ])
    assert.equal(pick(a, [a, b]), null);
});
test('repeated failures justify a healthy local alternative', () => {
  const a = make('a', 'US', [0, 0, 0, 0, 0, 0, 0, 0]);
  assert.ok(pick(a, [a, make('b', 'US', 240)]));
});
test('paired retest vetoes a transient win', async () => {
  const [a, b] = parse(raw());
  let calls = 0;
  const result = await evaluate(
    { current: a, available: [a, b] },
    {},
    async (n) => {
      calls++;
      return n.key === a.key ? 400 : calls > 16 ? 395 : 90;
    },
    pause,
  );
  assert.equal(calls, 32);
  assert.equal(result.choice, null);
});
test('isolated lifecycle with no external connections', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quietroute-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const source = path.join(dir, 'mock.yaml'),
    advice = path.join(dir, '换节点建议.txt');
  let runs = 0,
    fast = true;
  const opts = {
    source,
    dir,
    pause,
    load: async (nodes) => ({ current: nodes[0], available: nodes, group: 'main' }),
    assess: async (ctx, past) => {
      runs++;
      return evaluate(
        ctx,
        past,
        async (n) => (n.key === ctx.current.key ? 400 : fast ? 100 : 390),
        pause,
      );
    },
  };
  const update = async (str) => {
    fs.writeFileSync(source, str);
    await run(opts);
  };
  await update(raw());
  await update(raw() + ' ');
  assert.equal(runs, 0);
  await update(raw('🇺🇸 New'));
  assert.equal(runs, 1);
  assert.match(fs.readFileSync(advice, 'utf8'), /再次验证/);
  const state = fs.readFileSync(path.join(dir, 'state.json'), 'utf8');
  assert.doesNotMatch(state, /fictional|invalid|New/);
  assert.equal(JSON.parse(state).delta.renamed, 1);
  await update('proxies: [');
  assert.equal(fs.readFileSync(path.join(dir, 'state.json'), 'utf8'), state);
  fast = false;
  await update(raw('🇺🇸 New', 8443));
  assert.equal(runs, 2);
  assert.ok(!fs.existsSync(advice));
});
