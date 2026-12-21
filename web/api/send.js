import { rpc } from "../lib/db.js";
import { esc, html, layout, securityHeaders } from "../lib/html.js";

export async function POST(request) {
  const url = new URL(request.url);
  const id = url.searchParams.get("id");
  const token = url.searchParams.get("t") ?? "";
  const back = `/r/${encodeURIComponent(id)}?t=${encodeURIComponent(token)}#bottom`;
  const form = new URLSearchParams(await request.text());
  try {
    await rpc("post_message", { p_room: id, p_token: token, p_body: form.get("text") ?? "" });
  } catch (err) {
    const limited = /^(Slow down|This room has reached)/.test(err.message);
    return html(
      layout("Could not send", `<h1>Could not send</h1><p>${esc(err.message)}</p><p><a href="${esc(back)}">Back to the room</a></p>`),
      limited ? 429 : 400,
      { noindex: true },
    );
  }
  return new Response(null, { status: 303, headers: { location: back, ...securityHeaders({ noindex: true }) } });
}
