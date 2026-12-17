import test from 'node:test';
import assert from 'node:assert/strict';
import { reorderCards, withoutCards } from '../src/client/main-card-sorting.js';
import { compileMainConfig, legacyMainConfig, extendMainNode, mainNodeName, mainNodeSummary, parseMainEndpointLine } from '../src/shared/main-subscription.js';
import { readMainRecord, readMainBackup, readOriginalHistory, readOriginalVersion, saveMainRecord, MAIN_HEAD_KEY } from '../src/worker/storage/main.js';
import { MemoryKV } from '../scripts/lib/memory-kv.mjs';
import { MemoryD1 } from '../scripts/lib/memory-d1.mjs';
import { withStorageBindings } from '../src/worker/storage/d1.js';
import { createSessionCookie } from '../src/worker/auth.js';
import worker from '../src/worker/app.js';

const raw = 'vless://uuid@origin.example.com:443?security=tls&type=ws&host=origin.example.com&sni=tls.example.com&path=%2Fa%3Fb%3D1&custom=first&custom=second#HongKong';
const other = 'hysteria2://secret@origin2.example.com:443?sni=origin2.example.com#HY2';
const endpoint = { id: 'endpoint-1', address: 'cf.example.com', port: 8443, label: '优选 A', enabled: true, originalIds: ['original-1'] };
const fixtureConfig = () => ({ version: 2, originals: [{ id: 'original-1', content: raw, enabled: true }, { id: 'original-2', content: other, enabled: true }], endpoints: [structuredClone(endpoint)] });

test('compact summaries decode supported formats and omit credentials and query parameters', () => {
 assert.deepEqual(mainNodeSummary(raw), { protocol: 'VLESS+WS+TLS', address: 'origin.example.com:443' });
 assert.deepEqual(mainNodeSummary('trojan://secret@[2001:db8::1]:8443?sni=private#Name'), { protocol: 'TROJAN', address: '[2001:db8::1]:8443' });
 assert.deepEqual(mainNodeSummary('vmess://' + btoa(JSON.stringify({ add: 'host.example.com', port: 443, id: 'secret' }))), { protocol: 'VMESS', address: 'host.example.com:443' });
 assert.deepEqual(mainNodeSummary('ss://' + btoa('aes-256-gcm:secret@ss.example.com:443')), { protocol: 'SS', address: 'ss.example.com:443' });
 assert.deepEqual(mainNodeSummary('ssr://' + btoa('ssr.example.com:8443:origin:aes-256-cfb:plain:c2VjcmV0/?remarks=TmFtZQ')), { protocol: 'SSR', address: 'ssr.example.com:8443' });
 assert.deepEqual(mainNodeSummary('https://sub.example.com/private-token?secret=1'), { protocol: 'HTTPS', address: 'sub.example.com' });
 assert.equal(mainNodeSummary('vmess://invalid').address, '地址无法解析，请查看完整链接');
});

test('protocol labels include explicit transport and security without leaking other fields', () => {
 const cases = [
  ['vless://id@host:443?type=tcp&security=reality&pbk=private&sid=private', 'VLESS+REALITY'],
  ['vless://id@host:443?type=raw&security=reality', 'VLESS+REALITY'],
  ['vless://id@host:443?type=ws&security=tls', 'VLESS+WS+TLS'],
  ['vless://id@host:443?type=grpc&security=reality', 'VLESS+GRPC+REALITY'],
  ['vless://id@host:443?type=xhttp&security=tls', 'VLESS+XHTTP+TLS'],
  ['vless://id@host:80?type=ws&security=none', 'VLESS+WS'],
  ['vless://id@host:443?type=tcp&security=none', 'VLESS'],
  ['VLESS://id@host:443?type=WS&security=TLS', 'VLESS+WS+TLS'],
  ['trojan://secret@host:443?type=ws&security=tls', 'TROJAN+WS+TLS'],
  ['vmess://id@host:443?network=grpc&security=tls', 'VMESS+GRPC+TLS'],
  ['vless://id@host:443?type=private&security=private&sni=private#type=ws', 'VLESS'],
  ['vless://id@host:443#name?type=ws&security=tls', 'VLESS'],
  ['https://host/sub?type=ws&security=tls', 'HTTPS'],
  ['vmess://invalid', 'VMESS'],
  ['vmess://' + btoa(JSON.stringify({ add: 'host', port: 443, net: 'ws', tls: 'tls', type: 'none', id: 'private' })), 'VMESS+WS+TLS'],
  ['vmess://' + btoa(JSON.stringify({ add: 'host', port: 80, net: 'tcp', tls: '', type: 'http' })), 'VMESS']
 ];
 for (const [content, expected] of cases) assert.equal(mainNodeSummary(content).protocol, expected, content);
});

