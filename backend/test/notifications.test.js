import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { testDb } from './db.js';
import { Users } from '../src/common/users.js';
import { AccountBots } from '../src/projects/tipico-phase-2/accountBots.js';
import { Monitor } from '../src/projects/tipico-phase-2/monitor.js';
import { project } from '../src/projects/tipico-phase-2/compare.js';
import { ProjectAlerts, snapshotChanges } from '../src/common/projectAlerts.js';
import { BETBURGER, SPORTSBOOK, PHASE1, PHASE2 } from '../../shared/projects.mjs';

const token = '100:'+'t'.repeat(30);
const team = { label:'Team', projects:[PHASE2], chat:'-5031539000', enabled:false, token,
  events:['movement'], minimum:2, margin:7, photo:false, video:false };
const event = { row:{player:'Test',game:'A @ B',fdLine:12.5},at:new Date(),type:'movement' };
async function fixture(t) {
  const db = await testDb(t);
  const dir = await mkdtemp(join(tmpdir(),'mock-group-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const mock={sent:[],fail:false};
  const bots = new AccountBots(db,'owner',join(dir,'key'),async(url,init)=>{
    const action = url.split('/').pop();
    const chat = init.body.get('chat_id');
    const respond = result=>Response.json({ok:true,result});
    if (action==='getMe') return respond({id:100,is_bot:true,username:'test_bot'});
    if (action==='getChat') return respond({id:Number(chat),type:chat.startsWith('-')?'group':'private',title:'Team'});
    if (action==='getChatMember') return respond({status:'administrator',user:{id:Number(init.body.get('user_id'))}});
    assert.ok(['sendMessage','sendDocument','sendPhoto'].includes(action));
    if (mock.fail) throw new Error('Do not log '+url);
    mock.sent.push({chat,text:init.body.get('text')});
    mock.lastBody=init.body;
    mock.method=action;
    return respond(true);
  },async()=>[]);
  return {db,bots,mock,users:new Users(db)};
}

test('Internal basic group supports membership checks, not removal; opt-in and manual media permissions are independent',async t=>{
  const {bots,mock}=await fixture(t);
  const slot='~internal';
  await assert.rejects(bots.save(slot,{...team,chat:'123'}),/not a private/);
  await assert.rejects(bots.save(slot,{...team,events:['bbNew']}),/selected projects/);
  await assert.rejects(bots.save(slot,{...team,events:['favorite']}),/supported event/);
  const settings=await bots.save(slot,team);
  assert.equal(settings.bot,'@test_bot');
  assert.equal(settings.groupType,'group');
  assert.equal(settings.enabled,false);
  assert.equal((await bots.channelInfo())[slot].photo,false);
  assert.equal((await bots.inventory()).groups.length,1);
  assert.ok(!JSON.stringify(await bots.inventory()).includes(token));
  const args={userId:'123',chat:team.chat,action:'check'};
  assert.equal((await bots.groupMember(args,slot)).status,'administrator');
  await assert.rejects(bots.groupMember({...args,confirmed:true,action:'remove'},slot),/basic groups/);
  const send = ()=>bots.broadcast(event,new Map(),new Set(),()=>false);
  await send();
  const media={mime:'image/png',original:Buffer.from('mock'),id:'1',ext:'png'};
  await assert.rejects(bots.share(slot,'Test',media),/not allowed/);
  assert.equal(mock.sent.length,0);
  await bots.save(slot,{...team,token:'',enabled:true,photo:true});
  await bots.save('~group-'+randomUUID(),{...team,enabled:true});
  await send();
  assert.equal(mock.sent.length,1);
  await bots.share(slot,'Test',media);
  assert.equal(mock.sent.length,2);
  await bots.remove(slot);
  await assert.rejects(bots.share(slot,'Test'),/Save the bot/);
  assert.equal((await bots.history.list({project:PHASE2})).length,2);
});

test('Failed Telegram messages have one confirmed retry window, no secrets, and cannot cross revisions or accounts',async t=>{
  const {bots,mock,users}=await fixture(t);
  await users.save('reader',{password:'test-only',pages:[PHASE2]});
  await bots.save('reader',team);
  mock.fail=true;
  const fail = async ()=>{
    await assert.rejects(bots.deliver('reader','Example failure'),/Telegram delivery failed/);
    const records=await bots.history.list({status:'Failed'});
    assert.ok(records[0].retryable);
    assert.doesNotMatch(JSON.stringify(records),/Example failure|tttttt|https:|retry_text/);
    return String(records[0].id);
  };
  const initial=await fail();
  mock.fail=false;
  const tries=await Promise.allSettled([bots.retry(initial),bots.retry(initial)]);
  assert.equal(tries.filter(r=>r.status==='fulfilled').length,1);
  assert.deepEqual(mock.sent,[{chat:team.chat,text:'Example failure'}]);
  const history=await bots.history.list({channel:'Telegram'});
  assert.equal(history[0].retryOf,Number(initial));
  mock.fail=true;
  const previous=await fail();
  await bots.save('reader',{...team,chat:'-880',enabled:true});
  await assert.rejects(bots.retry(previous),/changed/);
  const denied=await fail();
  await users.setChannels('reader',{push:false,telegram:false,whatsapp:true});
  assert.deepEqual(await users.pushRecipients(['reader']),[]);
  assert.equal((await bots.subscriptions('reader')).allowed,false);
  await assert.rejects(bots.retry(denied),/Permissions/);
  await assert.rejects(bots.deliver('reader','blocked'),/Telegram access/);
  await assert.rejects(bots.subscriptions('reader',{enabled:true,events:['movement']}),/disabled/);
  mock.fail=false;
  await bots.broadcast(event,new Map(),new Set(),()=>false);
  assert.equal(mock.sent.length,1);
  await bots.history.clean();
  assert.equal((await bots.history.list({status:'Failed'})).some(r=>r.retryable),false);
});

test('Cross-project delivery primes snapshots, respects thresholds and does not repeat unchanged prices',async t=>{
  const {bots,mock}=await fixture(t);
  const ids=[BETBURGER,SPORTSBOOK,PHASE1];
  const events=['bbNew','sbNew','p1New','p1Line'];
  let rows=[];
  const scanner=new ProjectAlerts(bots,Object.fromEntries(ids.map((id,i)=>[id,async()=>rows.map(r=>({...r,first:events[i]}))])));
  await bots.save('~internal',{...team,enabled:true,projects:ids,events});
  assert.ok(!(await bots.channels()).includes('~internal'));
  await assert.rejects(bots.share('~internal','blocked'),/Project access/);
  await scanner.scan();
  rows=[{key:'game',subject:'A',value:1,text:'Below'}];
  await scanner.scan();
  assert.equal(mock.sent.length,0);
  rows=[{key:'game',subject:'A',value:2,text:'Above'}];
  await scanner.scan();
  await scanner.scan();
  assert.equal(mock.sent.length,3);
  assert.deepEqual((await bots.history.list()).map(r=>r.project).sort(),ids.sort());
  const before=new Map([['game',{text:'Previous',line:'12.5:13.5'}]]);
  const current=[{key:'game',text:'Updated',line:'14.5:13.5',change:'p1Odds'}];
  assert.equal(snapshotChanges(current,before,{events}).events[0].category,'p1Line');
  assert.equal(snapshotChanges(current,null,{events}).events.length,0);
  await bots.remove('~internal');
  await scanner.scan();
  assert.equal(scanner.previous.size,0);
});

test('WhatsApp destinations are drafts only and never store credentials or activate a sender',async t=>{
  const {bots,mock}=await fixture(t);
  const id=randomUUID();
  const draft={...team,kind:'phone',recipient:'+12025550123'};
  await assert.rejects(bots.whatsapp.update(id,{...draft,enabled:true}),/Only drafts/);
  const [saved]=await bots.whatsapp.update(id,draft);
  assert.equal(saved.settings.label,'Team');
  assert.equal(saved.settings.token,undefined);
  assert.equal(saved.settings.chat,undefined);
  assert.equal(saved.settings.enabled,undefined);
  assert.deepEqual(await bots.whatsapp.update(id),[]);
  assert.equal(mock.sent.length,0);
});

test('Value-only Phase 2 is exclusive per subscription and independent of other projects and push',async t=>{
  const {bots,mock,users}=await fixture(t);
  const slot='~internal';
  const cfg={...team,enabled:true,events:['value'],updates:{format:'text'}};
  await assert.rejects(bots.save(slot,{...cfg,events:['value','movement']}),/cannot be combined/);
  await assert.rejects(bots.save(slot,{...cfg,projects:[PHASE1]}),/selected projects/);
  await assert.rejects(bots.save('~premium',cfg),/supported event/);
  await assert.rejects(bots.save(null,{...cfg,events:['value','watch']}),/cannot be combined/);
  await users.save('reader',{password:'test-only',pages:[PHASE2]});
  await bots.save('reader',{...cfg,enabled:false});
  const personal=await bots.subscriptions('reader',{events:['value'],enabled:false,minimum:105,margin:0,updates:{useLevels:true,levels:[5,110]}});
  assert.equal(personal.minimum,105);
  assert.deepEqual(personal.updates.levels,[5,110]);
  assert.equal(personal.enabled,false);
  await bots.save(slot,{...cfg,projects:[PHASE2,PHASE1],events:['value','p1New']});
  await bots.save('~group-'+randomUUID(),cfg);
  const row={...event.row,kind:'main',side:'under',fdGame:'fd',tpGame:'tp',playerKey:'test',
    compatible:true,fdOdds:1.8,tpLine:12.5,tpOdds:2,verified:false,bet:'test-12.5-under'};
  const change={at:event.at,row};
  await bots.broadcast(event,new Map(),new Set(),()=>false);
  await bots.broadcast({type:'new',...change},new Map(),new Set(),()=>false);
  await bots.broadcastValues([change],()=>true);
  await bots.broadcastValues([{...change,account:'reader'}],()=>false);
  assert.equal(mock.sent.length,0);
  await bots.broadcastValues([change],()=>false);
  assert.equal(mock.sent.length,1);
  assert.match(mock.sent[0].text,/^<b>\+3\.84%<\/b>\nEV <b>\+3\.84%<\/b>/);
  assert.match(mock.sent[0].text,/Tipico MAIN: <b>12\.5<\/b> · 2\.00/);
  assert.match(mock.sent[0].text,/Fair Odds \(MAIN\): <b>1\.9260/);
  const [entry]=await bots.history.list({project:PHASE2});
  assert.equal(entry.category,'value');
  assert.match(entry.valueSnapshot,/FanDuel MAIN Under 12\.5 @ 1\.8000/);
  assert.doesNotMatch(mock.sent[0].text,/Margin|Observed|https:/);
  assert.equal(entry.status,'Accepted');
  mock.fail=true;
  await assert.rejects(bots.broadcastValues([{...change,row:{...row,tpOdds:2.2}}],()=>false),/Telegram delivery failed/);
  const [failure]=await bots.history.list({status:'Failed'});
  assert.equal(failure.retryable,false);
  assert.ok(!JSON.stringify(failure).includes(token));
});

test('Value updates serialize per destination, survive restart and advance only after acceptance', async t=>{
  const {db,bots,mock}=await fixture(t);
  const updates={format:'text',useRise:true,rise:1,zone:'Europe/Berlin',decreases:true,useDrop:true,drop:1.5};
  const cfg={...team,enabled:true,events:['value'],margin:0,updates};
  const slot='~internal';
  const saved=await bots.save(slot,cfg);
  assert.equal(saved.updates.drop,1.5);
  const tick=(v,client=bots,side='under')=>client.broadcastValues([{at:new Date(),row:{
    ...event.row,kind:'main',side,fdGame:'36468731',tpGame:'736736810',playerKey:'test',
    start:'2026-12-28T01:00:00Z',bet:'selection:'+side,compatible:true,
    fdOdds:2,tpLine:12.5,tpOdds:2*(1+v/100),game:'A & B @ C',player:'A <B>',
    fdUrl:'https://sportsbook.fanduel.com/basketball/nba/a-@-b-36468731',
    tpUrl:'https://sports.tipico.de/de/alle/basketball/usa/nba/event/736736810?t=match&eventPanelMode=2'
  }}],()=>false);
  await tick(1.99);
  assert.equal(mock.sent.length,0);
  await Promise.all([tick(2),tick(2),tick(2)]);
  assert.equal(mock.sent.length,1);
  const body=mock.lastBody;
  assert.equal(body.get('parse_mode'),'HTML');
  assert.deepEqual(JSON.parse(body.get('link_preview_options')),{is_disabled:true});
  assert.match(body.get('text'),/28\.12\.2026 · 02:00/);
  assert.match(body.get('text'),/A &lt;B&gt;/);
  assert.doesNotMatch(body.get('text'),/Margin|Observed|https:|Estimated/);
  const keyboard=JSON.parse(body.get('reply_markup')).inline_keyboard;
  assert.equal(keyboard.length,1);
  assert.deepEqual(keyboard[0].map(b=>b.style),['primary','danger',undefined]);
  assert.ok(keyboard[0][0].url.includes('36468731?tab=player-points'));
  assert.ok(keyboard[0][1].url.includes('/event/736736810?'));
  await tick(2.5); await tick(2.99);
  assert.equal(mock.sent.length,1);
  mock.fail=true;
  await assert.rejects(tick(3),/Telegram delivery failed/);
  mock.fail=false;
  const restarted=new AccountBots(db,'owner',bots.keyFile,bots.send,bots.readMain);
  await tick(3.1,restarted);
  assert.equal(mock.sent.length,2);
  assert.match(mock.sent.at(-1).text,/🔄 <b>VALUE UPDATE<\/b>\n<b>\+2\.00% → \+3\.10%/);
  await tick(2.5,restarted); await tick(1.6,restarted);
  assert.equal(mock.sent.length,3);
  assert.match(mock.sent.at(-1).text,/3\.10% → \+1\.60%/);
  await bots.save(slot,{...cfg,token:'',updates:{...updates,format:'photo',rise:2}});
  await tick(2.7,restarted);
  assert.equal(mock.sent.length,3);
  await tick(4.5,restarted);
  assert.equal(mock.method,'sendPhoto');
  assert.ok(mock.lastBody.get('photo').size>1000);
  assert.equal(mock.lastBody.has('caption'),false);
  assert.equal(JSON.parse(mock.lastBody.get('reply_markup')).inline_keyboard[0].length,3);
  assert.match((await restarted.history.list({status:'Accepted'}))[0].valueSnapshot,/VALUE UPDATE/);
  await tick(4.5,restarted,'over');
  assert.equal(mock.lastBody.has('caption'),false);
  assert.doesNotMatch((await restarted.history.list({status:'Accepted'}))[0].valueSnapshot,/VALUE UPDATE/);
  assert.equal(mock.sent.length,5);
  await assert.rejects(bots.save(slot,{...cfg,updates:{rise:-1}}),/Check the Value/);
});

test('Murray and Podziemski: staggered milestone and MAIN prices send one final Value per player',async t=>{
  const {bots,mock}=await fixture(t);
  await bots.save('~internal',{...team,enabled:true,events:['value'],updates:{format:'text'}});
  const deliveries=[];
  const monitor=new Monitor(()=>{},(changes,expired)=>{
    const delivery=bots.broadcastValues(changes,expired);
    deliveries.push(delivery);
    return delivery;
  });
  monitor.ready=true;
  t.after(()=>monitor.stop());
  t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.parse('2026-12-28T20:57:40.129Z')});
  const advance=async ms=>{
    t.mock.timers.tick(ms);
    await monitor.queue;
    await Promise.all(deliveries.splice(0));
  };
  // Replay both bursts together. Stage 0 is the last accepted price; stage
  // 1 has the new milestones but still the previous MAIN pair.
  function player(name,target,side,tipico,main,ladder) {
    const row=(book,line,odds,side,source='main')=>({
      book,game_id:book,teams_key:'gsw-phx',game_name:'Golden State Warriors @ Phoenix Suns',
      player_name:name,player_key:name.toLowerCase().replaceAll(' ',''),market:'points',
      line,side,source,odds,last_seen_at:new Date()
    });
    return [row('tipico',target,tipico,side),row('fanduel',main[0],main[1],'over'),
      row('fanduel',main[0],main[2],'under'),
      ...ladder.map(([x,o])=>row('fanduel',x-0.5,o,'over','milestone'))];
  }
  const even=1+100/114;
  const murray=i=>player('Dejounte Murray',13.5,'under',i?1.80:1.90,
    [[12.5,1+100/130,1+100/102],[12.5,even,even],[12.5,1+100/102,1+100/130]][i],
    i?[[5,1+1/30],[10,1+100/265],[15,2.72],[20,7],[25,18]]:
      [[5,1.02],[10,1.3125],[15,2.42],[20,6],[25,15]]);
  const podziemski=i=>player('Brandin Podziemski',16.5,'over',1.75,
    [[17.5,1+100/136,2.02],[18.5,1+100/106,1.8],[18.5,even,even]][i],
    i?[[10,1+1/18],[15,1+100/295],[20,2.12],[25,4.1],[30,9.3],[35,18]]:
      [[10,1+100/1450],[15,1+100/265],[20,2.22],[25,4.4],[30,9.7],[35,21]]);
  function observe(a,b) {
    const quotes=new Map();
    project([...murray(a),...podziemski(b)],false,quotes);
    monitor.observeValues(quotes,false);
    return [...quotes.values()].map(row=>row.value.toFixed(2));
  }
  assert.deepEqual(observe(0,0),['3.31','2.67']);
  await advance(2000);
  assert.equal(mock.sent.length,2);
  assert.deepEqual(observe(1,1),['4.44','3.95']);
  await advance(186);
  observe(1,2);
  await advance(243);
  assert.deepEqual(observe(2,2),['6.90','5.56']);
  await advance(756);
  assert.equal(mock.sent.length,2);
  await advance(1);
  assert.match(mock.sent[2].text,/\+2\.67% → \+5\.56%/);
  await advance(243);
  assert.equal(mock.sent.length,4);
  assert.match(mock.sent[3].text,/\+3\.31% → \+6\.90%/);
  assert.match(mock.sent[3].text,/21:57:42 CET/);
  const history=await bots.history.list({project:PHASE2});
  assert.equal(history.length,4);
  assert.ok(history.every(h=>h.status==='Accepted' && !/\+4\.44%|\+3\.95%/.test(h.subject)));
  assert.match(history[0].valueSnapshot,/Observed 2026-12-28T20:57:42\.558Z/);
});

