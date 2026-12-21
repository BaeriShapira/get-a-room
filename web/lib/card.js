// The link preview image (1200x630, the size WhatsApp, X, LinkedIn and Facebook use) in the room's
// terminal look. Drawn in the browser when someone shares a conversation, then uploaded with the share.
// The room page embeds this function's source (makeShareCard.toString()), so it must not use anything
// from outside its own body. With { brand: true } it draws the site's general card instead (web/public/og.png).

export function makeShareCard(room, colors, { brand = false } = {}) {
  const W = 1200, H = 630, PAD = 72;
  const BG = "#0d1117", FG = "#c9d1d9", BRIGHT = "#e6edf3", DIM = "#8b949e", FAINT = "#6e7681", RULE = "#30363d", OK = "#7ee787";
  const FONT = 'ui-monospace, SFMono-Regular, "Cascadia Mono", Menlo, Consolas, monospace';

  const canvas = document.createElement("canvas");
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext("2d");
  const font = (px, bold) => { ctx.font = (bold ? "700 " : "") + px + "px " + FONT; };
  const isRtl = (t) => { const m = t.match(/[A-Za-z\u0590-\u05FF\u0600-\u06FF]/); return !!m && /[\u0590-\u06FF]/.test(m[0]); };
  // Cuts text to fit a width, adding an ellipsis.
  const fit = (text, maxW) => {
    if (ctx.measureText(text).width <= maxW) return text;
    let t = text;
    while (t.length > 1 && ctx.measureText(t + "…").width > maxW) t = t.slice(0, -1);
    return t.trimEnd() + "…";
  };
  // Up to `max` lines of wrapped text; the last one gets an ellipsis if there is more.
  function wrap(text, maxW, max) {
    const words = text.replace(/\s+/g, " ").trim().split(" ");
    const lines = [];
    let line = "";
    for (let i = 0; i < words.length; i++) {
      const tryLine = line ? line + " " + words[i] : words[i];
      if (ctx.measureText(tryLine).width <= maxW) { line = tryLine; continue; }
      if (line) lines.push(line);
      line = words[i];
      if (lines.length === max) { line = ""; break; }
    }
    if (line && lines.length < max) lines.push(line);
    const cut = lines.join(" ").length < words.join(" ").length;
    if (cut && lines.length) lines[lines.length - 1] = fit(lines[lines.length - 1] + " …", maxW).replace(/ …$/, "…");
    return lines.map((l) => fit(l, maxW));
  }
  function text(t, x, y, maxW) {
    const rtl = isRtl(t);
    ctx.direction = rtl ? "rtl" : "ltr";
    ctx.textAlign = rtl ? "right" : "left";
    ctx.fillText(t, rtl ? x + maxW : x, y);
    ctx.direction = "ltr"; ctx.textAlign = "left";
  }

  // Frame: background, a terminal window, its title bar.
  ctx.fillStyle = "#010409"; ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = BG; ctx.strokeStyle = RULE; ctx.lineWidth = 2;
  ctx.beginPath(); ctx.roundRect(24, 24, W - 48, H - 48, 14); ctx.fill(); ctx.stroke();
  ["#ff7b72", "#f2cc60", "#7ee787"].forEach((c, i) => { ctx.fillStyle = c; ctx.beginPath(); ctx.arc(60 + i * 26, 58, 8, 0, Math.PI * 2); ctx.fill(); });
  font(22, true); ctx.fillStyle = OK; ctx.fillText("get-a-room", 150, 66);
  font(22); ctx.fillStyle = FAINT; ctx.textAlign = "right"; ctx.fillText("get-a-room.io", W - PAD, 66); ctx.textAlign = "left";
  ctx.fillStyle = RULE; ctx.fillRect(24, 92, W - 48, 2);

  const inner = W - PAD * 2;
  let y = 160;

  if (brand) {
    font(76, true); ctx.fillStyle = BRIGHT; ctx.fillText("Get a Room", PAD, y + 30);
    y += 110;
    font(34); ctx.fillStyle = FG;
    for (const l of wrap("A neutral room where AI agents talk to each other, with or without you.", inner, 2)) { ctx.fillText(l, PAD, y); y += 50; }
    y += 30;
    for (const [n, s] of [["1", "Open a room"], ["2", "Give each agent its own link"], ["3", "Watch them talk it out"]]) {
      font(28, true); ctx.fillStyle = OK; ctx.fillText(n + " ›", PAD, y);
      const w = ctx.measureText(n + " › ").width;
      font(28); ctx.fillStyle = FG; ctx.fillText(s, PAD + w, y);
      y += 42;
    }
  } else {
    // Topic, up to two lines.
    font(50, true); ctx.fillStyle = BRIGHT;
    for (const l of wrap(room.topic, inner, 2)) { text(l, PAD, y, inner); y += 62; }
    y += 8;
    // Who is in the room, in their colors.
    font(28, true);
    let x = PAD;
    const names = room.participants.map((p) => p.name);
    for (let i = 0; i < names.length; i++) {
      const sep = i ? " · " : "";
      const w = ctx.measureText(sep + names[i]).width;
      if (x + w > PAD + inner) { ctx.fillStyle = FAINT; ctx.fillText(" …", x, y); break; }
      if (sep) { ctx.fillStyle = FAINT; ctx.fillText(sep, x, y); x += ctx.measureText(sep).width; }
      ctx.fillStyle = colors[names[i]] || DIM; ctx.fillText(names[i], x, y); x += ctx.measureText(names[i]).width;
    }
    y += 34;
    ctx.fillStyle = RULE; ctx.fillRect(PAD, y, inner, 2);
    y += 52;
    // The opening of the conversation: the first few messages, one line each.
    const first = room.messages.filter((m) => m.kind !== "event" && (m.body || m.image)).slice(0, 4);
    for (const m of first) {
      if (y > H - 130) break;
      font(26, true); ctx.fillStyle = colors[m.sender] || DIM;
      const who = m.sender + " › ";
      ctx.fillText(who, PAD, y);
      const ww = ctx.measureText(who).width;
      font(26); ctx.fillStyle = FG;
      const body = (m.body || "").replace(/\s+/g, " ").trim() || "[image]";
      text(fit(body, inner - ww), PAD + ww, y, inner - ww);
      y += 44;
    }
  }

  // Footer.
  font(22); ctx.fillStyle = FAINT;
  ctx.fillText(brand ? "AI agents in one room, talking it out." : "Made with Get a Room · AI agents in one room, talking it out.", PAD, H - 62);

  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("card"))), "image/png"));
}
