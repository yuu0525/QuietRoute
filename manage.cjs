'use strict';
const fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path');
const { execFileSync } = require('node:child_process');
const yaml = require('yaml');
const { parse } = require('./nodes.cjs');
const { context } = require('./evaluate.cjs');
const { save } = require('./check.cjs');
process.umask(0o077);
const home = os.homedir(),
  support = path.join(home, 'Library/Application Support');
const dir = path.join(support, 'QuietRoute'),
  base = path.join(support, 'io.github.clash-verge-rev.clash-verge-rev');
const label = 'local.quietroute.watch',
  domain = 'gui/' + process.getuid(),
  job = domain + '/' + label;
const plist = path.join(home, 'Library/LaunchAgents', label + '.plist');
const settings = path.join(dir, 'settings.json');
function launch(...args) {
  return execFileSync('/bin/launchctl', args, { stdio: 'pipe', encoding: 'utf8' });
}
function loaded() {
  try {
    launch('print', job);
    return true;
  } catch {
    return false;
  }
}
function stop() {
  if (loaded()) launch('bootout', job);
}
function start() {
  launch('enable', job);
  if (!loaded()) launch('bootstrap', domain, plist);
}
function owned() {
  return (
    fs.existsSync(settings) &&
    JSON.parse(fs.readFileSync(settings, 'utf8')).owner === label &&
    fs.lstatSync(dir).isDirectory() &&
    fs.statSync(dir).uid === process.getuid()
  );
}
function xml(s) {
  return s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}
function jobFile(source) {
  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict>\n' +
    '<key>Label</key><string>' +
    label +
    '</string>\n' +
    '<key>ProgramArguments</key><array><string>' +
    xml(process.execPath) +
    '</string>' +
    '<string>--max-old-space-size=192</string><string>' +
    xml(path.join(dir, 'check.cjs')) +
    '</string></array>\n' +
    '<key>WatchPaths</key><array><string>' +
    xml(source) +
    '</string><string>' +
    xml(path.dirname(source)) +
    '</string></array>\n' +
    '<key>RunAtLoad</key><true/><key>ThrottleInterval</key><integer>5</integer>\n' +
    '<key>ProcessType</key><string>Background</string><key>LowPriorityIO</key><true/>\n' +
    '</dict></plist>\n'
  );
}
function install() {
  const cfg = yaml.parse(fs.readFileSync(path.join(base, 'profiles.yaml'), 'utf8'), {
    logLevel: 'silent',
  });
  const profile = cfg.items.find((x) => x.uid === cfg.current && x.type === 'remote');
  if (!profile || !/^[-_a-zA-Z0-9]+\.ya?ml$/.test(profile.file)) throw Error('profile');
  const source = path.join(base, 'profiles', profile.file);
  if (!fs.lstatSync(source).isFile()) throw Error('source');
  parse(fs.readFileSync(source, 'utf8'));
  if ((fs.existsSync(dir) || fs.existsSync(plist) || loaded()) && !owned()) throw Error('conflict');
  if (__dirname === dir) throw Error('location');
  const previous = owned() ? JSON.parse(fs.readFileSync(settings, 'utf8')).source : null;
  stop();
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.mkdirSync(path.dirname(plist), { recursive: true });
  save(settings, JSON.stringify({ source, owner: label }));
  if (previous !== source)
    for (const file of ['state.json', '换节点建议.txt', 'status.txt'])
      fs.rmSync(path.join(dir, file), { force: true });
  for (const file of ['manage.cjs', 'check.cjs', 'evaluate.cjs', 'nodes.cjs'])
    save(path.join(dir, file), fs.readFileSync(path.join(__dirname, file)));
  const dep = path.join(dir, 'node_modules/yaml');
  fs.mkdirSync(path.dirname(dep), { recursive: true });
  fs.cpSync(path.join(__dirname, 'node_modules/yaml'), dep, { recursive: true });
  save(plist, jobFile(source));
  execFileSync('/usr/bin/plutil', ['-lint', plist], { stdio: 'pipe' });
  start();
  console.log('已启用 QuietRoute。首次仅建立基准，节点变化后自动检测。');
}
async function advice() {
  if (!fs.existsSync(path.join(dir, '换节点建议.txt'))) return;
  const state = JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8'));
  if (!state.recommendation || Date.now() - state.at > 6 * 3600000) return;
  const source = JSON.parse(fs.readFileSync(settings, 'utf8')).source;
  const raw = fs.readFileSync(source, 'utf8');
  if (require('./nodes.cjs').digest(raw) !== state.raw) return;
  const live = await context(parse(raw));
  if (live.current.key === state.current && live.available.some((n) => n.key === state.recommendation))
    console.log(fs.readFileSync(path.join(dir, '换节点建议.txt'), 'utf8'));
}
async function main(action) {
  if (process.platform !== 'darwin') throw Error('os');
  if (action === 'install') return install();
  if (!owned()) throw Error('missing');
  switch (action) {
    case 'start':
      return start();
    case 'stop':
      launch('disable', job);
      return stop();
    case 'uninstall':
      stop();
      fs.rmSync(plist, { force: true });
      for (const file of [
        'check.cjs',
        'nodes.cjs',
        'evaluate.cjs',
        'manage.cjs',
        'settings.json',
        'state.json',
        'status.txt',
        '换节点建议.txt',
      ])
        fs.rmSync(path.join(dir, file), { force: true });
      fs.rmSync(path.join(dir, 'node_modules/yaml'), { recursive: true, force: true });
      for (const d of [path.join(dir, 'node_modules'), dir]) {
        if (fs.existsSync(d) && !fs.readdirSync(d).length) fs.rmdirSync(d);
      }
      console.log('QuietRoute 已卸载。');
      return;
    case 'status':
      console.log(loaded() ? '已启用按需检测。' : '未加载。');
      if (fs.existsSync(path.join(dir, 'status.txt')))
        console.log(fs.readFileSync(path.join(dir, 'status.txt'), 'utf8').trim());
      return;
    case 'advice':
      return advice();
    default:
      throw Error('usage');
  }
}
if (require.main === module)
  main(process.argv[2] || 'advice').catch((e) => {
    const messages = {
      profile: '请在 Clash Verge Rev 里选中一个远程订阅。',
      conflict: '安装目录或任务已存在，已停止。',
      missing: '未找到 QuietRoute 安装。',
      os: '需要 macOS。',
      usage: 'install | start | stop | status | advice | uninstall',
    };
    console.error(messages[e.message] || '操作未完成，请检查 Clash 的服务模式、订阅和本机权限。');
    process.exitCode = 1;
  });