test('An accepted pre-upgrade Value remains the baseline; failed and unrelated records do not replace it', async t=>{
  const {bots,db,mock}=await fixture(t);
  const slot='~internal';
  await bots.save(slot,{...team,minimum:2,margin:0,enabled:true,events:['value'],updates:{format:'text'}});
  const {rows:[{revision}]}=await db.query('SELECT revision FROM account_telegram');
  for (const [value,side,status] of [[2.29,'Under','Accepted'],[9,'Over','Accepted'],[5,'Under','Failed']]) {
    const snapshot='Value +'+value+'% · Alperen Sengun · '+side+' 21.5\nOklahoma City Thunder @ Houston Rockets · Player Points\nTipico MAIN';
    await db.query(`INSERT INTO notification_history(project,channel,destination,category,subject,status,revision,value_snapshot)
      VALUES($1,'Telegram','Team','value','Sengun',$2,$3,$4)`,[PHASE2,status,revision,snapshot]);
  }
  const row={bet:'exact-selection',kind:'main',side:'under',fdGame:'123',tpGame:'456',playerKey:'alperensengun',
    player:'Alperen Sengun',game:'Oklahoma City Thunder @ Houston Rockets',start:new Date(Date.now()+3600000),
    compatible:true,fdLine:21.5,tpLine:21.5,fdOdds:2,tpOdds:2*1.0229};
  const deliver = obj=>bots.broadcastValues([{row:obj,at:new Date()}],()=>false);
  await deliver(row);
  assert.equal(mock.sent.length,0);
  await deliver({...row,tpOdds:2*1.0329});
  assert.match(mock.sent[0].text,/2\.29% → \+3\.29%/);
});
