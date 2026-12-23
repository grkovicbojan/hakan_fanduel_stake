import { useEffect, useRef, useState } from 'react';
import { useConfirmation } from './Confirmation.jsx';
import { api } from './adminApi.js';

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
      const { token, chat, enabled, events } = form;
      reset(await api.saveTelegram(account, { token, chat, enabled, events }));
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
      <p className="muted">Tipico – FanDuel · Phase 2 only. This bot is independent of device notifications.</p>
      {!form.eligible && <p className="banner warn">Delivery is paused. This user needs a password and Phase 2 access.</p>}
      <fieldset disabled={busy}>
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
        <p className="small muted">For a private chat, ask the recipient to start the bot first. For a group, add the bot and allow it to post.</p>
        {form.chat.trim() ? <p className="small muted">Chat ID entered. {form.dirty
          ? 'Save Telegram before sending a test.' : 'Send test works even when automatic alerts are off.'}</p> :
          !code ? <button type="button" disabled={!form.token.trim()} onClick={() =>
          setCode(crypto.randomUUID().replaceAll('-', '').slice(0, 16))}>Find chat ID</button> :
          <div className="preview">
            <strong>Send this command to the bot in the receiving chat:</strong>
            <p><code>/start {code}</code></p>
            <p className="small">Then check for this command in the bot’s recent updates. If another service reads the bot or uses a webhook, enter the ID manually instead.</p>
            <div className="row">
              <button type="button" onClick={lookup}>Look up command</button>
              <button type="button" onClick={() => { setCode(''); setNote(null); }}>Enter ID manually</button>
            </div>
          </div>}
        <label className="bot-enable"><input type="checkbox" checked={form.enabled}
          onChange={e => change({ enabled: e.target.checked })} /> Automatic alerts</label>
        <div className="bot-options">
          {Object.entries(form.options).map(([key, title]) => <label key={key}>
            <input type="checkbox" checked={form.events.includes(key)} onChange={e => change({
              events: e.target.checked ? [...form.events, key] : form.events.filter(k => k !== key)
            })} /> {title}
          </label>)}
        </div>
        <p className="small muted">Only selected events are sent when alerts are on. No model estimates, private restorations or files are sent automatically.</p>
        <div className="row">
          <button type="submit" className="primary" disabled={!form.dirty}>Save Telegram</button>
          <button type="button" disabled={!form.eligible || !form.hasToken || form.dirty} onClick={test}>Send test</button>
          {form.hasToken && <button type="button" className="danger" onClick={remove}>Remove settings</button>}
        </div>
      </fieldset>
    </form>}
    {busy && <p role="status">Working…</p>}
    {note && <div role="status" className={'banner ' + note[0]}>{note[1]}</div>}
  </dialog>;
}
