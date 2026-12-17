import { MainValidationError, legacyMainConfig, normalizeMainConfig, reconcileMainEndpoints } from '../../shared/main-subscription.js';
import { timed } from '../timing.js';
import { jsonResponse, requestHasSameOrigin } from '../http.js';
import { readMainRecord, readMainBackup, readOriginalHistory, readOriginalVersion, saveMainRecord, MainConflictError } from '../storage/main.js';
import { testNodePort } from '../services/connectivity.js';
import { readJSONBody, readBoundedBody, BODY_LIMITS } from '../request-body.js';
import { summarizeMainSubscriptionContent } from '../domain/nodes.js';
import { queueTelegram, sendActionMessage } from '../adapters/telegram.js';
import { renderMainPage } from '../ui/home.js';

export async function handleOriginalPortTest(request, env) {
 const { id, revision } = await readJSONBody(request, 1024);
 const record = await readMainRecord(env.KV);
 if (record.revision !== revision) return jsonResponse({ message: '原始节点已变动，请刷新列表。' }, 409);
 const current = record.config || legacyMainConfig(record.exists ? record.content : env.LINK || '');
 const node = current.originals.find(item => item.id === id);
 if (!node) return jsonResponse({ message: '原始节点不存在。' }, 404);
 return jsonResponse({ message: await testNodePort(node.content, env) });
}

export async function handleMainPage(request, env, runtime, ctx, timings) {
	if (request.method === 'POST') {
		if (!requestHasSameOrigin(request)) return jsonResponse({ ok: false, message: '请求来源无效' }, 403);
		const action = request.headers.get('X-Node2Link-Action');
		if (action === 'list-original-history') return jsonResponse({ ok: true, limit: runtime.originalHistoryLimit, versions: await readOriginalHistory(env.KV, runtime.originalHistoryLimit) });
		if (action === 'get-backup') {
			const backup = await readMainBackup(env.KV);
			return backup ? jsonResponse({ ok: true, ...backup }) : jsonResponse({ ok: false, message: '暂无上次保存版本' }, 404);
		}
		let content = new TextDecoder().decode(await readBoundedBody(request, BODY_LIMITS.main));
		const partial = ['save-originals', 'save-endpoints', 'restore-originals'].includes(action);
		const structured = partial || action === 'save-config' || action === 'get-original-version';
		if (structured) {
			try { content = JSON.parse(content); } catch { return jsonResponse({ ok: false, message: '主订阅配置不是有效的 JSON' }, 400); }
			if (!content || typeof content !== 'object' || Array.isArray(content)) return jsonResponse({ ok: false, message: '主订阅配置格式无效' }, 400);
		}
		let metadata;
		try {
   if (action === 'get-original-version') return jsonResponse({ ok: true, ...await readOriginalVersion(env.KV, content.revision, runtime.originalHistoryLimit) });
   if (partial) {
    if (!request.headers.has('X-Node2Link-Revision')) throw new MainConflictError();
    const record = await readMainRecord(env.KV);
    if (request.headers.get('X-Node2Link-Revision') !== record.revision) throw new MainConflictError();
    const current = record.config || legacyMainConfig(record.exists ? record.content : env.LINK || '');
    if (action === 'save-endpoints') content = { ...current, endpoints: content.endpoints };
    else {
     const input = action === 'restore-originals' ? (await readOriginalVersion(env.KV, content.revision, runtime.originalHistoryLimit)).originals : content.originals;
     const { originals } = normalizeMainConfig({ version: 2, originals: input, endpoints: [] });
     content = { ...current, originals, endpoints: reconcileMainEndpoints(current.endpoints, originals, current.originals) };
    }
   }
   // Original-only saves and history restores must keep the published port assignments.
   if ((action === 'save-endpoints' || action === 'save-config') && Array.isArray(content.endpoints) && content.endpoints.some(endpoint => endpoint?.port === 'random')) {
    content = normalizeMainConfig(content, { rerollPorts: true });
   }
			metadata = await timed(timings, 'main_write', () => saveMainRecord(env.KV, content, { expectedRevision: request.headers.get('X-Node2Link-Revision') ?? undefined, historyLimit: runtime.originalHistoryLimit }));
		} catch (error) {
			if (error instanceof MainConflictError) return jsonResponse({ ok: false, message: error.message }, 409);
			if (error instanceof MainValidationError) return jsonResponse({ ok: false, message: error.message }, 400);
			throw error;
		}
		const summary = structured ? { nodes: metadata.originalCount + metadata.extensionCount, sources: content.originals.filter(node => /^https?:\/\//i.test(node.content)).length } : summarizeMainSubscriptionContent(content);
		queueTelegram(ctx, sendActionMessage(runtime, '主订阅已修改', ['有效节点: ' + summary.nodes + ' 个', '订阅源: ' + summary.sources + ' 个'], request));
		return jsonResponse({ ok: true, metadata, ...(partial ? { config: content } : {}) });
	}
	const record = await timed(timings, 'main_read', () => readMainRecord(env.KV));
	return renderMainPage(request, runtime, record.exists ? record : { ...record, content: env.LINK || '' });
}
