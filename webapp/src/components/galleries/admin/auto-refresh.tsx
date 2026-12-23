'use client';

import { useRouter } from 'next/navigation';
import { useEffect } from 'react';

const EVERY_MS = 5_000;
/** Para de reler depois de 10 minutos (o servidor continua; a página relê quando voltar). */
const MAX_TIMES = 120;

/**
 * Relê a página a cada 5 segundos enquanto `active` (prévias com a marca d'água sendo feitas, o
 * .zip sendo montado). Não relê com a aba escondida e desiste depois de 10 minutos, para não
 * gastar o servidor com uma aba esquecida aberta.
 */
export function AutoRefresh({ active }: { active: boolean }) {
  const router = useRouter();
  useEffect(() => {
    if (!active) {
      return;
    }
    let times = 0;
    const timer = setInterval(() => {
      if (document.visibilityState === 'hidden') {
        return;
      }
      times++;
      if (times >= MAX_TIMES) {
        clearInterval(timer);
      }
      router.refresh();
    }, EVERY_MS);
    return () => clearInterval(timer);
  }, [active, router]);
  return null;
}
