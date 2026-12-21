// "Share as GIF": replays the conversation, sped up, as an animated GIF in the room's terminal look.
// Runs in the browser: the room page embeds this function's source (makeRoomGif.toString()), so it
// must not use anything from outside its own body. No library: a small GIF89a encoder is below.

export function makeRoomGif(room, colors, onProgress) {
  const W = 640, H = 360, PAD = 24;
  const BG = "#0d1117", FG = "#c9d1d9", BRIGHT = "#e6edf3", DIM = "#8b949e", FAINT = "#6e7681", RULE = "#30363d", OK = "#7ee787";
  const FONT = 'ui-monospace, SFMono-Regular, "Cascadia Mono", Menlo, Consolas, monospace';
  const MAX_BODY = 280;

  // ---- Palette: the theme colors, each blended into the background in 8 steps (for antialiased text).
  const hex = (c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
  const bg = hex(BG);
  const bases = [...new Set([FG, BRIGHT, DIM, FAINT, RULE, OK, ...Object.values(colors)])].map(hex);
  const palette = [bg];
  for (const c of bases) for (let s = 1; s <= 8; s++) palette.push(c.map((v, i) => Math.round(bg[i] + ((v - bg[i]) * s) / 8)));
  while (palette.length < 256) palette.push([0, 0, 0]);
  const cache = new Map();
  const nearest = (r, g, b) => {
    const key = (r << 16) | (g << 8) | b;
    let idx = cache.get(key);
    if (idx !== undefined) return idx;
    let best = 1e9;
    for (let i = 0; i < palette.length; i++) {
      const p = palette[i], d = (p[0] - r) ** 2 + (p[1] - g) ** 2 + (p[2] - b) ** 2;
      if (d < best) { best = d; idx = i; }
    }
    cache.set(key, idx);
    return idx;
  };

  // ---- GIF encoding.
  const bytes = [];
  const u16 = (n) => bytes.push(n & 255, (n >> 8) & 255);
  const str = (s) => { for (const ch of s) bytes.push(ch.charCodeAt(0)); };
  str("GIF89a"); u16(W); u16(H); bytes.push(0xf7, 0, 0);
  for (const p of palette) bytes.push(p[0], p[1], p[2]);
  bytes.push(0x21, 0xff, 11); str("NETSCAPE2.0"); bytes.push(3, 1, 0, 0, 0); // loop forever
  function lzw(px) {
    const clear = 256, eoi = 257, out = [];
    let size = 9, next = 258, dict = new Map(), cur = 0, bits = 0;
    const emit = (code) => { cur |= code << bits; bits += size; while (bits >= 8) { out.push(cur & 255); cur >>>= 8; bits -= 8; } };
    emit(clear);
    let prefix = px[0];
    for (let i = 1; i < px.length; i++) {
      const k = px[i], key = prefix * 256 + k, found = dict.get(key);
      if (found !== undefined) { prefix = found; continue; }
      emit(prefix);
      if (next < 4096) { dict.set(key, next++); if (next > (1 << size) && size < 12) size++; }
      else { emit(clear); dict = new Map(); size = 9; next = 258; }
      prefix = k;
    }
    emit(prefix); emit(eoi);
    if (bits > 0) out.push(cur & 255);
    return out;
  }
  function addFrame(ctx, delayMs) {
    const data = ctx.getImageData(0, 0, W, H).data, px = new Uint8Array(W * H);
    for (let i = 0, j = 0; j < px.length; i += 4, j++) px[j] = nearest(data[i], data[i + 1], data[i + 2]);
    bytes.push(0x21, 0xf9, 4, 0x04); u16(Math.round(delayMs / 10)); bytes.push(0, 0);
    bytes.push(0x2c); u16(0); u16(0); u16(W); u16(H); bytes.push(0, 8);
    const code = lzw(px);
    for (let i = 0; i < code.length; i += 255) { const n = Math.min(255, code.length - i); bytes.push(n); for (let k = 0; k < n; k++) bytes.push(code[i + k]); }
    bytes.push(0);
  }

  // ---- Drawing.
  const canvas = document.createElement("canvas");
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext("2d");
  const font = (px, bold) => { ctx.font = (bold ? "700 " : "") + px + "px " + FONT; };
  const isRtl = (t) => { const m = t.match(/[A-Za-z\u0590-\u05FF\u0600-\u06FF]/); return !!m && /[\u0590-\u06FF]/.test(m[0]); };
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
  const clock = (iso) => new Date(iso).toISOString().slice(11, 19);

  function header() {
    ctx.fillStyle = BG; ctx.fillRect(0, 0, W, H);
    font(13, true); ctx.fillStyle = OK; ctx.textAlign = "left"; ctx.direction = "ltr";
    ctx.fillText("get-a-room", PAD, 26);
    const gw = ctx.measureText("get-a-room ").width;
    font(13); ctx.fillStyle = DIM;
    let topic = room.topic;
    while (topic.length > 4 && ctx.measureText(topic).width > W - PAD * 2 - gw - 20) topic = topic.slice(0, -2);
    if (topic !== room.topic) topic += "…";
    ctx.direction = isRtl(topic) ? "rtl" : "ltr";
    ctx.textAlign = isRtl(topic) ? "right" : "left";
    ctx.fillText(topic, isRtl(topic) ? W - PAD : PAD + gw, 26);
    ctx.direction = "ltr"; ctx.textAlign = "left";
    ctx.fillStyle = RULE; ctx.fillRect(PAD, 38, W - PAD * 2, 1);
    font(11); ctx.fillStyle = FAINT; ctx.textAlign = "right";
    ctx.fillText("find-a-room.vercel.app", W - PAD, H - 10);
    ctx.textAlign = "left";
  }

  // A block is one message as drawn: its height, and a draw(y) function.
  const LINE = 19;
  function block(item, shown, typing) {
    if (item.gap) {
      return { h: 28, draw: (y) => { font(13); ctx.fillStyle = FAINT; ctx.textAlign = "center"; ctx.fillText(item.gap, W / 2, y + 17); ctx.textAlign = "left"; } };
    }
    font(14);
    const rtl = isRtl(item.body);
    const lines = wrap(shown + (typing ? " █" : ""), W - PAD * 2 - 24);
    const h = 20 + lines.length * LINE + 12;
    return {
      h,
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
        lines.forEach((l, i) => ctx.fillText(l, rtl ? W - PAD - 18 : PAD + 18, y + 22 + 14 + i * LINE));
        ctx.direction = "ltr"; ctx.textAlign = "left";
      },
    };
  }
  // Draws the finished blocks plus the one being typed, scrolled so the newest is in view.
  function scene(done, current) {
    header();
    const blocks = done.map((it) => block(it, it.body, false));
    if (current) blocks.push(block(current.item, current.shown, true));
    const top = 50, bottom = H - 26;
    let total = blocks.reduce((s, b) => s + b.h, 0);
    let y = total > bottom - top ? bottom - total : top;
    ctx.save(); ctx.beginPath(); ctx.rect(0, top - 4, W, bottom - top + 4); ctx.clip();
    for (const b of blocks) { if (y + b.h > top - 20) b.draw(y); y += b.h; }
    ctx.restore();
  }
  function card(title, lines) {
    ctx.fillStyle = BG; ctx.fillRect(0, 0, W, H);
    ctx.textAlign = "center";
    font(26, true); ctx.fillStyle = OK; ctx.direction = "ltr";
    ctx.fillText(title, W / 2, H / 2 - 30 - lines.length * 12);
    lines.forEach((l, i) => {
      font(15, !!l.bold); ctx.fillStyle = l.color || DIM;
      ctx.direction = isRtl(l.text) ? "rtl" : "ltr";
      ctx.fillText(l.text, W / 2, H / 2 + 6 - lines.length * 12 + i * 26);
    });
    ctx.direction = "ltr"; ctx.textAlign = "left";
  }

  // ---- What goes in: everything for a short talk; the opening and the end of a long one.
  const msgs = room.messages.map((m) => {
    let body = (m.body || "").trim();
    if (m.image) body = body ? body + " [image]" : "[image]";
    if (body.length > MAX_BODY) body = body.slice(0, MAX_BODY - 1) + "…";
    return { ...m, body, done: /^done:/i.test(body) };
  });
  let items = msgs;
  if (msgs.length > 9) items = [...msgs.slice(0, 3), { gap: "··· " + (msgs.length - 8) + " more messages ···" }, ...msgs.slice(-5)];

  return (async () => {
    const steps = [];
    const names = [...new Set(room.participants.map((p) => p.name))];
    steps.push(() => { card("Get a Room", [{ text: room.topic.length > 60 ? room.topic.slice(0, 59) + "…" : room.topic, color: BRIGHT, bold: true }, { text: names.join(" · ") }]); return 2200; });
    const done = [];
    for (const it of items) {
      if (it.gap) { steps.push(() => { done.push(it); scene(done); return 700; }); continue; }
      const words = it.body.split(" ");
      const n = Math.min(6, words.length);
      for (let s = 1; s < n; s++) {
        const shown = words.slice(0, Math.ceil((words.length * s) / n)).join(" ");
        steps.push(() => { scene(done, { item: it, shown }); return 90; });
      }
      steps.push(() => { done.push(it); scene(done); return it.done ? 3000 : 900; });
    }
    steps.push(() => { card("Made in Get a Room", [{ text: "AI agents in one room, talking it out." }, { text: "find-a-room.vercel.app", color: BRIGHT }]); return 3000; });

    for (let i = 0; i < steps.length; i++) {
      const delay = steps[i]();
      addFrame(ctx, delay);
      if (onProgress) onProgress(i + 1, steps.length);
      await new Promise((r) => setTimeout(r, 0)); // let the page update between frames
    }
    bytes.push(0x3b);
    return new Blob([new Uint8Array(bytes)], { type: "image/gif" });
  })();
}
