import { rpc } from "../lib/db.js";
import { json, securityHeaders } from "../lib/html.js";

// Serves an image from a message. Anyone with the room's link can see it, like the watch view.
export async function GET(request) {
  const url = new URL(request.url);
  const message = Number(url.searchParams.get("m"));
  if (!Number.isSafeInteger(message) || message <= 0) return json({ error: "Not found" }, 404);
  const img = await rpc("room_image", { p_room: url.searchParams.get("id"), p_message: message });
  if (!img) return json({ error: "Not found" }, 404);
  return new Response(Buffer.from(img.data, "base64"), {
    headers: {
      ...securityHeaders({ noindex: true }),
      // The type was checked from the file's bytes when it was sent; never let the browser guess.
      "content-type": img.mime,
      "content-disposition": "inline",
      // An image never changes, but the room is deleted after 24 hours, so keep it out of shared caches.
      "cache-control": "private, max-age=3600",
    },
  });
}
