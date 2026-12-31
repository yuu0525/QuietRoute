'use strict';
const yaml = require('yaml');
const { createHash } = require('node:crypto');
const digest = (x) => createHash('sha256').update(JSON.stringify(x)).digest('hex');
function normalize(x) {
  if (Array.isArray(x)) return x.map(normalize);
  if (x && typeof x === 'object')
    return Object.fromEntries(
      Object.keys(x)
        .sort()
        .map((k) => [k, normalize(x[k])]),
    );
  return x;
}
function region(name) {
  const flag = name.match(/\p{Regional_Indicator}{2}/u)?.[0];
  if (flag) return [...flag].map((x) => String.fromCharCode(x.codePointAt(0) - 0x1f1e6 + 65)).join('');
  const names = {
    美国: 'US',
    美國: 'US',
    日本: 'JP',
    韩国: 'KR',
    香港: 'HK',
    加拿大: 'CA',
    新加坡: 'SG',
    台湾: 'TW',
    英国: 'GB',
    德国: 'DE',
    澳大利亚: 'AU',
    法国: 'FR',
    狮城: 'SG',
  };
  return (
    Object.entries(names).find(([n]) => name.includes(n))?.[1] ||
    name.match(/\b(US|JP|KR|HK|CA|SG|TW|GB|DE|AU|FR)\b/i)?.[1].toUpperCase() ||
    ''
  );
}
function security(x) {
  if (x['dialer-proxy'] || x['interface-name'] || x['routing-mark']) return '';
  if (
    x.type === 'vless' &&
    x.tls === true &&
    x.servername &&
    x['client-fingerprint'] &&
    /^[A-Za-z0-9_-]{43}=?$/.test(x['reality-opts']?.['public-key'] || '')
  )
    return (
      'VLESS + REALITY（已配置公钥' +
      (x['skip-cert-verify'] ? '，配置中另有跳过证书校验标志' : '') +
      '）'
    );
  if (x['skip-cert-verify'] || x['reality-opts']) return '';
  if (x.type === 'anytls' && x.sni) return 'AnyTLS（启用证书校验）';
  if (x.type === 'vless' && x.tls === true && x.servername) return 'VLESS + TLS（启用证书校验）';
  return '';
}
function parse(raw) {
  const doc = yaml.parseDocument(raw, { prettyErrors: false, logLevel: 'error', schema: 'core' });
  if (doc.errors.length || doc.warnings.length) throw Error('parse');
  const list = doc.get('proxies')?.toJS(doc, { maxAliasCount: 100 });
  if (!Array.isArray(list)) throw Error('list');
  const names = new Set(),
    nodes = [];
  for (const item of list) {
    if (
      !item ||
      typeof item.name !== 'string' ||
      !item.name.trim() ||
      !item.type ||
      !item.server ||
      !item.port ||
      names.has(item.name)
    )
      throw Error('invalid');
    const { name, ...body } = item;
    names.add(name);
    if (
      /^(❗|👇|剩余流量|流量重置|套餐到期|官网[:：])/.test(name.trim()) ||
      (!region(name) && /^(用不了|反馈|店铺|导航|教程)/.test(name.trim()))
    )
      continue;
    nodes.push({
      name,
      key: digest(name),
      id: digest(normalize(body)),
      area: region(name),
      security: security(item),
      type: item.type,
    });
  }
  if (!nodes.length) throw Error('empty');
  return nodes;
}
const snapshot = (nodes) => Object.fromEntries(nodes.map((n) => [n.key, n.id]));
function compare(a, b) {
  const old = new Map(Object.entries(a)),
    next = new Map(Object.entries(b));
  for (const [k, v] of old)
    if (next.get(k) === v) {
      old.delete(k);
      next.delete(k);
    }
  let renamed = 0,
    changed = 0;
  for (const [k, v] of old) {
    const match = [...next].find(([key, id]) => id === v);
    if (match) {
      old.delete(k);
      next.delete(match[0]);
      renamed++;
    }
  }
  for (const k of old.keys())
    if (next.has(k)) {
      old.delete(k);
      next.delete(k);
      changed++;
    }
  return { added: next.size, removed: old.size, renamed, changed };
}
module.exports = { digest, normalize, region, security, parse, snapshot, compare };
