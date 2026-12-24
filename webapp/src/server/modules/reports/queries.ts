import 'server-only';
import { and, desc, eq, gte, inArray, or } from 'drizzle-orm';
import type { RequestContext } from '@/server/authz/context';
import { clientPolicy, reportPolicy } from '@/server/authz/policies';
import { assertCan, can } from '@/server/authz/policy';
import { tenantScope } from '@/server/authz/tenancy';
import { type DbOrTx, getDb } from '@/server/db/client';
import { clients, ReportRequestStatus, reportRequests, reports } from '@/server/db/schema';
import { NotFoundError } from '@/server/lib/errors';
import { isUlid } from '@/server/lib/ulid';
import {
  type ClientRow,
  displayTimezone,
  findClientByUlid,
} from '@/server/modules/clients/queries';
import { reportRecipients } from '@/server/modules/notifications/recipients';
import { reportFilename } from '@/server/modules/notifications/reports';
import { getStorage, type StoredFileInfo } from '@/server/storage';
import {
  type AgencyReportsSectionView,
  type PortalReportsSectionView,
  REPORT_PDF_ROUTES,
  type ReportListItemView,
  type ReportListView,
} from '@/shared/report-view';
import { formatDateTimeIn } from '@/shared/rules/datetime';
import {
  humanReportSize,
  isStaleReportRequest,
  REPORT_FAILURE_VISIBLE_MS,
  REPORT_LIST_LIMIT,
  REPORT_MESSAGES,
  reportMonthLabel,
  reportMonthOf,
  reportMonthOptions,
  reportSentNote,
} from '@/shared/rules/reports';

/**
 * Leituras do PDF (a seção "Relatórios em PDF" do `MetricsDashboard`, o
 * `ReportDownloadController` e a lista que a agência confere durante a geração;
 * ARQUITETURA §28). Toda consulta passa pelo `tenantScope` de quem pede e filtra o cliente
 * (METRICAS-113); o relatório pelo ULID carrega sem escopo e a negativa vem da policy (403).
 */

type ListClient = Pick<ClientRow, 'id' | 'timezone'>;

/**
 * A lista do cliente: os 12 meses mais recentes com relatório (METRICAS-066) e, na agência, o que
 * está sendo gerado ou falhou há pouco, no máximo 12 itens no total. Um item por mês: pendente → "Gerando…" (com o PDF
 * anterior ainda disponível, se houver); falha mais nova que o arquivo → a mensagem; senão o
 * relatório pronto. Pendente velho demais aparece como falho ("interrompida"), e a tela para de
 * conferir.
 */
export async function listClientReports(
  ctx: RequestContext,
  client: ListClient,
  options: { includeRequests: boolean; now?: Date; db?: DbOrTx },
): Promise<ReportListView> {
  const db = options.db ?? getDb();
  const now = options.now ?? new Date();
  const timeZone = displayTimezone(client.timezone);
  const rows = await db
    .select({
      ulid: reports.ulid,
      periodStart: reports.periodStart,
      sizeBytes: reports.sizeBytes,
      generatedAt: reports.generatedAt,
      sentAt: reports.sentAt,
    })
    .from(reports)
    .where(and(tenantScope(ctx, reports.clientId), eq(reports.clientId, client.id)))
    .orderBy(desc(reports.periodStart), desc(reports.id))
    .limit(REPORT_LIST_LIMIT);
  const requests = options.includeRequests
    ? await db
        .select()
        .from(reportRequests)
        .where(
          and(
            tenantScope(ctx, reportRequests.clientId),
            eq(reportRequests.clientId, client.id),
            or(
              eq(reportRequests.status, ReportRequestStatus.Pending),
              gte(reportRequests.updatedAt, new Date(now.getTime() - REPORT_FAILURE_VISIBLE_MS)),
            ),
          ),
        )
        .orderBy(desc(reportRequests.createdAt), desc(reportRequests.id))
    : [];

  const byMonth = new Map<string, ReportListItemView>();
  const readyAt = new Map<string, Date>();
  for (const row of rows) {
    const month = reportMonthOf(row.periodStart);
    if (byMonth.has(month)) {
      continue;
    }
    readyAt.set(month, row.generatedAt);
    byMonth.set(month, {
      month,
      label: reportMonthLabel(month),
      state: 'ready',
      detail: `${REPORT_MESSAGES.generatedAt(formatDateTimeIn(row.generatedAt, timeZone))}${reportSentNote(row.sentAt, row.generatedAt)}`,
      downloadHref: REPORT_PDF_ROUTES.download(row.ulid),
      sizeLabel: humanReportSize(row.sizeBytes),
    });
  }
  const seen = new Set<string>();
  for (const request of requests) {
    const month = reportMonthOf(request.periodStart);
    if (seen.has(month)) {
      continue;
    }
    seen.add(month);
    const ready = byMonth.get(month);
    const stale =
      request.status === ReportRequestStatus.Pending && isStaleReportRequest(request, now);
    if (request.status === ReportRequestStatus.Pending && !stale) {
      byMonth.set(month, {
        month,
        label: reportMonthLabel(month),
        state: 'generating',
        detail: REPORT_MESSAGES.generating,
        downloadHref: ready?.downloadHref ?? null,
        sizeLabel: ready?.sizeLabel ?? null,
      });
      continue;
    }
    const failedAt = request.finishedAt ?? request.updatedAt;
    const readyTime = readyAt.get(month);
    if (readyTime !== undefined && readyTime.getTime() >= failedAt.getTime() && !stale) {
      continue;
    }
    byMonth.set(month, {
      month,
      label: reportMonthLabel(month),
      state: 'failed',
      detail: stale
        ? REPORT_MESSAGES.interrupted
        : (request.errorMessage ?? REPORT_MESSAGES.generateFailed),
      downloadHref: ready?.downloadHref ?? null,
      sizeLabel: ready?.sizeLabel ?? null,
    });
  }
  // Os pedidos entram por cima do mês deles; a lista continua com no máximo 12 meses. O mês de
  // um "Gerar PDF" está sempre entre eles: as opções são o mês corrente e os 11 anteriores.
  const items = [...byMonth.values()]
    .sort((a, b) => b.month.localeCompare(a.month))
    .slice(0, REPORT_LIST_LIMIT);
  const pending = items.some((item) => item.state === 'generating');
  return { items, pending, asOf: now.toISOString() };
}

