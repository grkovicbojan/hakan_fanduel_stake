import { useEffect, useRef, useState } from 'react';
import { useConfirmation } from './Confirmation.jsx';
import { api } from './adminApi.js';

import { DestinationRules } from './DestinationRules.jsx';

function Membership({chat,account,basic}) {
  const ask=useConfirmation();
  const [userId,setId]=useState("");
  const [note,setNote]=useState("");
  const [busy,setBusy]=useState(false);
  const actions=basic ? {check:"Check membership"} : {check:"Check membership",approve:"Approve request",decline:"Decline request",remove:"Remove member"};
  async function run(action) {
    const confirmed=action!=="check";
    if (confirmed && !await ask({title:actions[action]+"?",icon:action==="approve"?"send":"delete",action:actions[action],
      message:<>Telegram user <strong>{userId}</strong> in <strong>{chat}</strong>. This affects the actual group, not the website grant.
        {action==="remove" && " This removes the member without permanently banning them."}</>})) return;
    setBusy(true);setNote("");
    try {
      const reply=await api.groupMember(account,{action,userId,chat,confirmed});
      setNote("Telegram: "+reply.status);
    } catch(e){setNote(e.message);} finally {setBusy(false);}
  }
  return <details>
    <summary>Manage Telegram group members</summary>
    <p className="small">The bot must be a group administrator. {basic ? 'Basic groups support membership checks only.' : 'Approve or decline an existing join request, or remove a member.'} Website permissions are managed separately.</p>
    <label>Telegram user ID <input inputMode="numeric" value={userId} disabled={busy} onChange={e=>{setId(e.target.value);setNote("");}}/></label>
    <div className="row">{Object.entries(actions).map(([action,name])=><button key={action} type="button"
      className={action==="remove"?"danger":""} disabled={busy || !/^[1-9]\d{0,15}$/.test(userId)} onClick={()=>run(action)}>{name}</button>)}</div>
    {note && <p role="status">{note}</p>}
  </details>;
}

