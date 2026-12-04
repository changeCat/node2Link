import { mainNodeSummary } from '../shared/main-subscription.js';

const esc = value => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function subscriptionNodeDetails(content) {
 const info = mainNodeSummary(content);
 return { ...info, port: info.address.match(/:(\d+)$/)?.[1] || '—' };
}

// Only callers supply markup for controls; all node/configuration text is escaped here.
export function subscriptionCard({ name, protocol, address, port, checkbox = '', actions = '', detail = '', footerNote = '', addressTitle = address, portAttributes = '', showPort = false, addressAction = '', dragHandle = '', toggle = '' }) {
 return '<div class="subscription-card-heading">' + dragHandle + checkbox + '<strong title="' + esc(name) + '">' + esc(name) + '</strong>' + (toggle ? '<span class="subscription-card-controls">' + toggle + '</span>' : '') + '</div>'
  + (addressAction ? '<div class="original-address-line">' : '') + '<small class="subscription-card-address" title="' + esc(addressTitle) + '">' + esc(address) + '</small>' + (addressAction ? addressAction + '</div>' : '') + detail
  + '<div class="subscription-card-footer"><div class="subscription-card-meta"><span class="main-badge subscription-card-protocol" title="' + esc(protocol) + '">' + esc(protocol) + '</span>' + (showPort ? '<div class="subscription-card-port">端口 <strong' + portAttributes + '>' + esc(port) + '</strong></div>' : '') + footerNote + '</div><div class="subscription-card-actions">' + actions + '</div></div>';
}
