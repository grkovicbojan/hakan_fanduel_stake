// The admin's remote control of the extensions, against a real PostgreSQL database.
// Run with: npm run test:db  (uses the database sportbet_lines_test; refuses any name not ending in _test).
import assert from "node:assert/strict";
import { after, before, test } from "node:test";

process.env.EXTENSION_CONTROL_KEY = "test-control-key"; // before env.js loads .env (which does not override)
const { env } = await import("../../src/common/config/env.js");
if (!/_test$/.test(env.dbName)) throw new Error(`Refusing to run: database "${env.dbName}" does not end in _test`);
const { pool } = await import("../../src/common/db/pool.js");
const { createExtensionRouter, ensureExtensionSchema } = await import("../../src/common/extensions/router.js");
const express = (await import("express")).default;

const FANDUEL = "https://sportsbook.fanduel.com/navigation/nba";
const STAKE = "https://stake.com/de/sports/basketball/usa/nba";
const SB = "11111111-1111-4111-8111-111111111111";
const TIP = "22222222-2222-4222-8222-222222222222";
let server;
let base;

before(async () => {
  await ensureExtensionSchema();
  await pool.query("TRUNCATE ext_clients");
  await pool.query(`CREATE TABLE IF NOT EXISTS website_infos (
    id SERIAL PRIMARY KEY, url TEXT, type TEXT, scrape_interval INT, refresh_interval INT, comparison_website_list TEXT,
    scrape_type INT, api_keys TEXT, created_at TIMESTAMPTZ, updated_at TIMESTAMPTZ)`);
  await pool.query("TRUNCATE website_infos");
  await pool.query("INSERT INTO website_infos (url, scrape_type) VALUES ($1, 0), ($2, 1)", [FANDUEL, STAKE]);
  const app = express();
  app.use(express.json());
  app.use("/ext", createExtensionRouter());
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}/ext`;
});
after(async () => {
  server.close();
  await pool.end();
});

const call = async (method, path, body, key) => {
  const r = await fetch(`${base}${path}`, {
    method,
    headers: { "content-type": "application/json", ...(key ? { "x-extension-key": key } : {}), "x-forwarded-for": "6.6.6.6, 1.2.3.4" },
    body: body ? JSON.stringify(body) : undefined
  });
  return { status: r.status, body: await r.json() };
};
const beat = (clientId, kind, extra = {}) => call("POST", "/heartbeat", { clientId, kind, running: false, ...extra }, "test-control-key");
const clients = async () => (await call("GET", "/clients")).body;

test("heartbeat needs the key and a valid id and kind", async () => {
  assert.equal((await call("POST", "/heartbeat", { clientId: SB, kind: "sportsbook" })).status, 401);
  assert.equal((await call("POST", "/heartbeat", { clientId: SB, kind: "sportsbook" }, "wrong")).status, 401);
  assert.equal((await beat("not-a-uuid", "sportsbook")).status, 400);
  assert.equal((await beat(SB, "other")).status, 400);
  assert.deepEqual((await clients()).clients, []);
});

test("start and stop: sent once, done when the extension reports it", async () => {
  assert.deepEqual((await beat(SB, "sportsbook", { url: STAKE, summary: "refused", log: ["a"] })).body, { command: null });
  const oldLog = "07:00:00  No player section on the game page. Sections: Original menu. Tabs: Original tab";
  assert.deepEqual((await beat(TIP, "tipico", { running: true, log: [oldLog] })).body, { command: null });
  const list = await clients();
  assert.deepEqual(list.clients.find((c) => c.clientId === TIP).log, ["07:00:00  No player section on the game page."]);
  assert.deepEqual(list.sportsbookUrls, [FANDUEL]);
  const sb = list.clients.find((c) => c.clientId === SB);
  assert.equal(sb.online, true);
  assert.equal(sb.ip, "1.2.3.4"); // the address our nginx added, not what the client claimed
  assert.equal(sb.url, STAKE);
  assert.deepEqual(sb.log, ["a"]);

  // Sportsbook: only main addresses from Settings; with none given, the first allowed one (not the Stake one in use).
  assert.equal((await call("POST", `/clients/${SB}/command`, { action: "start", url: STAKE })).status, 400);
  assert.equal((await call("POST", `/clients/${SB}/command`, { action: "jump" })).status, 400);
  assert.equal((await call("POST", "/clients/33333333-3333-4333-8333-333333333333/command", { action: "stop" })).status, 404);
  const { body: sent } = await call("POST", `/clients/${SB}/command`, { action: "start" });
  assert.equal(sent.command.url, FANDUEL);

  const got = (await beat(SB, "sportsbook", { url: STAKE })).body.command;
  assert.deepEqual(got, sent.command);
  assert.equal((await clients()).clients.find((c) => c.clientId === SB).commandDone, false);
  // The extension carried it out and reports its id: no command any more.
  assert.deepEqual((await beat(SB, "sportsbook", { running: true, url: FANDUEL, ackedCommandId: got.id })).body, { command: null });
  const done = (await clients()).clients.find((c) => c.clientId === SB);
  assert.equal(done.commandDone, true);
  assert.equal(done.running, true);

  // Tipico: no address needed.
  const stop = (await call("POST", `/clients/${TIP}/command`, { action: "stop" })).body.command;
  assert.equal(stop.url, undefined);
  assert.equal((await beat(TIP, "tipico", { running: true })).body.command.id, stop.id);

  assert.equal((await call("DELETE", `/clients/${TIP}`)).status, 200);
  assert.deepEqual((await clients()).clients.map((c) => c.clientId), [SB]);
});

test("collector watchdog warns once, survives restarts, ignores a live-only slate and respects Stop",async()=>{
  const { checkCollector, collectionIssue } = await import("../../src/common/extensions/tipicoWatch.js");
  await pool.query("TRUNCATE ext_clients");
  const report = (time,status) => beat(TIP,"tipico",{running:true,summary:"Last round "+time.toISOString()+": "+status});
  const bad = "2 of 2 games, 16 prices, 0 errors · NBA list: Saved games · 2 saved games";
  const start = new Date();
  await report(start,bad);
  const first = (await pool.query("SELECT round_seen_at FROM ext_clients WHERE client_id=$1",[TIP])).rows[0].round_seen_at;
  const at = minutes => new Date(+first+minutes*60000);
  await report(start,bad+" · Now: Reading");
  assert.deepEqual((await pool.query("SELECT round_seen_at FROM ext_clients WHERE client_id=$1",[TIP])).rows[0].round_seen_at,first);
  assert.deepEqual(await checkCollector(at(0)),{notice:null,changed:false});
  const tick = async (minute,round) => {
    await pool.query("UPDATE ext_clients SET last_seen_at=$1,round_seen_at=$2 WHERE client_id=$3",[at(minute),at(round),TIP]);
    return checkCollector(at(minute));
  };
  assert.equal((await tick(9,5)).changed,false);
  const alert=await tick(10,10);
  assert.equal(alert.changed,true);
  assert.match(alert.notice.reason,/saved fixtures/);
  await ensureExtensionSchema();
  assert.deepEqual(await tick(15,15),{notice:alert.notice,changed:false});
  await report(at(16),"0 of 0 games, 0 prices, 0 errors · NBA list: JSON-LD");
  assert.deepEqual(await tick(16,16),{notice:null,changed:true});
  assert.deepEqual(await tick(17,16),{notice:null,changed:false});
  assert.match((await checkCollector(at(27))).notice.reason,/heartbeat/);
  await beat(TIP,"tipico",{running:false});
  assert.deepEqual(await checkCollector(at(28)),{notice:null,changed:false});
  const client={running:true,last_seen_at:at(30),round_seen_at:at(19),summary:"No round yet"};
  assert.match(collectionIssue([client],at(30)).reason,/completed/);
  assert.equal(collectionIssue([client,{...client,round_seen_at:at(30),summary:"Last round "+at(30).toISOString()+": 1 of 1 games, 2 prices, 0 errors"}],at(30)),null);
});

test("operational pushes go to permitted admin sessions only, with no Telegram delivery",async()=>{
  const { notifyAdmin } = await import("../../src/common/extensions/tipicoWatch.js");
  await pool.query("CREATE TABLE IF NOT EXISTS p2_push(endpoint text PRIMARY KEY,account text NOT NULL,subscription jsonb NOT NULL,categories text[] NOT NULL,session_id uuid)");
  const sent=[];
  const options={admin:"watch-admin",keys:{},history:{track:async(meta,deliver)=>{
    assert.equal(meta.channel,"Push");assert.equal(meta.destination,"watch-admin");await deliver();
  }},pushDevices:async devices=>{
    assert.ok(devices.every(d=>d.account==="watch-admin"));return new Set(["active","ordinary"]);
  }};
  try {
    for (const id of ["active","expired","ordinary"]) {
      await pool.query("INSERT INTO p2_push(endpoint,account,subscription,categories) VALUES ($1,$2,$3,'{movement}')",
        [id,id==="ordinary"?"other":"watch-admin",{id}]);
    }
    const send=async (sub,data)=>sent.push([sub.id,JSON.parse(data).title]);
    await notifyAdmin({reason:"No heartbeat."},options,send);
    await notifyAdmin(null,options,send);
    assert.deepEqual(sent,[["active","Tipico collector warning"],["active","Tipico collection restored"]]);
  } finally {
    await pool.query("DELETE FROM p2_push WHERE endpoint=ANY($1::text[])",[["active","expired","ordinary"]]);
  }
});
