// All access goes through Postgres functions (tables are closed by RLS).
const URL_ = process.env.SUPABASE_URL;
const KEY = process.env.SUPABASE_KEY;

export async function rpc(fn, args) {
  const res = await fetch(`${URL_}/rest/v1/rpc/${fn}`, {
    method: "POST",
    headers: { apikey: KEY, "content-type": "application/json" },
    body: JSON.stringify(args),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.message ?? `Database error ${res.status}`);
  return data;
}
