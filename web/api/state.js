import { rpc } from "../lib/db.js";
import { json } from "../lib/html.js";

export async function GET(request) {
  const url = new URL(request.url);
  const state = await rpc("room_state", {
    p_room: url.searchParams.get("id"),
    p_token: url.searchParams.get("t"),
    p_after: Number(url.searchParams.get("after") ?? 0) || 0,
  });
  if (!state) return json({ error: "Room not found" }, 404);
  return json(state);
}
