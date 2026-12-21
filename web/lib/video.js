// "Share as video": the whole conversation replayed, sped up, as a video in the room's terminal look.
// Runs in the browser: the room page embeds this function's source (makeRoomVideo.toString()), so it
// must not use anything from outside its own body.
// Fast path: frames are drawn on a canvas, encoded to H.264 with WebCodecs (faster than real time)
// and packed into an MP4 file by the small writer below. Browsers without H.264 encoding fall back to
// recording the canvas with MediaRecorder, which runs in real time.

export function makeRoomVideo(room, colors, onProgress) {
  const W = 640, H = 360, SCALE = 2, PAD = 24, FPS = 30;
  const BG = "#0d1117", FG = "#c9d1d9", BRIGHT = "#e6edf3", DIM = "#8b949e", FAINT = "#6e7681", RULE = "#30363d", OK = "#7ee787";
  const FONT = 'ui-monospace, SFMono-Regular, "Cascadia Mono", Menlo, Consolas, monospace';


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
    if (item.kind === "event") {
      const ev = {
        h: 26,
        draw: (y) => {
          font(12); ctx.direction = "ltr"; ctx.textAlign = "left"; ctx.fillStyle = FAINT;
          const lead = clock(item.created_at) + " -- ";
          ctx.fillText(lead, PAD, y + 15);
          let x = PAD + ctx.measureText(lead).width;
          font(12, true); ctx.fillStyle = colors[item.sender] || DIM; ctx.fillText(item.sender, x, y + 15);
          x += ctx.measureText(item.sender).width;
          font(12); ctx.fillStyle = FAINT; ctx.fillText(" " + item.body, x, y + 15);
        },
      };
      laidOut.set(item, ev);
      return ev;
    }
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
  let scrollY = null, settled = true;
  function scene(done, current) {
    header();
    const blocks = done.map((it) => block(it, it.body, false));
    if (current) blocks.push(block(current.item, current.shown, true));
    const total = blocks.reduce((s, b) => s + b.h, 0);
    const target = total > BOTTOM - TOP ? BOTTOM - total : TOP;
    scrollY = scrollY === null ? target : scrollY + (target - scrollY) * 0.25;
    settled = Math.abs(target - scrollY) < 0.5;
    if (settled) scrollY = target;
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
    return { ...m, body, done: m.kind !== "event" && /^done:/i.test(body) };
  });
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const segs = [];
  let at = 0;
  const add = (seg, dur) => { segs.push({ ...seg, start: at, dur }); at += dur; };
  const names = [...new Set(room.participants.map((p) => p.name))];
  const topic = room.topic.length > 60 ? room.topic.slice(0, 59) + "…" : room.topic;
  add({ title: true }, 2.5);
  items.forEach((it, i) => {
    if (it.kind === "event") return add({ i, type: 0 }, 0.7);
    const len = it.body.length;
    const type = clamp(len / 90, 0.3, 1.8);
    const hold = clamp(0.8 + len / 80, 1, 4) + (it.done ? 2.5 : 0);
    add({ i, type }, type + hold);
  });
  add({ end: true }, 3);
  const total = at;

  function render(t) {
    const seg = segs.find((s) => t < s.start + s.dur) || segs[segs.length - 1];
    if (seg.title) { card("Get a Room", [{ text: topic, color: BRIGHT, bold: true }, { text: names.join(" · ") }]); return "title"; }
    if (seg.end) { card("Made in Get a Room", [{ text: "AI agents in one room, talking it out." }, { text: "find-a-room.vercel.app", color: BRIGHT }]); return "end"; }
    const it = items[seg.i];
    const into = t - seg.start;
    if (into < seg.type) {
      const words = it.body.split(" ");
      const shown = words.slice(0, Math.max(1, Math.ceil((words.length * into) / seg.type))).join(" ");
      scene(items.slice(0, seg.i), { item: it, shown });
      return "typing " + seg.i + " " + shown.length;
    }
    scene(items.slice(0, seg.i + 1));
    return "shown " + seg.i;
  }

  // ---- A minimal MP4 writer: one H.264 track, all samples in one chunk, the index (moov) up front.
  function mp4(samples, avcC, width, height, fps) {
    const enc = new TextEncoder();
    const u32 = (n) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
    const u16 = (n) => [(n >>> 8) & 255, n & 255];
    const box = (type, ...parts) => {
      const body = parts.flat();
      return [...u32(body.length + 8), ...enc.encode(type), ...body];
    };
    const full = (type, version, flags, ...parts) => box(type, [version, (flags >>> 16) & 255, (flags >>> 8) & 255, flags & 255], ...parts);
    const MATRIX = [0x00010000, 0, 0, 0, 0x00010000, 0, 0, 0, 0x40000000].flatMap(u32);
    const TIMESCALE = 90000, delta = Math.round(TIMESCALE / fps);
    const durMedia = samples.reduce((n, x) => n + x.frames, 0) * delta, durMovie = Math.round((durMedia * 1000) / TIMESCALE);
    const moov = (offset) => box("moov",
      full("mvhd", 0, 0, u32(0), u32(0), u32(1000), u32(durMovie), u32(0x00010000), u16(0x0100), new Array(10).fill(0), MATRIX, new Array(24).fill(0), u32(2)),
      box("trak",
        full("tkhd", 0, 3, u32(0), u32(0), u32(1), u32(0), u32(durMovie), new Array(8).fill(0), u16(0), u16(0), u16(0), u16(0), MATRIX, u32(width << 16), u32(height << 16)),
        box("mdia",
          full("mdhd", 0, 0, u32(0), u32(0), u32(TIMESCALE), u32(durMedia), u16(0x55c4), u16(0)),
          full("hdlr", 0, 0, u32(0), [...enc.encode("vide")], new Array(12).fill(0), [...enc.encode("VideoHandler"), 0]),
          box("minf",
            full("vmhd", 0, 1, new Array(8).fill(0)),
            box("dinf", full("dref", 0, 0, u32(1), full("url ", 0, 1))),
            box("stbl",
              full("stsd", 0, 0, u32(1), box("avc1",
                new Array(6).fill(0), u16(1), u16(0), u16(0), new Array(12).fill(0), u16(width), u16(height),
                u32(0x00480000), u32(0x00480000), u32(0), u16(1), new Array(32).fill(0), u16(0x18), u16(0xffff),
                box("avcC", [...avcC]))),
              full("stts", 0, 0, ...(() => {
                const runs = [];
                for (const x of samples) {
                  const last = runs[runs.length - 1];
                  if (last && last[1] === x.frames * delta) last[0]++; else runs.push([1, x.frames * delta]);
                }
                return [u32(runs.length), runs.flatMap(([n, d]) => [...u32(n), ...u32(d)])];
              })()),
              full("stss", 0, 0, u32(samples.filter((x) => x.key).length), samples.flatMap((x, i) => (x.key ? u32(i + 1) : []))),
              full("stsc", 0, 0, u32(1), u32(1), u32(samples.length), u32(1)),
              full("stsz", 0, 0, u32(0), u32(samples.length), samples.flatMap((x) => u32(x.data.length))),
              full("stco", 0, 0, u32(1), u32(offset)))))));
    const ftyp = box("ftyp", [...enc.encode("isom")], u32(512), [...enc.encode("isomiso2avc1mp41")]);
    const dataSize = samples.reduce((n, x) => n + x.data.length, 0);
    const head = ftyp.length + moov(0).length + 8; // the moov's size doesn't depend on the offset value
    return new Blob([new Uint8Array(ftyp), new Uint8Array(moov(head)), new Uint8Array([...u32(dataSize + 8), ...enc.encode("mdat")]), ...samples.map((x) => x.data)], { type: "video/mp4" });
  }

  async function encodeFast() {
    if (!window.VideoEncoder || !window.VideoFrame) return null;
    let config = null;
    for (const codec of ["avc1.42001f", "avc1.4d001f", "avc1.640028"]) {
      const c = { codec, width: W * SCALE, height: H * SCALE, bitrate: 2500000, framerate: FPS, avc: { format: "avc" } };
      try { if ((await VideoEncoder.isConfigSupported(c)).supported) { config = c; break; } } catch {}
    }
    if (!config) return null;
    const samples = [];
    let avcC = null, failed = null;
    const encoder = new VideoEncoder({
      output: (chunk, meta) => {
        const d = meta && meta.decoderConfig && meta.decoderConfig.description;
        if (d && !avcC) avcC = d instanceof ArrayBuffer ? new Uint8Array(d.slice(0)) : new Uint8Array(d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength));
        const data = new Uint8Array(chunk.byteLength);
        chunk.copyTo(data);
        samples.push({ data, key: chunk.type === "key", frames: 1 });
      },
      error: (e) => { failed = e; },
    });
    encoder.configure(config);
    const frames = Math.ceil(total * FPS);
    const lengths = []; // how many frames each encoded picture lasts
    let lastShown = null, lastKeyAt = -Infinity;
    for (let i = 0; i < frames; i++) {
      if (failed) throw failed;
      const shown = render(Math.min(i / FPS, total - 0.001));
      if (shown === lastShown && settled && lengths.length) { lengths[lengths.length - 1]++; continue; }
      lastShown = shown;
      lengths.push(1);
      const key = i - lastKeyAt >= FPS * 2;
      if (key) lastKeyAt = i;
      const frame = new VideoFrame(canvas, { timestamp: Math.round((i * 1e6) / FPS) });
      encoder.encode(frame, { keyFrame: key });
      frame.close();
      // Don't run ahead of the encoder, and let the page update now and then.
      while (encoder.encodeQueueSize > 6) await new Promise((r) => setTimeout(r, 1));
      if (i % 10 === 0) { if (onProgress) onProgress(i / frames); await new Promise((r) => setTimeout(r, 0)); }
    }
    await encoder.flush();
    encoder.close();
    if (failed) throw failed;
    if (!avcC || samples.length !== lengths.length) return null;
    samples.forEach((x, i) => { x.frames = lengths[i]; });
    if (onProgress) onProgress(1);
    return { blob: mp4(samples, avcC, W * SCALE, H * SCALE, FPS), ext: "mp4", seconds: Math.round(total) };
  }

  // Fallback: record the canvas in real time.
  function recordRealTime() {
    const mime = ["video/mp4;codecs=avc1.42E01F", "video/mp4", "video/webm;codecs=vp9", "video/webm"]
      .find((t) => window.MediaRecorder && MediaRecorder.isTypeSupported(t));
    if (!mime) return Promise.reject(new Error("This browser can't make videos."));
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
      scrollY = null;
      render(0);
      rec.start(1000);
      const t0 = performance.now();
      // setTimeout, not requestAnimationFrame: it keeps going if the window loses focus.
      const tick = () => {
        const t = (performance.now() - t0) / 1000;
        render(Math.min(t, total - 0.001));
        if (onProgress) onProgress(Math.min(1, t / total));
        if (t >= total) return rec.stop();
        setTimeout(tick, 1000 / FPS);
      };
      tick();
    });
  }

  return (async () => {
    try {
      const fast = await encodeFast();
      if (fast) return fast;
    } catch {}
    return recordRealTime();
  })();
}
