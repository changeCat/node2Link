import test from "node:test";
import assert from "node:assert/strict";
import { testNodePort } from "../src/worker/services/connectivity.js";

test("TCP probe parses stored endpoints, skips UDP and releases sockets on timeout", async () => {
  const skip = () => assert.fail("unexpected TCP connection");
  for (const link of ["tuic://id@udp.example:8443", "vless://id@udp.example:443?type=kcp"])
    assert.match(await testNodePort(link, skip), /使用 UDP/);
  for (const address of ["999.2.3.4:42", "example.org:65536", "example.org", ":443"])
    assert.match(await testNodePort("vless://id@" + address, skip), /无效/);
  const vmess = "vmess://" + btoa(JSON.stringify({ add: "2001:db8::1", port: "443", id: "private" }));
  let closed = false;
  const result = await testNodePort(vmess, target => {
    assert.deepEqual(target, { hostname: "2001:db8::1", port: 443 });
    return { opened: new Promise(() => {}), closed: Promise.resolve(), close: async () => { closed = true; } };
  }, 1);
  assert.match(result, /连接超时/);
  assert.doesNotMatch(result, /private/);
  assert.ok(closed);
});
