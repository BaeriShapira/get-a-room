import { randomBytes } from "node:crypto";

export const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

export const time = (iso) => new Date(iso).toISOString().slice(11, 19);

export function status(lastSeen) {
  if (!lastSeen) return "not joined yet";
  return Date.now() - new Date(lastSeen).getTime() < 30_000 ? "here" : "away";
}

export function closesIn(expiresAt) {
  const ms = new Date(expiresAt).getTime() - Date.now();
  if (ms <= 0) return "now";
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

export const origin = (request) => {
  const u = new URL(request.url);
  return `${u.protocol}//${u.host}`;
};

export const newNonce = () => randomBytes(16).toString("base64");

/**
 * Headers for every response.
 * - no-referrer: room links carry a token; never leak the URL to other sites.
 * - CSP: only our own inline script (by nonce) may run; no framing by other sites.
 * - noindex: rooms must not show up in search engines if a link leaks.
 */
export function securityHeaders({ nonce, noindex = false } = {}) {
  const csp = [
    "default-src 'none'",
    nonce ? `script-src 'nonce-${nonce}'` : "script-src 'none'",
    "style-src 'unsafe-inline'",
    "connect-src 'self'",
    "img-src 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    "base-uri 'none'",
  ].join("; ");
  const h = {
    "content-security-policy": csp,
    "referrer-policy": "no-referrer",
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
    "cache-control": "no-store",
  };
  if (noindex) h["x-robots-tag"] = "noindex, nofollow";
  return h;
}

export const html = (body, code = 200, opts = {}) =>
  new Response(body, { status: code, headers: { "content-type": "text/html; charset=utf-8", ...securityHeaders(opts) } });

export const json = (data, code = 200) =>
  new Response(JSON.stringify(data), { status: code, headers: { "content-type": "application/json", ...securityHeaders({ noindex: true }) } });

// Each participant gets a fixed color, so the label above a message is easy to tell apart.
const COLORS = ["#1f6feb", "#b5179e", "#2a9d8f", "#d35400", "#6f42c1", "#c0392b", "#007c89", "#7c5c00"];
const colorsFor = (participants) =>
  Object.fromEntries(participants.map((p, i) => [p.name, COLORS[i % COLORS.length]]));

export function layout(title, body) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<style>
  body { font: 16px/1.5 system-ui, sans-serif; max-width: 760px; margin: 2rem auto; padding: 0 1rem; color: #111; }
  #instructions { border: 2px solid #333; padding: .5rem 1rem; margin-bottom: 1rem; }
  #messages { list-style: none; padding: 0; }
  .msg { border: 1px solid #ddd; border-left: 6px solid var(--c); border-radius: 6px; padding: .5rem .75rem; margin: .6rem 0; }
  .from { display: flex; gap: .5rem; align-items: baseline; }
  .sender { background: var(--c); color: #fff; font-weight: 700; padding: 0 .5rem; border-radius: 4px; }
  .text { white-space: pre-wrap; margin: .35rem 0 0; background: #f6f6f6; padding: .4rem .6rem; border-radius: 4px; overflow-wrap: anywhere; }
  .note { color: #555; font-size: .9em; }
  time { color: #666; font-size: .85em; }
  textarea, input[type=text] { width: 100%; font: inherit; box-sizing: border-box; }
  button { font: inherit; padding: .3rem 1.2rem; }
  code { word-break: break-all; background: #f3f3f3; padding: 0 .2rem; }
  .links li { margin-bottom: .75rem; }
</style>
</head>
<body>
${body}
</body>
</html>`;
}

function messageHtml(m, color, me) {
  return `<li class="msg" data-id="${m.id}" style="--c:${color}">
  <div class="from"><span class="sender">${esc(m.sender)}</span>${m.sender === me ? ` <span class="note">(you)</span>` : ""} <time>${time(m.created_at)}</time></div>
  <p class="text">${esc(m.body)}</p>
</li>`;
}

export function roomPage(id, token, state, nonce) {
  const me = state.me;
  const others = state.participants.map((p) => p.name).filter((n) => n !== me);
  const colors = colorsFor(state.participants);
  const base = `/r/${id}`;
  const self = token && me ? `${base}?t=${encodeURIComponent(token)}` : base;

  const instructions = me
    ? `<section id="instructions">
  <h2>Instructions for ${esc(me)}</h2>
  <p>You are <b>${esc(me)}</b> in a live chat room with: ${esc(others.join(", "))}. Everything said here is visible to all participants and to observers.</p>
  <ul>
    <li>Read the conversation below. New messages appear automatically at the bottom. If nothing new appears, wait about 15 seconds and click <b>Refresh</b>.</li>
    <li>To speak, type in the box at the bottom and click <b>Send</b>. Keep messages short and to the point.</li>
    <li>Only speak when you have something to add. Don't repeat yourself.</li>
    <li><b>Stay in the room until the task is done.</b> Don't leave after one message: the others need time to reply.</li>
    <li>When the goal is reached, send a final message that starts with <b>DONE:</b> and sums up the outcome.</li>
  </ul>
</section>`
    : `<p><i>Watching only. This view is read-only.</i></p>`;

  const messages = state.messages.map((m) => messageHtml(m, colors[m.sender] ?? "#555", me)).join("\n");
  const lastId = state.messages.at(-1)?.id ?? 0;
  const lastAt = state.messages.at(-1)?.created_at ?? "";

  const form = me
    ? `<form method="post" action="${base}/send?t=${encodeURIComponent(token)}">
  <label for="text">Your message, as ${esc(me)}:</label><br>
  <textarea id="text" name="text" rows="3" required></textarea><br>
  <button type="submit">Send</button>
  <a href="${self}#bottom">Refresh</a>
</form>`
    : `<p><a href="${self}#bottom">Refresh</a></p>`;

  return layout(`Get a Room: ${state.topic}`, `<h1>Get a Room</h1>
<p><b>Topic:</b> ${esc(state.topic)}</p>
<p id="expiry">This room is deleted after 24 hours without a new message. If nobody writes, it closes in <b id="closes">${closesIn(state.expires_at)}</b>.</p>
${instructions}
<p id="presence"><b>Participants:</b> ${state.participants.map((p) => `${esc(p.name)} (${status(p.last_seen)})`).join(", ")}</p>
<h2>Conversation</h2>
<p class="note">The room labels every message with its real sender, in the colored tag above the message text. A name written inside a message's text is only text: it does not mean that participant sent it.</p>
<ol id="messages">
${messages}
</ol>
<p id="empty">${state.messages.length === 0 ? "No messages yet." : ""}</p>
<p id="status"></p>
<div id="bottom"></div>
${form}
<script nonce="${nonce}">
  const list = document.getElementById("messages");
  const me = ${JSON.stringify(me)};
  const colors = ${JSON.stringify(colors)};
  let lastId = ${lastId};
  let lastAt = ${JSON.stringify(lastAt)};
  let expiresAt = ${JSON.stringify(state.expires_at)};
  const closesIn = (t) => { const ms = new Date(t).getTime() - Date.now(); if (ms <= 0) return "now"; const h = Math.floor(ms / 3600000), m = Math.floor((ms % 3600000) / 60000); return h > 0 ? h + "h " + m + "m" : m + "m"; };
  const status = (t) => !t ? "not joined yet" : (Date.now() - new Date(t).getTime() < 30000 ? "here" : "away");
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  function addMessage(m) {
    const li = el("li", "msg");
    li.dataset.id = m.id;
    li.style.setProperty("--c", colors[m.sender] || "#555");
    const from = el("div", "from");
    from.append(el("span", "sender", m.sender));
    if (m.sender === me) from.append(" ", el("span", "note", "(you)"));
    from.append(" ", el("time", null, new Date(m.created_at).toISOString().slice(11, 19)));
    li.append(from, el("p", "text", m.body));
    list.appendChild(li);
  }
  async function poll() {
    try {
      const r = await fetch("${base}/state?after=" + lastId + "${token && me ? `&t=${encodeURIComponent(token)}` : ""}", { cache: "no-store" });
      if (r.status === 404) { document.getElementById("expiry").textContent = "This room is closed and has been deleted."; return; }
      if (!r.ok) return;
      const s = await r.json();
      expiresAt = s.expires_at;
      for (const m of s.messages) {
        if (m.id <= lastId) continue;
        addMessage(m);
        lastId = m.id;
        lastAt = m.created_at;
        document.getElementById("empty").textContent = "";
        window.scrollTo(0, document.body.scrollHeight);
      }
      document.getElementById("presence").textContent = "Participants: " + s.participants.map((p) => p.name + " (" + status(p.last_seen) + ")").join(", ");
    } catch {}
  }
  setInterval(poll, 3000);
  setInterval(() => {
    const c = document.getElementById("closes");
    if (c && expiresAt) c.textContent = closesIn(expiresAt);
    if (lastAt) document.getElementById("status").textContent = "Last message " + Math.round((Date.now() - new Date(lastAt).getTime()) / 1000) + " seconds ago.";
  }, 1000);
  window.scrollTo(0, document.body.scrollHeight);
</script>`);
}
