import 'server-only';
import {
  EXPIRE_QUOTES_PATTERN,
  EXPIRE_QUOTES_SCHEDULER_ID,
  REMIND_COMMERCIAL_PATTERN,
  REMIND_COMMERCIAL_SCHEDULER_ID,
} from '../../shared/rules/commercial/routines';
import {
  FINANCE_REMINDERS_PATTERN,
  FINANCE_REMINDERS_SCHEDULER_ID,
} from '../../shared/rules/finance-charge';
import {
  FINANCE_DAILY_PATTERN,
  FINANCE_DAILY_SCHEDULER_ID,
} from '../../shared/rules/finance-daily';
import { routinesForInstagramMode } from '../../shared/rules/instagram-mode';
import { HEARTBEAT_PATTERN } from '../../shared/rules/system-health';
import type { Logger } from '../lib/logger';
import {
  DEFAULT_JOB_OPTIONS,
  getQueue,
  JobName,
  type JobPayload,
  jobDefinitions,
  parseJobPayload,
  QUEUE_NAMES,
  type QueueName,
} from './queues';

/**
 * Agendamentos (equivalente ao routes/console.php do Laravel), em UTC.
 * Lista declarativa: o worker sincroniza no start — cria/atualiza os daqui e
 * remove do Redis os que saíram da lista. Ver docs/ARQUITETURA.md, seção 6.
 */

export type SchedulerDefinition<N extends JobName = JobName> = {
  /** Nome estável do agendamento (ex.: 'despachar-publicacoes'). */
  id: string;
  job: N;
  payload: JobPayload<N>;
  description: string;
} & ({ pattern: string; every?: never } | { every: number; pattern?: never });

/** Ajuda a tipar o payload de acordo com o job. */
export function defineScheduler<N extends JobName>(
  definition: SchedulerDefinition<N>,
): SchedulerDefinition {
  return definition as unknown as SchedulerDefinition;
}

/**
 * Todos os agendamentos declarados (o contrato das rotinas). O worker registra
 * `activeSchedulers(schedulers, INSTAGRAM_ENABLED)`: sem a publicação automática, as rotinas
 * do Instagram ficam de fora (ARQUITETURA §34).
 */
