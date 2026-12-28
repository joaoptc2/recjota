import 'server-only';
import { randomUUID } from 'node:crypto';
import { and, inArray } from 'drizzle-orm';
import { systemContext } from '@/server/authz/context';
import { tenantScope } from '@/server/authz/tenancy';
import { type DbOrTx, withTransaction } from '@/server/db/client';
import { clients, NotificationType } from '@/server/db/schema';
import { getRedis, whenRedisReady, withTimeout } from '@/server/jobs/queues';
import { getEnv } from '@/server/lib/env';
import { createLogger } from '@/server/lib/logger';
import { CLIENT_ROUTES } from '@/shared/panel-notices';
import { toLaravelIso8601 } from '@/shared/rules/datetime';
import { type DiskUsage, gigabytesLabel } from '@/shared/rules/system-health';
import type { MailOutbox } from './outbox';
import { activeOwners } from './recipients';
import { insertNotification } from './records';

/**
 * Alerta do sistema para os owners (`SystemAlert` + `SystemHealthcheck`,
 * APROVACAO-180 a APROVACAO-182), chamado pelo batimento (`runHeartbeat`, ARQUITETURA §29).
 * Cada tipo sai no máximo uma vez a cada 12 h: a trava é um `SET … NX EX` no
 * Redis (o `Cache::add` atômico do Laravel; não há tabela `system_alerts`,
 * ARQUITETURA §3.1). Repetido → não envia e diz por quê; sem owner ativo →
 * aviso no log, sem consumir a trava (APROVACAO-335). Alerta que não sai (a
 * transação não comita) solta a trava que pegou (`deliverSystemAlert`): o
 * próximo batimento manda, em vez de cair no "já enviado" por 12 h. Os textos
 * foram reescritos para a VPS (worker e serviços do compose no lugar de
 * hPanel e cron, adaptação 14) e as datas saem em ISO 8601 com o deslocamento
 * (APROVACAO-181). O alerta que cita clientes (tokens vencendo) confere, na transação dele, que
 * eles ainda existem, e não sai se um foi excluído de vez no meio (`stale`; LGPD, §30).
 */

const log = createLogger({ component: 'notifications' });

export const SYSTEM_ALERT_KINDS = Object.freeze({
  WorkerStopped: 'cron_parado',
  FailedJobs: 'jobs_falhados',
  ExpiringTokens: 'tokens_vencendo',
  /** Volume do `STORAGE_PATH` com 90% ou mais usado (Fase 2, ESPEC A.17). */
  DiskSpace: 'espaco_em_disco',
} as const);
export type SystemAlertKind = (typeof SYSTEM_ALERT_KINDS)[keyof typeof SYSTEM_ALERT_KINDS];

export const SYSTEM_ALERT_COOLDOWN_HOURS = 12;

export interface SystemAlertText {
  kind: SystemAlertKind;
  title: string;
  message: string;
  action: string;
  /**
   * ULIDs dos clientes que o texto cita (o alerta de tokens vencendo: o nome e o @ das contas
   * deles, também do cliente arquivado, que sai como "sem cliente" mas com o @): vão para a
   * notificação (`client_ulids`) e para o e-mail (`clientUlids`), para a exclusão definitiva de um
   * deles (LGPD) apagar a notificação e tirar o e-mail da fila, e o worker descartar o e-mail que
   * escapou (revisão E6, rodadas 1 e 2, LGPD-ALERTA-TOKENS; ARQUITETURA §30). Os outros alertas
   * não falam de cliente.
   */
  clientUlids?: readonly string[];
}

/** Batimento anterior com mais de 20 min (o "cron parado" do Laravel, agora o worker). */
export function workerStoppedAlert(previousRunAt: Date | null, now: Date): SystemAlertText {
  const since = previousRunAt === null ? 'sempre' : toLaravelIso8601(previousRunAt);
  return {
    kind: SYSTEM_ALERT_KINDS.WorkerStopped,
    title: 'O agendador do sistema ficou parado',
    message: `O agendador não bateu entre ${since} e ${toLaravelIso8601(now)} (UTC). Nesse intervalo, publicações, renovações de token e e-mails podem ter ficado parados.`,
    action:
      'Ele voltou a rodar agora, mas confira no servidor se o serviço worker continua no ar ("docker compose ps" e "docker compose logs worker") e se posts agendados nesse intervalo precisam ser reagendados.',
  };
}

