import 'server-only';
import type { DbOrTx } from '@/server/db/client';
import { NotificationType } from '@/server/db/schema';
import { getRedis, whenRedisReady } from '@/server/jobs/queues';
import { getEnv } from '@/server/lib/env';
import { createLogger } from '@/server/lib/logger';
import { CLIENT_ROUTES } from '@/shared/panel-notices';
import { toLaravelIso8601 } from '@/shared/rules/datetime';
import type { MailOutbox } from './outbox';
import { activeOwners } from './recipients';
import { insertNotification } from './records';

/**
 * Alerta do sistema para os owners (`SystemAlert` + `SystemHealthcheck`,
 * APROVACAO-180 a APROVACAO-182), pronto para o batimento da Fase D chamar.
 * Cada tipo sai no máximo uma vez a cada 12 h: a trava é um `SET … NX EX` no
 * Redis (o `Cache::add` atômico do Laravel; não há tabela `system_alerts`,
 * ARQUITETURA §3.1). Repetido → não envia e diz por quê; sem owner ativo →
 * aviso no log. Os textos foram reescritos para a VPS (worker e serviços do
 * compose no lugar de hPanel e cron, adaptação 14) e as datas saem em ISO
 * 8601 com o deslocamento (APROVACAO-181).
 */

const log = createLogger({ component: 'notifications' });

export const SYSTEM_ALERT_KINDS = Object.freeze({
  WorkerStopped: 'cron_parado',
  FailedJobs: 'jobs_falhados',
  ExpiringTokens: 'tokens_vencendo',
} as const);
export type SystemAlertKind = (typeof SYSTEM_ALERT_KINDS)[keyof typeof SYSTEM_ALERT_KINDS];

export const SYSTEM_ALERT_COOLDOWN_HOURS = 12;

export interface SystemAlertText {
  kind: SystemAlertKind;
  title: string;
  message: string;
  action: string;
}

/** Batimento anterior com mais de 20 min (o "cron parado" do Laravel, agora o worker). */
export function workerStoppedAlert(previousRunAt: Date | null, now: Date): SystemAlertText {
  const since = previousRunAt === null ? 'sempre' : toLaravelIso8601(previousRunAt);
  return {
    kind: SYSTEM_ALERT_KINDS.WorkerStopped,
    title: 'O agendador do sistema ficou parado',
    message: `O agendador não bateu entre ${since} e ${toLaravelIso8601(now)} (UTC). Nesse intervalo nada foi publicado, renovado ou enviado.`,
    action:
      'Ele voltou a rodar agora, mas confira no servidor se o serviço worker continua no ar ("docker compose ps" e "docker compose logs worker") e se posts agendados nesse intervalo precisam ser reagendados.',
  };
}

/** Jobs que falharam na fila desde o batimento anterior. */
export function failedJobsAlert(count: number): SystemAlertText {
  return {
    kind: SYSTEM_ALERT_KINDS.FailedJobs,
    title: `${count} job(s) da fila falharam`,
    message: `${count} job(s) falharam na fila desde o último batimento. Publicações e e-mails podem ter sido afetados.`,
    action:
      'Abra Configurações → Saúde do sistema para ver o erro de cada um e reenfileirar com "Tentar de novo".',
  };
}

/** Contas conectadas com o token vencendo em até 3 dias (inclusive já vencido). */
export function expiringTokensAlert(
  accounts: ReadonlyArray<{ handle: string; clientName: string | null }>,
): SystemAlertText {
  const list = accounts
    .map((account) => `${account.handle} (${account.clientName ?? 'sem cliente'})`)
    .join(', ');
  return {
    kind: SYSTEM_ALERT_KINDS.ExpiringTokens,
    title: `${accounts.length} conta(s) do Instagram param de publicar em breve`,
    message: `A renovação automática não conseguiu estender o acesso de: ${list}. Quando o token vencer, os posts agendados dessas contas falham.`,
    action:
      'Abra Integrações e clique em "Reconectar" ao lado de cada conta, autorizando com um perfil que administre a conta no Instagram.',
  };
}

export type SystemAlertResult =
  | { sent: true; recipients: number }
  | { sent: false; reason: 'cooldown' | 'no_owner' };

function cooldownKey(kind: SystemAlertKind): string {
  return `${getEnv().REDIS_PREFIX}:system-alert:${kind}`;
}

export async function notifySystemAlert(
  db: DbOrTx,
  outbox: MailOutbox,
  alert: SystemAlertText,
  now: Date = new Date(),
): Promise<SystemAlertResult> {
  const redis = getRedis();
  await whenRedisReady(redis);
  const acquired = await redis.set(
    cooldownKey(alert.kind),
    toLaravelIso8601(now),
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
  const owners = await activeOwners(db);
  if (owners.length === 0) {
    log.warn({ kind: alert.kind }, 'Nenhum owner ativo para receber o alerta.');
    return { sent: false, reason: 'no_owner' };
  }
  const url = `${getEnv().APP_URL}${CLIENT_ROUTES.settings}`;
  for (const owner of owners) {
    await insertNotification(db, NotificationType.SystemAlert, owner.id, {
      tipo: 'alerta_sistema',
      alerta: alert.kind,
      titulo: alert.title,
      mensagem: alert.message,
      url,
    });
    outbox.add('system-alert', owner.email, {
      title: alert.title,
      message: alert.message,
      action: alert.action,
      url,
    });
  }
  return { sent: true, recipients: owners.length };
}
