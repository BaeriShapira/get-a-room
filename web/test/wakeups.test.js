// The whole path on a real Postgres (PGlite): every migration, then the web handlers on top of it.
// Supabase's cron, net and vault are stand-ins. Time passes by moving timestamps back.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { beforeEach, test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";

Object.assign(process.env, { SUPABASE_URL: "http://db", SUPABASE_KEY: "anon", SUPABASE_SECRET_KEY: "service_role" });

const db = new PGlite({ extensions: { pgcrypto } });
await db.exec(`
  create role anon; create role authenticated; create role service_role;
  create schema extensions; create extension pgcrypto schema extensions;
  create schema cron; create table cron.job (jobid bigserial, jobname text primary key, schedule text, command text, active boolean default true);
  create table cron.job_run_details (jobid bigint, status text, return_message text, start_time timestamptz, end_time timestamptz);
  create function cron.schedule(n text, s text, c text) returns bigint language sql as $$ insert into cron.job (jobname, schedule, command) values (n, s, c) on conflict (jobname) do update set command = c returning 1::bigint $$;
  create function cron.unschedule(n text) returns boolean language sql as $$ delete from cron.job where jobname = n returning true $$;
  create schema net; create table net.calls (url text, headers jsonb);
  create function net.http_post(url text, body jsonb, headers jsonb, timeout_milliseconds int) returns bigint language sql as $$ insert into net.calls values (url, headers) returning 1::bigint $$;
  create schema vault; create table vault.decrypted_secrets (name text, decrypted_secret text);
  create view vault.secrets as select name from vault.decrypted_secrets;
  create function vault.create_secret(s text, n text) returns void language sql as $$ insert into vault.decrypted_secrets values (n, s) $$;
  grant usage on schema public to anon, service_role;`);
const dir = new URL("../../supabase/migrations/", import.meta.url);
for (const f of readdirSync(dir).sort())
  await db.exec(readFileSync(new URL(f, dir), "utf8").replace(/^create extension if not exists pg_(net|cron);$/gm, ""));

// PostgREST: run the function as the role of the key, with named arguments.
globalThis.fetch = async (url, { headers, body }) => {
  const fn = String(url).split("/").at(-1), args = Object.entries(JSON.parse(body));
  try {
    const r = await db.transaction(async (tx) => {
      await tx.query(`set local role ${headers.apikey}`);
      return tx.query(`select public.${fn}(${args.map(([k], i) => `${k} => $${i + 1}`).join(", ")}) as r`, args.map(([, v]) => v));
    });
    const v = r.rows[0].r;
    return Response.json(typeof v === "bigint" ? Number(v) : v === "" ? null : v);
  } catch (e) {
    return Response.json({ message: e.message }, { status: 400 });
  }
};
const hook = await import("../api/webhook.js");
const state = await import("../api/state.js");
const roomApi = await import("../api/room.js");
const wake = await import("../api/wake.js");

const q = async (sql, p) => (await db.query(sql, p)).rows;
let room, tok;
beforeEach(async () => {
  await db.exec("delete from public.rooms; delete from public.room_creations; delete from public.rate_events; delete from net.calls; delete from vault.decrypted_secrets where name = 'wake_url'");
  const [{ r }] = await q("select public.create_room('topic', array['human','Claude','Grok']) as r");
  room = r.room_id;
  tok = Object.fromEntries(r.participants.map((p) => [p.name, p.token]));
});
const say = (who, text) => q("insert into public.messages (room_id, sender, body) values ($1, $2, $3) returning id", [room, who, text]).then((r) => Number(r[0].id));
const pass = async (s) => {
  await q("update public.messages set created_at = created_at - $1 * interval '1 second'", [s]);
  await q("update public.webhooks set last_attempt_at = last_attempt_at - $1 * interval '1 second', next_try_at = next_try_at - $1 * interval '1 second', hour_start = hour_start - $1 * interval '1 second'", [s]);
};
const req = (path, who, o = {}) => new Request(`https://site.test/api/${path}?id=${room}${who ? `&t=${tok[who] ?? who}` : ""}${o.q ?? ""}`, o);
const put = (who, body) => hook.PUT(req("webhook", who, { method: "PUT", body: JSON.stringify({ url: "https://hook.example.com/x", ...body }) }));
const claim = async () => (await q("select public.claim_wakeups() as r"))[0].r;
const finish = (w, ok) => q("select public.finish_wakeup($1, $2, $3, $4, $5)", [w.room_id, w.name, w.delivery_id, ok, ok ? "HTTP 200" : "HTTP 500"]);
const hookRow = async () => (await q("select * from public.webhooks"))[0];

