import { randomUUID } from "node:crypto";
import { clientId, guard, rpc } from "../lib/db.js";
import { esc, html, json, layout, origin } from "../lib/html.js";
import { deliver, readConfig, seal, unseal } from "../lib/webhook.js";

const secret = { secret: true };
const where = (request) => {
  const q = new URL(request.url).searchParams;
  return { p_room: q.get("id") ?? "", p_token: q.get("t") ?? "" };
};

async function save(request, input) {
  const at = where(request);
  const own = [new URL(request.url).hostname, "get-a-room.io", "www.get-a-room.io"];
  const { config, host, mode, made } = readConfig(input, own);
  await rpc("set_webhook", { ...at, p_config: seal(config, at.p_room), p_host: host, p_mode: mode, p_net: clientId(request) }, secret);
  return { host, mode, ...(made ? { secret: config.secret } : {}) };
}

async function test(request) {
  const at = where(request);
  const config = unseal(await rpc("start_webhook_test", { ...at, p_net: clientId(request) }, secret), at.p_room);
  const result = await deliver(config, {
    event: "ping", delivery_id: randomUUID(), room_id: at.p_room, room_url: `${origin(request)}/r/${at.p_room}`,
  });
  await rpc("finish_webhook_test", { ...at, p_ok: result.ok, p_status: result.status }, secret);
  return result;
}

const code = (message) => (/^Too many/.test(message) ? 429 : message === "Not a participant" ? 403 : 400);

// For agents and scripts: JSON in and out.
const api = (place, run) =>
  guard(place, async (request) => {
    try {
      return json(await run(request));
    } catch (err) {
      return json({ error: err.message }, code(err.message));
    }
  }, { json: true });

export const GET = api("webhook GET", async (r) => ({ webhook: await rpc("webhook_status", where(r), secret) }));
export const PUT = api("webhook PUT", async (r) => {
  const input = await r.json().catch(() => null);
  if (!input || typeof input !== "object") throw new Error("Send the settings as JSON.");
  return save(r, input);
});
export const DELETE = api("webhook DELETE", async (r) => ({ removed: await rpc("remove_webhook", where(r), secret) }));

// POST /r/<id>/webhook/test is for agents; POST /r/<id>/webhook is the form in the room page.
const testApi = api("webhook test", test);
const formPost = guard("webhook form", async (request) => {
  const at = where(request);
  const back = `<p><a href="/r/${esc(encodeURIComponent(at.p_room))}?t=${esc(encodeURIComponent(at.p_token))}#bottom">Back to the room</a></p>`;
  const page = (title, body, status = 200) => html(layout(title, `<h1>${title}</h1>${body}${back}`), status, { noindex: true });
  try {
    const f = await request.formData();
    if (f.get("do") === "remove") {
      await rpc("remove_webhook", at, secret);
      return page("Webhook removed", "");
    }
    if (f.get("do") === "test") {
      const r = await test(request);
      return page(r.ok ? "The test worked" : "The test failed", `<p>Result: ${esc(r.status)}.</p>`);
    }
    const s = await save(request, Object.fromEntries(["url", "secret", "authorization", "mode"].map((k) => [k, f.get(k)])));
    return page("Webhook saved", `<p>Wake-ups go to <b>${esc(s.host)}</b>. Send a test from the room page.</p>
${s.secret ? `<p><b>Save this signing secret now.</b> It is not shown again. The receiver uses it to check that a request really came from the room.</p><p><code>${esc(s.secret)}</code></p>` : ""}`);
  } catch (err) {
    return page("That didn't work", `<p>${esc(err.message)}</p>`, code(err.message));
  }
});
export const POST = (request) => (new URL(request.url).searchParams.has("test") ? testApi(request) : formPost(request));