export default function TelegramDialog({ account, close }) {
  const ask = useConfirmation();
  const dialog = useRef(null);
  const [form, setForm] = useState(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState(null);
  const [code, setCode] = useState('');
  const reset = data => { setForm({ ...data, token: '', dirty: false }); setCode(''); };
  useEffect(() => {
    const el = dialog.current;
    el.showModal();
    let live = true;
    api.telegram(account).then(data => { if (live) reset(data); })
      .catch(e => { if (live) setNote(['bad', e.message]); });
    return () => { live = false; el.close(); };
  }, [account]);

  const change = fields => {
    setForm({ ...form, ...fields, dirty: true });
    setNote(null);
  };
  const run = async action => {
    if (busy) return;
    setBusy(true);
    setNote(null);
    try { await action(); }
    catch (e) { setNote(['bad', e.message]); }
    finally { setBusy(false); }
  };
  const save = e => {
    e.preventDefault();
    run(async () => {
      const { token, chat, enabled, events, minimum, margin, label, projects, photo, video } = form;
      if (form.group && enabled && !await ask({icon:'send',title:'Enable automatic group alerts?',action:'Save and enable',
        message:<>Send future alerts for the selected projects to <strong>{label}</strong> ({chat})?
          {events.includes('value') && <><br/>Phase 2: value bets only, including Milestone estimates. Minimum {minimum}% · FanDuel margin {margin}%.</>}</>})) return;
      reset(await api.saveTelegram(account, { token, chat, enabled, events, label, projects, photo, video, minimum:Number(minimum), margin:Number(margin) }));
      setNote(['info', 'Saved. Use Send test to check delivery.']);
    });
  };
  const test = async () => {
    if (!await ask({
      icon: 'send', title: 'Send a Telegram test?', action: 'Send test',
      message: <>Send one test message to chat <strong>{form.chat}</strong> for <strong>{form.name}</strong>? This does not change automatic alerts.</>
    })) return;
    run(async () => {
      await api.testTelegram(account);
      setNote(['info', 'Telegram accepted the test. Check the receiving chat.']);
    });
  };
  const remove = async () => {
    if (!await ask({
      icon: 'delete', title: 'Remove Telegram settings?', action: 'Remove settings',
      message: <>Remove the saved token and chat ID for <strong>{form.name}</strong> and stop Telegram alerts for this account? Device notifications will not change.</>
    })) return;
    run(async () => {
      reset(await api.removeTelegram(account));
      setNote(['info', 'Telegram settings removed.']);
    });
  };
  const lookup = () => run(async () => {
    const { chat } = await api.findChat(form.token, code);
    change({ chat });
    setCode('');
    setNote(['info', 'Chat ID found. Save to use this destination.']);
  });

  return <dialog ref={dialog} className="bot-dialog" aria-labelledby="bot-title" onCancel={close}>
    <div className="row between">
      <h2 id="bot-title">Telegram · {form?.name ?? account ?? 'Administrator'}</h2>
      <button onClick={close}>Close</button>
    </div>
    {!form && !note && <p>Loading…</p>}
    {form && <form onSubmit={save} autoComplete="off">
      <p className="muted">{form.group ? 'Saving verifies the bot and destination without sending a message.' : 'Tipico – FanDuel · Phase 2 only. This bot is independent of device notifications.'}</p>
      {!form.allowed && <p className="banner warn">Telegram access is disabled in Users.</p>}
      {!form.eligible && <p className="banner warn">Delivery is paused. This user needs a password and Phase 2 access.</p>}
      <fieldset disabled={busy}>
        {form.group && <div className="grid">
          <label>Group label<input required maxLength={80} value={form.label} onChange={e=>change({label:e.target.value})}/></label>
          {form.bot && <p>{form.bot} · {form.groupType}</p>}
        </div>}
        <div className="grid">
          <label>Bot token
            <input type="password" required={!form.hasToken} autoComplete="new-password" spellCheck={false}
              placeholder={form.hasToken ? 'Saved · leave blank to keep' : 'Token from BotFather'}
              value={form.token} onChange={e => { setCode(''); change({ token: e.target.value }); }} />
          </label>
          <label>Chat ID
            <input type="text" required placeholder="Numeric ID or @channel" autoComplete="off" spellCheck={false}
              value={form.chat} onChange={e => { setCode(''); change({ chat: e.target.value }); }} />
          </label>
        </div>
        <p className="small muted">Add the bot to the group and allow it to post. Use the group ID, not the bot username. For private alerts, the recipient must start the bot first.</p>
        {form.chat.trim() ? <p className="small muted">Chat ID entered. {form.dirty
          ? 'Save Telegram before sending a test.' : 'Send test works even when automatic alerts are off.'}</p> :
          !code ? <button type="button" disabled={!form.token.trim()} onClick={() =>
          setCode(crypto.randomUUID().replaceAll('-', '').slice(0, 16))}>Find chat ID</button> :
          <div className="preview">
            <strong>Send this command to the bot in the receiving chat:</strong>
            <p><code>/start {code}</code></p>
            {form.group && <p className="small">In a group, you can also use <code>/start@YourBot {code}</code> with the actual bot username.</p>}
            <p className="small">Then check for this command in the bot’s recent updates. If another service reads the bot or uses a webhook, enter the ID manually instead.</p>
            <div className="row">
              <button type="button" onClick={lookup}>Look up command</button>
              <button type="button" onClick={() => { setCode(''); setNote(null); }}>Enter ID manually</button>
            </div>
          </div>}
        {form.premium && <div>
          <p>Premium is independent of personal alerts. Only posted, matching lines can qualify. Membership controls depend on group type and bot permissions.</p>
          <div className="grid">
            <label>Minimum value (%)<input required type="number" min="0" step="any" value={form.minimum} onChange={e=>change({minimum:e.target.value})}/></label>
            <label>FanDuel margin (%)<input required type="number" min="0" step="any" value={form.margin} onChange={e=>change({margin:e.target.value})}/></label>
          </div>
          <button type="button" onClick={()=>change({margin:7,minimum:2})}>Restore 2% / 7%</button>
        </div>}
        <label className="bot-enable"><input type="checkbox" checked={form.enabled}
          onChange={e => change({ enabled: e.target.checked })} /> Automatic alerts</label>
        {form.group ? <DestinationRules form={form} change={change}/> : <div className="bot-options">
          {Object.entries(form.options).map(([key, title]) => <label key={key}>
            <input type="checkbox" checked={form.events.includes(key)} onChange={e => change({
              events: e.target.checked ? [...form.events, key] : form.events.filter(k => k !== key)
            })} /> {title}
          </label>)}
        </div>}
        <p className="small muted">Only selected events are sent when alerts are on. {form.group && "Milestone estimates are only sent in value-only mode. "}Private restorations and files are never sent automatically.</p>
        <div className="row">
          <button type="submit" className="primary" disabled={!form.dirty}>Save Telegram</button>
          <button type="button" disabled={!form.allowed || !form.eligible || !form.hasToken || form.dirty} onClick={test}>Send test</button>
          {form.hasToken && <button type="button" className="danger" onClick={remove}>Remove settings</button>}
        </div>
      </fieldset>
    </form>}
    {(form?.premium || form?.group) && form.hasToken && !form.dirty && /^(-\d+|@)/.test(form.chat) &&
      <Membership account={account} chat={form.chat} basic={form.groupType ? form.groupType==='group' : !/^(-100\d+|@)/.test(form.chat)}/>}
    {busy && <p role="status">Working…</p>}
    {note && <div role="status" className={'banner ' + note[0]}>{note[1]}</div>}
  </dialog>;
}
