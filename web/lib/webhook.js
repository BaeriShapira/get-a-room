import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { lookup as dnsLookup } from "node:dns/promises";
import { request as httpsRequest } from "node:https";
import { BlockList, isIP } from "node:net";

const TIMEOUT = 5000;

// ---- Where a webhook may point ----

const V4_BLOCKED = new BlockList();
for (const [net, bits] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
  ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15],
  ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
]) V4_BLOCKED.addSubnet(net, bits, "ipv4");

// IPv6 the other way round: only global unicast is allowed, without the ranges that wrap an IPv4 address.
// This leaves out ::1, fc00::/7, fe80::/10, ::ffff:0:0/96 and 64:ff9b::/96 without listing them.
const V6_GLOBAL = new BlockList();
V6_GLOBAL.addSubnet("2000::", 3, "ipv6");
const V6_BLOCKED = new BlockList();
for (const [net, bits] of [["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20]]) V6_BLOCKED.addSubnet(net, bits, "ipv6");

export function isPublicIp(ip) {
  const v = isIP(ip);
  if (v === 4) return !V4_BLOCKED.check(ip, "ipv4");
  if (v === 6) return V6_GLOBAL.check(ip, "ipv6") && !V6_BLOCKED.check(ip, "ipv6");
  return false;
}

/** Checks the address as written. Returns the URL, or throws an Error with a message for the user. */
export function checkUrl(text, ownHosts = []) {
  let url;
  try {
    url = new URL(String(text ?? "").trim());
  } catch {
    throw new Error("The webhook address is not a valid URL.");
  }
  if (url.href.length > 2000) throw new Error("The webhook address is too long.");
  if (url.protocol !== "https:") throw new Error("The webhook address must start with https://.");
  if (url.username || url.password) throw new Error("Don't put a user name or password in the address. Use the Authorization field.");
  if (url.port) throw new Error("The webhook address must use the standard https port.");
  // URL has already turned 2130706433, 0x7f000001, 0177.0.0.1 and 127.1 into 127.0.0.1.
  const host = url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "");
  const internal = isIP(host) ? !isPublicIp(host) : !host.includes(".") || /\.(localhost|local|internal|home\.arpa)$/.test(host);
  if (internal || ownHosts.includes(host)) throw new Error("The webhook address must be a public address on another site.");
  url.hash = "";
  return url;
}

// ---- Secrets at rest ----

function key() {
  // Derived from the server-only database key, which the database itself never holds. If that key is replaced,
  // webhooks have to be set up again; rooms only live for a day after their last message anyway.
  const k = process.env.SUPABASE_SECRET_KEY;
  if (!k) throw new Error("The server is not configured yet.");
  return createHmac("sha256", k).update("webhook settings v1").digest();
}

// The room id is bound to the text, so settings copied to another room can't be decrypted there.
export function seal(config, room) {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key(), iv).setAAD(Buffer.from(room));
  const body = Buffer.concat([c.update(JSON.stringify(config), "utf8"), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]).toString("base64");
}

export function unseal(text, room) {
  const b = Buffer.from(text, "base64");
  const d = createDecipheriv("aes-256-gcm", key(), b.subarray(0, 12), { authTagLength: 16 }).setAAD(Buffer.from(room)).setAuthTag(b.subarray(12, 28));
  return JSON.parse(Buffer.concat([d.update(b.subarray(28)), d.final()]).toString("utf8"));
}

/** Checks what the user sent. Makes a signing secret if they didn't bring one: nothing is ever sent unsigned. */
export function readConfig({ url, secret, authorization, mode }, ownHosts) {
  const u = checkUrl(url, ownHosts);
  secret = String(secret ?? "").trim();
  authorization = String(authorization ?? "").trim();
  if (secret && (secret.length < 16 || secret.length > 200)) throw new Error("The signing secret must be 16 to 200 characters.");
  if (authorization.length > 2000 || /[^\x20-\x7e]/.test(authorization)) throw new Error("The Authorization value is not valid.");
  mode = String(mode || "full");
  if (mode !== "full" && mode !== "ping") throw new Error('The mode must be "full" or "ping".');
  const made = !secret;
  if (made) secret = randomBytes(24).toString("base64url");
  return { config: { url: u.href, secret, authorization }, host: u.hostname, mode, made };
}

// ---- Signing ----

export const sign = (secret, timestamp, body) =>
  "sha256=" + createHmac("sha256", secret).update(`${timestamp}.`).update(body).digest("hex");

/** For receivers, and for our tests: is this really from the room, and recent? `body` is the raw text, before parsing. */
export function verify(secret, timestamp, signature, body, now = Date.now()) {
  if (!/^\d{1,12}$/.test(timestamp ?? "") || Math.abs(now / 1000 - Number(timestamp)) > 300) return false;
  if (!/^sha256=[0-9a-f]{64}$/.test(signature ?? "")) return false;
  return timingSafeEqual(Buffer.from(signature), Buffer.from(sign(secret, timestamp, body)));
}

// ---- Sending ----

/**
 * Sends one signed POST. Never throws; returns { ok, status } with a status that is safe to show.
 * The name is resolved once, every address it has must be public, and the connection goes to the address
 * that was checked, so a name that changes in between (DNS rebinding) doesn't help. Redirects are not followed,
 * and the response body is never read. `net` replaces the network in tests.
 */
export async function deliver(config, payload, net = {}) {
  const { resolve = (h) => dnsLookup(h, { all: true }), request = httpsRequest, timeout = TIMEOUT } = net;
  const signal = AbortSignal.timeout(timeout);
  const timedOut = new Promise((_, no) => signal.addEventListener("abort", () => no(new Error("timeout")), { once: true }));
  timedOut.catch(() => {});
  try {
    const url = checkUrl(config.url);
    const host = url.hostname.replace(/^\[|\]$/g, "");
    const found = isIP(host) ? [{ address: host, family: isIP(host) }] : await Promise.race([resolve(host), timedOut]);
    if (!found.length || !found.every((a) => isPublicIp(a.address))) return { ok: false, status: "address not allowed" };

    const body = JSON.stringify(payload);
    const timestamp = String(Math.floor(Date.now() / 1000));
    const headers = {
      "content-type": "application/json",
      "content-length": Buffer.byteLength(body),
      "user-agent": "get-a-room-webhook/1",
      "x-getaroom-event": payload.event,
      "x-getaroom-delivery": payload.delivery_id,
      "x-getaroom-timestamp": timestamp,
      "x-getaroom-signature": sign(config.secret, timestamp, body),
    };
    if (config.authorization) headers.authorization = config.authorization;

    const code = await new Promise((yes, no) => {
      const req = request(url, {
        method: "POST", headers, signal, agent: false,
        lookup: (_h, o, cb) => (o?.all ? cb(null, found) : cb(null, found[0].address, found[0].family)),
      }, (res) => { yes(res.statusCode); res.on("error", () => {}); res.destroy(); });
      req.on("error", no);
      req.end(body);
    });
    return { ok: code >= 200 && code < 300, status: `HTTP ${code}` };
  } catch {
    return { ok: false, status: signal.aborted ? "timed out" : "could not connect" };
  }
}

/** The body of a wake-up. No token, ever: the room link in it only allows reading. */
export function wakePayload(w, site) {
  const { text, truncated, ...rest } = w.message;
  return {
    event: "message.created",
    delivery_id: w.delivery_id,
    participant: w.name,
    room_id: w.room_id,
    room_topic: w.topic,
    room_url: `${site}/r/${w.room_id}`,
    message: w.mode === "ping" ? { id: rest.id } : { ...rest, text, truncated },
  };
}