export const schedulers: SchedulerDefinition[] = [
  defineScheduler({
    id: 'lembrar-aprovacoes',
    job: JobName.RemindPendingApprovals,
    payload: { hours: 24 },
    pattern: '0 * * * *',
    description:
      'De hora em hora: lembrete único aos aprovadores dos pedidos com prazo nas próximas 24 h (link novo e e-mail "Faltam poucas horas").',
  }),
  defineScheduler({
    id: 'limpar-temporarios',
    job: JobName.CleanupTempMedia,
    payload: {},
    pattern: '0 * * * *',
    description:
      'De hora em hora: apaga de STORAGE_PATH/tmp os temporários sem mudança há 6 h e reenfileira as mídias que ficaram sem miniatura.',
  }),
  defineScheduler({
    id: 'renovar-tokens',
    job: JobName.RefreshSocialTokens,
    payload: {},
    pattern: '0 3 * * *',
    description:
      'Diário 03:00 UTC: renova os tokens do Instagram que vencem em até 10 dias (com ao menos 24 h de idade); erro permanente marca a conta como expirada e avisa os gestores.',
  }),
  defineScheduler({
    id: 'renovar-tokens-nuvem',
    job: JobName.RefreshCloudTokens,
    payload: {},
    pattern: '20 3 * * *',
    description:
      'Diário 03:20 UTC: renova os tokens das conexões do Google Drive e do OneDrive; acesso perdido marca a conexão como expirada e avisa os gestores ("Reconecte a nuvem").',
  }),
  defineScheduler({
    id: 'despachar-publicacoes',
    job: JobName.DispatchDuePosts,
    payload: {},
    pattern: '* * * * *',
    description:
      'A cada minuto: enfileira a publicação dos posts aprovados/agendados cuja hora chegou, cujo retry venceu ou que ficaram presos (até 20, uma passada por vez).',
  }),
  defineScheduler({
    id: 'checar-containers',
    job: JobName.CheckContainers,
    payload: {},
    pattern: '* * * * *',
    description:
      'A cada minuto: reenfileira a checagem de status dos containers do Instagram vencida há 1 min ou mais (rede de segurança do polling) e retoma a publicação presa depois do media_publish.',
  }),
  defineScheduler({
    id: 'limpar-logs',
    job: JobName.CleanupLogs,
    payload: {},
    pattern: '50 2 * * *',
    description:
      'Diário 02:50 UTC: apaga, em lotes, o log de publicação (publish_logs) com mais de 90 dias, a auditoria (activity_log) com mais de 365 dias e os pedidos de PDF falhos com mais de 7 dias.',
  }),
  defineScheduler({
    id: 'batimento',
    job: JobName.Heartbeat,
    payload: {},
    pattern: HEARTBEAT_PATTERN,
    description:
      'A cada 5 min: grava o batimento do worker (system_heartbeats, linha "scheduler") e avisa os owners, no máximo uma vez a cada 12 h por tipo, de worker parado, jobs falhados desde o batimento anterior e tokens do Instagram vencendo em até 3 dias.',
  }),
  defineScheduler({
    id: 'coletar-metricas-contas',
    job: JobName.DispatchAccountMetrics,
    payload: {},
    pattern: '10 4 * * *',
    description:
      'Diário 04:10 UTC (o horário do Laravel): enfileira a coleta das métricas de ontem (UTC) de cada conta do Instagram conectada, um job por conta.',
  }),
  defineScheduler({
    id: 'coletar-metricas-posts',
    job: JobName.DispatchPostMetrics,
    payload: {},
    pattern: '40 4 * * *',
    description:
      'Diário 04:40 UTC (o horário do Laravel): enfileira a coleta das métricas dos posts publicados nos últimos 30 dias, até 200 por execução, um job por post.',
  }),
  defineScheduler({
    id: 'relatorios-mensais',
    job: JobName.SendMonthlyReports,
    payload: {},
    pattern: '0 9 1 * *',
    description:
      'Dia 1 às 09:00 UTC (06:00 em Brasília, o horário do Laravel): gera o PDF do mês anterior de cada cliente ativo com conta social e envia por e-mail aos administradores do cliente e gestores vinculados, um job por cliente; o mês já enviado fica de fora.',
  }),
  defineScheduler({
    id: 'limpar-sessoes',
    job: JobName.PurgeExpiredSessions,
    payload: {},
    pattern: '40 2 * * *',
    description:
      'Diário 02:40 UTC: apaga as sessões vencidas (e, em cascata, as inscrições de avisos presas a elas).',
  }),
  // Galerias (ESPEC-FASES-2-4, A.11 e F.7): fora de `INSTAGRAM_ROUTINES` (rodam com a publicação
  // automática desligada) e paradas enquanto a lista do `posts:before-restore` estiver pendente.
  defineScheduler({
    id: 'galerias-rotina',
    job: JobName.GalleryRoutines,
    payload: {},
    pattern: '25 * * * *',
    description:
      'De hora em hora (minuto 25): lembretes do prazo de escolha (3 dias antes, no dia e 2 dias depois, às 09:00 do cliente), aviso à equipe do prazo vencido, avisos de validade (7 dias e 1 dia antes), encerra as galerias vencidas, expira os .zip vencidos e reenfileira as prévias presas há mais de 15 min. Pula enquanto a lista do posts:before-restore estiver pendente ou ilegível.',
  }),
  defineScheduler({
    id: 'galerias-limpeza',
    job: JobName.GalleryCleanup,
    payload: {},
    pattern: '40 3 * * *',
    description:
      'Diário 03:40 UTC: apaga as prévias (prova e grade) das galerias encerradas há mais de 90 dias, a trilha das galerias com mais de 365 dias (PIN errado e link bloqueado, 90), as pastas de galeria sem registro e os .zip sem pedido ativo. Pula enquanto a lista do posts:before-restore estiver pendente ou ilegível.',
  }),
  // Financeiro (ESPEC-FASES-2-4, A.11 e H.8; passo F4-5): fora de `INSTAGRAM_ROUTINES` e parado
  // enquanto a lista do `posts:before-restore` estiver pendente ou ilegível.
  defineScheduler({
    id: FINANCE_DAILY_SCHEDULER_ID,
    job: JobName.RunFinanceDaily,
    payload: {},
    pattern: FINANCE_DAILY_PATTERN,
    description:
      'Diário 09:17 UTC (06:17 em Recife): gera as parcelas dos fees mensais ativos (2 meses à frente, um fee por transação), avisa reajuste e fim dos fees 30 dias antes (uma vez só), confere o financeiro (recebimentos, situações e numeração) e grava o batimento "financeiro". Uma execução por vez (a mesma trava do cli finance:daily); pula enquanto a lista do posts:before-restore estiver pendente ou ilegível.',
  }),
  // Comercial (ESPEC-FASES-2-4, A.11 e G.7; passo C8): fora de `INSTAGRAM_ROUTINES` e parados
  // enquanto a lista do `posts:before-restore` estiver pendente ou ilegível.
  defineScheduler({
    id: EXPIRE_QUOTES_SCHEDULER_ID,
    job: JobName.ExpireQuotes,
    payload: {},
    pattern: EXPIRE_QUOTES_PATTERN,
    description:
      'De hora em hora (minuto 7): vence os orçamentos enviados cuja validade passou (lotes de 200, um por transação, pulando o que está travado), grava o evento quote.expired e avisa a equipe ("O orçamento 2026/113 venceu sem resposta."). Pula enquanto a lista do posts:before-restore estiver pendente ou ilegível.',
  }),
  defineScheduler({
    id: REMIND_COMMERCIAL_SCHEDULER_ID,
    job: JobName.RemindCommercial,
    payload: {},
    pattern: REMIND_COMMERCIAL_PATTERN,
    description:
      'Diário 12:20 UTC (09:20 em Recife): lembra o orçamento 3 dias antes do vencimento e no último dia, e o contrato ao contratante 3 e 7 dias depois de chegar a vez dele; cada lembrete leva link novo (revoga o anterior do mesmo e-mail) e o estágio é gravado antes do e-mail. Pula enquanto a lista do posts:before-restore estiver pendente ou ilegível.',
  }),
  // Cobrança (ESPEC-FASES-2-4, A.11 e H.8; decisão F-D20; passo F4-6): fora de
  // `INSTAGRAM_ROUTINES` e parada enquanto a lista do `posts:before-restore` estiver pendente ou
  // ilegível (a rotina emite links).
  defineScheduler({
    id: FINANCE_REMINDERS_SCHEDULER_ID,
    job: JobName.DispatchFinanceReminders,
    payload: {},
    pattern: FINANCE_REMINDERS_PATTERN,
    description:
      'Diário 12:10 UTC (09:10 em Recife): lembretes de cobrança por e-mail 3 dias antes, no dia, 3 e 10 dias depois do vencimento (os ligados em Configurações › Financeiro), com 2 dias de atraso aceito; cada lembrete leva um link novo e revoga só o link de lembrete anterior do título. Só a receber em aberto, de cliente ativo, com e-mail e lembretes ligados no perfil e sem pausa. Um envio por estágio e vencimento (reivindicado no histórico de cobrança); pula enquanto a lista do posts:before-restore estiver pendente ou ilegível.',
  }),
];

