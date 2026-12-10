import { mainNodeSummary, isMainNode, parseMainEndpointLine } from "../../shared/main-subscription.js";

async function testUdpPort(target, mode, env, timeoutMs) {
  const { address: hostname, port } = target;
  try {
    let status;
    if (env.probeUdp) {
      status = await env.probeUdp({ hostname, port, mode }, timeoutMs);
    } else {
      if (!env.UDP_PROBE_URL || !env.UDP_PROBE_TOKEN) return "UDP 未测试，请配置 UDP_PROBE_URL 和 UDP_PROBE_TOKEN";
      const url = new URL(env.UDP_PROBE_URL);
      if (url.protocol !== "https:") return "UDP 探测服务需要 HTTPS 地址";
      const response = await fetch(url, {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(timeoutMs + 2000),
        headers: { Authorization: "Bearer " + env.UDP_PROBE_TOKEN, "X-Probe-Host": hostname, "X-Probe-Port": String(port), "X-Probe-Mode": mode },
      });
      if (!response.ok) {
        await response.body?.cancel();
        return "UDP 探测服务请求失败（HTTP " + response.status + "）";
      }
      status = (await response.json()).status;
    }
    switch (status) {
      case "open": return "UDP 端口开放（已收到回包）";
      case "refused": return "UDP 端口拒绝连接";
      case "unknown": return "UDP 无响应，端口状态未知";
      case "error": return "UDP 探测出错，端口状态未知";
      default: return "UDP 探测服务返回了无效结果";
    }
  } catch { return "UDP 探测服务不可用，端口状态未知"; }
}

export async function testNodePort(content, env = {}, timeoutMs = 4000) {
  if (!isMainNode(content)) return "请选择一个原始节点。";
  const { protocol, address } = mainNodeSummary(content);
  const usesUdp = /^(?:HY2|HYSTERIA2?|TUIC|WIREGUARD|WG)$/.test(protocol) || /\+(?:KCP|QUIC)(?:$|\+)/.test(protocol);
  if (!usesUdp && !/^(?:VLESS|VMESS|TROJAN|SS|SSR|SOCKS5?|ANYTLS|NAIVE\+HTTPS)(?:$|\+)/.test(protocol)) return "此协议暂不支持端口测试。";
  let endpoint = address;
  if (/^(?:HY2|HYSTERIA2)$/.test(protocol) && /^(?:\[[^\]]+\]|[^:\s]+)$/.test(address)) endpoint += ":443";
  let target;
  try {
    if (!/^(?:\[[^\]]+\]|[^:\s]+):\d+$/.test(endpoint)) throw Error();
    target = parseMainEndpointLine(endpoint);
  } catch { return "地址或端口无效，请检查原始链接。"; }
  const tcp = testTcpPort(target, env.connectTCP, timeoutMs);
  if (!usesUdp) return endpoint + " · " + await tcp;
  const mode = /^(?:HY2|HYSTERIA2?|TUIC)$/.test(protocol) || /\+QUIC(?:$|\+)/.test(protocol) ? "quic" : "udp";
  const results = await Promise.all([testUdpPort(target, mode, env, timeoutMs), tcp]);
  return [endpoint, ...results].join(" · ");
}

async function testTcpPort(target, connect, timeoutMs) {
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
    return opened ? "TCP 已连接（" + (Date.now() - start) + " ms）" : "TCP 连接超时";
  } catch {
    return "TCP 连接失败，可能是解析失败、TCP 端口未开放或 Worker 出站受限。";
  } finally {
    clearTimeout(timer);
    if (socket) socket.close().catch(() => {});
  }
}