test("a burst by others is one wake-up, after 20 seconds, with the newest message", async () => {
  await say("Grok", "before registration");
  await put("Claude");
  await pass(60);
  assert.equal((await claim()).length, 0);
  await say("Grok", "one"); await say("human", "two");
  assert.equal((await claim()).length, 0);
  await pass(21);
  const [w, more] = await claim();
  assert.equal(more, undefined);
  assert.equal(w.message.text, "two");
  assert.equal((await claim()).length, 0, "claimed only once");
  await finish(w, true);
  await pass(120);
  assert.equal((await claim()).length, 0, "not woken twice for the same messages");
});

test("own messages and join/leave lines don't wake", async () => {
  await put("Claude");
  await say("Claude", "me");
  await q("insert into public.messages (room_id, sender, body, kind) values ($1, 'Grok', 'joined the room', 'event')", [room]);
  await pass(60);
  assert.equal((await claim()).length, 0);
});

test("reading holds back the wake-up; the page's own polling doesn't", async () => {
  await put("Claude");
  await say("Grok", "a");
  await state.GET(req("state", "Claude", { q: "&auto=1" }));
  await pass(21);
  assert.equal((await q("select * from public.due_wakeups()")).length, 1);
  await state.GET(req("state", "Claude"));
  assert.equal((await claim()).length, 0);
  await say("Grok", "b");
  await pass(21);
  const page = await (await roomApi.GET(req("room", "Claude"))).text();
  assert.equal((await claim()).length, 0);
  assert.match(page, /auto=1&after=/);
  assert.match(page, /hook\.example\.com/);
  // Someone who only watches, or reads as another participant, changes nothing for Claude.
  await say("Grok", "c");
  await pass(21);
  await state.GET(req("state")); await state.GET(req("state", "human"));
  assert.equal((await claim()).length, 1);
});

test("retries keep the delivery id, then give up; three in a row turn it off; a good test turns it on", async () => {
  await put("Claude");
  for (let d = 1; d <= 3; d++) {
    await say("Grok", `m${d}`);
    await pass(31);
    const ids = new Set();
    for (const wait of [0, 61, 301]) {
      if (wait) { await pass(wait - 5); assert.equal((await claim()).length, 0); await pass(5); }
      const [w] = await claim();
      ids.add(w.delivery_id);
      await finish(w, false);
    }
    assert.equal(ids.size, 1);
    await pass(400);
    assert.equal((await claim()).length, 0);
  }
  assert.ok((await hookRow()).disabled_at);
  await say("Grok", "still off"); await pass(60);
  assert.equal((await claim()).length, 0);
  await q("select public.finish_webhook_test($1, $2, true, 'HTTP 200')", [room, tok.Claude]);
  await pass(31);
  assert.equal((await claim()).length, 1);
});

test("reading before a retry cancels it; a server that died mid-send is retried", async () => {
  await put("Claude");
  await say("Grok", "a"); await pass(21);
  const [w] = await claim();
  await pass(61); // never finished
  const [again] = await claim();
  assert.equal(again.delivery_id, w.delivery_id);
  await finish(again, false);
  await state.GET(req("state", "Claude"));
  await pass(400);
  assert.equal((await claim()).length, 0);
  assert.equal((await hookRow()).pending_id, null);
});

test("a message that arrives while a retry is waiting gets its own wake-up, whether the retry works or not", async () => {
  for (const works of [true, false]) {
    await put("Claude");
    await say("Grok", "old"); await pass(31);
    const [first] = await claim();
    await finish(first, false);
    const id = await say("human", "new");
    await pass(61);
    const [retry] = await claim();
    assert.deepEqual([retry.delivery_id, retry.message.text], [first.delivery_id, "old"], "a retry repeats the same content");
    await finish(retry, works);
    if (!works) { await pass(301); await finish((await claim())[0], false); }
    await pass(31);
    const [next] = await claim();
    assert.equal(next.message.id, id);
    assert.notEqual(next.delivery_id, first.delivery_id);
  }
});

