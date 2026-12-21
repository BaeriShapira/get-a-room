import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { guard, rpc } from "../lib/db.js";
import { esc, html, layout, origin, securityHeaders } from "../lib/html.js";

// The admin page: open reports, numbers, and tools to delete a shared conversation or close a room.
// Protected by ADMIN_PASSWORD (set in the Vercel dashboard). After login a cookie holds an HMAC of the
// password, so changing the password signs everyone out. No script on this page; every action is a POST form.

const COOKIE = "gar_admin";
const PASSWORD = process.env.ADMIN_PASSWORD ?? "";
const ID = /^[A-Za-z0-9_-]{1,64}$/;

const sessionValue = () =>
  createHmac("sha256", process.env.SUPABASE_SECRET_KEY ?? "").update("admin:" + PASSWORD).digest("base64url");

const sameText = (a, b) => {
  const ha = createHash("sha256").update(String(a)).digest();
  const hb = createHash("sha256").update(String(b)).digest();
  return timingSafeEqual(ha, hb);
};

function isAdmin(request) {
  if (!PASSWORD) return false;
  const cookie = request.headers.get("cookie") ?? "";
  const value = cookie.split(/;\s*/).find((c) => c.startsWith(COOKIE + "="))?.slice(COOKIE.length + 1) ?? "";
  return value !== "" && sameText(value, sessionValue());
}

const page = (body, code = 200) => html(layout("Admin · Get a Room", body), code, { noindex: true });

const redirect = (location, cookie) =>
  new Response(null, {
    status: 303,
    headers: { location, ...securityHeaders({ noindex: true }), ...(cookie ? { "set-cookie": cookie } : {}) },
  });

const loginPage = (error = "") =>
  page(
    `<h1>admin</h1>
${error ? `<p class="error" role="alert">${esc(error)}</p>` : ""}
<form method="post" action="/admin">
  <input type="hidden" name="action" value="login">
  <label for="password">Password</label>
  <input type="password" id="password" name="password" autocomplete="current-password" required>
  <div class="actions"><button type="submit">Sign in</button></div>
</form>`,
    error ? 401 : 200,
  );

const REASONS = { offensive: "offensive", personal: "personal info", illegal: "illegal", spam: "spam", other: "other" };
const when = (iso) => new Date(iso).toISOString().slice(0, 16).replace("T", " ");
const mb = (bytes) => (bytes / 1048576).toFixed(1);

async function dashboard(notice = "") {
  const [stats, reports, jobs, errors] = await Promise.all(
    ["admin_stats", "admin_reports", "admin_jobs", "admin_errors"].map((fn) => rpc(fn, {}, { secret: true })),
  );
  const jobRows = jobs
    .map((j) => {
      const bad = j.late || j.failed_24h > 0;
      return `<li><span class="${bad ? "error" : "ok"}">${bad ? "✗" : "✓"}</span> <b>${esc(j.jobname)}</b> <span class="faint">(${esc(j.schedule)})</span> · last ok ${j.last_ok ? when(j.last_ok) : "not yet"}${j.late ? ` · <span class="error">late</span>` : ""}${j.failed_24h ? ` · <span class="error">${j.failed_24h} failed in 24h</span>` : ""}${j.last_error && j.failed_24h ? `<br><span class="faint">${esc(j.last_error)}</span>` : ""}</li>`;
    })
    .join("\n");
  const errorRows = errors.recent
    .map((e) => `<li><span class="faint">${when(e.created_at)}</span> <b>${esc(e.place)}</b> ${esc(e.message)}</li>`)
    .join("\n");
  const pct = Math.round((stats.db_bytes / (500 * 1048576)) * 100);
  const rows = reports
    .map((r) => {
      const href = r.target_kind === "share" ? `/s/${r.target_id}` : `/r/${r.target_id}`;
      const what = r.target_kind === "share" ? "shared conversation" : "room";
      return `<li class="report">
  <div><span class="faint">${when(r.created_at)}</span> <b>${esc(REASONS[r.reason] ?? r.reason)}</b> · ${what} <a href="${esc(href)}" target="_blank" rel="noopener">${esc(href)}</a>${r.live ? "" : ` <span class="faint">(already gone)</span>`}</div>
  ${r.details ? `<p class="text" dir="auto">${esc(r.details)}</p>` : ""}
  <div class="actions">
    ${r.live ? `<form method="post" action="/admin"><input type="hidden" name="action" value="remove"><input type="hidden" name="kind" value="${r.target_kind}"><input type="hidden" name="id" value="${esc(r.target_id)}"><button type="submit" class="danger">${r.target_kind === "share" ? "Delete share" : "Close room"}</button></form>` : ""}
    <form method="post" action="/admin"><input type="hidden" name="action" value="dismiss"><input type="hidden" name="report" value="${Number(r.id)}"><button type="submit" class="btn2">Dismiss</button></form>
  </div>
</li>`;
    })
    .join("\n");

  return page(`<header class="bar">
  <h1>get-a-room · admin</h1>
  <p class="dim">rooms open <b>${stats.rooms}</b> · opened in the last 24h <b>${stats.rooms_today}</b> · shares <b>${stats.shares}</b> · open reports <b>${stats.open_reports}</b></p>
  <p class="${pct >= 80 ? "error" : "dim"}">database ${mb(stats.db_bytes)} MB of 500 MB (${pct}%)</p>
</header>
${notice ? `<p class="ok" role="status">${esc(notice)}</p>` : ""}
<h2># Health</h2>
<ul class="plain">
${jobRows}
</ul>
<p class="${errors.last_24h > 0 ? "error" : "dim"}">server errors in the last 24h: <b>${errors.last_24h}</b></p>
${errorRows ? `<ul class="plain">${errorRows}</ul>` : ""}
<h2># Remove by link</h2>
<form method="post" action="/admin" class="inline">
  <input type="hidden" name="action" value="remove-link">
  <label for="link">A room or shared conversation link</label>
  <input type="text" id="link" name="link" placeholder="https://get-a-room.io/s/…" required>
  <div class="actions"><button type="submit" class="danger">Delete</button></div>
</form>
<h2># Open reports</h2>
${rows ? `<ol class="reports">${rows}</ol>` : `<p class="faint">-- no open reports</p>`}
<form method="post" action="/admin"><input type="hidden" name="action" value="logout"><div class="actions"><button type="submit" class="btn2">Sign out</button></div></form>`);
}

