// A manual break belongs to the row, even if its first card moves or is deleted.
export function withoutCards(items, ids) {
 const next = [];
 let rowStart = false;
 for (const item of items) {
  if (item.rowStart) rowStart = true;
  if (ids.has(item.id)) continue;
  const starts = rowStart && next.length > 0;
  next.push(starts === Boolean(item.rowStart) ? item : { ...item, rowStart: starts || undefined });
  rowStart = false;
 }
 return next;
}

// Return a reordered copy; publishing follows each editor section's save rules.
export function reorderCards(items, id, targetId, after) {
 const source = items.find(item => item.id === id);
 if (!source || id === targetId) return null;
 const next = withoutCards(items, new Set([id]));
 const target = next.findIndex(item => item.id === targetId);
 if (target < 0) return null;
 const moved = { ...source };
 delete moved.rowStart;
 if (!after && next[target].rowStart) {
  moved.rowStart = true;
  next[target] = { ...next[target], rowStart: undefined };
 }
 next.splice(target + Number(after), 0, moved);
 return next.every((item, index) => item.id === items[index].id && item.rowStart === items[index].rowStart) ? null : next;
}

export function attachCardSorting(container, move, { allowRowEnd = false } = {}) {
 let drag = null;
 const clearTarget = () => container.querySelectorAll('.sort-before,.sort-after').forEach(card => card.classList.remove('sort-before', 'sort-after'));
 async function finish(cancelled = false) {
  if (!drag) return;
  const current = drag; drag = null;
  clearTarget(); current.card.classList.remove('is-sorting');
  if (current.handle.hasPointerCapture(current.pointerId)) current.handle.releasePointerCapture(current.pointerId);
  if (!cancelled && current.targetId) await move(current.id, current.targetId, current.after);
 }
 container.addEventListener('pointerdown', event => {
  const handle = event.target.closest('[data-sort-handle]');
  if (!handle || handle.disabled || event.button !== 0 || !event.isPrimary) return;
  const card = handle.closest('[data-display-id]');
  if (!card) return;
  event.preventDefault(); handle.focus();
  drag = { handle, card, id: card.dataset.displayId, pointerId: event.pointerId, x: event.clientX, y: event.clientY };
  handle.setPointerCapture(event.pointerId);
 });
 container.addEventListener('pointermove', event => {
  if (!drag || event.pointerId !== drag.pointerId) return;
  if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 5) return;
  event.preventDefault(); drag.card.classList.add('is-sorting');
  const bounds = container.getBoundingClientRect();
  if (event.clientY < bounds.top + 28) container.scrollTop -= 16;
  else if (event.clientY > bounds.bottom - 28) container.scrollTop += 16;
  const hit = document.elementFromPoint(event.clientX, event.clientY);
  let target = hit?.closest('[data-display-id]');
  clearTarget(); drag.targetId = null;
  // The unused part of a short row accepts drops after its last card.
  const rowEnd = allowRowEnd && hit === container;
  if (rowEnd) {
   for (const card of container.querySelectorAll('[data-display-id]')) {
    const rect = card.getBoundingClientRect();
    if (rect.top > event.clientY) break;
    if (rect.bottom > event.clientY) target = rect.right <= event.clientX ? card : null;
   }
  }
  if (!target || target === drag.card || !container.contains(target)) return;
  const rect = target.getBoundingClientRect(), source = drag.card.getBoundingClientRect();
  const sameRow = Math.abs(source.top - rect.top) < Math.min(source.height, rect.height) / 2;
  drag.after = rowEnd || (sameRow ? event.clientX >= rect.left + rect.width / 2 : event.clientY >= rect.top + rect.height / 2);
  drag.targetId = target.dataset.displayId;
  target.classList.add(drag.after ? 'sort-after' : 'sort-before');
 });
 container.addEventListener('pointerup', event => { if (drag?.pointerId === event.pointerId) finish(); });
 container.addEventListener('pointercancel', () => finish(true));
 container.addEventListener('lostpointercapture', () => finish(true));
 container.addEventListener('keydown', async event => {
  if (event.key === 'Escape') { finish(true); return; }
  const handle = event.target.closest('[data-sort-handle]');
  const delta = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[event.key];
  if (!handle || handle.disabled || !delta) return;
  event.preventDefault();
  const cards = [...container.querySelectorAll('[data-display-id]')];
  const card = handle.closest('[data-display-id]'), target = cards[cards.indexOf(card) + delta];
  if (target && await move(card.dataset.displayId, target.dataset.displayId, delta > 0)) {
   const id = card.dataset.displayId;
   [...container.querySelectorAll('[data-display-id]')].find(item => item.dataset.displayId === id)?.querySelector('[data-sort-handle]').focus();
  }
 });
}
