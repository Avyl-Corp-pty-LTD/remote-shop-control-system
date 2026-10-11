/* global self */
self.addEventListener('install', () => {});
self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') event.waitUntil(self.skipWaiting());
  else if (event.data && event.data.type === 'PING') event.ports[0]?.postMessage('v2');
});
