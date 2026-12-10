import test from "node:test";
import assert from "node:assert/strict";
import { createSocket } from "node:dgram";
import { once } from "node:events";
import { createUdpProbeServer } from "../scripts/udp-probe-server.mjs";
import { probeUdp } from "../scripts/lib/udp-probe.mjs";
import { testNodePort } from "../src/worker/services/connectivity.js";

test("UDP nodes probe the saved UDP and TCP endpoints independently", async () => {
  for (const [link, hostname, port, mode] of [
    ["hy2://private@192.0.2.1:8443?sni=other.example&mport=2000-3000", "192.0.2.1", 8443, "quic"],
    ["hysteria2://private@[2001:db8::1]", "2001:db8::1", 443, "quic"],
    ["tuic://id@udp.example:8443", "udp.example", 8443, "quic"],
    ["vless://id@udp.example:443?type=kcp", "udp.example", 443, "udp"],
  ]) {
    const result = await testNodePort(link, {
      connectTCP(target) {
        assert.deepEqual(target, { hostname, port });
        return { opened: Promise.resolve(), closed: Promise.resolve(), close: async () => {} };
      },
      probeUdp(target) {
        assert.deepEqual(target, { hostname, port, mode });
        return "open";
      },
    });
    assert.match(result, /UDP 端口开放.*TCP 已连接/);
    assert.doesNotMatch(result, /private|other\.example/);
  }
});

test("TCP probe rejects invalid endpoints and releases sockets on timeout", async () => {
  const skip = () => assert.fail("unexpected TCP connection");
  for (const address of ["999.2.3.4:42", "example.org:65536", "example.org", ":443"])
    assert.match(await testNodePort("vless://id@" + address, { connectTCP: skip }), /无效/);
  const vmess = "vmess://" + btoa(JSON.stringify({ add: "2001:db8::1", port: "443", id: "private" }));
  let closed = false;
  const result = await testNodePort(vmess, { connectTCP(target) {
    assert.deepEqual(target, { hostname: "2001:db8::1", port: 443 });
    return { opened: new Promise(() => {}), closed: Promise.resolve(), close: async () => { closed = true; } };
  } }, 1);
  assert.match(result, /连接超时/);
  assert.doesNotMatch(result, /private/);
  assert.ok(closed);
});

test("a silent bound UDP port is inconclusive", async t => {
  const peer = createSocket("udp4");
  peer.bind(0, "127.0.0.1");
  await once(peer, "listening");
  t.after(() => peer.close());
  const result = await probeUdp({ hostname: "127.0.0.1", port: peer.address().port, mode: "udp" }, 100);
  assert.equal(result, "unknown");
});

test("Worker uses the authenticated probe service for a real UDP exchange", async t => {
  const peer = createSocket("udp4");
  peer.on("message", (packet, sender) => {
    assert.equal(packet.length, 1200);
    assert.equal(packet.readUInt32BE(1), 0x0a0a0a0a);
    peer.send(Buffer.from("reply"), sender.port, sender.address);
  });
  peer.bind(0, "127.0.0.1");
  await once(peer, "listening");
  t.after(() => peer.close());
  const relay = createUdpProbeServer("relay-test-token");
  relay.listen(0, "127.0.0.1");
  await once(relay, "listening");
  t.after(() => new Promise(resolve => relay.close(resolve)));
  const localFetch = globalThis.fetch;
  const probeUrl = "https://probe.example/probe";
  t.mock.method(globalThis, "fetch", (url, options) => {
    assert.equal(url.href, probeUrl);
    assert.equal(options.redirect, "error");
    return localFetch("http://127.0.0.1:" + relay.address().port + "/probe", options);
  });
  const link = "hy2://private@127.0.0.1:" + peer.address().port;
  const env = { connectTCP() { throw new Error(); }, UDP_PROBE_URL: probeUrl };
  assert.match(await testNodePort(link, env), /UDP 未测试/);
  assert.match(await testNodePort(link, { ...env, UDP_PROBE_TOKEN: "wrong" }), /HTTP 401/);
  assert.match(await testNodePort(link, { ...env, UDP_PROBE_TOKEN: "relay-test-token" }), /UDP 端口开放.*TCP 连接失败/);
});
