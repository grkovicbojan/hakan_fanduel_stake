import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { testDb } from './db.js';
import { Users } from '../src/common/users.js';
import { AccountBots } from '../src/projects/tipico-phase-2/accountBots.js';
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
    assert.ok(['sendMessage','sendDocument'].includes(action));
    if (mock.fail) throw new Error('Do not log '+url);
    mock.sent.push({chat,text:init.body.get('text')});
    return respond(true);
  });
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