/** A seção da agência: o formulário (quem pode gerar), as 12 opções de mês e a lista. */
export async function agencyReportsSection(
  ctx: RequestContext,
  client: Pick<ClientRow, 'id' | 'ulid' | 'timezone'>,
  now: Date = new Date(),
): Promise<AgencyReportsSectionView> {
  return {
    clientUlid: client.ulid,
    canGenerate: can(ctx, reportPolicy, 'create'),
    monthOptions: reportMonthOptions(now, displayTimezone(client.timezone)),
    list: await listClientReports(ctx, client, { includeRequests: true, now }),
  };
}

/**
 * A seção do portal: só os PDFs prontos, sem nada técnico. O vazio promete o e-mail só a quem o
 * recebe (`reportRecipients`); o visualizador lê que o relatório fica guardado ali.
 */
export async function portalReportsSection(
  ctx: RequestContext,
  client: Pick<ClientRow, 'id' | 'timezone'>,
  now: Date = new Date(),
): Promise<PortalReportsSectionView> {
  const list = await listClientReports(ctx, client, { includeRequests: false, now });
  const userId = ctx.user?.id;
  const receives =
    userId !== undefined &&
    (await reportRecipients(getDb(), client.id)).some((person) => person.id === userId);
  return {
    list,
    emptyText: receives ? REPORT_MESSAGES.emptyPortal : REPORT_MESSAGES.emptyPortalNoEmail,
  };
}

/**
 * A lista que a agência confere enquanto um PDF é gerado (GET da seção): `view` no cliente e
 * `viewAny` em Report, como a página.
 */
export async function pollClientReports(
  ctx: RequestContext,
  clientUlid: string,
  now: Date = new Date(),
): Promise<ReportListView> {
  assertCan(ctx, reportPolicy, 'viewAny');
  const client = await findClientByUlid(clientUlid);
  assertCan(ctx, clientPolicy, 'view', client);
  return listClientReports(ctx, client, { includeRequests: true, now });
}

export interface ReportDownload {
  relativePath: string;
  info: StoredFileInfo;
  filename: string;
}

/** Relatório inexistente (ou do cliente arquivado): 404 com a mensagem da página. */
export class ReportNotFoundError extends NotFoundError {
  constructor(readonly reason: 'missing' | 'file_missing') {
    super(
      reason === 'file_missing'
        ? REPORT_MESSAGES.fileMissing
        : 'Este relatório não existe ou não está mais disponível.',
    );
  }
}

/**
 * O PDF para baixar (`ReportDownloadController`, METRICAS-108, METRICAS-151): pelo ULID sem
 * escopo; inexistente, malformado ou de cliente arquivado → 404; a policy decide (`view` no
 * relatório: o cliente do próprio relatório e a agência que o alcança; outro cliente → 403);
 * arquivo sumido do disco → 404 com "O arquivo deste relatório não está mais no servidor. Gere-o
 * de novo." (METRICAS-082, METRICAS-253).
 */
export async function resolveReportDownload(
  ctx: RequestContext,
  reportUlid: string,
): Promise<ReportDownload> {
  if (!isUlid(reportUlid)) {
    throw new ReportNotFoundError('missing');
  }
  const [row] = await getDb()
    .select({
      clientId: reports.clientId,
      path: reports.path,
      periodStart: reports.periodStart,
      clientName: clients.name,
      clientDeletedAt: clients.deletedAt,
    })
    .from(reports)
    .innerJoin(clients, eq(clients.id, reports.clientId))
    .where(eq(reports.ulid, reportUlid))
    .limit(1);
  if (row === undefined || row.clientDeletedAt !== null) {
    throw new ReportNotFoundError('missing');
  }
  assertCan(ctx, reportPolicy, 'view', { clientId: row.clientId });
  let info: StoredFileInfo | null = null;
  try {
    info = await getStorage().stat(row.path);
  } catch {
    info = null;
  }
  if (info === null) {
    throw new ReportNotFoundError('file_missing');
  }
  return {
    relativePath: row.path,
    info,
    filename: reportFilename(row.periodStart, row.clientName),
  };
}

/** Os relatórios de clientes (para a exclusão LGPD do D3 apagar os arquivos). */
export async function reportPathsOfClients(
  clientIds: readonly number[],
  db: DbOrTx = getDb(),
): Promise<string[]> {
  if (clientIds.length === 0) {
    return [];
  }
  const rows = await db
    .select({ path: reports.path })
    .from(reports)
    .where(inArray(reports.clientId, [...clientIds]));
  return rows.map((row) => row.path);
}