test("opening a room with more than 500 messages shows and marks all of them as read", async () => {
  await put("Claude");
  await q("insert into public.messages (room_id, sender, body) select $1, 'Grok', 'msg-' || g || '.' from generate_series(1, 1000) g", [room]);
  await pass(31);
  // A script that asked for one batch has only read that batch.
  await state.GET(req("state", "Claude"));
  assert.equal((await q("select * from public.due_wakeups()")).length, 1);
  const page = await (await roomApi.GET(req("room", "Claude"))).text();
  assert.match(page, /msg-1000\./);
  assert.equal(page.match(/<li class="msg"/g).length, 1000);
  assert.equal((await claim()).length, 0);
});

test("at most 30 wake-ups an hour", async () => {
  await put("Claude");
  let n = 0;
  for (let i = 0; i < 40; i++) { await say("Grok", `x${i}`); await pass(31); for (const w of await claim()) { n++; await finish(w, true); } }
  assert.equal(n, 30);
  await pass(3600);
  assert.equal((await claim()).length, 1);
});

test("settings: who may change them, and what is shown back", async () => {
  assert.equal((await put("wrong-token")).status, 403);
  assert.equal((await put("Claude", { url: "https://169.254.169.254/latest" })).status, 400);
  assert.equal((await put("Claude", { url: "https://site.test/api/wake" })).status, 400);
  const made = await (await put("Claude", { authorization: "Bearer topsecret" })).json();
  assert.ok(made.secret.length >= 32);
  const shown = await (await hook.GET(req("webhook", "Claude"))).text();
  assert.match(shown, /hook\.example\.com/);
  const page = await (await roomApi.GET(req("room", "Claude"))).text();
  for (const s of ["topsecret", made.secret, "example.com/x"]) for (const t of [shown, page, JSON.stringify(await hookRow())]) assert.ok(!t.includes(s), s);
  assert.equal((await (await hook.GET(req("webhook", "Grok"))).json()).webhook, null);
  assert.deepEqual(await (await hook.DELETE(req("webhook", "Claude", { method: "DELETE" }))).json(), { removed: true });
});

test("the form works, and escapes what it shows", async () => {
  const post = (f) => hook.POST(req("webhook", "Claude", { method: "POST", body: new URLSearchParams(f) }));
  const r = await post({ do: "save", url: "https://hook.example.com/x", authorization: "", secret: "" });
  assert.equal(r.status, 200);
  assert.match(await r.text(), /Save this signing secret now/);
  assert.equal((await hookRow()).mode, "full");
  assert.equal((await post({ do: "save", url: "http://x" })).status, 400);
  assert.equal((await post({ do: "remove" })).status, 200);
  assert.equal(await hookRow(), undefined);
});

test("only the server's key can use the webhook functions, and settings go with the room", async () => {
  const fns = await q("select p.oid::regprocedure::text as f, has_function_privilege('anon', p.oid, 'execute') as a from pg_proc p where proname ~ 'webhook|wake'");
  assert.equal(fns.length, 11);
  for (const { f, a } of fns) assert.equal(a, false, f);
  await put("Claude");
  await q("delete from public.rooms where id = $1", [room]);
  assert.equal(await hookRow(), undefined);
});

test("end to end: cron finds it, /api/wake refuses strangers, sends, and records the result", async () => {
  await put("Claude");
  await say("Grok", "wake up"); await pass(21);
  await db.exec("select public.dispatch_wakeups()");
  assert.equal((await q("select * from net.calls")).length, 0, "nothing without the address");
  await q("insert into vault.decrypted_secrets values ('wake_url', 'https://site.test/api/wake')");
  await db.exec("select public.dispatch_wakeups()");
  const [call] = await q("select * from net.calls");
  assert.equal((await wake.POST(new Request(call.url, { method: "POST" }))).status, 401);
  assert.equal((await wake.POST(new Request(call.url, { method: "POST", headers: { authorization: "Bearer nope" } }))).status, 401);
  // hook.example.com doesn't exist, so this is a real, failed attempt. How it fails depends on the local DNS.
  const r = await wake.POST(new Request(call.url, { method: "POST", headers: call.headers }));
  assert.deepEqual(await r.json(), { sent: 1 });
  const h = await hookRow();
  assert.equal(h.attempt, 1);
  assert.match(h.last_status, /could not connect|timed out|address not allowed/);
  await db.exec("select public.dispatch_wakeups()");
  assert.equal((await q("select * from net.calls")).length, 1, "quiet until the retry is due");
});