/**
 * As rotinas que o worker registra conforme `INSTAGRAM_ENABLED` (Fase 1; ARQUITETURA §34):
 * com a publicação automática desligada, as de `INSTAGRAM_ROUTINES` (despacho, containers,
 * tokens do Instagram, métricas e relatório mensal) ficam de fora, e o `syncSchedulers` as tira
 * do Redis se já estavam lá. `schedulers` continua sendo a lista completa (o contrato que os
 * testes de cada rotina e o da limpeza da LGPD conferem).
 */
export function activeSchedulers(
  definitions: readonly SchedulerDefinition[],
  instagramEnabled: boolean,
): SchedulerDefinition[] {
  return routinesForInstagramMode(definitions, instagramEnabled);
}

export interface SyncResult {
  upserted: string[];
  removed: string[];
}

/** Cria/atualiza os agendamentos declarados e remove os órfãos, em todas as filas. */
export async function syncSchedulers(
  definitions: readonly SchedulerDefinition[] = schedulers,
  log?: Logger,
): Promise<SyncResult> {
  const ids = new Set<string>();
  for (const definition of definitions) {
    if (ids.has(definition.id)) {
      throw new Error(`Agendamento duplicado: "${definition.id}".`);
    }
    ids.add(definition.id);
  }

  const wanted = new Map<QueueName, SchedulerDefinition[]>();
  for (const definition of definitions) {
    const queue = jobDefinitions[definition.job].queue;
    wanted.set(queue, [...(wanted.get(queue) ?? []), definition]);
  }

  const result: SyncResult = { upserted: [], removed: [] };
  for (const queueName of QUEUE_NAMES) {
    const queue = getQueue(queueName);
    const desired = wanted.get(queueName) ?? [];
    const desiredIds = new Set(desired.map((definition) => definition.id));

    for (const existing of await queue.getJobSchedulers()) {
      const existingId = existing.id ?? existing.key;
      if (!desiredIds.has(existingId)) {
        await queue.removeJobScheduler(existingId);
        result.removed.push(existingId);
      }
    }

    for (const definition of desired) {
      const repeat =
        definition.pattern !== undefined
          ? { pattern: definition.pattern, tz: 'UTC' }
          : { every: definition.every };
      await queue.upsertJobScheduler(definition.id, repeat, {
        name: definition.job,
        data: parseJobPayload(definition.job, definition.payload),
        opts: {
          attempts: DEFAULT_JOB_OPTIONS.attempts,
          removeOnComplete: DEFAULT_JOB_OPTIONS.removeOnComplete,
          removeOnFail: DEFAULT_JOB_OPTIONS.removeOnFail,
        },
      });
      result.upserted.push(definition.id);
    }
  }

  log?.info(result, 'Agendamentos sincronizados');
  return result;
}