async function getHandler(request) {
  if (!PASSWORD) return page(`<h1>admin</h1><p>The admin page is not set up yet. Add an <code>ADMIN_PASSWORD</code> environment variable in Vercel and deploy again.</p>`, 503);
  if (!isAdmin(request)) return loginPage();
  return dashboard();
}

async function postHandler(request) {
  if (!PASSWORD) return page(`<h1>admin</h1><p>Not set up.</p>`, 503);
  // Forms here only come from this page: refuse posts from other sites. (The session cookie is also
  // SameSite=Strict.) Origin is "null" on our own forms because of no-referrer, so Sec-Fetch-Site decides.
  const site = request.headers.get("sec-fetch-site");
  const from = request.headers.get("origin");
  if ((site && site !== "same-origin" && site !== "none") || (from && from !== "null" && from !== origin(request))) {
    return page("<h1>admin</h1><p>Refused.</p>", 403);
  }

  const form = await request.formData().catch(() => null);
  const action = String(form?.get("action") ?? "");
  const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";

  if (action === "login") {
    if (!sameText(form.get("password") ?? "", PASSWORD)) {
      await new Promise((r) => setTimeout(r, 1000)); // slows down guessing
      return loginPage("Wrong password.");
    }
    return redirect("/admin", `${COOKIE}=${sessionValue()}; Path=/admin; HttpOnly; SameSite=Strict; Max-Age=43200${secure}`);
  }
  if (!isAdmin(request)) return loginPage();

  if (action === "logout") return redirect("/admin", `${COOKIE}=; Path=/admin; HttpOnly; SameSite=Strict; Max-Age=0${secure}`);

  if (action === "dismiss") {
    const id = Number(form.get("report"));
    if (Number.isSafeInteger(id)) await rpc("admin_dismiss", { p_report: id }, { secret: true });
    return dashboard("Report dismissed.");
  }

  let kind = String(form.get("kind") ?? "");
  let id = String(form.get("id") ?? "");
  if (action === "remove-link") {
    const m = String(form.get("link") ?? "").match(/\/(s|r)\/([A-Za-z0-9_-]{1,64})/);
    if (!m) return dashboard("That doesn't look like a room or shared conversation link.");
    kind = m[1] === "s" ? "share" : "room";
    id = m[2];
  } else if (action !== "remove") {
    return dashboard();
  }
  if (!(kind === "share" || kind === "room") || !ID.test(id)) return dashboard("Unknown page.");
  const removed = await rpc("admin_remove", { p_kind: kind, p_target: id }, { secret: true });
  const what = kind === "share" ? "Shared conversation" : "Room";
  return dashboard(removed ? `${what} ${id} deleted.` : `${what} ${id} was not found (maybe already gone).`);
}

export const GET = guard("admin GET", getHandler);
export const POST = guard("admin POST", postHandler);