test('manual row breaks are stored without changing generated subscription lines or node metadata', () => {
 const config = fixtureConfig();
 const before = compileMainConfig(config);
 config.originals[1].rowStart = true;
 const after = compileMainConfig(config);
 assert.deepEqual(after.config, config);
 assert.equal(after.content, before.content);
 assert.deepEqual(after.nodes, before.nodes);
 config.originals[1].rowStart = 'yes';
 assert.throws(() => compileMainConfig(config), /换行/);
});

test('moving or deleting cards keeps manual breaks on the first remaining card in each row', () => {
 const items = [{ id: 'a' }, { id: 'b' }, { id: 'c', rowStart: true }, { id: 'd' }, { id: 'e', rowStart: true }];
 const layout = cards => cards.map(card => (card.rowStart ? '|' : '') + card.id).join('');
 assert.equal(layout(reorderCards(items, 'c', 'a', false)), 'cab|d|e');
 assert.equal(layout(reorderCards(items, 'd', 'c', false)), 'ab|dc|e');
 // Moving across a break can change the layout without changing the subscription order.
 assert.equal(layout(reorderCards(items, 'c', 'b', true)), 'abc|d|e');
 assert.equal(layout(reorderCards(items, 'b', 'c', false)), 'a|bcd|e');
 assert.equal(reorderCards(items, 'b', 'a', true), null);
 assert.equal(layout(withoutCards(items, new Set(['b', 'c']))), 'a|d|e');
 assert.equal(layout(withoutCards(items, new Set(['a', 'b', 'c']))), 'd|e');
 assert.equal(layout(items), 'ab|cd|e');
});

test('main compilation preserves originals, credentials and query bytes and expands only selected pairs', () => {
 const { nodes, content } = compileMainConfig(fixtureConfig());
 assert.equal(nodes.length, 3);
 assert.deepEqual(nodes.map(node => node.kind), ['original', 'extension', 'original']);
 assert.equal(nodes[0].content, raw);
 assert.equal(nodes[2].content, other);
 const extended = nodes[1].content;
 assert.equal(extended.split('?')[1].split('#')[0], raw.split('?')[1].split('#')[0]);
 assert.match(extended, /^vless:\/\/uuid@cf\.example\.com:8443\?/);
 assert.equal(mainNodeName(extended), 'HongKong-优选 A');
 assert.equal(content.split('\n').length, 3);
});

test('preferred saves draw one HTTPS port per pair and original-only saves keep the published assignments', async t => {
 const origin = 'https://main.example.com';
 const env = { KV: new MemoryKV(), DB: new MemoryD1(), ADMIN_PASSWORD: 'test-password', SESSION_SECRET: 'test-secret' };
 const cookie = (await createSessionCookie(env)).split(';')[0];
 let revision = 'uninitialized';
 const save = async (action, body) => {
  const headers = { Cookie: cookie, Origin: origin, 'Content-Type': 'application/json', 'X-Node2Link-Action': action, 'X-Node2Link-Revision': revision };
  const response = await worker.fetch(new Request(origin, { method: 'POST', headers, body: JSON.stringify(body) }), env, { waitUntil() {} });
  const data = await response.json();
  assert.equal(response.status, 200, data.message);
  revision = data.metadata.revision;
  return data.config;
 };
 const { originals } = fixtureConfig();
 await save('save-originals', { originals });
 const draws = [0, .99, .21, .41, .61, .61];
 const random = t.mock.method(Math, 'random', () => draws.shift());
 const pool = { ...endpoint, port: 'random', label: '', originalIds: originals.map(node => node.id) };
 const first = await save('save-endpoints', { endpoints: [pool, { ...pool, id: 'other', address: 'other.example.com' }] });
 assert.deepEqual(first.endpoints[0].portsByOriginal, { 'original-1': 2053, 'original-2': 8443 });
 assert.deepEqual(first.endpoints[1].portsByOriginal, { 'original-1': 2083, 'original-2': 2087 });
 const preview = compileMainConfig(first);
 assert.equal(preview.nodes[1].name, 'HongKong-cf.example.com:2053');
 assert.equal(preview.nodes[4].name, 'HY2-cf.example.com:8443');
 assert.deepEqual(compileMainConfig(first), preview);
 const reordered = await save('save-originals', { originals: [originals[1], { ...originals[0], enabled: false }] });
 assert.deepEqual(reordered.endpoints, first.endpoints);
 assert.equal(random.mock.callCount(), 4);
 const next = await save('save-endpoints', { endpoints: [first.endpoints[0], { ...first.endpoints[1], enabled: false }] });
 assert.deepEqual(next.endpoints[0].portsByOriginal, { 'original-1': 2096, 'original-2': 2096 });
 assert.deepEqual(next.endpoints[1].portsByOriginal, first.endpoints[1].portsByOriginal);
 const replacement = { ...originals[1], id: 'replacement' };
 const pruned = await save('save-originals', { originals: [replacement] });
 assert.deepEqual(pruned.endpoints[0].portsByOriginal, { replacement: 2096 });
 assert.equal(random.mock.callCount(), 6);
 for (const invalid of [443, 80, 12345, undefined]) {
  pruned.endpoints[0].portsByOriginal.replacement = invalid;
  assert.throws(() => compileMainConfig(pruned), /随机端口分配无效/);
 }
});

