export const REMOTE_FETCH_TIMEOUT_MS = 8000;
export const MAX_REMOTE_BYTES = 8 * 1024 * 1024;

export function createNoStoreFetchInit(init = {}) {
	const headers = new Headers(init.headers || {});
	headers.set('Cache-Control', 'no-store, no-cache, max-age=0');
	headers.set('Pragma', 'no-cache');
	return { ...init, cache: 'no-store', headers };
}

async function readBody(response, signal, maxBytes) {
	if (Number(response.headers.get('Content-Length')) > maxBytes) {
		void response.body?.cancel();
		throw new RangeError('Remote response exceeds size limit');
	}
	if (!response.body) return null;
	const reader = response.body.getReader();
	const cancel = () => { void reader.cancel().catch(() => {}); };
	signal.addEventListener('abort', cancel, { once: true });
	const chunks = [];
	let bytes = 0;
	try {
		while (true) {
			signal.throwIfAborted();
			const { done, value } = await reader.read();
			signal.throwIfAborted();
			if (done) break;
			bytes += value.byteLength;
			if (bytes > maxBytes) { cancel(); throw new RangeError('Remote response exceeds size limit'); }
			chunks.push(value);
		}
		const body = new Uint8Array(bytes);
		let offset = 0;
		for (const chunk of chunks) { body.set(chunk, offset); offset += chunk.byteLength; }
		return body;
	} finally { signal.removeEventListener('abort', cancel); reader.releaseLock(); }
}

// The deadline includes DNS/headers AND the entire response body. fetchImpl is
// injectable so slow streams/failover can be tested without global mutations.
export async function fetchWithTimeout(input, init = {}, timeoutMs = REMOTE_FETCH_TIMEOUT_MS, { fetchImpl = globalThis.fetch, maxBytes = MAX_REMOTE_BYTES, discardErrorBody = false } = {}) {
	const controller = new AbortController();
	const sourceSignal = init.signal || (input instanceof Request ? input.signal : null);
	const forward = () => controller.abort(sourceSignal.reason);
	if (sourceSignal?.aborted) forward();
	else sourceSignal?.addEventListener('abort', forward, { once: true });
	let rejectAbort;
	const aborted = new Promise((_, reject) => { rejectAbort = reject; });
	const onAbort = () => rejectAbort(controller.signal.reason);
	controller.signal.addEventListener('abort', onAbort, { once: true });
	const timer = setTimeout(() => controller.abort(new DOMException('Remote request timed out', 'TimeoutError')), Math.max(1, timeoutMs));
	try {
		controller.signal.throwIfAborted();
		return await Promise.race([aborted, (async () => {
			const response = await fetchImpl(input, { ...init, signal: controller.signal });
			if (controller.signal.aborted) {
				void response.body?.cancel().catch(() => {});
				controller.signal.throwIfAborted();
			}
			// Fail over on the status; an error page can itself stall indefinitely.
			if (discardErrorBody && !response.ok) {
				void response.body?.cancel().catch(() => {});
				return new Response(null, { status: response.status, statusText: response.statusText, headers: response.headers });
			}
			const body = await readBody(response, controller.signal, maxBytes);
			return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
		})()]);
	} finally {
		clearTimeout(timer);
		sourceSignal?.removeEventListener('abort', forward);
		controller.signal.removeEventListener('abort', onAbort);
	}
}

function isTransientStatus(status) {
	return status === 429 || status >= 500;
}

function isTransientNetworkError(error) {
	return error?.name === 'TypeError' || error?.name === 'NetworkError';
}

// Retry one immediately rejected/transient request, but never extend the
// original deadline. A request which consumes the whole budget is not retried.
export async function fetchWithTransientRetry(input, init = {}, timeoutMs = REMOTE_FETCH_TIMEOUT_MS, options = {}) {
	const deadline = Date.now() + timeoutMs;
	const signal = init.signal || (input instanceof Request ? input.signal : null);
	for (let attempt = 0; attempt < 2; attempt++) {
		const remaining = deadline - Date.now();
		if (remaining <= 0) throw new DOMException('Remote request timed out', 'TimeoutError');
		try {
			const response = await fetchWithTimeout(input, init, remaining, { ...options, discardErrorBody: true });
			if (attempt === 0 && !signal?.aborted && isTransientStatus(response.status) && deadline > Date.now()) continue;
			return response;
		} catch (error) {
			if (attempt === 0 && !signal?.aborted && isTransientNetworkError(error) && deadline > Date.now()) continue;
			throw error;
		}
	}
}

export function logRemote(event, input, fields = {}) {
	let host = 'invalid';
	try { host = new URL(input instanceof Request ? input.url : String(input)).hostname; } catch {}
	// Never log URL paths/query strings, credentials, response bodies or raw errors.
	console.log(JSON.stringify({ event, host, ...fields }));
}
