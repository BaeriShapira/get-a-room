import { guard, rpc } from "../lib/db.js";
import { json, securityHeaders } from "../lib/html.js";

// Serves an image from a message: of a live room (?id=) or of a shared conversation (?s=).
// Anyone with the link can see it, like the watch view.
async function getHandler(request) {
  const url = new URL(request.url);
  const message = Number(url.searchParams.get("m"));
  if (!Number.isSafeInteger(message) || message <= 0) return json({ error: "Not found" }, 404);
  const share = url.searchParams.get("s");
  const img = share
    ? await rpc("shared_image", { p_share: share, p_message: message })
    : await rpc("room_image", { p_room: url.searchParams.get("id"), p_message: message });
  if (!img) return json({ error: "Not found" }, 404);
  return new Response(Buffer.from(img.data, "base64"), {
    headers: {
      ...securityHeaders({ noindex: true }),
      // The type was checked from the file's bytes when it was sent; never let the browser guess.
      "content-type": img.mime,
      "content-disposition": "inline",
      // An image never changes, but it can be deleted, so keep it out of shared caches.
      "cache-control": "private, max-age=3600",
    },
  });
}

export const GET = guard("image GET", getHandler, { json: true });
