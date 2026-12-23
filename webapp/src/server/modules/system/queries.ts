import 'server-only';
import type { RequestContext } from '@/server/authz/context';
import { settingPolicy, systemHeartbeatPolicy } from '@/server/authz/policies';
import { can } from '@/server/authz/policy';
import { formatDateTime, formatTime, resolveTimeZone } from '@/server/lib/dates';
import { instagramEnabled } from '@/server/lib/features';
import { createLogger } from '@/server/lib/logger';
import { readCommercialHealth } from '@/server/modules/commercial/health';
import { readFinanceHealth } from '@/server/modules/finance/health';
import { readGalleryHealth } from '@/server/modules/galleries/health';
import {
  CLI_RUN,
  restoreListArg,
  restoreListState,
  shellArg,
} from '@/server/modules/publishing/restore-list';
import { COMMERCIAL_HEALTH_TEXT } from '@/shared/rules/commercial/routines';
import {
  FINANCE_HEALTH_TEXT,
  financeDivergenceCount,
  financeRoutineState,
} from '@/shared/rules/finance-health';
import { INSTAGRAM_MODE_TEXT, INSTAGRAM_ROUTINES } from '@/shared/rules/instagram-mode';
import { daysUntilTokenExpires } from '@/shared/rules/integrations';
import {
  backupCountLabel,
  backupSizeLabel,
  backupsUnreadableLabel,
  type DiskTone,
  diskTone,
  diskUsageHint,
  diskUsedPercent,
  failedJobMeta,
  GALLERY_HEALTH_TEXT,
  isBackupStale,
  isHeartbeatStale,
  lastBackupLabel,
  SYSTEM_HEALTH_TEXT,
  storedZipsLabel,
  stuckProofsLabel,
  TOKEN_PANEL_DAYS,
  tokenDueLabel,
} from '@/shared/rules/system-health';
import { listBackups } from './backups';
import { readStorageDisk } from './disk';
import { readQueueHealth } from './failed-jobs';
import { connectedAccountsExpiringWithin, readHeartbeat } from './heartbeat';

/**
 * O que a seção "Saúde do sistema" de Configurações mostra (o Blade do `AgencySettings`;
 * ARQUITETURA §29), mais a publicação suspensa pela lista do `posts:before-restore` (§32). Datas no fuso de **quem abriu** (o `display_datetime($x, auth()->user())` do
 * Laravel: `users.timezone`, senão o padrão da agência), porque a tela é da agência e não de um
 * cliente. A tela não se atualiza sozinha (CLIENTES-277): os números são os de quando abriu ou
 * da última ação.
 *
 * Cada fonte tem prazo e falha sozinha: a fila (Redis) e a pasta de backups (disco) que não
 * respondem aparecem como "indisponível" com o que fazer, sem derrubar a página.
 */

export interface HealthHeartbeatView {
  /** "HH:mm" ou "nunca". */
  value: string;
  /** Data e hora completas ou "o agendador nunca rodou". */
  hint: string;
  /**
   * `ok`, `stopped` (o último batimento passou de 20 min) ou `never` (nenhum batimento ainda:
   * instalação nova ou worker subindo; aviso próprio, sem o "há mais de 20 minutos").
   */
  state: 'ok' | 'stopped' | 'never';
}

export interface HealthQueueView {
  available: boolean;
  failedTotal: number | null;
  waiting: number | null;
  failed: Array<{ ref: string; name: string; meta: string; error: string }>;
}

export interface HealthTokensView {
  count: number;
  accounts: Array<{ ulid: string; handle: string; clientName: string | null; due: string }>;
}

/**
 * A publicação automática (`INSTAGRAM_ENABLED`, Fase 1, ARQUITETURA §34). Ligada, nada muda na
 * tela. Desligada, as rotinas do Instagram aparecem como "Desligada (publicação automática
 * desligada)" — de propósito, não "nunca executado" nem "parado" — e o cartão dos tokens diz
 * "Desligada" em vez de contar contas que ninguém mais renova.
 */
export type HealthAutomaticPublishingView =
  | { enabled: true }
  | { enabled: false; routines: Array<{ id: string; label: string; status: string }> };

