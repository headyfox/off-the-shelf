// Runs in the background on each device, only to show notifications.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));

const pages = () => self.clients.matchAll({type: 'window', includeUncontrolled: true});
self.addEventListener('push', e => {
  let d = {};
  try { d = e.data.json(); } catch {}
  e.waitUntil(Promise.all([
    self.registration.showNotification(d.title || 'Off the Shelf', {body: d.body || '', tag: d.tag || 'shelf', renotify: true, icon: 'icon-192.png', badge: 'badge.png'}),
    pages().then(list => list.forEach(c => c.postMessage('check'))),
    d.tag === 'test' ? null : self.navigator.setAppBadge?.(1).catch(() => {}),
  ]));
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil(pages().then(async ([page]) => {
    if (!page) return self.clients.openWindow('./');
    page.postMessage('open');
    return page.focus();
  }));
});
