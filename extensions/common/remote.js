// Shared extension control and bounded JSON uploads. A stalled request must not
// hold the heartbeat lock through all subsequent alarms.
const ALARM = "remote-heartbeat";
const KEY = "remote";

export async function postJson(url, headers, payload, signal) {
  const body = JSON.stringify(payload);
  for (let attempt = 0; ; attempt++) {
    signal?.throwIfAborted();
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal?.addEventListener("abort", abort, { once: true });
    const timer = setTimeout(abort, 10_000);
    try {
      const response = await fetch(url, {
        method: "POST", headers: { "content-type": "application/json", ...headers },
        body, signal: controller.signal
      });
      if (!response.ok) {
        // Don't repeat invalid requests or rate-limited requests.
        throw Object.assign(new Error(`HTTP ${response.status}`), { status: response.status });
      }
      const data = await response.json();
      if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("Invalid server response");
      return data;
    } catch (error) {
      signal?.throwIfAborted();
      if (attempt || (error.status && error.status < 500 && error.status !== 408)) {
        if (controller.signal.aborted) throw new Error("Request timed out after 10 s");
        throw error;
      }
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
}

export function setupRemote({ kind, apiBase, key, status, apply, onConnection }) {
  let beating = null;

  async function beat() {
    const saved = (await chrome.storage.local.get(KEY))[KEY] ?? {};
    const store = (patch) => chrome.storage.local.set({ [KEY]: Object.assign(saved, patch) });
    if (!saved.clientId) await store({ clientId: crypto.randomUUID() });
    let reply;
    try {
      if (!key) throw new Error("Missing control key. Download the extension again.");
      reply = await postJson(apiBase + "/ext/heartbeat", { "x-extension-key": key }, {
        clientId: saved.clientId, kind, version: chrome.runtime.getManifest().version,
        ackedCommandId: saved.lastCommandId ?? null, ...(await status())
      });
      if (!Object.hasOwn(reply, "command")) throw new Error("Invalid heartbeat response");
    } catch (error) {
      const failedBefore = Boolean(saved.lastError);
      await store({ lastError: error.message, lastErrorAt: Date.now() });
      if (!failedBefore) await onConnection?.(false, error.message);
      return;
    }
    const gap = saved.lastContactAt ? Date.now() - saved.lastContactAt : 0;
    const recovered = saved.lastError || gap > 75_000;
    await store({ lastContactAt: Date.now(), lastError: null });
    const command = reply.command;
    if (command?.id && command.id !== saved.lastCommandId) {
      try {
        await apply(command);
        await store({ lastCommandId: command.id, commandError: null });
      } catch (error) {
        await store({ commandError: `${command.action}: ${error.message}` });
        return; // no success acknowledgement; retry on the next heartbeat
      }
      return beat();
    }
    if (recovered) await onConnection?.(true, `last contact ${Math.round(gap / 1000)} s ago`);
  }

  const run = () => (beating ??= beat().finally(() => (beating = null)));
  async function ensureAlarm() {
    if (!(await chrome.alarms.get(ALARM))) {
      await chrome.alarms.create(ALARM, { periodInMinutes: 0.5, when: Date.now() + 1000 });
    }
  }
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === ALARM) void run().catch(console.error);
  });
  void ensureAlarm().catch(console.error);
  return { run, ensureAlarm };
}
