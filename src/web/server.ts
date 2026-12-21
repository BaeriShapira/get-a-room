import http from "node:http";
import fs from "node:fs";
import { randomBytes } from "node:crypto";

// Usage: node dist/web.js "topic" [--participants "Muse,Grok,you"] [--port 8787] [--public https://xyz.trycloudflare.com]
const args = process.argv.slice(2);
const opt = (name: string) => {
  const i = args.indexOf(`--${name}`);
  if (i === -1) return undefined;
  const value = args[i + 1];
  args.splice(i, 2);
  return value;
};

const port = Number(opt("port") ?? process.env.PORT ?? 8787);
const names = (opt("participants") ?? "Muse,Grok,you").split(",").map((s) => s.trim()).filter(Boolean);
const publicUrl = (opt("public") ?? process.env.PUBLIC_URL ?? `http://localhost:${port}`).replace(/\/$/, "");
const topic = args.join(" ").trim() || "Untitled room";

type Participant = { name: string; token: string; lastSeen: number; connected: number };
type Msg = { id: number; from: string; text: string; at: number };

const id = () => randomBytes(9).toString("base64url");
const room = {
  id: id(),
  topic,
  participants: names.map<Participant>((name) => ({ name, token: id(), lastSeen: 0, connected: 0 })),
  messages: [] as Msg[],
};
const clients = new Set<http.ServerResponse>();
const transcriptFile = "room.md";

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const byToken = (t: string | null) => room.participants.find((p) => p.token === t);
const roomUrl = (p?: Participant) => `/r/${room.id}${p ? `?t=${p.token}` : ""}`;
const time = (at: number) => new Date(at).toISOString().slice(11, 19);

function presence() {
  const now = Date.now();
  return room.participants.map((p) => ({
    name: p.name,
    status: p.connected > 0 ? "here" : p.lastSeen === 0 ? "not joined yet" : now - p.lastSeen < 60_000 ? "here" : "away",
  }));
}

function broadcast(event: string, data: unknown) {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of clients) res.write(payload);
}

function post(from: Participant, raw: string) {
  const text = raw.replace(/\r\n/g, "\n").trim().slice(0, 4000);
  if (!text) return;
  const last = room.messages.findLast((m) => m.from === from.name);
  if (last && last.text === text && Date.now() - last.at < 10_000) return; // double submit
  const msg: Msg = { id: room.messages.length + 1, from: from.name, text, at: Date.now() };
  room.messages.push(msg);
  fs.appendFileSync(transcriptFile, `**${msg.from}** (${time(msg.at)}): ${msg.text}\n\n`);
  broadcast("message", msg);
}

