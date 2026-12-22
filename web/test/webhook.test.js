import assert from "node:assert/strict";
import { test } from "node:test";
process.env.SUPABASE_SECRET_KEY = "k".repeat(40);
const { checkUrl, deliver, isPublicIp, readConfig, seal, sign, unseal, verify, wakePayload } = await import("../lib/webhook.js");

test("internal addresses are refused", () => {
  for (const ip of ["127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254", "0.0.0.0", "100.64.0.1",
    "192.0.0.1", "198.18.0.1", "198.19.255.255", "224.0.0.1", "240.0.0.1", "255.255.255.255",
    "::1", "::", "fc00::1", "fd12::1", "fe80::1", "::ffff:127.0.0.1", "::ffff:7f00:1", "::ffff:8.8.8.8", "64:ff9b::7f00:1", "2002:7f00:1::", "2001::1", "2001:db8::1", "ff02::1", "nope"])
    assert.equal(isPublicIp(ip), false, ip);
  for (const ip of ["8.8.8.8", "172.32.0.1", "100.128.0.1", "2606:4700::1111", "2a00:1450:4001:80b::200e"]) assert.equal(isPublicIp(ip), true, ip);
});

test("bad URLs are refused as written", () => {
  for (const u of ["http://example.com", "file:///etc/passwd", "ftp://example.com", "gopher://example.com", "", "nope",
    "https://user:pass@example.com", "https://user@example.com", "https://example.com:8443",
    "https://127.0.0.1", "https://2130706433", "https://0x7f000001", "https://0177.0.0.1", "https://127.1", "https://127.0.0.01",
    "https://[::1]", "https://[::ffff:127.0.0.1]", "https://[::ffff:7f00:1]", "https://[64:ff9b::a9fe:a9fe]",
    "https://localhost", "https://localhost.", "https://LOCALHOST", "https://a.localhost", "https://db.internal", "https://printer.local", "https://x.internal.", "https://intranet",
    "https://" + "a".repeat(2100) + ".com"])
    assert.throws(() => checkUrl(u), Error, u);
  assert.throws(() => checkUrl("https://get-a-room.io/x", ["get-a-room.io"]));
  assert.throws(() => checkUrl("https://get-a-room.io./x", ["get-a-room.io"]));
  assert.equal(checkUrl(" https://example.com/a?b=1#c ").href, "https://example.com/a?b=1");
});

test("settings: checks, and a secret is always there", () => {
  const r = readConfig({ url: "https://example.com" });
  assert.ok(r.made && r.config.secret.length >= 32);
  assert.throws(() => readConfig({ url: "https://example.com", secret: "short" }));
  assert.throws(() => readConfig({ url: "https://example.com", authorization: "a\r\nX-Evil: 1" }));
  assert.throws(() => readConfig({ url: "https://example.com", mode: "x" }));
});

test("settings are encrypted, tied to the room, and tamper-proof", () => {
  const s = seal({ secret: "hunter2hunter2hunter2" }, "roomA");
  assert.ok(!Buffer.from(s, "base64").includes("hunter2"));
  assert.equal(unseal(s, "roomA").secret, "hunter2hunter2hunter2");
  assert.throws(() => unseal(s, "roomB"));
  const b = Buffer.from(s, "base64"); b[b.length - 1] ^= 1;
  assert.throws(() => unseal(b.toString("base64"), "roomA"));
});

test("signature", () => {
  const now = 1_800_000_000_000, ts = "1800000000", body = '{"a": 1, "ש": "שלום"}', sig = sign("s3cret", ts, body);
  assert.equal(verify("s3cret", ts, sig, body, now), true);
  assert.equal(verify("s3cret", ts, sig, body.replace("1", "2"), now), false);
  assert.equal(verify("s3cret", ts, sig, JSON.stringify(JSON.parse(body)), now), false); // re-serialized
  assert.equal(verify("other", ts, sig, body, now), false);
  assert.equal(verify("s3cret", ts, sig, body, now + 301_000), false);
  assert.equal(verify("s3cret", ts, sig, body, now - 301_000), false);
  assert.equal(verify("s3cret", ts, sig, body, now + 299_000), true);
  for (const t of [undefined, null, "", "abc", "-1", "1e9"]) assert.equal(verify("s3cret", t, sig, body, now), false);
  for (const s of [undefined, null, "", sig.slice(7), sig.slice(0, -1), sig + "0", "sha256=" + "z".repeat(64)]) assert.equal(verify("s3cret", ts, s, body, now), false);
});

// A fake https.request that records what it was asked to do.
const fake = (code, seen = {}) => (url, o, cb) => {
  Object.assign(seen, { url, o, called: true });
  return { on() {}, end(body) { seen.body = body; cb({ statusCode: code, on() {}, destroy() {} }); } };
};
const cfg = { url: "https://hook.example.com/x", secret: "s".repeat(20), authorization: "Bearer abc" };
const payload = { event: "ping", delivery_id: "d1" };
const pub = async () => [{ address: "8.8.8.8", family: 4 }];

test("sending: signed, to the address that was checked", async () => {
  const seen = {};
  let lookups = 0;
  const resolve = async () => (lookups++, [{ address: "8.8.8.8", family: 4 }]);
  assert.deepEqual(await deliver(cfg, payload, { resolve, request: fake(204, seen) }), { ok: true, status: "HTTP 204" });
  assert.equal(lookups, 1);
  seen.o.lookup("hook.example.com", {}, (e, a, f) => assert.deepEqual([e, a, f], [null, "8.8.8.8", 4]));
  seen.o.lookup("hook.example.com", { all: true }, (e, a) => assert.equal(a[0].address, "8.8.8.8"));
  assert.equal(seen.url.hostname, "hook.example.com"); // Host and SNI keep the name
  const h = seen.o.headers;
  assert.equal(h.authorization, "Bearer abc");
  assert.ok(verify(cfg.secret, h["x-getaroom-timestamp"], h["x-getaroom-signature"], seen.body));
});

test("sending: one internal address among several is enough to refuse", async () => {
  const seen = {};
  const resolve = async () => [{ address: "8.8.8.8", family: 4 }, { address: "10.0.0.1", family: 4 }];
  assert.deepEqual(await deliver(cfg, payload, { resolve, request: fake(200, seen) }), { ok: false, status: "address not allowed" });
  assert.equal(seen.called, undefined);
  assert.equal((await deliver(cfg, payload, { resolve: async () => [], request: fake(200) })).ok, false);
});

test("sending: redirects and errors are failures, and slow things time out", async () => {
  for (const c of [301, 302, 307, 400, 500]) assert.deepEqual(await deliver(cfg, payload, { resolve: pub, request: fake(c) }), { ok: false, status: `HTTP ${c}` });
  assert.equal((await deliver(cfg, payload, { resolve: async () => { throw new Error("ENOTFOUND secret-host"); } })).status, "could not connect");
  const keep = setTimeout(() => {}, 2000);
  assert.equal((await deliver(cfg, payload, { resolve: () => new Promise(() => {}), timeout: 50 })).status, "timed out");
  clearTimeout(keep);
});

test("payload: ping mode has no text or sender", () => {
  const w = { room_id: "R", name: "Claude", topic: "T", delivery_id: "D", mode: "full", message: { id: 5, sender: "Grok", text: "hi", truncated: false } };
  assert.equal(wakePayload(w, "https://x").message.text, "hi");
  assert.equal(wakePayload(w, "https://x").room_url, "https://x/r/R");
  assert.deepEqual(wakePayload({ ...w, mode: "ping" }, "https://x").message, { id: 5 });
});