export type HealthBackupsView =
  | {
      status: 'ok';
      last: { text: string; stale: boolean } | null;
      count: string;
      files: Array<{ name: string; size: string; href: string }>;
    }
  | { status: 'missing' | 'unreadable'; message: string };

/**
 * A publicação suspensa pela lista do `posts:before-restore` (ARQUITETURA §32): `ok`, ou o motivo
 * (`pending`, `invalid`) com o texto e o comando a rodar no servidor.
 */
export type HealthPublishingView =
  | { state: 'ok' }
  | { state: 'pending' | 'invalid'; text: string; command: string };

/**
 * A linha "Galerias" (Fase 2, ESPEC A.17): prévias que esperam há mais de 15 min (amarelo acima
 * de 0) e os .zip guardados. `available: false` se a consulta falhou (a página não cai).
 */
export type HealthGalleriesView =
  | { available: true; stuckProofs: number; stuckText: string; zipsText: string }
  | { available: false; message: string };

/**
 * A linha "Documentos comerciais" (Fase 3, ESPEC A.17; passo C8): PDFs com falha e presos
 * (`pending` há mais de 10 min; amarelo acima de 0, com "Gerar PDF de novo") e a última execução
 * das rotinas `expirar-orcamentos` e `lembrar-comercial` ("nunca executado" antes da primeira).
 * `available: false` se a consulta falhou (a página não cai).
 */
export type HealthCommercialView =
  | {
      available: true;
      failedPdfs: number;
      stuckPdfs: number;
      failedText: string;
      stuckText: string;
      routines: Array<{ id: string; label: string; value: string; hint: string; never: boolean }>;
    }
  | { available: false; message: string };

/**
 * A linha "Rotina do financeiro" (Fase 4, ESPEC A.17 e H.8; passo F4-9): o batimento `financeiro`
 * (atenção com mais de 26 h; "ainda não rodou neste servidor" antes da primeira execução, sem
 * alarme) e, quando a última conferência achou divergência, "Inconsistência no financeiro: …".
 * `available: false` se a consulta falhou (a página não cai).
 */
export type HealthFinanceView =
  | {
      available: true;
      state: 'ok' | 'stale' | 'never';
      value: string;
      /** O resumo da última execução (só contagens), ou quando ela roda (nunca rodou). */
      hint: string;
      /** O aviso de atenção (`stale`); `null` nos outros estados. */
      warning: string | null;
      /** "Inconsistência no financeiro: …" (a última conferência achou divergência); senão `null`. */
      divergence: string | null;
    }
  | { available: false; message: string };

/**
 * "Espaço em disco" do volume do `STORAGE_PATH` (Fase 2, ESPEC A.17): porcentagem usada com a cor
 * (amarelo ≥ 80%, vermelho ≥ 90%) e "{usado} usados de {total}"; `null` no valor ("indisponível")
 * se o `statfs` falhar.
 */
export interface HealthDiskView {
  value: string | null;
  percent: number | null;
  tone: DiskTone | 'default';
  hint: string;
}

const log = createLogger({ component: 'system-health' });

export interface SystemHealthPanel {
  /** Vem primeiro: com a publicação suspensa, nada sai, por mais que o resto esteja verde. */
  publishing: HealthPublishingView;
  automaticPublishing: HealthAutomaticPublishingView;
  heartbeat: HealthHeartbeatView;
  queue: HealthQueueView;
  tokens: HealthTokensView;
  galleries: HealthGalleriesView;
  /** Fase 3 (passo C8). */
  commercial: HealthCommercialView;
  /** Fase 4 (passo F4-9). */
  finance: HealthFinanceView;
  disk: HealthDiskView;
  /** Só para quem tem `viewAny` em Setting (no Laravel, a mesma tela; aqui conferido à parte). */
  backups: HealthBackupsView | null;
  canRetry: boolean;
}

/** Endereço do download (só o nome, já conferido pela allowlist). */
export function backupDownloadHref(name: string): string {
  return `/painel/configuracoes/backups/${encodeURIComponent(name)}`;
}

/**
 * Lê tudo da seção. `null` para quem não pode ver a saúde (`SystemHeartbeatPolicy::viewAny`:
 * agência com `settings.manage`); a página já exige `viewAny` em Setting, que é a mesma regra.
 */
