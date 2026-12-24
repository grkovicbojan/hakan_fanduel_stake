import assert from 'node:assert/strict';
import test from 'node:test';
import zlib from 'node:zlib';
import { all, one } from '../src/common/db/portal.js';
import { DEFAULT_FEEDS } from '../src/projects/betburger/feeds.js';
import { Poller } from '../src/projects/betburger/poller.js';
import { Store } from '../src/projects/betburger/store.js';
import { testDb } from './db.js';

const config = {
  prematchUrl: 'https://pr.example', liveUrl: 'https://lv.example', initialToken: 'SECRET-TOKEN-1234', requestTimeoutMs: 2000,
  defaults: { maxRequestsPerHour: 100000, maxResultsPerMinute: 1e6, rawRetentionDays: 0 },
};

const arb = (id, softBet) => ({ id, percent: 1, bet1_id: softBet, bet2_id: `pin-${softBet}`, sport_id: 7, name: `Event ${id}` });
const bets = softBet => [
  { id: softBet, bookmaker_id: 76, koef: 2.05, market_and_bet_type: 19, market_and_bet_type_param: 2.5 },
  { id: `pin-${softBet}`, bookmaker_id: 1, koef: 2.0, market_and_bet_type: 20, market_and_bet_type_param: 2.5 },
];
const page = (ids, total, limit) => ({ total_by_filter: total, limit, arbs: ids.map(i => arb(`a${i}`, `s${i}`)), bets: ids.flatMap(i => bets(`s${i}`)) });

async function setup(t, responses) {
  const db = await testDb(t);
  const store = new Store(db);
  const calls = [];
  const fetchImpl = async (url, init) => {
    const body = new URLSearchParams(init.body);
    calls.push({ url, body });
    const next = responses.shift();
    return new Response(JSON.stringify(next.json), { status: next.status ?? 200 });
  };
  const poller = await new Poller({ store, config, fetchImpl }).init();
  poller.running = true;
  const feed = { ...DEFAULT_FEEDS.find(f => f.id === 'prematch_surebets'), enabled: true, filterIds: [42], perPage: 3, followUps: 2 };
  return { db, poller, calls, feed };
}

test('a full page triggers a follow-up with excluded_bets[]; a complete cycle marks missing items gone', async t => {
  const { db, poller, calls, feed } = await setup(t, [
    { json: page([1, 2, 3], 5) },
    { json: page([4, 5], 5) },
    { json: page([1, 2], 2) },
  ]);
  await poller.runCycle(feed);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, 'https://pr.example/api/v1/arbs/bot_pro_search');
  assert.deepEqual(calls[0].body.getAll('search_filter[]'), ['42']);
  assert.deepEqual(calls[1].body.getAll('excluded_bets[]'), ['s1', 's2', 's3']);
  const c = await one(db, 'SELECT * FROM cycles');
  assert.equal(c.complete, true);
  assert.equal(c.unique_items, 5);

  await poller.runCycle(feed);
  const gone = (await all(db, 'SELECT bb_id FROM opportunities WHERE gone_ms IS NOT NULL ORDER BY bb_id')).map(r => r.bb_id);
  assert.deepEqual(gone, ['a3', 'a4', 'a5']);
  assert.equal((await one(db, 'SELECT seen_polls FROM opportunities WHERE bb_id = $1', ['a1'])).seen_polls, 2);
});

test("a page is full at BetBurger's own limit when it is below per_page", async t => {
  const { db, poller, calls, feed } = await setup(t, [
    { json: page([1, 2], undefined, 2) },
    { json: page([3], undefined, 2) },
  ]);
  await poller.runCycle(feed);
  assert.equal(calls.length, 2);
  const c = await one(db, 'SELECT * FROM cycles');
  assert.equal(c.complete, true);
  assert.equal(c.unique_items, 3);
});

test('an incomplete cycle does not mark anything gone', async t => {
  const { db, poller, feed } = await setup(t, [
    { json: page([1, 2], 2) },
    { json: page([7, 8, 9], 20) },
    { json: page([7, 8, 9], 20) },
  ]);
  await poller.runCycle(feed);
  await poller.runCycle(feed);
  const last = await one(db, 'SELECT * FROM cycles ORDER BY id DESC');
  assert.equal(last.complete, false);
  assert.equal((await one(db, 'SELECT COUNT(*) AS n FROM opportunities WHERE gone_ms IS NOT NULL')).n, 0);
});

test('401 stops polling until a new token; the token never reaches the database', async t => {
  const { db, poller, feed } = await setup(t, [{ status: 401, json: { message: 'Unauthorized SECRET-TOKEN-1234' } }]);
  await poller.runCycle(feed);
  assert.equal(poller.tokenStatus, 'invalid');
  assert.equal(poller.blocked(), true);
  const poll = await one(db, 'SELECT * FROM polls');
  assert.equal(poll.http_status, 401);
  assert.ok(!poll.error.includes('SECRET-TOKEN-1234'));
  const raw = zlib.gunzipSync((await one(db, 'SELECT body_gz FROM raw_responses')).body_gz).toString();
  assert.ok(!raw.includes('SECRET-TOKEN-1234'));
  await poller.setToken('NEW-TOKEN');
  assert.equal(poller.blocked(), false);
});

test('429 pauses all requests with backoff', async t => {
  const { poller, feed } = await setup(t, [{ status: 429, json: { message: 'Rate limit exceeded' } }]);
  await poller.runCycle(feed);
  assert.ok(poller.pausedUntil > Date.now() + 50_000);
});

test('invalid HTTP 200 payloads and partially malformed pages cannot retire earlier items', async t=>{
  const partial=page([1,2],undefined);
  partial.bets[0].koef=0;
  const {db,poller,feed}=await setup(t,[{json:page([1,2],2)},{json:{message:'upstream unavailable'}},
    {json:partial},{json:{arbs:[],bets:[],error:'failed'}},{json:page([],0)}]);
  await poller.runCycle(feed);
  for (let i=0;i<3;i++){
    await poller.runCycle(feed);
    assert.equal((await one(db,'SELECT complete FROM cycles ORDER BY id DESC LIMIT 1')).complete,false);
    assert.equal((await one(db,'SELECT COUNT(*) AS n FROM opportunities WHERE gone_ms IS NULL')).n,2);
  }
  await poller.runCycle(feed);
  assert.equal((await one(db,'SELECT COUNT(*) AS n FROM opportunities WHERE gone_ms IS NULL')).n,0);
});

test('an explicitly removed token stays removed on restart and a small result budget caps the page',async t=>{
  const {poller,calls,feed}=await setup(t,[{json:page([],0)}]);
  await poller.setBudget({...config.defaults,maxResultsPerMinute:1});
  await poller.runCycle(feed);
  assert.equal(calls[0].body.get("per_page"),"1");
  await poller.setToken('');
  const restarted=await new Poller({store:poller.store,config}).init();
  assert.equal(restarted.tokenStatus,"missing");
});
