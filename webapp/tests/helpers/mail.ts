import { afterEach, beforeEach } from 'vitest';
import { deliverMail } from '@/server/mail/processor';
import { setMailDispatcher } from '@/server/mail/send';
import { clearSentMail, type SentMail, sentMail } from '@/server/mail/transport';

/**
 * E-mail nos testes: `useInlineMail()` troca a fila pela entrega imediata
 * (monta o HTML como o worker faria e grava no transporte `memory`).
 */
export function useInlineMail(): void {
  beforeEach(() => {
    clearSentMail();
    setMailDispatcher(deliverMail);
  });
  afterEach(() => {
    setMailDispatcher(null);
    clearSentMail();
  });
}

export function mailsTo(email: string): SentMail[] {
  return sentMail().filter((mail) => mail.to.includes(email));
}

/** Primeiro link do e-mail cujo caminho começa com `pathPrefix`. */
export function linkIn(mail: SentMail, pathPrefix: string): URL {
  for (const match of mail.text.matchAll(/https?:\/\/\S+/g)) {
    const url = new URL(match[0]);
    if (url.pathname.startsWith(pathPrefix)) {
      return url;
    }
  }
  throw new Error(`O e-mail "${mail.subject}" não tem link para ${pathPrefix}.`);
}
