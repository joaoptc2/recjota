'use client';

import { useEffect } from 'react';

/**
 * Registra o service worker (public/sw.js) só no build de produção: em
 * desenvolvimento o cache do SW atrapalharia ver as mudanças. Falha no
 * registro não afeta o uso do sistema.
 */
export function ServiceWorkerRegistration() {
  useEffect(() => {
    if (process.env.NODE_ENV !== 'production' || !('serviceWorker' in navigator)) {
      return;
    }
    navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {
      // Sem SW o site continua funcionando; só não fica instalável/offline.
    });
  }, []);
  return null;
}
