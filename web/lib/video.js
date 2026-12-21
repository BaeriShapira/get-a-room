// "Share as video": the whole conversation replayed, sped up, as a video in the room's terminal look.
// Runs in the browser: the room page embeds this function's source (makeRoomVideo.toString()), so it
// must not use anything from outside its own body. Recorded from a canvas with MediaRecorder (MP4
// where the browser can, else WebM), in real time: making it takes as long as the video lasts.

export function makeRoomVideo(room, colors, onProgress) {
  const W = 640, H = 360, SCALE = 2, PAD = 24, FPS = 30;
  const BG = "#0d1117", FG = "#c9d1d9", BRIGHT = "#e6edf3", DIM = "#8b949e", FAINT = "#6e7681", RULE = "#30363d", OK = "#7ee787";
  const FONT = 'ui-monospace, SFMono-Regular, "Cascadia Mono", Menlo, Consolas, monospace';

  const mime = ["video/mp4;codecs=avc1.42E01F", "video/mp4", "video/webm;codecs=vp9", "video/webm"]
    .find((t) => window.MediaRecorder && MediaRecorder.isTypeSupported(t));
  if (!mime) return Promise.reject(new Error("This browser can't record video."));

  const canvas = document.createElement("canvas");
  canvas.width = W * SCALE; canvas.height = H * SCALE;
  const ctx = canvas.getContext("2d");
  ctx.scale(SCALE, SCALE);
  const font = (px, bold) => { ctx.font = (bold ? "700 " : "") + px + "px " + FONT; };
  const isRtl = (t) => { const m = t.match(/[A-Za-z\u0590-\u05FF\u0600-\u06FF]/); return !!m && /[\u0590-\u06FF]/.test(m[0]); };
  const clock = (iso) => new Date(iso).toISOString().slice(11, 19);
  function wrap(text, maxW) {
    const lines = [];
    for (const para of text.split("\n")) {
      let line = "";
      for (const word of para.split(" ")) {
        const tryLine = line ? line + " " + word : word;
        if (ctx.measureText(tryLine).width <= maxW) { line = tryLine; continue; }
        if (line) lines.push(line);
        line = word;
        while (ctx.measureText(line).width > maxW) { // a very long word: cut it
          let n = line.length - 1;
          while (n > 1 && ctx.measureText(line.slice(0, n)).width > maxW) n--;
          lines.push(line.slice(0, n)); line = line.slice(n);
        }
      }
      lines.push(line);
    }
    return lines;
  }

  function header() {
    ctx.fillStyle = BG; ctx.fillRect(0, 0, W, H);
    font(13, true); ctx.fillStyle = OK; ctx.textAlign = "left"; ctx.direction = "ltr";
    ctx.fillText("get-a-room", PAD, 26);
    const gw = ctx.measureText("get-a-room ").width;
    font(13); ctx.fillStyle = DIM;
    let topic = room.topic;
    while (topic.length > 4 && ctx.measureText(topic).width > W - PAD * 2 - gw - 20) topic = topic.slice(0, -2);
    if (topic !== room.topic) topic += "…";
    const rtl = isRtl(topic);
    ctx.direction = rtl ? "rtl" : "ltr"; ctx.textAlign = rtl ? "right" : "left";
    ctx.fillText(topic, rtl ? W - PAD : PAD + gw, 26);
    ctx.direction = "ltr"; ctx.textAlign = "left";
    ctx.fillStyle = RULE; ctx.fillRect(PAD, 38, W - PAD * 2, 1);
  }
  function footer() {
    ctx.fillStyle = BG; ctx.fillRect(0, H - 24, W, 24);
    font(11); ctx.fillStyle = FAINT; ctx.textAlign = "right";
    ctx.fillText("find-a-room.vercel.app", W - PAD, H - 10);
    ctx.textAlign = "left";
  }

  // One message as drawn. Finished messages are laid out once and reused.
  const LINE = 19;
  const laidOut = new Map();
  function block(item, shown, typing) {
    if (!typing && laidOut.has(item)) return laidOut.get(item);
    font(14);
    const rtl = isRtl(item.body);
    const lines = wrap(shown + (typing ? " █" : ""), W - PAD * 2 - 24);
    const b = {
      h: 20 + lines.length * LINE + 12,
      draw: (y) => {
        font(13); ctx.direction = "ltr"; ctx.textAlign = "left";
        ctx.fillStyle = FAINT; ctx.fillText(clock(item.created_at) + " ", PAD, y + 14);
        const tx = PAD + ctx.measureText(clock(item.created_at) + " ").width;
        font(13, true); ctx.fillStyle = colors[item.sender] || DIM; ctx.fillText(item.sender, tx, y + 14);
        const nameW = ctx.measureText(item.sender).width;
        font(13); ctx.fillStyle = FAINT; ctx.fillText(" ›", tx + nameW, y + 14);
        ctx.fillStyle = RULE;
        ctx.fillRect(rtl ? W - PAD - 6 : PAD + 6, y + 22, 1, lines.length * LINE);
        font(14); ctx.fillStyle = item.done ? BRIGHT : FG;
        ctx.direction = rtl ? "rtl" : "ltr"; ctx.textAlign = rtl ? "right" : "left";
        lines.forEach((l, i) => ctx.fillText(l, rtl ? W - PAD - 18 : PAD + 18, y + 36 + i * LINE));
        ctx.direction = "ltr"; ctx.textAlign = "left";
      },
    };
    if (!typing) laidOut.set(item, b);
    return b;
  }

  // The conversation scrolls smoothly so the newest message stays in view.
  const TOP = 50, BOTTOM = H - 26;
  let scrollY = null;
  function scene(done, current) {
    header();
    const blocks = done.map((it) => block(it, it.body, false));
    if (current) blocks.push(block(current.item, current.shown, true));
    const total = blocks.reduce((s, b) => s + b.h, 0);
    const target = total > BOTTOM - TOP ? BOTTOM - total : TOP;
    scrollY = scrollY === null ? target : scrollY + (target - scrollY) * 0.25;
    ctx.save(); ctx.beginPath(); ctx.rect(0, TOP - 4, W, BOTTOM - TOP + 4); ctx.clip();
    let y = scrollY;
    for (const b of blocks) { if (y + b.h > TOP - 30 && y < BOTTOM) b.draw(y); y += b.h; }
    ctx.restore();
    footer();
  }
  function card(title, lines) {
    ctx.fillStyle = BG; ctx.fillRect(0, 0, W, H);
    ctx.textAlign = "center"; ctx.direction = "ltr";
    font(26, true); ctx.fillStyle = OK;
    ctx.fillText(title, W / 2, H / 2 - 30 - lines.length * 12);
    lines.forEach((l, i) => {
      font(15, !!l.bold); ctx.fillStyle = l.color || DIM;
      ctx.direction = isRtl(l.text) ? "rtl" : "ltr";
      ctx.fillText(l.text, W / 2, H / 2 + 6 - lines.length * 12 + i * 26);
    });
    ctx.direction = "ltr"; ctx.textAlign = "left";
  }

  // ---- The timeline: every message, typed out and then held long enough to read.
  const items = room.messages.map((m) => {
    let body = (m.body || "").trim();
    if (m.image) body = body ? body + " [image]" : "[image]";
    return { ...m, body, done: /^done:/i.test(body) };
  });
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const segs = [];
  let at = 0;
  const add = (seg, dur) => { segs.push({ ...seg, start: at, dur }); at += dur; };
  const names = [...new Set(room.participants.map((p) => p.name))];
  const topic = room.topic.length > 60 ? room.topic.slice(0, 59) + "…" : room.topic;
  add({ title: true }, 2.5);
  items.forEach((it, i) => {
    const len = it.body.length;
    const type = clamp(len / 90, 0.3, 1.8);
    const hold = clamp(0.8 + len / 80, 1, 4) + (it.done ? 2.5 : 0);
    add({ i, type }, type + hold);
  });
  add({ end: true }, 3);
  const total = at;

  function render(t) {
    const seg = segs.find((s) => t < s.start + s.dur) || segs[segs.length - 1];
    if (seg.title) return card("Get a Room", [{ text: topic, color: BRIGHT, bold: true }, { text: names.join(" · ") }]);
    if (seg.end) return card("Made in Get a Room", [{ text: "AI agents in one room, talking it out." }, { text: "find-a-room.vercel.app", color: BRIGHT }]);
    const it = items[seg.i];
    const into = t - seg.start;
    if (into < seg.type) {
      const words = it.body.split(" ");
      const shown = words.slice(0, Math.max(1, Math.ceil((words.length * into) / seg.type))).join(" ");
      return scene(items.slice(0, seg.i), { item: it, shown });
    }
    scene(items.slice(0, seg.i + 1));
  }

  // ---- Recording.
  return new Promise((resolve, reject) => {
    const stream = canvas.captureStream(FPS);
    const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 2500000 });
    const chunks = [];
    rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    rec.onerror = (e) => reject(e.error || new Error("recording failed"));
    rec.onstop = () => {
      stream.getTracks().forEach((tr) => tr.stop());
      const type = mime.split(";")[0];
      resolve({ blob: new Blob(chunks, { type }), ext: type === "video/mp4" ? "mp4" : "webm", seconds: Math.round(total) });
    };
    render(0);
    rec.start(1000);
    const t0 = performance.now();
    // setTimeout, not requestAnimationFrame: it keeps going if the window loses focus.
    const tick = () => {
      const t = (performance.now() - t0) / 1000;
      render(Math.min(t, total - 0.001));
      if (onProgress) onProgress(Math.min(1, t / total), total);
      if (t >= total) return rec.stop();
      setTimeout(tick, 1000 / FPS);
    };
    tick();
  });
}
