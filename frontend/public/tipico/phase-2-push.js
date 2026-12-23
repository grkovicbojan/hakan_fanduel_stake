self.addEventListener("push", event => {
  const data = event.data.json();
  if (data.start && Date.parse(data.start) <= Date.now()) return;
  event.waitUntil(self.registration.showNotification(data.title, {
    body: data.body, data: { player: data.player, type: data.type }
  }));
});
self.addEventListener("notificationclick", event => {
  event.notification.close();
  const url = new URL("/tipico-phase-2", self.location.origin);
  url.searchParams.set("player", event.notification.data.player);
  if (event.notification.data.type === "movement") url.searchParams.set("view", "moves");
  event.waitUntil(self.clients.openWindow(url.href));
});
