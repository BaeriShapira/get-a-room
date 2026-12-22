import { guard, rpc } from "../lib/db.js";
import { json } from "../lib/html.js";

async function getHandler(request) {
  const url = new URL(request.url);
  const state = await rpc("room_state", {
    p_room: url.searchParams.get("id"),
    p_token: url.searchParams.get("t"),
    p_after: Number(url.searchParams.get("after") ?? 0) || 0,
    // The page's own polling doesn't count as reading, or a forgotten tab would hold back wake-ups.
    p_auto: url.searchParams.get("auto") === "1",
  });
  if (!state) return json({ error: "Room not found" }, 404);
  return json(state);
}

export const GET = guard("state GET", getHandler, { json: true });
