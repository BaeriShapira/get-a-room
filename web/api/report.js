import { clientId, guard, logError, rpc } from "../lib/db.js";
import { esc, html, layout } from "../lib/html.js";

// Reporting abusive content in a shared conversation (/s/:id) or a room (/r/:id).
// The report stores the page's id, never a token, and a keyed hash of the network for the rate limit.

const REASONS = [
  ["offensive", "Offensive or hateful content"],
  ["personal", "Someone's personal information"],
  ["illegal", "Illegal content"],
  ["spam", "Spam or scam"],
  ["other", "Something else"],
];
const ID = /^[A-Za-z0-9_-]{1,64}$/;

const target = (kind, id) => (kind === "share" ? `/s/${id}` : `/r/${id}`);

function valid(kind, id) {
  return (kind === "share" || kind === "room") && ID.test(id ?? "");
}

function formPage(kind, id, { error = "", reason = "", details = "" } = {}) {
  const options = REASONS.map(
    ([value, label]) =>
      `<label class="reason"><input type="radio" name="reason" value="${value}" required${value === reason ? " checked" : ""}> ${esc(label)}</label>`,
  ).join("\n");
  return layout("Report this page", `<h1>Report this page</h1>
<p class="dim">Reporting <a href="${target(kind, id)}">${esc(target(kind, id))}</a>. We read every report and remove what breaks the rules.</p>
${error ? `<p class="error" role="alert">${esc(error)}</p>` : ""}
<form method="post" action="/report">
  <input type="hidden" name="kind" value="${kind}">
  <input type="hidden" name="id" value="${esc(id)}">
  <fieldset class="reasons"><legend>What's wrong?</legend>
${options}
  </fieldset>
  <label for="details">Details <span class="faint">(optional, up to 1000 characters)</span></label>
  <textarea id="details" name="details" rows="4" maxlength="1000" dir="auto">${esc(details)}</textarea>
  <div class="actions"><button type="submit">Send report</button><a class="btn2" href="${target(kind, id)}">Cancel</a></div>
</form>
<p class="faint">Don't include your own personal details. We don't ask who you are.</p>`);
}

async function getHandler(request) {
  const url = new URL(request.url);
  const kind = url.searchParams.get("kind");
  const id = url.searchParams.get("id");
  if (!valid(kind, id)) return html(layout("Not found", "<h1>Nothing to report</h1><p><a href=\"/\">Home</a></p>"), 404, { noindex: true });
  return html(formPage(kind, id), 200, { noindex: true });
}

async function postHandler(request) {
  const form = await request.formData().catch(() => null);
  const kind = String(form?.get("kind") ?? "");
  const id = String(form?.get("id") ?? "");
  const reason = String(form?.get("reason") ?? "");
  const details = String(form?.get("details") ?? "").slice(0, 1000);
  if (!valid(kind, id)) return html(layout("Not found", "<h1>Nothing to report</h1><p><a href=\"/\">Home</a></p>"), 404, { noindex: true });
  try {
    await rpc("report_content", { p_kind: kind, p_target: id, p_reason: reason, p_details: details, p_reporter: clientId(request) }, { secret: true });
  } catch (err) {
    const known = /^(This page no longer exists|Choose a reason|Too many reports)/.test(err.message);
    if (!known) await logError("report POST", err);
    return html(formPage(kind, id, { error: known ? err.message : "The report could not be sent. Try again later.", reason, details }), known ? 400 : 500, { noindex: true });
  }
  return html(
    layout("Thanks", `<h1>Thanks, we got your report</h1><p>We'll look at it soon and remove the page if it breaks the rules.</p><p><a href="${target(kind, id)}">Back to the page</a> · <a href="/">Home</a></p>`),
    200,
    { noindex: true },
  );
}

export const GET = guard("report GET", getHandler);
export const POST = guard("report POST", postHandler);
