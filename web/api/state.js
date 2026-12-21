import { rpc } from "../lib/db.js";

export async function GET(request) {
  const url = new URL(request.url);
  const state = await rpc("room_state", {
    p_room: url.searchParams.get("id"),
    p_token: url.searchParams.get("t"),
    p_after: Number(url.searchParams.get("after") ?? 0) || 0,
  });
  if (!state) return Response.json({ error: "Room not found" }, { status: 404 });
  return Response.json(state, { headers: { "cache-control": "no-store" } });
}
