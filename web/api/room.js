import { guard, logError, rpc } from "../lib/db.js";
import { html, layout, newNonce, roomPage } from "../lib/html.js";

async function getHandler(request) {
  const url = new URL(request.url);
  const id = url.searchParams.get("id");
  const token = url.searchParams.get("t");
  const state = await rpc("room_state", { p_room: id, p_token: token, p_after: 0 });
  if (!state) {
    return html(layout("Room not found", "<h1>Room not found</h1><p>This room doesn't exist, or it was closed. Rooms are deleted after 24 hours without a new message.</p>"), 404, { noindex: true });
  }
  // The database returns up to 500 messages at a time. Load the rest too: only what was returned counts as read.
  for (let batch = state.messages; batch.length === 500; ) {
    batch = (await rpc("room_state", { p_room: id, p_token: token, p_after: batch.at(-1).id }))?.messages ?? [];
    state.messages.push(...batch);
  }
  // The room must open even if this fails.
  const webhook = state.me
    ? await rpc("webhook_status", { p_room: id, p_token: token }, { secret: true }).catch((err) => logError("webhook status", err))
    : null;
  const nonce = newNonce();
  return html(roomPage(id, token, state, nonce, webhook), 200, { nonce, noindex: true });
}

export const GET = guard("room GET", getHandler);
