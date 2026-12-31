'use strict';
const fs = require('node:fs'),
  path = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');
const { parse, snapshot, compare, digest } = require('./nodes.cjs');
const { context, evaluate } = require('./evaluate.cjs');
process.umask(0o077);

function save(file, value) {
  const tmp = file + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, value, { mode: 0o600, flag: 'wx' });
  fs.renameSync(tmp, file);
}
function report(a, choice, count, stamp) {
  const b = choice.best;
  const format = (n) => (Number.isFinite(n) ? String(n) : '无结果');
  function row(n) {
    return (
      '  ' +
      n.name +
      '（' +
      n.area +
      '）  中位延迟 ' +
      format(n.m.med) +
      ' ms，抖动 ' +
      format(n.m.jitter) +
      ' ms，成功 ' +
      n.m.ok +
      '/8，最慢成功响应 ' +
      format(n.m.peak) +
      ' ms'
    );
  }
  return [
    '建议从 ' + a.name + ' 换到 ' + b.name,
    stamp + ' · 本轮初筛 ' + count + ' 条线路',
    '',
    a.area === b.area
      ? '保留原地区标签 ' + b.area + '。'
      : '跨地区 ' + a.area + ' → ' + b.area + '，可能改变服务地区和登录环境。',
    choice.why + '。两轮独立比较均达到建议门槛。',
    '',
    '第一轮',
    row(a),
    row(choice.first),
    '',
    '再次验证',
    row(choice.current),
    row(b),
    '',
    '当前配置  ' + (a.security || '未能核实对端验证配置'),
    '候选配置  ' + b.security,
    '配置检查无法证明运营方可信或确定真实出口。地区取自标签。',
    '延迟来自 Google 和 Cloudflare 的 HTTPS 204 测试，抖动按各站点中位数的绝对偏差中位数计算。',
    '这是测试时的结果。若已切换、换网或超过 6 小时，请重新评估。未自动切换。',
    '',
  ].join('\n');
}
async function run({
  source,
  dir = __dirname,
  force = false,
  load = context,
  assess = evaluate,
  pause = sleep,
}) {
  const file = path.join(dir, 'state.json'),
    advice = path.join(dir, '换节点建议.txt');
  const status = (msg) =>
    save(path.join(dir, 'status.txt'), new Date().toLocaleString('zh-CN') + '  ' + msg + '\n');
  const prev = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
  let raw, nodes;
  for (const ms of [550, 1200, 2400]) {
    await pause(ms);
    try {
      raw = fs.readFileSync(source, 'utf8');
      if (!force && prev.raw === digest(raw)) return;
      const parsed = parse(raw);
      await pause(400);
      if (fs.readFileSync(source, 'utf8') === raw) {
        nodes = parsed;
        break;
      }
    } catch {
      /* A subscription can be rewritten in multiple chunks. */
    }
  }
  if (!nodes) {
    status('订阅文件暂不可读，已保留上次基准。');
    return;
  }
  const snap = snapshot(nodes),
    delta = compare(prev.nodes || {}, snap);
  const changed = Object.values(delta).some(Boolean);
  const base = { raw: digest(raw), nodes: snap, history: prev.history || {}, delta };
  if (prev.nodes && !changed && !force) {
    save(file, JSON.stringify({ ...prev, raw: base.raw }));
    return;
  }
  fs.rmSync(advice, { force: true });
  if (!prev.nodes && !force) {
    save(file, JSON.stringify(base));
    status('已建立基准，等待订阅变化。');
    return;
  }
  const note =
    '新增 ' +
    delta.added +
    '，移除 ' +
    delta.removed +
    '，改名 ' +
    delta.renamed +
    '，参数变化 ' +
    delta.changed +
    '。';
  let ctx;
  for (const ms of [1000, 2500, 5000, 10000]) {
    await pause(ms);
    try {
      ctx = await load(nodes);
      break;
    } catch {}
  }
  if (!ctx) {
    status('当前未匹配到已加载的手选策略组。保留基准，等待下次触发。');
    return;
  }
  const result = await assess(ctx, base.history);
  const live = await load(nodes);
  if (
    live.current.key !== ctx.current.key ||
    live.group !== ctx.group ||
    fs.readFileSync(source, 'utf8') !== raw ||
    (result.choice && !live.available.some((n) => n.key === result.choice.best.key))
  ) {
    status('测试时选择或配置发生变化，已丢弃本轮建议。');
    return;
  }
  const now = Date.now();
  if (result.choice)
    save(
      advice,
      report(ctx.current, result.choice, result.count, new Date(now).toLocaleString('zh-CN')),
    );
  save(
    file,
    JSON.stringify({
      ...base,
      at: now,
      current: ctx.current.key,
      count: result.count,
      history: result.history,
      recommendation: result.choice?.best.key || null,
    }),
  );
  status(
    (prev.nodes ? note : '') +
      '初筛 ' +
      result.count +
      ' 条线路。' +
      (result.choice ? '已有本地建议。' : '暂无换节点建议。'),
  );
}
if (require.main === module) {
  const settings = JSON.parse(fs.readFileSync(path.join(__dirname, 'settings.json'), 'utf8'));
  run({ source: settings.source, force: process.argv.includes('--now') }).catch(() => {
    save(path.join(__dirname, 'status.txt'), '检测未完成，已保留上次基准。\n');
    process.exitCode = 1;
  });
}
module.exports = { run, save, report };
