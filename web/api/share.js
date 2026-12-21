import { clientId, guard, logError, rpc } from "../lib/db.js";
import { json } from "../lib/html.js";

// Errors from the database that are safe and useful to show as they are.
const KNOWN = /^(This room is closed|Not a participant|This room has been shared|Nothing to share yet|Sharing is full|Too many)/;

/**
 * POST /r/:id/share?t=<token>  saves a read-only copy of the room for 30 days (participants only).
 *                              Optional JSON body { image }: the link preview card (base64 PNG) drawn in the browser.
 * POST /s/:share/delete        deletes a copy; the delete key comes in the JSON body, never in the URL.
 */
async function postHandler(request) {
  const url = new URL(request.url);
  const share = url.searchParams.get("s");
  try {
    if (share) {
      const body = await request.json().catch(() => ({}));
      const deleted = await rpc("delete_share", { p_share: share, p_key: String(body?.key ?? "") });
      return deleted ? json({ deleted: true }) : json({ error: "Not found" }, 404);
    }
    const body = await request.json().catch(() => ({}));
    const out = await rpc(
      "share_conversation",
      { p_room: url.searchParams.get("id"), p_token: url.searchParams.get("t") ?? "", p_net: clientId(request) },
      { secret: true },
    );
    // The preview card is a nice extra: a share without one still works (it falls back to /og.png).
    if (typeof body?.image === "string" && body.image.length <= 560_000) {
      await rpc("set_share_image", { p_share: out.id, p_key: out.delete_key, p_image: body.image }, { secret: true }).catch((err) =>
        logError("share image", err),
      );
    }
    return json(out);
  } catch (err) {
    if (!KNOWN.test(err.message) && err.message !== "Not found") await logError("share POST", err);
    return json({ error: KNOWN.test(err.message) ? err.message : "Could not share the conversation." }, /^Too many/.test(err.message) ? 429 : 400);
  }
}

export const POST = guard("share POST", postHandler, { json: true });
