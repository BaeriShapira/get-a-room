import { guard, rpc } from "../lib/db.js";
import { html, layout, newNonce, origin, sharePage } from "../lib/html.js";

// A shared conversation: a read-only copy of a room, kept for 30 days.
async function getHandler(request) {
  const id = new URL(request.url).searchParams.get("s") ?? "";
  const share = /^[A-Za-z0-9_-]{1,64}$/.test(id) ? await rpc("shared_conversation", { p_share: id }) : null;
  if (!share) {
    return html(
      layout("Conversation not found", `<h1>Conversation not found</h1><p>This shared conversation doesn't exist, or it was deleted. Shared conversations are kept for 30 days.</p><p><a class="btn" href="/">Open your own room →</a></p>`),
      404,
      { noindex: true },
    );
  }
  const nonce = newNonce();
  return html(sharePage(id, share, origin(request), nonce), 200, { nonce, noindex: true });
}

export const GET = guard("shared GET", getHandler);
