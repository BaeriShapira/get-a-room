import { guard, logError, rpc } from "../lib/db.js";
import { json, origin } from "../lib/html.js";
import { deliver, unseal, wakePayload } from "../lib/webhook.js";

// Called by the database (dispatch_wakeups) when a webhook is due.
async function postHandler(request) {
  const given = (request.headers.get("authorization") ?? "").replace(/^Bearer /, "");
  // The secret lives in the database's vault; only the database can say if this is it.
  if (!given || !(await rpc("check_wake_secret", { p_secret: given.slice(0, 200) }, { secret: true }))) return json({ error: "Not allowed" }, 401);
  const site = origin(request);
  const due = await rpc("claim_wakeups", { p_limit: 20 }, { secret: true });
  await Promise.all(due.map(async (w) => {
    let result;
    try {
      result = await deliver(unseal(w.config, w.room_id), wakePayload(w, site));
    } catch (err) {
      await logError("wake", err);
      result = { ok: false, status: "server error" };
    }
    await rpc("finish_wakeup", { p_room: w.room_id, p_name: w.name, p_delivery: w.delivery_id, p_ok: result.ok, p_status: result.status }, { secret: true })
      .catch((err) => logError("wake finish", err));
  }));
  return json({ sent: due.length });
}

export const POST = guard("wake POST", postHandler, { json: true });
