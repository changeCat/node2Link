import { mainNodeSummary, isMainNode, parseMainEndpointLine } from "../../shared/main-subscription.js";

export async function testNodePort(content, connect, timeoutMs = 4000) {
  if (!isMainNode(content)) return "请选择一个原始节点。";
  const { protocol, address } = mainNodeSummary(content);
  if (/^(?:HY2|HYSTERIA2?|TUIC|WIREGUARD|WG)(?:$|\+)/.test(protocol) || /\+(?:KCP|QUIC)(?:$|\+)/.test(protocol)) {
    return "该节点使用 UDP，无法通过 TCP 握手判断连通性。";
  }
  if (!/^(?:VLESS|VMESS|TROJAN|SS|SSR|SOCKS5?|ANYTLS|NAIVE\+HTTPS)(?:$|\+)/.test(protocol)) return "此协议暂不支持端口测试。";
  let target;
  try {
    if (!/^(?:\[[^\]]+\]|[^:\s]+):\d+$/.test(address)) throw Error();
    target = parseMainEndpointLine(address);
  } catch { return "地址或端口无效，请检查原始链接。"; }
  const start = Date.now();
  let socket, timer;
  try {
    connect ??= (await import("cloudflare:sockets")).connect;
    socket = connect({ hostname: target.address, port: target.port });
    socket.closed.catch(() => {});
    const opened = await Promise.race([
      socket.opened.then(() => true),
      new Promise(resolve => { timer = setTimeout(() => resolve(false), timeoutMs); }),
    ]);
    return address + (opened ? " · TCP 已连接（" + (Date.now() - start) + " ms）" : " · TCP 连接超时");
  } catch {
    return address + " · TCP 连接失败，可能是解析失败、端口未开放或 Worker 出站受限。";
  } finally {
    clearTimeout(timer);
    if (socket) socket.close().catch(() => {});
  }
}