/**
 * O que fazer com os e-mails com link secreto que não saíram (convite, redefinição de senha,
 * link de aprovação): eles não ficam na fila nem na lista de Configurações (o link não pode
 * ficar guardado no Redis, ARQUITETURA §29), então o caminho é pedir de novo na tela de origem.
 */
const LINK_MAILS_ACTION =
  'Esses e-mails não ficam na fila nem aparecem em Configurações, porque o link não pode ficar guardado: reenvie o convite em "Convites pendentes" (Configurações ou a página do cliente), reemita o link de aprovação na página do post e, para redefinição de senha, peça para a pessoa pedir de novo em "Esqueci a senha". Se continuar falhando, confira o envio de e-mail no servidor ("docker compose logs worker").';

/**
 * Jobs que falharam na fila desde a última contagem do batimento e e-mails com link secreto
 * (`sensitive`) que não saíram no mesmo intervalo. Cada parte tem o próprio "o que fazer": o job
 * falho está na lista de Configurações, com "Tentar de novo"; o e-mail com link, não (sai do
 * Redis ao falhar), e é reenviado pela tela de origem.
 */
export function failedJobsAlert(jobs: number, linkMails = 0): SystemAlertText {
  const kind = SYSTEM_ALERT_KINDS.FailedJobs;
  const links = `${linkMails} e-mail(s) com link (convite, redefinição de senha ou aprovação) não saíram`;
  if (linkMails <= 0) {
    return {
      kind,
      title: `${jobs} job(s) da fila falharam`,
      message: `${jobs} job(s) falharam na fila desde o último batimento. Publicações e e-mails podem ter sido afetados.`,
      action:
        'Abra Configurações → Saúde do sistema para ver o erro de cada um e reenfileirar com "Tentar de novo".',
    };
  }
  if (jobs <= 0) {
    return {
      kind,
      title: `${linkMails} e-mail(s) com link não saíram`,
      message: `${links} desde o último batimento. Quem esperava o link não o recebeu.`,
      action: LINK_MAILS_ACTION,
    };
  }
  return {
    kind,
    title: `${jobs} job(s) da fila falharam e ${linkMails} e-mail(s) com link não saíram`,
    message: `${jobs} job(s) falharam na fila e ${links} desde o último batimento. Publicações e e-mails podem ter sido afetados.`,
    action: `Abra Configurações → Saúde do sistema para ver o erro de cada job e reenfileirar com "Tentar de novo". ${LINK_MAILS_ACTION}`,
  };
}

/** Contas conectadas com o token vencendo em até 3 dias (inclusive já vencido). */
export function expiringTokensAlert(
  accounts: ReadonlyArray<{
    handle: string;
    clientName: string | null;
    /** O cliente da conta (também o arquivado, que sai como "sem cliente"); nulo sem cliente. */
    clientUlid?: string | null;
  }>,
): SystemAlertText {
  const list = accounts
    .map((account) => `${account.handle} (${account.clientName ?? 'sem cliente'})`)
    .join(', ');
  const clientUlids = [
    ...new Set(accounts.flatMap((account) => (account.clientUlid ? [account.clientUlid] : []))),
  ];
  return {
    kind: SYSTEM_ALERT_KINDS.ExpiringTokens,
    title: `${accounts.length} conta(s) do Instagram param de publicar em breve`,
    message: `A renovação automática não conseguiu estender o acesso de: ${list}. Quando o token vencer, os posts agendados dessas contas falham.`,
    action:
      'Abra Integrações e clique em "Reconectar" ao lado de cada conta, autorizando com um perfil que administre a conta no Instagram.',
    ...(clientUlids.length > 0 ? { clientUlids } : {}),
  };
}

