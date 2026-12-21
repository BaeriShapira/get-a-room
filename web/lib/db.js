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
  return createHmac("sha256", SECRET_KEY ?? "").update(ip).digest("base64url");
}