export async function getSystemHealthPanel(
  ctx: RequestContext,
  now: Date = new Date(),
): Promise<SystemHealthPanel | null> {
  if (!can(ctx, systemHeartbeatPolicy, 'viewAny')) {
    return null;
  }
  const timeZone = resolveTimeZone(ctx.user?.timezone);
  const canSeeBackups = can(ctx, settingPolicy, 'viewAny');
  const automatic = instagramEnabled();
  const [
    beat,
    queue,
    accounts,
    backups,
    restoreList,
    galleryHealth,
    diskUsage,
    commercialHealth,
    financeHealth,
  ] = await Promise.all([
    readHeartbeat(),
    readQueueHealth(),
    automatic ? connectedAccountsExpiringWithin(ctx, TOKEN_PANEL_DAYS, now) : Promise.resolve([]),
    canSeeBackups ? listBackups(ctx) : Promise.resolve(null),
    restoreListState(),
    readGalleryHealth(ctx, now).catch((error: unknown) => {
      log.warn({ err: error }, 'Saúde do sistema: não foi possível ler as galerias');
      return null;
    }),
    readStorageDisk(),
    readCommercialHealth(now).catch((error: unknown) => {
      log.warn({ err: error }, 'Saúde do sistema: não foi possível ler os documentos comerciais');
      return null;
    }),
    readFinanceHealth().catch((error: unknown) => {
      log.warn({ err: error }, 'Saúde do sistema: não foi possível ler a rotina do financeiro');
      return 'unavailable' as const;
    }),
  ]);

  const publishing: HealthPublishingView =
    restoreList.kind === 'pending'
      ? {
          state: 'pending',
          text: SYSTEM_HEALTH_TEXT.publishingPendingText(restoreList.list.pointLabel),
          command: `${CLI_RUN} posts:after-restore --desde=${shellArg(restoreListArg(restoreList.list))}`,
        }
      : restoreList.kind === 'invalid'
        ? {
            state: 'invalid',
            text: SYSTEM_HEALTH_TEXT.publishingInvalidText,
            command: `${CLI_RUN} posts:due`,
          }
        : { state: 'ok' };

  const lastRunAt = beat?.lastRunAt ?? null;
  const heartbeat: HealthHeartbeatView = {
    value: lastRunAt === null ? SYSTEM_HEALTH_TEXT.heartbeatNever : formatTime(lastRunAt, timeZone),
    hint:
      lastRunAt === null
        ? SYSTEM_HEALTH_TEXT.heartbeatNeverHint
        : formatDateTime(lastRunAt, timeZone),
    state: lastRunAt === null ? 'never' : isHeartbeatStale(lastRunAt, now) ? 'stopped' : 'ok',
  };

  const queueView: HealthQueueView =
    queue.status === 'ok'
      ? {
          available: true,
          failedTotal: queue.failedTotal,
          waiting: queue.waiting,
          failed: queue.failed.map((job) => ({
            ref: job.ref,
            name: job.name,
            meta: failedJobMeta(formatDateTime(job.failedAt, timeZone), job.queue),
            error: job.error,
          })),
        }
      : { available: false, failedTotal: null, waiting: null, failed: [] };

  const tokens: HealthTokensView = {
    count: accounts.length,
    accounts: accounts.map((account) => ({
      ulid: account.ulid,
      handle: account.handle,
      clientName: account.clientName,
      due: tokenDueLabel(daysUntilTokenExpires(account.tokenExpiresAt, now)),
    })),
  };

  const galleriesView: HealthGalleriesView =
    galleryHealth === null
      ? { available: false, message: GALLERY_HEALTH_TEXT.galleriesUnavailable }
      : {
          available: true,
          stuckProofs: galleryHealth.stuckProofs,
          stuckText: stuckProofsLabel(galleryHealth.stuckProofs),
          zipsText: storedZipsLabel(galleryHealth.storedZips, galleryHealth.storedZipBytes),
        };

  const routineLine = (id: string, label: string, at: Date | null) => ({
    id,
    label,
    value:
      at === null
        ? COMMERCIAL_HEALTH_TEXT.neverRun
        : COMMERCIAL_HEALTH_TEXT.lastRun(formatDateTime(at, timeZone)),
    hint: at === null ? COMMERCIAL_HEALTH_TEXT.neverRunHint : '',
    never: at === null,
  });
  const commercialView: HealthCommercialView =
    commercialHealth === null
      ? { available: false, message: COMMERCIAL_HEALTH_TEXT.unavailable }
      : {
          available: true,
          failedPdfs: commercialHealth.failedPdfs,
          stuckPdfs: commercialHealth.stuckPdfs,
          failedText: COMMERCIAL_HEALTH_TEXT.failedLabel(commercialHealth.failedPdfs),
          stuckText: COMMERCIAL_HEALTH_TEXT.stuckLabel(commercialHealth.stuckPdfs),
          routines: [
            routineLine(
              'expirar-orcamentos',
              COMMERCIAL_HEALTH_TEXT.expireLabel,
              commercialHealth.expireLastRunAt,
            ),
            routineLine(
              'lembrar-comercial',
              COMMERCIAL_HEALTH_TEXT.remindLabel,
              commercialHealth.remindLastRunAt,
            ),
          ],
        };

  const financeLastRunAt =
    financeHealth === 'unavailable' ? null : (financeHealth?.lastRunAt ?? null);
  const financeState = financeRoutineState(financeLastRunAt, now);
  const financeDivergences =
    financeHealth === 'unavailable' || financeHealth === null
      ? null
      : financeDivergenceCount(financeHealth.lastStatus, financeHealth.lastMessage);
  const financeView: HealthFinanceView =
    financeHealth === 'unavailable'
      ? { available: false, message: FINANCE_HEALTH_TEXT.unavailable }
      : financeLastRunAt === null
        ? {
            available: true,
            state: 'never',
            value: FINANCE_HEALTH_TEXT.neverRun,
            hint: FINANCE_HEALTH_TEXT.neverRunHint,
            warning: null,
            divergence: null,
          }
        : {
            available: true,
            state: financeState,
            value: FINANCE_HEALTH_TEXT.lastRun(formatDateTime(financeLastRunAt, timeZone)),
            hint: financeHealth?.lastMessage ?? '',
            warning:
              financeState === 'stale'
                ? FINANCE_HEALTH_TEXT.stale(formatDateTime(financeLastRunAt, timeZone), CLI_RUN)
                : null,
            divergence:
              financeDivergences === null
                ? null
                : FINANCE_HEALTH_TEXT.divergence(financeDivergences, CLI_RUN),
          };

  const diskPercent = diskUsage === null ? null : diskUsedPercent(diskUsage);
  const disk: HealthDiskView =
    diskUsage === null || diskPercent === null
      ? {
          value: null,
          percent: null,
          tone: 'default',
          hint: GALLERY_HEALTH_TEXT.diskUnavailableHint,
        }
      : {
          value: `${diskPercent}%`,
          percent: diskPercent,
          tone: diskTone(diskPercent),
          hint: diskUsageHint(diskUsage),
        };

  let backupsView: HealthBackupsView | null = null;
  if (backups !== null) {
    if (backups.status === 'ok') {
      const newest = backups.files[0];
      backupsView = {
        status: 'ok',
        last:
          newest === undefined
            ? null
            : {
                text: lastBackupLabel(
                  formatDateTime(newest.modifiedAt, timeZone),
                  isBackupStale(newest.modifiedAt, now),
                ),
                stale: isBackupStale(newest.modifiedAt, now),
              },
        count: backupCountLabel(backups.total),
        files: backups.files.map((file) => ({
          name: file.name,
          size: backupSizeLabel(file.bytes),
          href: backupDownloadHref(file.name),
        })),
      };
    } else if (backups.status === 'missing') {
      backupsView = { status: 'missing', message: SYSTEM_HEALTH_TEXT.backupsMissing };
    } else {
      backupsView = { status: 'unreadable', message: backupsUnreadableLabel(backups.reason) };
    }
  }

  return {
    publishing,
    automaticPublishing: automatic
      ? { enabled: true }
      : {
          enabled: false,
          routines: INSTAGRAM_ROUTINES.map((routine) => ({
            id: routine.id,
            label: routine.label,
            status: INSTAGRAM_MODE_TEXT.routineOff,
          })),
        },
    heartbeat,
    queue: queueView,
    tokens,
    galleries: galleriesView,
    commercial: commercialView,
    finance: financeView,
    disk,
    backups: backupsView,
    canRetry: can(ctx, settingPolicy, 'create'),
  };
}