/**
 * O volume dos arquivos (`STORAGE_PATH`: originais, prévias das galerias, .zip) com 90% ou mais
 * usado (Fase 2, ESPEC A.17). Sem cliente no texto: só números do disco.
 */
export function diskSpaceAlert(usage: DiskUsage, percent: number): SystemAlertText {
  return {
    kind: SYSTEM_ALERT_KINDS.DiskSpace,
    title: `O disco do servidor está ${percent}% cheio`,
    message: `O volume dos arquivos (STORAGE_PATH) tem ${gigabytesLabel(usage.usedBytes)} usados de ${gigabytesLabel(usage.totalBytes)}; restam ${gigabytesLabel(usage.freeBytes)}. Com o disco cheio, envios de fotos, prévias das galerias, arquivos .zip e backups falham.`,
    action:
      'Abra Configurações → Saúde do sistema para acompanhar o espaço. No servidor, apague backups antigos que já foram baixados para fora, encerre as galerias já entregues (as prévias saem 90 dias depois do encerramento) ou aumente o disco da VPS.',
  };
}

/**
 * `stale`: um cliente que o texto cita foi excluído de vez enquanto o batimento montava o alerta
 * (as contas lidas antes de a exclusão confirmar): nada é gravado nem enviado, e a trava não é
 * pega — o batimento seguinte monta o alerta de novo, só com as contas que ficaram.
 */
export type SystemAlertResult =
  | { sent: true; recipients: number }
  | { sent: false; reason: 'cooldown' | 'no_owner' | 'stale' };

/** Chave da trava de 12 h do tipo no Redis (`{REDIS_PREFIX}:system-alert:{tipo}`). */
export function systemAlertCooldownKey(kind: SystemAlertKind): string {
  return `${getEnv().REDIS_PREFIX}:system-alert:${kind}`;
}

export interface NotifySystemAlertOptions {
  /**
   * Valor gravado na trava de 12 h (padrão: o `now` em ISO 8601). Quem precisa soltar a trava
   * se a transação não comitar passa um valor único (`deliverSystemAlert`).
   */
  lockValue?: string;
}

export async function notifySystemAlert(
  db: DbOrTx,
  outbox: MailOutbox,
  alert: SystemAlertText,
  now: Date = new Date(),
  options: NotifySystemAlertOptions = {},
): Promise<SystemAlertResult> {
  // Destinatários antes da trava (divergência, APROVACAO-335): no Laravel o `Cache::add` vinha
  // antes e, sem owner ativo, o tipo ficava travado por 12 h sem ir a ninguém (um owner criado
  // ou reativado no intervalo não recebia). Aqui sem owner nada é travado: o próximo batimento
  // tenta de novo.
  const owners = await activeOwners(db);
  if (owners.length === 0) {
    log.warn({ kind: alert.kind }, 'Nenhum owner ativo para receber o alerta.');
    return { sent: false, reason: 'no_owner' };
  }
  // Os clientes que o texto cita ainda existem (revisão E6, rodada 2, LGPD-ALERTA-TOKENS-EM-VOO;
  // ARQUITETURA §30)? `FOR KEY SHARE` na transação do alerta (`deliverSystemAlert`): uma exclusão
  // definitiva em andamento (que trava o cliente `FOR UPDATE` antes de apagar as notificações) é
  // esperada, e a linha que ela apagou não volta — o alerta montado com as contas lidas antes dela
  // não sai (`stale`, sem pegar a trava). A exclusão que chega depois espera este alerta confirmar e
  // apaga a notificação dele; o e-mail, se entrar na fila depois da limpeza, o worker descarta.
  const citedClients = [...new Set(alert.clientUlids ?? [])];
  if (citedClients.length > 0) {
    const found = await db
      .select({ ulid: clients.ulid })
      .from(clients)
      .where(and(tenantScope(systemContext(), clients.id), inArray(clients.ulid, citedClients)))
      .for('key share');
    if (found.length < citedClients.length) {
      log.info(
        { kind: alert.kind },
        'Alerta não enviado: um cliente citado foi excluído de vez enquanto ele era montado; o próximo batimento avisa só das contas que ficaram.',
      );
      return { sent: false, reason: 'stale' };
    }
  }
  const redis = getRedis();
  await whenRedisReady(redis);
  const acquired = await redis.set(
    systemAlertCooldownKey(alert.kind),
    options.lockValue ?? toLaravelIso8601(now),
    'EX',
    SYSTEM_ALERT_COOLDOWN_HOURS * 3600,
    'NX',
  );
  if (acquired !== 'OK') {
    log.info(
      { kind: alert.kind },
      `Alerta "${alert.kind}" já enviado nas últimas ${SYSTEM_ALERT_COOLDOWN_HOURS}h; não repetido.`,
    );
    return { sent: false, reason: 'cooldown' };
  }
  const url = `${getEnv().APP_URL}${CLIENT_ROUTES.settings}`;
  const clientUlids =
    alert.clientUlids !== undefined && alert.clientUlids.length > 0 ? [...alert.clientUlids] : null;
  for (const owner of owners) {
    // `created_at` = o instante gravado na trava (`now`): a exclusão de um cliente citado reconhece
    // a notificação do alerta que segura a trava e só solta essa (LGPD-ALERTA-TRAVA-DUPLICA, §30).
    await insertNotification(
      db,
      NotificationType.SystemAlert,
      owner.id,
      {
        tipo: 'alerta_sistema',
        alerta: alert.kind,
        titulo: alert.title,
        mensagem: alert.message,
        url,
        ...(clientUlids === null ? {} : { client_ulids: clientUlids }),
      },
      { createdAt: now },
    );
    outbox.add('system-alert', owner.email, {
      title: alert.title,
      message: alert.message,
      action: alert.action,
      url,
      ...(clientUlids === null ? {} : { clientUlids }),
    });
  }
  return { sent: true, recipients: owners.length };
}