test('protocol suitability is deliberately left to the owner, including UDP and custom schemes', () => {
 const config = fixtureConfig();
 config.endpoints[0].originalIds = ['original-1', 'original-2'];
 assert.equal(compileMainConfig(config).nodes.length, 4);
 assert.match(extendMainNode('custom+transport://secret@origin.example.com:123?keep=yes#Custom', endpoint, 'New'), /^custom\+transport:\/\/secret@cf.example.com:8443\?keep=yes#New$/);
});

test('VMess JSON retains arbitrary fields and correctly encodes Unicode names', () => {
 const original = { v: '2', ps: '日本', add: 'origin.example.com', port: '443', id: 'id', net: 'ws', host: 'host.example.com', sni: 'sni.example.com', path: '/ws', tls: 'tls', unknown: { keep: true } };
 const uri = 'vmess://' + Buffer.from(JSON.stringify(original)).toString('base64');
 const extended = extendMainNode(uri, endpoint, '日本 · 优选');
 const decoded = JSON.parse(Buffer.from(extended.slice(8), 'base64').toString());
 assert.deepEqual(decoded, { ...original, add: endpoint.address, port: '8443', ps: '日本 · 优选' });
 assert.equal(mainNodeName(extended), '日本 · 优选');
});

test('SS modern and legacy encodings preserve credentials and plugin parameters', () => {
 const suffix = '?plugin=v2ray-plugin%3Btls%3Bhost%3Dorigin.example.com%3Bpath%3D%2Fws';
 const userinfo = Buffer.from('aes-128-gcm:p:a:ss').toString('base64url');
 const modern = `ss://${userinfo}@origin.example.com:443/${suffix}#Old`;
 assert.equal(extendMainNode(modern, endpoint, 'New'), `ss://${userinfo}@cf.example.com:8443/${suffix}#New`);
 const legacy = 'ss://' + Buffer.from('aes-128-gcm:p:a:ss@origin.example.com:443').toString('base64') + suffix + '#Old';
 const result = extendMainNode(legacy, endpoint, 'New');
 assert.equal(Buffer.from(result.slice(5).split('?')[0], 'base64').toString(), 'aes-128-gcm:p:a:ss@cf.example.com:8443');
 assert.ok(result.endsWith(suffix + '#New'));
});

test('SSR address replacement preserves encoded password, obfs and protocol options', () => {
 const core = 'origin.example.com:443:auth_sha1_v4:aes-256-cfb:tls1.2_ticket_auth:cGFzcw/?obfsparam=abc&protoparam=def&remarks=T2xk';
 const uri = 'ssr://' + Buffer.from(core).toString('base64url');
 const result = extendMainNode(uri, endpoint, 'SSR 优选');
 const decoded = Buffer.from(result.slice(6), 'base64url').toString();
 assert.ok(decoded.startsWith('cf.example.com:8443:auth_sha1_v4:aes-256-cfb:tls1.2_ticket_auth:cGFzcw/?obfsparam=abc&protoparam=def&remarks='));
 assert.equal(mainNodeName(result), 'SSR 优选');
});

test('endpoint input accepts domains, fixed ports and bracketed IPv6 without randomization', () => {
 assert.deepEqual(parseMainEndpointLine('CF.Example.com:2053', 443), { address: 'cf.example.com', port: 2053 });
 assert.deepEqual(parseMainEndpointLine('[2001:db8::1]:8443'), { address: '2001:db8::1', port: 8443 });
 assert.deepEqual(parseMainEndpointLine('2001:db8::1'), { address: '2001:db8::1', port: 443 });
 assert.deepEqual(parseMainEndpointLine('203.0.113.10'), { address: '203.0.113.10', port: 443 });
 assert.throws(() => parseMainEndpointLine('https://cf.example.com'), /有效/);
 assert.throws(() => parseMainEndpointLine('cf.example.com:65536'), /端口/);
 assert.throws(() => parseMainEndpointLine('999.0.0.1'), /IPv4/);
 assert.match(extendMainNode('trojan://pw@[2001:db8::2]:443?sni=origin.example.com#Old', { address: '2001:db8::1', port: 8443 }, 'New'), /^trojan:\/\/pw@\[2001:db8::1\]:8443\?sni=origin.example.com#New$/);
});

test('stable identities survive original and endpoint edits, disabled addresses stop output', () => {
 const config = fixtureConfig(), before = compileMainConfig(config);
 config.originals[0].content = raw.replace('uuid@', 'new-uuid@').replace('#HongKong', '#Renamed');
 config.endpoints[0].address = 'new.example.com';
 const after = compileMainConfig(config);
 assert.equal(before.nodes[1].id, after.nodes[1].id);
 assert.match(after.nodes[1].content, /new-uuid@new.example.com/);
 config.endpoints[0].enabled = false;
 assert.equal(compileMainConfig(config).nodes.length, 2);
});

test('extension identities distinguish hyphenated original and endpoint ID pairs', async () => {
 const config = {
  version: 2,
  originals: [{ id: 'a-b', content: raw }, { id: 'a', content: other }],
  endpoints: [
   { ...endpoint, id: 'c', originalIds: ['a-b'] },
   { ...endpoint, id: 'b-c', originalIds: ['a'] }
  ]
 };
 const compiled = compileMainConfig(config);
 assert.equal(new Set(compiled.nodes.map(node => node.id)).size, compiled.nodes.length);
 const kv = new MemoryKV();
 await saveMainRecord(kv, config);
 assert.equal((await readMainRecord(kv)).mainNodes.length, 4);
});

test('invalid bindings or malformed encoded templates reject publication, while raw legacy content stays readable', () => {
 const config = fixtureConfig();
 config.endpoints[0].originalIds.push('missing');
 assert.throws(() => compileMainConfig(config), /原始节点已不存在/);
 config.endpoints[0].originalIds = ['original-1'];
 config.originals[0].content = 'vmess://broken';
 assert.throws(() => compileMainConfig(config), /无法解析/);
 config.endpoints = [];
 assert.equal(compileMainConfig(config).nodes[0].content, 'vmess://broken');
 const legacy = legacyMainConfig(raw + '\n' + 'https://upstream.example.com/sub');
 assert.equal(compileMainConfig(legacy).content, raw + '\nhttps://upstream.example.com/sub');
 legacy.endpoints = [{ ...endpoint, originalIds: ['legacy-1'] }];
 assert.throws(() => compileMainConfig(legacy), /订阅源/);
});

test('immutable main versions retain configuration, provenance and previous output on failed writes', async () => {
 const kv = new MemoryKV(), config = fixtureConfig();
 await saveMainRecord(kv, raw);
 const metadata = await saveMainRecord(kv, config);
 const record = await readMainRecord(kv);
 assert.deepEqual(record.config, config);
 assert.equal(record.mainNodes.length, 3);
 assert.equal(record.content.split('\n')[record.mainNodes[1].line], compileMainConfig(config).nodes[1].content);
 assert.equal(metadata.extensionCount, 1);
 assert.equal((await readMainBackup(kv)).content, raw);
 kv.before = (op, key) => { if (op === 'put' && key === MAIN_HEAD_KEY) throw new Error('publication failed'); };
 config.endpoints[0].address = 'different.example.com';
 await assert.rejects(saveMainRecord(kv, config));
 assert.deepEqual(await readMainRecord(kv), record);
 assert.equal((await readMainBackup(kv)).content, raw);
});

test('main save, subscription, picker and conflict handling use one saved revision without changing API settings', async () => {
 const origin = 'https://main.example.com';
 const env = { KV: new MemoryKV(), DB: new MemoryD1(), ADMIN_PASSWORD: 'test-password', SESSION_SECRET: 'test-secret', TOKEN: 'main-token' };
 env.KV = withStorageBindings(env).KV;
 const headers = { Cookie: (await createSessionCookie(env)).split(';')[0], Origin: origin, 'Content-Type': 'application/json', 'X-Node2Link-Action': 'save-config', 'X-Node2Link-Revision': 'uninitialized' };
 const request = (path, init = {}) => worker.fetch(new Request(origin + path, init), env, { waitUntil() {} });
 const config = fixtureConfig();
 await env.KV.put('api.settings', JSON.stringify({ sentinel: 'untouched' }));
 const response = await request('/', { method: 'POST', headers, body: JSON.stringify(config) });
 assert.equal(response.status, 200);
 const { metadata } = await response.json();
 const candidates = await (await request('/api/node-candidates?source=local', { headers })).json();
 assert.equal(candidates.revision, metadata.revision);
 assert.equal(candidates.nodes.length, 3);
 assert.equal(candidates.nodes[1].kind, 'extension');
 const subscription = Buffer.from(await (await request('/main-token?b64')).text(), 'base64').toString();
 assert.deepEqual(subscription.trim().split('\n'), candidates.nodes.map(node => node.content));
 const page = await (await request('/', { headers })).text();
 assert.ok(page.includes('优选域名 / IP 与端口'));
 assert.ok(page.includes('id="endpointTargets"'));
 const invalid = fixtureConfig(); invalid.endpoints[0].originalIds = ['missing'];
 const currentHeaders = { ...headers, 'X-Node2Link-Revision': metadata.revision };
 assert.equal((await request('/', { method: 'POST', headers: currentHeaders, body: JSON.stringify(invalid) })).status, 400);
 assert.equal((await request('/', { method: 'POST', headers, body: JSON.stringify(config) })).status, 409);
 assert.equal((await readMainRecord(env.KV)).revision, metadata.revision);
 assert.equal(await env.KV.get('api.settings'), JSON.stringify({ sentinel: 'untouched' }));
});


test('corrupt structured main versions fail closed rather than losing configuration or candidate provenance', async () => {
 const kv = new MemoryKV();
 const metadata = await saveMainRecord(kv, fixtureConfig());
 const saved = JSON.parse(await kv.get(metadata.revision));
 for (const mutate of [
  value => { value.config = null; },
  value => { value.mainNodes = []; },
  value => { value.mainNodes[1].line = 999; },
  value => { value.mainNodes[1].endpointId = 'missing'; }
 ]) {
  const corrupt = structuredClone(saved); mutate(corrupt);
  await kv.put(metadata.revision, JSON.stringify(corrupt));
  await assert.rejects(readMainRecord(kv), /存储数据格式异常/);
 }
});


test('original history retains N versions, ignores endpoint saves and survives failed publication', async () => {
 const kv = new MemoryKV(), config = fixtureConfig(), revisions = [];
 for (let i = 0; i < 5; i++) {
  config.originals[0].content = raw.replace('uuid@', 'uuid' + i + '@');
  revisions.push((await saveMainRecord(kv, config)).revision);
 }
 assert.deepEqual((await readOriginalHistory(kv)).map(item => item.revision), revisions.slice(-3).reverse());
 assert.equal(await kv.get(revisions[0]), null);
 const before = await readOriginalHistory(kv);
 for (let i = 0; i < 4; i++) { config.endpoints[0].port = 2096 + i; await saveMainRecord(kv, config); }
 assert.deepEqual(await readOriginalHistory(kv), before);
 for (const version of before) assert.equal((await readOriginalVersion(kv, version.revision)).originals.length, 2);
 await assert.rejects(readOriginalVersion(kv, revisions[0]), /保留范围/);
 const current = await readMainRecord(kv);
 kv.before = (op, key) => { if (op === 'put' && key === MAIN_HEAD_KEY) throw new Error('failed head'); };
 config.originals[0].content = raw;
 await assert.rejects(saveMainRecord(kv, config, { historyLimit: 1 }));
 assert.deepEqual(await readOriginalHistory(kv), before);
 assert.deepEqual(await readMainRecord(kv), current);
 kv.before = null;
 await saveMainRecord(kv, config, { historyLimit: 1 });
 assert.equal((await readOriginalHistory(kv)).length, 1);
 await assert.rejects(readOriginalVersion(kv, before[1].revision), /保留范围/);
});

test('original history migrates existing current and previous without duplicate endpoint versions', async () => {
 const kv = new MemoryKV();
 const first = await saveMainRecord(kv, raw), second = await saveMainRecord(kv, other);
 await kv.put(MAIN_HEAD_KEY, JSON.stringify({ current: second.revision, previous: first.revision }));
 assert.deepEqual((await readOriginalHistory(kv)).map(item => item.revision), [second.revision, first.revision]);
 await saveMainRecord(kv, other);
 assert.deepEqual((await readOriginalHistory(kv)).map(item => item.revision), [second.revision, first.revision]);
});

test('separate save routes isolate endpoints, propagate UUID edits, dedupe associations and restore originals only', async () => {
 const origin = 'https://main.example.com';
 const env = { KV: new MemoryKV(), DB: new MemoryD1(), ADMIN_PASSWORD: 'test-password', SESSION_SECRET: 'test-secret' };
 const headers = { Cookie: (await createSessionCookie(env)).split(';')[0], Origin: origin, 'Content-Type': 'application/json' };
 const request = (action, body, revision, path = '/') => worker.fetch(new Request(origin + path, { method: 'POST', headers: { ...headers, 'X-Node2Link-Action': action, ...(revision ? { 'X-Node2Link-Revision': revision } : {}) }, body: JSON.stringify(body) }), env, { waitUntil() {} });
 const config = fixtureConfig();
 const first = await (await request('save-config', config, 'uninitialized')).json();
 const originals = config.originals.map(node => ({ ...node, content: node.content.replace('uuid@', 'new@') }));
 originals[1].rowStart = true;
 const updated = await (await request('save-originals', { originals: [{ ...originals[0], rowStart: true }, originals[1]], endpoints: [] }, first.metadata.revision)).json();
 assert.equal(updated.ok, true);
 assert.deepEqual(updated.config.originals, originals);
 assert.deepEqual(updated.config.endpoints, config.endpoints);
 assert.equal(compileMainConfig(updated.config).nodes.filter(node => node.content.includes('new@')).length, 2);
 const endpoints = [{ ...endpoint, port: 2096 }];
 const endpointSave = await (await request('save-endpoints', { endpoints, originals: [] }, updated.metadata.revision)).json();
 assert.deepEqual(endpointSave.config.originals, originals);
 assert.equal((await (await request('list-original-history', {})).json()).versions.length, 2);
 const restored = await (await request('restore-originals', { revision: first.metadata.revision }, endpointSave.metadata.revision)).json();
 assert.deepEqual(restored.config.originals, config.originals);
 assert.equal(restored.config.endpoints[0].port, 2096);
 assert.equal((await request('save-originals', { originals: [] }, first.metadata.revision)).status, 409);
 assert.equal((await request('save-endpoints', { endpoints: [] })).status, 409);
 assert.equal((await request('get-original-version', { revision: 'blob.main.not-retained' })).status, 400);
 const dupes = [{ ...config.originals[0], id: 'replacement', content: raw.replace('#HongKong', '#Same-connection') }, ...config.originals];
 const duplicated = await (await request('save-originals', { originals: dupes }, restored.metadata.revision)).json();
 const deduped = await (await request('save-originals', { originals: [dupes[0], config.originals[1]] }, duplicated.metadata.revision)).json();
 assert.deepEqual(deduped.config.endpoints[0].originalIds, ['replacement']);
 const deleted = await (await request('save-originals', { originals: [] }, deduped.metadata.revision)).json();
 assert.deepEqual(deleted.config.endpoints[0].originalIds, []);
 assert.equal(deleted.config.endpoints[0].enabled, false);
 for (const limit of [0, 21, 1.5, '3']) assert.equal((await request('', { section: 'history', originalHistoryLimit: limit }, null, '/api/settings')).status, 400);
 assert.equal((await request('', { section: 'history', originalHistoryLimit: 2 }, null, '/api/settings')).status, 200);
 const history = await (await request('list-original-history', {})).json();
 assert.equal(history.limit, 2); assert.equal(history.versions.length, 2);
});


test('original switches default on and exclude originals and sources while preserving extensions', async () => {
 const config = fixtureConfig();
 delete config.originals[0].enabled;
 assert.equal(compileMainConfig(config).config.originals[0].enabled, true);
 config.originals[0].enabled = 'false';
 assert.throws(() => compileMainConfig(config), /启用状态无效/);
 config.originals[0].enabled = false;
 config.originals.push({ id: 'upstream', content: 'https://disabled.example.com/sub', enabled: false });
 const compiled = compileMainConfig(config);
 const extension = extendMainNode(raw, endpoint, 'HongKong-优选 A');
 assert.equal(compiled.content, extension + '\n' + other);
 assert.deepEqual(compiled.nodes.map(node => node.kind), ['extension', 'original']);
 assert.deepEqual(compiled.config.endpoints, config.endpoints);
 const kv = new MemoryKV();
 const disabled = await saveMainRecord(kv, config);
 assert.equal((await readMainRecord(kv)).content, extension + '\n' + other);
 assert.equal((await readOriginalVersion(kv, disabled.revision)).originals[0].enabled, false);
 config.originals[0].enabled = true;
 assert.equal(compileMainConfig(config).nodes.length, 3);
 config.originals.forEach(node => { node.enabled = false; });
 assert.equal(compileMainConfig(config).content, extension);
 config.originals[0].content = raw.replace('uuid@', 'updated@');
 assert.match(compileMainConfig(config).content, /^vless:\/\/updated@cf\.example\.com/);
 await saveMainRecord(kv, config);
 assert.equal((await readMainRecord(kv)).mainNodes[0].kind, 'extension');
 config.endpoints[0].enabled = false;
 assert.equal(compileMainConfig(config).content, '');
 await saveMainRecord(kv, config);
 assert.equal((await readMainRecord(kv)).content, '');
});

test('saving original switches immediately filters subscription and picker without fetching disabled sources', async () => {
 const origin = 'https://main.example.com';
 const env = { KV: new MemoryKV(), DB: new MemoryD1(), ADMIN_PASSWORD: 'test-password', SESSION_SECRET: 'test-secret', TOKEN: 'switch-token' };
 const headers = { Cookie: (await createSessionCookie(env)).split(';')[0], Origin: origin, 'Content-Type': 'application/json' };
 const request = (path, init = {}) => worker.fetch(new Request(origin + path, init), env, { waitUntil() {} });
 const config = fixtureConfig();
 const initial = await (await request('/', { method: 'POST', headers: { ...headers, 'X-Node2Link-Action': 'save-config' }, body: JSON.stringify(config) })).json();
 config.originals[0].enabled = false;
 config.originals.push({ id: 'upstream', content: 'https://disabled.example.com/sub', enabled: false });
 const saved = await (await request('/', { method: 'POST', headers: { ...headers, 'X-Node2Link-Action': 'save-originals', 'X-Node2Link-Revision': initial.metadata.revision }, body: JSON.stringify({ originals: config.originals }) })).json();
 assert.equal(saved.ok, true);
 assert.deepEqual(saved.config.endpoints, config.endpoints);
 const previousFetch = globalThis.fetch;
 const calls = [];
 globalThis.fetch = async url => { calls.push(String(url)); throw new Error('Unexpected upstream request'); };
 try {
  const response = await request('/switch-token?b64');
  assert.equal(response.status, 200);
  const expected = [extendMainNode(raw, endpoint, 'HongKong-优选 A'), other];
  assert.deepEqual(Buffer.from(await response.text(), 'base64').toString().trim().split('\n'), expected);
  const candidates = await (await request('/api/node-candidates?source=local', { headers })).json();
  assert.deepEqual(candidates.nodes.map(node => node.content), expected);
  assert.deepEqual(candidates.nodes.map(node => node.kind), ['extension', 'original']);
  assert.deepEqual(calls, []);
 } finally { globalThis.fetch = previousFetch; }
});
