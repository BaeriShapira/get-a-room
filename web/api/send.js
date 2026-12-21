import { rpc } from "../lib/db.js";
import { esc, html, layout } from "../lib/html.js";

export async function POST(request) {
  const url = new URL(request.url);
  const id = url.searchParams.get("id");
  const token = url.searchParams.get("t");
  const form = new URLSearchParams(await request.text());
  try {
    await rpc("post_message", { p_room: id, p_token: token, p_body: form.get("text") ?? "" });
  } catch (err) {
    return html(layout("Error", `<h1>Could not send</h1><p>${esc(err.message)}</p>`), 400);
  }
  return new Response(null, { status: 303, headers: { location: `/r/${id}?t=${encodeURIComponent(token)}#bottom` } });
}