/** Apaga a trava só se ela ainda guarda o valor desta execução (nunca a de outra). */
const RELEASE_COOLDOWN_SCRIPT = `
if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end
return 0`;

/** Prazo para soltar a trava (espera da conexão + comando): o batimento não pendura. */
const RELEASE_TIMEOUT_MS = 1_500;

/**
 * Solta a trava de 12 h do tipo se o valor ainda for `lockValue` (compare-and-delete atômico).
 * Devolve se apagou. Lança com o Redis fora (quem chama decide o que registrar).
 */
export async function releaseSystemAlertCooldown(
  kind: SystemAlertKind,
  lockValue: string,
): Promise<boolean> {
  const deadline = Date.now() + RELEASE_TIMEOUT_MS;
  const redis = getRedis();
  await whenRedisReady(redis, RELEASE_TIMEOUT_MS);
  const deleted = await withTimeout(
    redis.eval(RELEASE_COOLDOWN_SCRIPT, 1, systemAlertCooldownKey(kind), lockValue),
    Math.max(1, deadline - Date.now()),
  );
  return deleted === 1;
}

/**
 * `notifySystemAlert` numa transação própria, com uma trava de valor único. Se a transação não
 * comita (o banco recusa a linha em `notifications`, a conexão cai no meio), nenhuma linha fica
 * e a trava que **esta** chamada pegou é solta: o alerta que não saiu não vira "já enviado nas
 * últimas 12 h" no batimento seguinte, que manda de novo. Os e-mails ficam no `outbox` (quem
 * chama faz o `flush` só depois de voltar sem erro). Relança o erro original.
 */
export async function deliverSystemAlert(
  outbox: MailOutbox,
  alert: SystemAlertText,
  now: Date = new Date(),
): Promise<SystemAlertResult> {
  const lockValue = `${toLaravelIso8601(now)} ${randomUUID()}`;
  try {
    return await withTransaction((tx) => notifySystemAlert(tx, outbox, alert, now, { lockValue }));
  } catch (error) {
    try {
      await releaseSystemAlertCooldown(alert.kind, lockValue);
    } catch (releaseError) {
      log.warn(
        { err: releaseError, kind: alert.kind },
        'A trava do alerta que não saiu não foi solta; o próximo deste tipo só sai depois dela vencer.',
      );
    }
    throw error;
  }
}