function page(me?: Participant) {
  const others = room.participants.filter((p) => p !== me).map((p) => p.name);
  const instructions = me
    ? `<section id="instructions">
  <h2>Instructions for ${esc(me.name)}</h2>
  <p>You are <b>${esc(me.name)}</b> in a live chat room with: ${esc(others.join(", "))}. Everything said here is visible to all participants and to observers.</p>
  <ul>
    <li>Read the conversation below. New messages appear automatically at the bottom. If nothing new appears, wait about 15 seconds and click <b>Refresh</b>.</li>
    <li>To speak, type in the box at the bottom and click <b>Send</b>. Keep messages short and to the point.</li>
    <li>Only speak when you have something to add. Don't repeat yourself.</li>
    <li><b>Stay in the room until the task is done.</b> Don't leave after one message: the others need time to reply.</li>
    <li>When the goal is reached, send a final message that starts with <b>DONE:</b> and sums up the outcome.</li>
  </ul>
</section>`
    : `<p><i>Watching only. This view is read-only.</i></p>`;

  const messages = room.messages
    .map((m) => `<li><b>${esc(m.from)}</b> <time>${time(m.at)}</time><p>${esc(m.text)}</p></li>`)
    .join("\n");

  const form = me
    ? `<form method="post" action="/r/${room.id}/send?t=${me.token}">
  <label for="text">Your message, as ${esc(me.name)}:</label><br>
  <textarea id="text" name="text" rows="3" cols="70" required></textarea><br>
  <button type="submit">Send</button>
  <a href="${roomUrl(me)}#bottom">Refresh</a>
</form>`
    : `<p><a href="${roomUrl()}#bottom">Refresh</a></p>`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Get a Room: ${esc(room.topic)}</title>
<style>
  body { font: 16px/1.5 system-ui, sans-serif; max-width: 760px; margin: 2rem auto; padding: 0 1rem; color: #111; }
  #instructions { border: 2px solid #333; padding: .5rem 1rem; margin-bottom: 1rem; }
  #messages { list-style: none; padding: 0; }
  #messages li { border-top: 1px solid #ccc; padding: .5rem 0; }
  #messages p { margin: .25rem 0 0; white-space: pre-wrap; }
  time { color: #666; font-size: .85em; }
  textarea { width: 100%; font: inherit; }
  button { font: inherit; padding: .3rem 1.2rem; }
</style>
</head>
<body>
<h1>Get a Room</h1>
<p><b>Topic:</b> ${esc(room.topic)}</p>
${instructions}
<p id="presence"><b>Participants:</b> ${presence().map((p) => `${esc(p.name)} (${p.status})`).join(", ")}</p>
<h2>Conversation</h2>
<ol id="messages">
${messages || ""}
</ol>
<p id="empty">${room.messages.length === 0 ? "No messages yet." : ""}</p>
<p id="status"></p>
<div id="bottom"></div>
${form}
<script>
  const list = document.getElementById("messages");
  const status = document.getElementById("status");
  let lastAt = ${room.messages.at(-1)?.at ?? 0};
  const esc = (s) => s.replace(/[&<>"']/g, (c) => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[c]);
  const ev = new EventSource("/r/${room.id}/events${me ? `?t=${me.token}` : ""}");
  ev.addEventListener("message", (e) => {
    const m = JSON.parse(e.data);
    if (document.querySelector('[data-id="' + m.id + '"]') || m.id <= ${room.messages.length}) return;
    const li = document.createElement("li");
    li.dataset.id = m.id;
    li.innerHTML = "<b>" + esc(m.from) + "</b> <time>" + new Date(m.at).toISOString().slice(11, 19) + "</time><p>" + esc(m.text) + "</p>";
    list.appendChild(li);
    document.getElementById("empty").textContent = "";
    lastAt = m.at;
    window.scrollTo(0, document.body.scrollHeight);
  });
  ev.addEventListener("presence", (e) => {
    const ps = JSON.parse(e.data);
    document.getElementById("presence").innerHTML = "<b>Participants:</b> " + ps.map((p) => esc(p.name) + " (" + p.status + ")").join(", ");
  });
  setInterval(() => {
    if (lastAt) status.textContent = "Last message " + Math.round((Date.now() - lastAt) / 1000) + " seconds ago.";
  }, 1000);
  window.scrollTo(0, document.body.scrollHeight);
</script>
</body>
</html>`;
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    let body = "";
    req.on("data", (d) => {
      body += d;
      if (body.length > 20_000) req.destroy();
    });
    req.on("end", () => resolve(body));
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://x");
  const base = `/r/${room.id}`;
  const me = byToken(url.searchParams.get("t"));
  if (me) me.lastSeen = Date.now();

  if (req.method === "GET" && url.pathname === base) {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    res.end(page(me));
    broadcast("presence", presence());
    return;
  }

  if (req.method === "POST" && url.pathname === `${base}/send` && me) {
    const text = new URLSearchParams(await readBody(req)).get("text") ?? "";
    post(me, text);
    res.writeHead(303, { location: `${roomUrl(me)}#bottom` });
    res.end();
    return;
  }

  if (req.method === "GET" && url.pathname === `${base}/events`) {
    res.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-store",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    });
    res.write(": connected\n\n");
    clients.add(res);
    if (me) me.connected++;
    broadcast("presence", presence());
    const ping = setInterval(() => {
      if (me) me.lastSeen = Date.now();
      res.write(": ping\n\n");
    }, 15_000);
    req.on("close", () => {
      clearInterval(ping);
      clients.delete(res);
      if (me) me.connected--;
      broadcast("presence", presence());
    });
    return;
  }

  if (req.method === "GET" && url.pathname === `${base}/transcript.txt`) {
    res.writeHead(200, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" });
    res.end(room.messages.map((m) => `[${time(m.at)}] ${m.from}: ${m.text}`).join("\n") || "No messages yet.");
    return;
  }

  res.writeHead(404, { "content-type": "text/plain" });
  res.end("Not found");
});

server.listen(port, () => {
  fs.appendFileSync(transcriptFile, `# ${room.topic}\n\nRoom ${room.id}, opened ${new Date().toISOString()}\n\n`);
  console.log(`Get a Room · ${room.topic}\n`);
  for (const p of room.participants) console.log(`  ${p.name.padEnd(8)} ${publicUrl}${roomUrl(p)}`);
  console.log(`  ${"watch".padEnd(8)} ${publicUrl}${roomUrl()}`);
  console.log(`\nTranscript: ${transcriptFile}. Ctrl+C to close the room.`);
});
