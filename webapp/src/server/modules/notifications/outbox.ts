import 'server-only';
import {
  type EnqueueItem,
  type EnqueueOptions,
  enqueueMany,
  type JobName,
  type JobPayload,
} from '@/server/jobs/queues';
import { createLogger } from '@/server/lib/logger';
import { currentMailDispatcher, prepareMail } from '@/server/mail/send';
import type { MailTemplateInput, MailTemplateName } from '@/server/mail/templates/definitions';
import { preparePushes, type QueuedPush } from '@/server/push/queue';
import type { PushMessage } from '@/shared/rules/push';

/**
 * O que sai **depois do commit** de um caso de uso: os e-mails (fila `mail`)
 * e os avisos no aparelho (Web Push, job `send-push`). A linha em
 * `notifications` é gravada na transação; e-mail e push esperam o commit —
 * no Redis não há a atomicidade da fila `database` do Laravel: decisão
 * desfeita não avisa ninguém e o worker não lê dado ainda não gravado
 * (Adaptações para a VPS, itens 1 e 24 da paridade de aprovação). Cada
 * destinatário vira um job próprio (APROVACAO-317), e todos saem de uma vez
 * (`enqueueMany`, B-14): com o Redis fora do ar a requisição espera no máximo
 * ~2 s, não 2 s por job, e o resultado diz quantos entraram — quem chama
 * conta à pessoa quando o e-mail não saiu, em vez de "a caminho".
 */

const log = createLogger({ component: 'notifications' });

export interface PendingMail<N extends MailTemplateName = MailTemplateName> {
  template: N;
  to: string;
  data: MailTemplateInput<N>;
  /** ULID do cliente de que o e-mail fala (marcador da exclusão LGPD, `MailJob.clientUlid`). */
  clientUlid?: string | null;
}

/** Quantos e-mails e avisos entraram na fila (`queued`) e quantos não (`failed`). */
export interface FlushResult {
  mails: { queued: number; failed: number };
  pushes: { queued: number; failed: number };
  /** Outros jobs pedidos com `job()` (só presente quando houve algum). */
  jobs?: { queued: number; failed: number };
}

export class MailOutbox {
  private readonly items: PendingMail[] = [];
  private readonly pushes: QueuedPush[] = [];
  private readonly jobs: EnqueueItem[] = [];

  /**
   * Um e-mail para depois do commit. O que fala de um cliente leva `about.clientUlid` (o
   * marcador da exclusão LGPD; sem ele, o envio desse e-mail falha como erro de programação).
   */
  add<N extends MailTemplateName>(
    template: N,
    to: string,
    data: MailTemplateInput<N>,
    about: { clientUlid?: string | null } = {},
  ): void {
    this.items.push({ template, to, data, clientUlid: about.clientUlid ?? null } as PendingMail);
  }

  /**
   * Aviso no aparelho para o usuário (só sai se ele tiver aparelho inscrito e o push estiver
   * ligado). Todo aviso fala de um cliente e leva o ULID dele (`about.clientUlid`, o marcador da
   * exclusão LGPD, como no e-mail; ARQUITETURA §30).
   */
  push(userId: number, message: PushMessage, about: { clientUlid: string }): void {
    this.pushes.push({ userId, message, clientUlid: about.clientUlid });
  }

  /**
   * Outro job para depois do commit (ex.: `generate-monthly-report` do "Gerar PDF", ARQUITETURA
   * §28): o worker não pega o pedido antes de ele estar gravado, e transação desfeita não
   * enfileira nada.
   */
  job<N extends JobName>(name: N, payload: JobPayload<N>, options?: EnqueueOptions): void {
    this.jobs.push({ name, payload, ...(options === undefined ? {} : { options }) } as EnqueueItem);
  }

  /**
   * Traz para esta caixa o que outra juntou (e a esvazia): "Aprovar todos"
   * decide cada post na sua transação e, depois de cada commit, junta os
   * avisos daquele post aqui, para um envio só no fim. O de uma transação
   * desfeita nunca é trazido.
   */
  absorb(other: MailOutbox): void {
    this.items.push(...other.items.splice(0));
    this.pushes.push(...other.pushes.splice(0));
    this.jobs.push(...other.jobs.splice(0));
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
   * Enfileira tudo de uma vez (chamar só depois do commit). Redis fora do ar
   * não desfaz o que já foi gravado: a falha vai para o log (sem o conteúdo,
   * que pode ter o link com o token), a linha em `notifications` continua lá,
   * e o resultado conta o que não entrou.
   */
  async flush(): Promise<FlushResult> {
    const mails = this.items.splice(0);
    const pushes = this.pushes.splice(0);
    const jobs = this.jobs.splice(0);
    const result: FlushResult = {
      mails: { queued: 0, failed: 0 },
      pushes: { queued: 0, failed: 0 },
      ...(jobs.length > 0 ? { jobs: { queued: 0, failed: 0 } } : {}),
    };
    const dispatcher = currentMailDispatcher();
    const mailJobs: EnqueueItem[] = [];
    const templates: string[] = [];
    for (const item of mails) {
      try {
        const prepared = prepareMail(item.template, item.to, item.data as never, {
          clientUlid: item.clientUlid,
        });
        if (prepared === null) {
          continue;
        }
        if (dispatcher !== null) {
          await dispatcher(prepared.job);
          result.mails.queued += 1;
        } else {
          mailJobs.push(prepared.item);
          templates.push(item.template);
        }
      } catch (error) {
        result.mails.failed += 1;
        log.error(
          { err: error, template: item.template },
          'E-mail não enfileirado (a ação já foi gravada).',
        );
      }
    }
    const push = await preparePushes(pushes);
    result.pushes.failed += push.failed;
    if (mailJobs.length + push.items.length + jobs.length === 0) {
      return result;
    }
    try {
      await enqueueMany([...jobs, ...mailJobs, ...push.items]);
      result.mails.queued += mailJobs.length;
      result.pushes.queued += push.items.length;
      if (result.jobs !== undefined) result.jobs.queued += jobs.length;
    } catch (error) {
      result.mails.failed += mailJobs.length;
      result.pushes.failed += push.items.length;
      if (result.jobs !== undefined) result.jobs.failed += jobs.length;
      log.error(
        {
          err: error,
          templates,
          mails: mailJobs.length,
          pushes: push.items.length,
          jobs: jobs.map((job) => job.name),
        },
        'E-mails e avisos não enfileirados (a ação já foi gravada).',
      );
    }
    return result;
  }
}
