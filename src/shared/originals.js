import { isMainNode, isMainSource, mainId } from './main-subscription.js';
import { nodeFingerprint } from './node-fingerprint.js';

export function originalCounts(items) {
 let total = 0, disabled = 0, sources = 0;
 for (const node of items) {
  if (isMainNode(node.content)) {
   total++;
   if (node.enabled === false) disabled++;
  } else if (isMainSource(node.content)) sources++;
 }
 return { total, enabled: total - disabled, disabled, sources };
}

// Match exact lines before matching renamed connections. Repeated lines each own an ID.
export function originalsFromText(existing, entries) {
  const matched = new Array(entries.length);
  const used = new Set();
  for (const keyOf of [value => value, nodeFingerprint]) {
    const buckets = new Map();
    for (const node of existing) {
      if (used.has(node.id)) continue;
      const key = keyOf(node.content);
      if (!buckets.has(key)) buckets.set(key, []);
      buckets.get(key).push(node);
    }
    for (const bucket of buckets.values()) bucket.reverse();
    entries.forEach((content, i) => {
      if (matched[i]) return;
      const previous = buckets.get(keyOf(content))?.pop();
      if (previous) {
        used.add(previous.id);
        matched[i] = { ...previous, content };
      }
    });
  }
  return entries.map((content, i) => matched[i] || { id: mainId(), content, enabled: true });
}
