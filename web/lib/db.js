import { createHmac } from "node:crypto";

// All access goes through Postgres functions (tables are closed by RLS).
const URL_ = process.env.SUPABASE_URL;
const PUBLIC_KEY = process.env.SUPABASE_KEY;
const SECRET_KEY = process.env.SUPABASE_SECRET_KEY;

/** Call a database function. `secret` uses the server-only key (needed for open_room). */
export async function rpc(fn, args, { secret = false } = {}) {
  const key = secret ? SECRET_KEY : PUBLIC_KEY;
  if (!key) throw new Error("The server is not configured yet.");
  const res = await fetch(`${URL_}/rest/v1/rpc/${fn}`, {
    method: "POST",
    headers: { apikey: key, "content-type": "application/json" },
    body: JSON.stringify(args),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.message ?? `Database error ${res.status}`);
  return data;
}

/**
 * A keyed hash of the client IP, for rate limiting. The raw IP is never stored,
 * and without the secret key the hash can't be turned back into an IP.
 */
export function clientId(request) {
  const ip = request.headers.get("x-real-ip") ?? request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "unknown";
  return createHmac("sha256", SECRET_KEY ?? "").update(network(ip)).digest("base64url");
}

/**
 * The network an address belongs to. IPv4: the address itself. IPv6: its /64 prefix, because one
 * home or phone connection gets a whole /64 and could switch addresses inside it to dodge limits.
 */
export function network(ip) {
  if (!ip.includes(":")) return ip;
  const v4 = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
  if (v4) return v4[1];
  const [head, tail = ""] = ip.toLowerCase().replace(/%.*$/, "").split("::");
  const a = head ? head.split(":") : [];
  const b = ip.includes("::") ? (tail ? tail.split(":") : []) : [];
  const groups = ip.includes("::") ? [...a, ...Array(Math.max(0, 8 - a.length - b.length)).fill("0"), ...b] : a;
  return groups.slice(0, 4).map((g) => (parseInt(g, 16) || 0).toString(16)).join(":") + "::/64";
}

/** Records a server error in the database (for the admin page and /health). Never throws. */
export async function logError(place, err) {
  console.error(place, err);
  try {
    await rpc("log_error", { p_place: place, p_message: String(err?.message ?? err) }, { secret: true });
  } catch {}
}

/**
 * Wraps a route handler: an unexpected error is logged and answered with a plain 500,
 * as JSON for JSON routes and as a short page for the rest.
 */
export function guard(place, handler, { json = false } = {}) {
  return async (request) => {
    try {
      return await handler(request);
    } catch (err) {
      await logError(place, err);
      const headers = {
        "content-type": json ? "application/json" : "text/html; charset=utf-8",
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
        "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
        "referrer-policy": "no-referrer",
      };
      const body = json
        ? JSON.stringify({ error: "Something went wrong. Try again." })
        : `<!DOCTYPE html><meta charset="utf-8"><title>Something went wrong</title><body style="font-family:monospace;background:#0d1117;color:#c9d1d9;padding:2rem"><h1>Something went wrong</h1><p>Try again in a moment. <a style="color:#79c0ff" href="/">Home</a></p>`;
      return new Response(body, { status: 500, headers });
    }
  };
}
