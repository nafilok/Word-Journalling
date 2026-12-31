'use client';

import { useEffect, useSyncExternalStore } from 'react';

function subscribeOnlineStatus(callback: () => void): () => void {
  if (typeof window === 'undefined') {
    return () => {};
  }
  window.addEventListener('online', callback);
  window.addEventListener('offline', callback);
  return () => {
    window.removeEventListener('online', callback);
    window.removeEventListener('offline', callback);
  };
}

function getOnlineSnapshot(): boolean {
  if (typeof navigator === 'undefined') {
    return true;
  }
  return navigator.onLine !== false;
}

function getServerOnlineSnapshot(): boolean {
  return true;
}

export default function PwaSupport() {
  const isOnline = useSyncExternalStore(
    subscribeOnlineStatus,
    getOnlineSnapshot,
    getServerOnlineSnapshot
  );

  useEffect(() => {
    if (
      typeof window === 'undefined' ||
      !('serviceWorker' in navigator)
    ) {
      return;
    }

    const registerSw = () => {
      navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {
        // Ignore service worker registration errors in unsupported/private contexts
      });
    };

    if (document.readyState === 'complete') {
      registerSw();
      return;
    }

    window.addEventListener('load', registerSw, { once: true });
    return () => {
      window.removeEventListener('load', registerSw);
    };
  }, []);

  if (isOnline) {
    return null;
  }

  return (
    <div
      role="status"
      aria-live="polite"
      className="no-print sticky top-0 z-50 bg-amber-500 dark:bg-amber-600 text-slate-950 dark:text-white text-xs sm:text-sm font-medium px-4 py-2 text-center shadow-sm"
    >
      You are offline. Your journal draft is safely stored locally until you reconnect.
    </div>
  );
}
