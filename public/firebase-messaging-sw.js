/* StoreGuard AI Firebase Cloud Messaging Service Worker (closed-tab push alerts) */
importScripts('https://www.gstatic.com/firebasejs/10.14.1/firebase-app-compat.js');
importScripts('https://www.gstatic.com/firebasejs/10.14.1/firebase-messaging-compat.js');

function readConfigFromUrl() {
  try {
    const raw = new URL(self.location.href).searchParams.get('cfg');
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && parsed.apiKey && parsed.projectId ? parsed : null;
  } catch {
    return null;
  }
}

const initialConfig = readConfigFromUrl();
if (initialConfig && !firebase.apps.length) {
  firebase.initializeApp(initialConfig);
  const messaging = firebase.messaging();
  messaging.onBackgroundMessage((payload) => {
    const title = payload?.notification?.title || 'StoreGuard AI Alert';
    const body = payload?.notification?.body || 'Suspicious activity flagged for review.';
    const incidentId = payload?.data?.incidentId || '';
    const targetUrl = incidentId ? `/incident-details.html?id=${encodeURIComponent(incidentId)}` : '/home.html';
    return self.registration.showNotification(title, {
      body,
      tag: incidentId ? `sg-incident-${incidentId}` : 'sg-alert',
      requireInteraction: true,
      data: { url: targetUrl, incidentId }
    });
  });
}

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = event.notification?.data?.url || '/home.html';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientsArr) => {
      for (const client of clientsArr) {
        if ('focus' in client) {
          client.navigate(targetUrl).catch(() => {});
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
      return undefined;
    })
  );
});
