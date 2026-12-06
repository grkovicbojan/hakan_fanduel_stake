// Remote control, shared by every extension (scripts/pack-extension.mjs copies this file into each zip).
// Every 30 s the extension tells the server what it is doing; the server answers with the admin's latest
// command (start / stop) from the website's Extension page, which the extension then carries out once.
const ALARM = "remote-heartbeat";
const KEY = "remote";

/**
 * @param {{ kind: string, apiBase: string, key: string,
 *   status: () => Promise<{ running: boolean, url?: string, summary?: string, log?: string[] }>,
 *   apply: (command: { id: string, action: "start" | "stop", url?: string }) => Promise<void> }} options
 */
export function setupRemote({ kind, apiBase, key, status, apply }) {
  let beating = null;

  async function beat() {
    const saved = (await chrome.storage.local.get(KEY))[KEY] ?? {};
    if (!saved.clientId) saved.clientId = crypto.randomUUID();
    const store = (patch) => chrome.storage.local.set({ [KEY]: Object.assign(saved, patch) });
    let reply;
    try {
      if (!key) throw new Error("no control key: download the extension again from the website");
      const response = await fetch(`${apiBase}/ext/heartbeat`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-extension-key": key },
        body: JSON.stringify({
          clientId: saved.clientId,
          kind,
          version: chrome.runtime.getManifest().version,
          ackedCommandId: saved.lastCommandId ?? null,
          ...(await status())
        })
      });
      reply = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(reply.message ?? `the server answered ${response.status}`);
    } catch (error) {
      await store({ lastError: error.message, lastErrorAt: Date.now() });
      return;
    }
    await store({ lastContactAt: Date.now(), lastError: null });
    const command = reply.command;
    if (!command?.id || command.id === saved.lastCommandId) return;
    await store({ lastCommandId: command.id }); // before carrying it out, so it never runs twice
    try {
      await apply(command);
    } catch (error) {
      await store({ lastError: `${command.action}: ${error.message}`, lastErrorAt: Date.now() });
    }
    await beat(); // report the new state at once (it sends the command's id back as done)
  }

  const run = () => (beating ??= beat().finally(() => (beating = null)));

  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === ALARM) void run();
  });
  // Chrome may drop alarms when it restarts or the extension is reloaded: check on every service-worker start.
  void chrome.alarms.get(ALARM).then((alarm) => {
    if (!alarm) chrome.alarms.create(ALARM, { periodInMinutes: 0.5, when: Date.now() + 1000 });
  });
}
