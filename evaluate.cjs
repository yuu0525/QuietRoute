'use strict';
const http = require('node:http'),
  fs = require('node:fs');
const { setTimeout: sleep } = require('node:timers/promises');
const { parse, snapshot, compare } = require('./nodes.cjs');
const root =
  require('node:os').homedir() +
  '/Library/Application Support/io.github.clash-verge-rev.clash-verge-rev/';
const urls = ['https://www.gstatic.com/generate_204', 'https://cp.cloudflare.com/generate_204'];
function api(path) {
  const socketPath = '/var/run/clash-verge-service/users/' + process.getuid() + '/verge-mihomo.sock';
  const stat = fs.lstatSync(socketPath);
  if (!stat.isSocket() || stat.uid !== process.getuid()) throw Error('socket');
  return new Promise((resolve, reject) => {
    const req = http.get({ socketPath, path, agent: false, signal: AbortSignal.timeout(5800) }, (r) => {
      let s = '';
      r.on('data', (b) => {
        s += b;
        if (s.length > 8e6) req.destroy(Error('size'));
      });
      r.on('error', reject);
      r.on('end', () => {
        if (path.includes('/delay?') && [503, 504].includes(r.statusCode)) return resolve({ delay: 0 });
        if (r.statusCode !== 200) return reject(Error('api-' + r.statusCode));
        try {
          resolve(JSON.parse(s));
        } catch {
          reject(Error('json'));
        }
      });
    });
    req.on('error', reject);
  });
}
async function context(nodes) {
  if (!nodes.length) throw Error('empty');
  const actual = parse(fs.readFileSync(root + 'clash-verge.yaml', 'utf8'));
  if (Object.values(compare(snapshot(nodes), snapshot(actual))).some(Boolean)) throw Error('reload');
  const mode = (await api('/configs')).mode?.toLowerCase();
  if (mode !== 'rule') throw Error('mode');
  const { proxies: p } = await api('/proxies');
  const selectors = Object.values(p).filter((x) => x.type === 'Selector' && x.name !== 'GLOBAL');
  const score = (x) =>
    selectors.filter((y) => y.now === x.name).length * 1000 +
    nodes.filter((n) => x.all.includes(n.name)).length;
  selectors.sort((a, b) => score(b) - score(a));
  const group = selectors[0];
  if (selectors.length > 1 && score(group) === score(selectors[1])) throw Error('ambiguous');
  if (!group) throw Error('group');
  const available = nodes.filter(
    (n) =>
      group.all.includes(n.name) && Object.hasOwn(p, n.name) && p[n.name].type.toLowerCase() === n.type,
  );
  const current = available.find((x) => x.name === group.now);
  if (
    !current ||
    /[\p{C}]|https?:|@/iu.test(current.name.replaceAll('\u200d', '')) ||
    current.name.length > 100 ||
    available.length < nodes.length * 0.7
  )
    throw Error('selection');
  return { current, available, group: group.name };
}
async function probe(n, url) {
  const query = new URLSearchParams({ url, timeout: '3500', expected: '204' });
  const r = await api('/proxies/' + encodeURIComponent(n.name) + '/delay?' + query);
  return Number.isFinite(r.delay) && r.delay > 0 ? r.delay : 0;
}
async function parallel(items, fn, limit = 5) {
  const q = [...items];
  let err;
  await Promise.all(
    Array.from({ length: limit }, async () => {
      while (q.length && !err) {
        const n = q.shift();
        try {
          await fn(n);
        } catch (e) {
          err = e;
        }
      }
    }),
  );
  if (err) throw err;
}
const median = (a) => {
  if (!a.length) return Infinity;
  const b = [...a].sort((x, y) => x - y),
    i = Math.floor(b.length / 2);
  return (b[i] + b[b.length - 1 - i]) / 2;
};
function metrics(samples) {
  const ok = samples.filter(Boolean),
    med = median(ok);
  const endpoints = [0, 1].map((i) => median(samples.filter((x, j) => x && j % 2 === i)));
  const deviations = samples
    .map((x, i) => (x ? Math.abs(x - endpoints[i % 2]) : null))
    .filter((x) => x !== null);
  const jitter = median(deviations);
  return {
    med,
    jitter,
    peak: ok.length ? Math.max(...ok) : Infinity,
    ok: ok.length,
    total: samples.length,
    endpoints,
  };
}
function rank(n) {
  const m = n.m;
  return m.med + 1.8 * m.jitter + 350 * (m.total - m.ok) + n.penalty;
}
function reason(a, b, cross) {
  if (
    !b.security ||
    !b.area ||
    !a.area ||
    b.id === a.id ||
    b.m.total !== 8 ||
    b.m.ok !== 8 ||
    b.m.peak > Math.max(1000, b.m.med * 4) ||
    b.m.jitter > Math.max(35, b.m.med * 0.22) ||
    b.badHistory
  )
    return '';
  if (a.m.ok <= (cross ? 4 : 6) && b.m.med < Math.min(750, a.m.med * 1.2 + 50))
    return '多轮测试中当前线路反复失败，候选全部成功';
  if (a.m.ok < 6) return '';
  const margin = a.m.med - b.m.med;
  const wins = b.samples.filter((x, i) => !a.samples[i] || x < a.samples[i]).length;
  const both = b.m.endpoints.every((x, i) => x < a.m.endpoints[i] * (cross ? 0.7 : 0.95));
  if (
    margin >= (cross ? 150 : 50) &&
    margin >= a.m.med * (cross ? 0.5 : 0.25) &&
    wins >= 6 &&
    both &&
    b.m.jitter <= a.m.jitter + 15
  )
    return '两个测试站点的中位延迟均更低，8 轮中有 ' + wins + ' 轮更快或当前线路超时';
  if (!cross && a.m.jitter >= 60 && b.m.jitter <= a.m.jitter * 0.4 && b.m.med <= a.m.med * 1.05)
    return '同地区候选的延迟波动明显更小，响应时间相近或更快';
  return '';
}
function pick(a, finalists) {
  const others = finalists.filter((x) => x !== a).sort((x, y) => rank(x) - rank(y));
  const same = others.filter((b) => b.area === a.area);
  const local = same.find((b) => reason(a, b, false));
  const ref = local || a;
  const foreign = others.find(
    (b) =>
      b.area !== a.area &&
      reason(a, b, true) &&
      reason(ref, b, true) &&
      !same.some(
        (c) =>
          c.m.ok === 8 &&
          !c.badHistory &&
          c.m.jitter <= 45 &&
          (c.m.med - b.m.med < 150 || b.m.med > c.m.med * 0.5),
      ),
  );
  const best = foreign || local;
  return best ? { best, why: reason(a, best, !!foreign) } : null;
}
async function evaluate(ctx, past = {}, probeFn = probe, pause = sleep) {
  const { available, current: a } = ctx;
  if (!a.area) throw Error('unknown-area');
  const all = available.filter(
    (n) =>
      n === a ||
      (n.security &&
        n.area &&
        !/\p{C}|https?:|@/iu.test(n.name.replaceAll('\u200d', '')) &&
        n.name.length <= 100),
  );
  if (all.length > 200) throw Error('limit');
  const since = Date.now() - 30 * 86400000;
  const history = {};
  for (const n of all) {
    const old = (past[n.id] || []).filter((h) => h.at > since).slice(-4);
    if (old.length) history[n.id] = old;
    const failures = old.reduce((v, h) => v + 8 - h.ok, 0);
    n.badHistory = old.length > 0 && failures >= old.length * 2;
    n.penalty = old.length
      ? Math.min(100, (failures * 30) / old.length + median(old.map((h) => h.jitter ?? 100)) * 0.25)
      : 0;
    n.samples = [];
  }
  async function round(list, i) {
    await parallel(list, async (n) => {
      n.samples.push(await probeFn(n, urls[i % 2]));
      n.m = metrics(n.samples);
    });
  }
  await round(all, 0);
  const pool = all.filter((n) => n !== a && n.id !== a.id && n.m.ok).sort((x, y) => rank(x) - rank(y));
  const same = pool.filter((n) => n.area === a.area).slice(0, 6);
  const away = [];
  for (const n of pool)
    if (n.area !== a.area && away.length < 5 && away.filter((b) => b.area === n.area).length < 2)
      away.push(n);
  const finalists = [a, ...same, ...away];
  for (let i = 1; i < 8; i++) {
    await pause(1350);
    await round(finalists, i);
  }
  for (const n of finalists) {
    const { ok, jitter, med } = n.m;
    history[n.id] = [...(history[n.id] || []), { at: Date.now(), ok, jitter, med }].slice(-4);
  }
  // A provisional winner has to win again in an independent paired run.
  const tentative = pick(a, finalists);
  let choice = null;
  if (tentative) {
    const pair = [a, tentative.best].map((n) => ({ ...n, samples: [] }));
    await pause(5000);
    for (let i = 0; i < 8; i++) {
      if (i) await pause(1600);
      await round(pair, i);
    }
    const check = pick(pair[0], pair);
    if (check) choice = { best: pair[1], current: pair[0], why: check.why, first: tentative.best };
  }
  return { history, choice, count: all.length, finalists };
}
module.exports = { context, evaluate, metrics, pick, reason, rank, probe };
