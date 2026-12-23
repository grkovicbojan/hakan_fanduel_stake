import assert from "node:assert/strict";
import test from "node:test";
import { applicationKey, pushSetup } from "../../frontend/src/projects/tipico-phase-2/push.js";

const mobile = () => ({
  isSecureContext: true,
  navigator: { userAgent: "iPhone Safari", serviceWorker: { register() {} } },
  Notification: { permission: "default" },
  matchMedia: () => ({ matches: false })
});

test("Apple browser tabs show installation steps, not a misleading permission prompt", () => {
  const browser = mobile();
  assert.equal(pushSetup(browser), "install");
  browser.navigator.userAgent = "Safari";
  browser.navigator.platform = "MacIntel";
  browser.navigator.maxTouchPoints = 5;
  assert.equal(pushSetup(browser), "install");
  browser.matchMedia = () => ({ matches: true });
  assert.equal(pushSetup(browser), "ready");
});

test("Home Screen apps use the actual registration, not a global PushManager constructor", () => {
  const browser = mobile();
  browser.navigator.standalone = true;
  assert.equal(pushSetup(browser), "ready");
  browser.Notification.permission = "denied";
  assert.equal(pushSetup(browser), "apple-blocked");
  delete browser.Notification;
  assert.equal(pushSetup(browser), "unsupported");
  browser.isSecureContext = false;
  assert.equal(pushSetup(browser), "insecure");
});

test("the VAPID public key is passed to the subscription API as bytes", () => {
  assert.deepEqual([...applicationKey("-_8")], [251, 255]);
});
