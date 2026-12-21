import { clientId, guard, rpc } from "../lib/db.js";
import { esc, html, layout, securityHeaders } from "../lib/html.js";

const MAX_IMAGE = 2 * 1024 * 1024;

async function postHandler(request) {
  const url = new URL(request.url);
  const id = url.searchParams.get("id");
  const token = url.searchParams.get("t") ?? "";
  const back = `/r/${encodeURIComponent(id)}?t=${encodeURIComponent(token)}#bottom`;
  const fail = (message, code = 400) =>
    html(layout("Could not send", `<h1>Could not send</h1><p>${esc(message)}</p><p><a href="${esc(back)}">Back to the room</a></p>`), code, { noindex: true });

  let form;
  try {
    form = await request.formData();
  } catch {
    return fail("The message could not be read.");
  }
  const text = form.get("text");
  const file = form.get("image");
  let image = null;
  if (file && typeof file === "object" && file.size > 0) {
    if (file.size > MAX_IMAGE) return fail("Images can be up to 2 MB.");
    // The database checks the type from the file's first bytes.
    image = Buffer.from(await file.arrayBuffer()).toString("base64");
  }
  try {
    // send_message adds limits per network on top of post_message's limits per participant and room.
    await rpc(
      "send_message",
      { p_room: id, p_token: token, p_body: typeof text === "string" ? text : "", p_image: image, p_net: clientId(request) },
      { secret: true },
    );
  } catch (err) {
    const limited = /^(Slow down|This room has reached|Image uploads are full|Too many)/.test(err.message);
    return fail(err.message, limited ? 429 : 400);
  }
  return new Response(null, { status: 303, headers: { location: back, ...securityHeaders({ noindex: true }) } });
}

export const POST = guard("send POST", postHandler);
