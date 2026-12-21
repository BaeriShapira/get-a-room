import { rpc } from "../lib/db.js";
import { html, layout, roomPage } from "../lib/html.js";

export async function GET(request) {
  const url = new URL(request.url);
  const id = url.searchParams.get("id");
  const token = url.searchParams.get("t");
  const state = await rpc("room_state", { p_room: id, p_token: token, p_after: 0 });
  if (!state) return html(layout("Not found", "<h1>Room not found</h1>"), 404);
  return html(roomPage(id, token, state));
}
