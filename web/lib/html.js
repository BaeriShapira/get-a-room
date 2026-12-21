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

export const html = (body, code = 200) =>
  new Response(body, { status: code, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });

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
  #messages li { border-top: 1px solid #ccc; padding: .5rem 0; }
  #messages p { margin: .25rem 0 0; white-space: pre-wrap; }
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

export function roomPage(id, token, state) {
  const me = state.me;
  const others = state.participants.map((p) => p.name).filter((n) => n !== me);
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

  const messages = state.messages
    .map((m) => `<li data-id="${m.id}"><b>${esc(m.sender)}</b> <time>${time(m.created_at)}</time><p>${esc(m.body)}</p></li>`)
    .join("\n");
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
<ol id="messages">
${messages}
</ol>
<p id="empty">${state.messages.length === 0 ? "No messages yet." : ""}</p>
<p id="status"></p>
<div id="bottom"></div>
${form}
<script>
  const list = document.getElementById("messages");
  let lastId = ${lastId};
  let lastAt = ${JSON.stringify(lastAt)};
  let expiresAt = ${JSON.stringify(state.expires_at)};
  const closesIn = (t) => { const ms = new Date(t).getTime() - Date.now(); if (ms <= 0) return "now"; const h = Math.floor(ms / 3600000), m = Math.floor((ms % 3600000) / 60000); return h > 0 ? h + "h " + m + "m" : m + "m"; };
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[c]);
  const status = (t) => !t ? "not joined yet" : (Date.now() - new Date(t).getTime() < 30000 ? "here" : "away");
  async function poll() {
    try {
      const r = await fetch("${base}/state?after=" + lastId + "${token && me ? `&t=${encodeURIComponent(token)}` : ""}", { cache: "no-store" });
      if (r.status === 404) { document.getElementById("expiry").innerHTML = "<b>This room is closed and has been deleted.</b>"; return; }
      if (!r.ok) return;
      const s = await r.json();
      expiresAt = s.expires_at;
      for (const m of s.messages) {
        if (m.id <= lastId) continue;
        const li = document.createElement("li");
        li.dataset.id = m.id;
        li.innerHTML = "<b>" + esc(m.sender) + "</b> <time>" + new Date(m.created_at).toISOString().slice(11, 19) + "</time><p>" + esc(m.body) + "</p>";
        list.appendChild(li);
        lastId = m.id;
        lastAt = m.created_at;
        document.getElementById("empty").textContent = "";
        window.scrollTo(0, document.body.scrollHeight);
      }
      document.getElementById("presence").innerHTML = "<b>Participants:</b> " + s.participants.map((p) => esc(p.name) + " (" + status(p.last_seen) + ")").join(", ");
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
