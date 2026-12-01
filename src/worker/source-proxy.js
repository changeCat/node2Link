import { adminPassword, toBase64Url } from './auth.js';
import { BASE64_SUBSCRIPTION_USER_AGENT, SUBSCRIPTION_NO_STORE_HEADERS, normalizeHTTPURL } from './config.js';
import { createNoStoreFetchInit, fetchWithTransientRetry, logRemote, REMOTE_FETCH_TIMEOUT_MS } from './adapters/http.js';

const SOURCE_PROXY_PREFIX = '/_node2link/source/';
const SOURCE_PROXY_TTL_MS = 2 * 60 * 1000;
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const keys = new Map();

function sourceProxySecret(env) {
	return String(env?.SESSION_SECRET || adminPassword(env || {}) || env?.TOKEN || '');
}

function fromBase64Url(value) {
	const normalized = String(value || '').replace(/-/g, '+').replace(/_/g, '/');
	const padded = normalized + '='.repeat((4 - normalized.length % 4) % 4);
	const binary = atob(padded);
	return Uint8Array.from(binary, character => character.charCodeAt(0));
}

async function encryptionKey(env) {
	const secret = sourceProxySecret(env);
	if (!secret) return null;
	if (!keys.has(secret)) {
		keys.set(secret, (async () => {
			const material = await crypto.subtle.digest('SHA-256', encoder.encode('node2link-source-proxy-v1\0' + secret));
			return crypto.subtle.importKey('raw', material, 'AES-GCM', false, ['encrypt', 'decrypt']);
		})());
	}
	return keys.get(secret);
}

export function isSourceProxyRequest(url) {
	const token = url.pathname.slice(SOURCE_PROXY_PREFIX.length);
	return url.pathname.startsWith(SOURCE_PROXY_PREFIX) && /^[A-Za-z0-9_-]{40,8192}$/.test(token);
}

export function canProxySources(env) {
	return Boolean(sourceProxySecret(env));
}

async function seal(env, payload, additionalData) {
	const key = await encryptionKey(env);
	if (!key) throw new Error('Source proxy is unavailable');
	const iv = crypto.getRandomValues(new Uint8Array(12));
	const encrypted = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData }, key, payload));
	const token = new Uint8Array(iv.length + encrypted.length);
	token.set(iv);
	token.set(encrypted, iv.length);
	return toBase64Url(token);
}

async function unseal(env, token, additionalData) {
	if (!/^[A-Za-z0-9_-]{40,8192}$/.test(token)) throw new Error('Invalid token');
	const packed = fromBase64Url(token);
	return crypto.subtle.decrypt({ name: 'AES-GCM', iv: packed.subarray(0, 12), additionalData },
		await encryptionKey(env), packed.subarray(12));
}

export async function createSourceProxyURL(env, origin, sourceURL, { now = Date.now(), ttlMs = SOURCE_PROXY_TTL_MS } = {}) {
	const normalized = normalizeHTTPURL(sourceURL);
	if (!normalized) throw new Error('Invalid source');
	const token = await seal(env, encoder.encode(JSON.stringify({ expiresAt: now + ttlMs, url: normalized })));
	return String(origin).replace(/\/+$/, '') + SOURCE_PROXY_PREFIX + token;
}

export async function readSourceProxyURL(env, token, now = Date.now()) {
	try {
		const payload = await unseal(env, token);
		const parsed = JSON.parse(decoder.decode(payload));
		if (!Number.isFinite(parsed?.expiresAt) || parsed.expiresAt < now) return '';
		return normalizeHTTPURL(parsed.url);
	} catch {
		return '';
	}
}

// Carry only this update's upstream nodes through the converter callback.
// Binding the ciphertext to the request, subscription and current upstream
// list prevents moving it to a different callback. No shared storage is used.
function loonBatchScope(baseURL, requestId, sources) {
	return encoder.encode(JSON.stringify(['loon-upstream-v1', baseURL, requestId, sources]));
}

export async function createLoonBatch(env, baseURL, requestId, sources, nodes, now = Date.now()) {
	if (!nodes || nodes.length > 65536 || !canProxySources(env)) return '';
	try {
		const bytes = encoder.encode(JSON.stringify([now + SOURCE_PROXY_TTL_MS, nodes]));
		if (bytes.length > 65536) return '';
		const stream = new Response(bytes).body.pipeThrough(new CompressionStream('gzip'));
		const packed = await new Response(stream).arrayBuffer();
		if (packed.byteLength > 3000) return '';
		return await seal(env, packed, loonBatchScope(baseURL, requestId, sources));
	} catch { return ''; }
}

export async function readLoonBatch(env, baseURL, requestId, sources, token, now = Date.now()) {
	try {
		const packed = await unseal(env, token, loonBatchScope(baseURL, requestId, sources));
		const stream = new Response(packed).body.pipeThrough(new DecompressionStream('gzip'));
		const [expiresAt, nodes] = await new Response(stream).json();
		return expiresAt > now && typeof nodes === 'string' ? nodes : null;
	} catch { return null; }
}

export async function handleSourceProxy(request, env, url = new URL(request.url)) {
	if (request.method !== 'GET') return new Response('Not Found', { status: 404, headers: SUBSCRIPTION_NO_STORE_HEADERS });
	const token = url.pathname.slice(SOURCE_PROXY_PREFIX.length);
	const sourceURL = await readSourceProxyURL(env, token);
	if (!sourceURL) return new Response('Not Found', { status: 404, headers: SUBSCRIPTION_NO_STORE_HEADERS });
	try {
		const headers = new Headers({
			Accept: request.headers.get('Accept') || '*/*',
			'User-Agent': BASE64_SUBSCRIPTION_USER_AGENT + ' converter-source-proxy'
		});
		const init = createNoStoreFetchInit({ headers, redirect: 'follow', signal: request.signal });
		const response = await fetchWithTransientRetry(new Request(sourceURL, init), {}, REMOTE_FETCH_TIMEOUT_MS);
		if (!response.ok) {
			logRemote('source_proxy.response', sourceURL, { status: response.status });
			return new Response('Upstream subscription unavailable', { status: 502, headers: SUBSCRIPTION_NO_STORE_HEADERS });
		}
		const responseHeaders = new Headers(SUBSCRIPTION_NO_STORE_HEADERS);
		responseHeaders.set('Content-Type', response.headers.get('Content-Type') || 'text/plain; charset=utf-8');
		return new Response(response.body, { status: 200, headers: responseHeaders });
	} catch (error) {
		logRemote('source_proxy.failed', sourceURL, { type: error.name || 'Error' });
		return new Response('Upstream subscription unavailable', { status: 502, headers: SUBSCRIPTION_NO_STORE_HEADERS });
	}
}
