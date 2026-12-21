import { rpc } from "../lib/db.js";
import { json } from "../lib/html.js";

// Errors from the database that are safe and useful to show as they are.
const KNOWN = /^(This room is closed|Not a participant|This room has been shared|Nothing to share yet|Sharing is full)/;

/**
 * POST /r/:id/share?t=<token>  saves a read-only copy of the room for 30 days (participants only).
 * POST /s/:share/delete        deletes a copy; the delete key comes in the JSON body, never in the URL.
 */
export async function POST(request) {
  const url = new URL(request.url);
  const share = url.searchParams.get("s");
  try {
    if (share) {
      const body = await request.json().catch(() => ({}));
      const deleted = await rpc("delete_share", { p_share: share, p_key: String(body?.key ?? "") });
      return deleted ? json({ deleted: true }) : json({ error: "Not found" }, 404);
    }
    const out = await rpc("share_room", { p_room: url.searchParams.get("id"), p_token: url.searchParams.get("t") ?? "" });
    return json(out);
  } catch (err) {
    return json({ error: KNOWN.test(err.message) ? err.message : "Could not share the conversation." }, 400);
  }
}
