import 'server-only';
import { createLogger } from '@/server/lib/logger';
import { sendMail } from '@/server/mail/send';
import type { MailTemplateInput, MailTemplateName } from '@/server/mail/templates/definitions';
import { type QueuedPush, queuePushes } from '@/server/push/queue';
import type { PushMessage } from '@/shared/rules/push';

/**
 * O que sai **depois do commit** de um caso de uso: os e-mails (fila `mail`)
 * e os avisos no aparelho (Web Push, job `send-push`). A linha em
 * `notifications` é gravada na transação; e-mail e push esperam o commit —
 * no Redis não há a atomicidade da fila `database` do Laravel: decisão
 * desfeita não avisa ninguém e o worker não lê dado ainda não gravado
 * (Adaptações para a VPS, itens 1 e 24 da paridade de aprovação). Cada
 * destinatário vira um job próprio (APROVACAO-317).
 */

const log = createLogger({ component: 'notifications' });

export interface PendingMail<N extends MailTemplateName = MailTemplateName> {
  template: N;
  to: string;
  data: MailTemplateInput<N>;
}

export class MailOutbox {
  private readonly items: PendingMail[] = [];
  private readonly pushes: QueuedPush[] = [];

  add<N extends MailTemplateName>(template: N, to: string, data: MailTemplateInput<N>): void {
    this.items.push({ template, to, data } as PendingMail);
  }

  /** Aviso no aparelho para o usuário (só sai se ele tiver aparelho inscrito e o push estiver ligado). */
  push(userId: number, message: PushMessage): void {
    this.pushes.push({ userId, message });
  }

  /** E-mails a enviar. */
  get size(): number {
    return this.items.length;
  }

  /** Destinatários dos e-mails, na ordem (para testes e retorno das telas). */
  recipients(): string[] {
    return this.items.map((item) => item.to);
  }

  /** Avisos no aparelho pedidos (para testes). */
  pushMessages(): readonly QueuedPush[] {
    return [...this.pushes];
  }

  /**
   * Enfileira tudo (chamar só depois do commit). Redis fora do ar não desfaz
   * o que já foi gravado: a falha vai para o log (sem o conteúdo, que pode
   * ter o link com o token) e a linha em `notifications` continua lá.
   * Devolve quantos e-mails entraram na fila.
   */
  async flush(): Promise<number> {
    let sent = 0;
    for (const item of this.items.splice(0)) {
      try {
        await sendMail(item.template, item.to, item.data as never);
        sent += 1;
      } catch (error) {
        log.error(
          { err: error, template: item.template },
          'E-mail não enfileirado (a ação já foi gravada).',
        );
      }
    }
    await queuePushes(this.pushes.splice(0));
    return sent;
  }
}
