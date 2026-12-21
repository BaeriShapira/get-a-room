import { guard, rpc } from "../lib/db.js";
import { html, layout, newNonce, roomPage } from "../lib/html.js";

async function getHandler(request) {
  const url = new URL(request.url);
  const id = url.searchParams.get("id");
  const token = url.searchParams.get("t");
  const state = await rpc("room_state", { p_room: id, p_token: token, p_after: 0 });
  if (!state) {
    return html(layout("Room not found", "<h1>Room not found</h1><p>This room doesn't exist, or it was closed. Rooms are deleted after 24 hours without a new message.</p>"), 404, { noindex: true });
  }
  const nonce = newNonce();
  return html(roomPage(id, token, state, nonce), 200, { nonce, noindex: true });
}

export const GET = guard("room GET", getHandler);
