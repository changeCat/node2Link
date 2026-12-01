import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/worker/app.js';
import { MemoryKV } from '../scripts/lib/memory-kv.mjs';
import { MemoryD1 } from '../scripts/lib/memory-d1.mjs';
import { withStorageBindings } from '../src/worker/storage/d1.js';
import { saveShare } from '../src/worker/storage/shares.js';
import { createLoonBatch, readLoonBatch } from '../src/worker/source-proxy.js';
import { DEFAULT_SUB_CONFIG } from '../src/worker/config.js';

const baseURL = 'https://app.example.com/s/loon_freshness_test';
const upstream = 'https://upstream.example.com/sub?token=private-token';
const env = { ADMIN_PASSWORD: 'test-secret' };
const node = 'trojan://first-password@up.example.com:443#Upstream';

test('each Loon update reads the current share and upstream, then freshly converts the nodes and rules', async t => {
	const bindings = withStorageBindings({ ...env, KV: new MemoryKV(), DB: new MemoryD1() });
	const share = { id: 'loon_freshness_test', name: 'Fresh', content: upstream };
	const local = 'trojan://local-password@local.example.com:443#Local';
	await saveShare(bindings.KV, { ...share, content: local + '\n' + upstream });
	let remoteNodes = [node, node.replace('up.example', 'second.example')];
	let rule = 'A';
	let upstreamCalls = 0, converterCalls = 0, outage = false;
	const configs = new Map(), callbacks = new Set();
	const pending = [];
	const ctx = { waitUntil(task) { pending.push(task); } };
	t.mock.method(globalThis, 'fetch', async (input, init) => {
		const url = new URL(input instanceof Request ? input.url : input);
		if (url.href === upstream) {
			upstreamCalls++;
			assert.equal(input.cache, 'no-store');
			assert.match(input.headers.get('Cache-Control'), /no-cache/);
			return new Response(remoteNodes.join('\n'));
		}
		converterCalls++;
		assert.equal(init.cache, 'no-store');
		if (outage) return new Response(null, { status: 503 });
		const config = new URL(url.searchParams.get('config'));
		const callback = new URL(url.searchParams.get('url'));
		assert.equal(config.searchParams.get('_n2l'), callback.searchParams.get('request'));
		assert.equal(config.origin + config.pathname, DEFAULT_SUB_CONFIG);
		if (!configs.has(config.href)) configs.set(config.href, rule);
		assert.ok(callback.searchParams.has('batch'));
		assert.doesNotMatch(callback.href, /private-token|password|up\.example/);
		callbacks.add(callback.href);
		const response = await worker.fetch(new Request(callback), bindings, ctx);
		assert.equal(response.status, 200);
		const lines = Buffer.from(await response.text(), 'base64').toString().trim().split('\n').map(raw => {
			const uri = new URL(raw);
			return uri.hash.slice(1) + ' = trojan,' + [uri.hostname, uri.port, uri.username].join(',');
		});
		return new Response(['[Proxy]', ...lines, '[Rule]', '# ' + configs.get(config.href)].join('\n'));
	});
	async function update(query = '') {
		const response = await worker.fetch(new Request(baseURL + query, { headers: { 'User-Agent': 'Loon/975' } }), bindings, ctx);
		await Promise.all(pending.splice(0));
		return response;
	}
	const first = await update();
	assert.equal(first.status, 200);
	assert.equal(first.headers.get('X-Node2Link-Source-Mode'), 'request-batch');
	assert.match(await first.text(), /# A$/);

	rule = 'B';
	const sameNodes = await update('?loon');
	assert.equal(sameNodes.status, 200);
	assert.match(await sameNodes.text(), /# B$/);
	await saveShare(bindings.KV, { ...share, content: local.replace('local.example', 'edited.example') + '\n' + upstream });
	remoteNodes = remoteNodes.reverse().map(raw => raw.replace('first-password', 'changed-password'));
	const edited = await update();
	assert.equal(edited.status, 200);
	const body = await edited.text();
	assert.match(body, /edited\.example\.com,443,local-password/);
	assert.match(body, /second\.example\.com,443,changed-password\nUpstream = trojan,up\.example\.com,443,changed-password/);
	assert.doesNotMatch(body, /first-password|,local\.example/);
	assert.deepEqual([upstreamCalls, converterCalls, configs.size, callbacks.size], [3, 3, 3, 3]);

	outage = true;
	assert.equal((await update()).status, 502);
	assert.equal(upstreamCalls, 4);
	await saveShare(bindings.KV, { ...share, paused: true });
	assert.equal((await update()).status, 410);
	assert.equal((await worker.fetch(new Request([...callbacks][0]), bindings, ctx)).status, 410);
});

test('upstream batch is limited to the issuing callback, subscription, source list, key and lifetime', async () => {
	const sources = [upstream];
	const batch = await createLoonBatch(env, baseURL, 'request-A', sources, node, 1000);
	assert.ok(batch);
	assert.equal(await readLoonBatch(env, baseURL, 'request-A', sources, batch, 1100), node);
	assert.equal(await readLoonBatch(env, baseURL, 'request-B', sources, batch, 1100), null);
	assert.equal(await readLoonBatch(env, baseURL + '2', 'request-A', sources, batch, 1100), null);
	assert.equal(await readLoonBatch(env, baseURL, 'request-A', [upstream + '2'], batch, 1100), null);
	assert.equal(await readLoonBatch(env, baseURL, 'request-A', sources, batch, 121000), null);
	assert.equal(await readLoonBatch({ ADMIN_PASSWORD: 'other' }, baseURL, 'request-A', sources, batch, 1100), null);
	assert.equal(await createLoonBatch(env, baseURL, 'A', sources, 'x'.repeat(65537)), '');
});
