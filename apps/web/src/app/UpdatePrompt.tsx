import { useEffect, useState } from 'react';

export function UpdatePrompt() {
  const [waitingWorker, setWaitingWorker] = useState<ServiceWorker | null>(null);

  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
    let disposed = false;

    void navigator.serviceWorker.getRegistration().then((value) => {
      if (disposed || !value) return;
      if (value.waiting) setWaitingWorker(value.waiting);
      value.addEventListener('updatefound', () => {
        const installing = value.installing;
        installing?.addEventListener('statechange', () => {
          if (installing.state === 'installed' && navigator.serviceWorker.controller) {
            setWaitingWorker(installing);
          }
        });
      });
    });

    return () => {
      disposed = true;
    };
  }, []);

  useEffect(() => {
    if (!waitingWorker) return;
    const reload = () => window.location.reload();
    navigator.serviceWorker.addEventListener('controllerchange', reload, {
      once: true,
    });
    return () => navigator.serviceWorker.removeEventListener('controllerchange', reload);
  }, [waitingWorker]);

  if (!waitingWorker) return null;

  return (
    <aside className="update-prompt" aria-live="polite">
      <p>An app update is ready. Finish any active work before restarting.</p>
      <button type="button" onClick={() => waitingWorker.postMessage({ type: 'SKIP_WAITING' })}>
        Restart to update
      </button>
    </aside>
  );
}
