self.addEventListener("push", event => {
  const data = event.data.json();
  if (data.start && Date.parse(data.start) <= Date.now()) return;
  event.waitUntil(self.registration.showNotification(data.title, {
    body: data.body, tag:data.tag, data: { player: data.player, type: data.type }
  }));
});
self.addEventListener("notificationclick", event => {
  event.notification.close();
  if (event.notification.data.type === "tipicoHealth") {
    event.waitUntil(self.clients.openWindow(new URL("/admin/extensions", self.location.origin).href));
    return;
  }
  const url = new URL("/tipico-phase-2", self.location.origin);
  url.searchParams.set("player", event.notification.data.player);
  const type=event.notification.data.type;
  if (["movement","publication","fdodds"].includes(type)) url.searchParams.set("view", "moves");
  if (type==="watch" || type==="favorite") url.searchParams.set("view", type);
  event.waitUntil(self.clients.openWindow(url.href));
});
