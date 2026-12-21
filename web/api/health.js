import { rpc } from "../lib/db.js";
import { json } from "../lib/html.js";

// For an uptime checker: 200 when everything is fine, 503 otherwise. Only yes/no answers, no numbers.
// Checks: the database answers, the scheduled jobs run, storage is under 80%, few server errors.
export async function GET() {
  try {
    const h = await rpc("health", {}, { secret: true });
    return json({ status: h.ok ? "ok" : "degraded", database: true, jobs: h.jobs, storage: h.storage, errors: h.errors }, h.ok ? 200 : 503);
  } catch {
    return json({ status: "down", database: false }, 503);
  }
}
