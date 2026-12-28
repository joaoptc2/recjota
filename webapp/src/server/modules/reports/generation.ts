import 'server-only';
import { randomBytes } from 'node:crypto';
import { and, asc, eq, inArray, isNotNull, isNull } from 'drizzle-orm';
import { systemContext } from '@/server/authz/context';
import { tenantScope } from '@/server/authz/tenancy';
import { getDb, withTransaction } from '@/server/db/client';
import {
  clients,
  mediaAssets,
  postMedia,
  posts,
  ReportRequestStatus,
  reportRequests,
  reports,
} from '@/server/db/schema';
import type { JobData, JobName } from '@/server/jobs/queues';
import type { Logger } from '@/server/lib/logger';
import { newUlid } from '@/server/lib/ulid';
import { getAgencyBranding } from '@/server/mail/branding';
import { displayTimezone } from '@/server/modules/clients/queries';
import { MailOutbox } from '@/server/modules/notifications/outbox';
import { notifyMonthlyReportReady } from '@/server/modules/notifications/reports';
import { resolvePrimaryColor } from '@/server/modules/shell/queries';
import { getStorage } from '@/server/storage';
import { localMonthWindow } from '@/shared/rules/metrics';
import { REPORT_MESSAGES, reportPeriodOf } from '@/shared/rules/reports';
import { computeMetricsSummary } from '../metrics/summary';
import { buildMonthlyReportPage } from './html';
import { getPdfRenderer, PdfRenderError, type PdfRenderer } from './pdf';
import {
  findMonthReport,
  lockReportMonth,
  markRequestFailed,
  openReportRequest,
  type ReportRequestRow,
} from './records';

/**
 * Job `generate-monthly-report` (fila `reports`, um por vez; `GenerateMonthlyReportJob` +
 * `MonthlyReportBuilder` do Laravel, METRICAS-051 a METRICAS-056, METRICAS-165, METRICAS-166,
 * METRICAS-269; ARQUITETURA §28). Contexto de sistema explícito. Etapas:
 *
 * 1. Assume o pedido (`report_requests`), que precisa estar pendente; sem pedido no payload (a CLI
 *    do D4), abre um. Pedido que já não está pendente (falho por velho, apagado com o cliente)
 *    não roda.
 * 2. Cliente inexistente ou arquivado → o pedido falha com a mensagem e o job termina (no Laravel,
 *    o `find` sem o arquivado). Status e contas não são conferidos de novo (METRICAS-270).
 * 3. Envio já feito no mês (`sent_at`) → nada a gerar nem a enviar: reexecução não duplica.
 * 4. Resumo do mês do calendário do cliente, marca da agência salva (também no worker,
 *    METRICAS-221), logo e miniaturas em `data:` → HTML → PDF pelo Chromium (fora de transação).
 * 5. Grava o arquivo novo (`clients/{id}/relatorios/{AAAA-MM}-{12 aleatórios}.pdf`, METRICAS-055);
 *    falha de disco é falha de geração (METRICAS-296).
 * 6. Numa transação travada por cliente e mês: o cliente continua ativo e o pedido continua
 *    pendente (relido com `send` e quem pediu: o envio do dia 1 pode ter ligado o envio durante a
 *    impressão); o relatório do mês é atualizado no lugar (ou criado; METRICAS-054, METRICAS-209:
 *    `sent_at` fica), o pedido sai e, com envio, os avisos entram no outbox e `sent_at` é marcado
 *    (METRICAS-210). Depois do commit: o arquivo antigo sai (METRICAS-269) e o outbox é esvaziado;
 *    se os e-mails não entraram na fila, `sent_at` volta a nulo (uma nova execução manda).
 *
 * Falha do Chromium, do prazo, do disco ou da gravação no banco (o arquivo novo é apagado) marca o
 * pedido como falho com a mensagem acionável,
 * registra o motivo no log (sem conteúdo do relatório nem segredo) e relança: o job fica falho no
 * BullMQ (uma tentativa, METRICAS-213), para a saúde do sistema do passo D3 ver.
 */

export type GenerationOutcome =
  | 'generated'
  | 'sent'
  | 'no_recipients'
  | 'already_sent'
  | 'skipped'
  | 'client_unavailable'
  | 'superseded';

export interface GenerationDeps {
  logger: Logger;
  now?: () => Date;
  renderer?: PdfRenderer;
}

/** Tamanho máximo de uma imagem embutida (logo, miniatura): acima, fica de fora. */
export const EMBEDDED_IMAGE_MAX_BYTES = 2 * 1024 * 1024;

const IMAGE_MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
};

/**
 * Arquivo de imagem de `STORAGE_PATH` como `data:` (METRICAS-053): ausente, grande demais, fora da
 * pasta ou de extensão desconhecida → `null` (o PDF segue sem ela, METRICAS-231).
 */
export async function imageDataUri(
  relativePath: string | null,
  logger: Logger,
  maxBytes = EMBEDDED_IMAGE_MAX_BYTES,
): Promise<string | null> {
  if (relativePath === null || relativePath === '') {
    return null;
  }
  const mime = IMAGE_MIME[relativePath.split('.').pop()?.toLowerCase() ?? ''];
  if (mime === undefined) {
    return null;
  }
  try {
    const storage = getStorage();
    const info = await storage.stat(relativePath);
    if (info === null || info.size === 0 || info.size > maxBytes) {
      return null;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of storage.createReadStream(relativePath)) {
      chunks.push(chunk as Buffer);
    }
    return `data:${mime};base64,${Buffer.concat(chunks).toString('base64')}`;
  } catch (error) {
    logger.warn({ err: error }, 'Relatório mensal: imagem não embutida (arquivo ilegível).');
    return null;
  }
}

/** A miniatura da primeira mídia (por posição) de cada post do ranking. */
async function thumbnailsOf(
  postUlids: readonly string[],
  logger: Logger,
): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  if (postUlids.length === 0) {
    return map;
  }
  const rows = await getDb()
    .select({ ulid: posts.ulid, thumb: mediaAssets.localThumbPath })
    .from(postMedia)
    .innerJoin(posts, eq(posts.id, postMedia.postId))
    .innerJoin(mediaAssets, eq(mediaAssets.id, postMedia.mediaAssetId))
    .where(
      and(
        tenantScope(systemContext(), posts.clientId),
        inArray(posts.ulid, [...postUlids]),
        isNull(mediaAssets.deletedAt),
      ),
    )
    .orderBy(asc(postMedia.postId), asc(postMedia.position), asc(postMedia.id));
  const first = new Map<string, string | null>();
  for (const row of rows) {
    if (!first.has(row.ulid)) {
      first.set(row.ulid, row.thumb);
    }
  }
  for (const [ulid, path] of first) {
    const uri = await imageDataUri(path, logger, 512 * 1024);
    if (uri !== null) {
      map.set(ulid, uri);
    }
  }
  return map;
}

function newReportPath(clientId: number, month: string): string {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
  const random = [...randomBytes(12)].map((byte) => alphabet[byte % alphabet.length]).join('');
  return `clients/${clientId}/relatorios/${month}-${random}.pdf`;
}

async function claimRequest(
  data: JobData<typeof JobName.GenerateMonthlyReport>,
  now: Date,
): Promise<ReportRequestRow | null> {
  let requestId = data.requestId;
  if (requestId === null) {
    requestId = await withTransaction(async (tx) => {
      await lockReportMonth(tx, data.clientId, data.month);
      const opened = await openReportRequest(tx, {
        clientId: data.clientId,
        month: data.month,
        requestedBy: data.generatedBy,
        send: data.send,
        now,
      });
      return opened.request.id;
    });
  }
  const [claimed] = await getDb()
    .update(reportRequests)
    .set({ startedAt: now, updatedAt: now })
    .where(
      and(eq(reportRequests.id, requestId), eq(reportRequests.status, ReportRequestStatus.Pending)),
    )
    .returning();
  return claimed ?? null;
}

async function failRequest(requestId: number, message: string, now: Date): Promise<void> {
  await withTransaction((tx) => markRequestFailed(tx, requestId, message, now));
}

export async function runGenerateMonthlyReport(
  data: JobData<typeof JobName.GenerateMonthlyReport>,
  deps: GenerationDeps,
): Promise<GenerationOutcome> {
  const clock = deps.now ?? (() => new Date());
  const log = deps.logger;
  const month = data.month;
  const request = await claimRequest(data, clock());
  if (request === null) {
    log.info({ client_id: data.clientId, mes: month }, 'Relatório mensal: pedido já resolvido');
    return 'skipped';
  }

  const [client] = await getDb()
    .select()
    .from(clients)
    .where(and(tenantScope(systemContext(), clients.id), eq(clients.id, request.clientId)))
    .limit(1);
  if (client === undefined || client.deletedAt !== null) {
    await failRequest(request.id, REPORT_MESSAGES.clientArchived, clock());
    log.info({ client_id: request.clientId, mes: month }, 'Relatório mensal: cliente indisponível');
    return 'client_unavailable';
  }

  // Envio já feito no mês: nada a gerar (o `send` daqui é o do pedido assumido; o que vale para os
  // avisos é o relido na gravação, que o envio do dia 1 pode ter ligado enquanto o PDF saía).
  if (request.send) {
    const existing = await findMonthReport(getDb(), client.id, month);
    if (existing?.sentAt != null) {
      await getDb().delete(reportRequests).where(eq(reportRequests.id, request.id));
      log.info({ client_id: client.id, mes: month }, 'Relatório mensal já enviado neste mês');
      return 'already_sent';
    }
  }

  const timeZone = displayTimezone(client.timezone);
  const window = localMonthWindow(month, timeZone);
  let pdf: Buffer;
  try {
    const summary = await computeMetricsSummary(
      systemContext(),
      client.id,
      window.from,
      window.to,
      getDb(),
      { timeZone, window },
    );
    const branding = await getAgencyBranding();
    const page = buildMonthlyReportPage({
      clientName: client.name,
      month,
      timeZone,
      summary,
      primaryColor: resolvePrimaryColor(client.brandColors?.primary, branding.primaryColor),
      logoDataUri: await imageDataUri(client.logoPath, log),
      agencyName: branding.name,
      generatedAt: clock(),
      thumbnails: await thumbnailsOf(
        summary.topPosts.map((post) => post.ulid),
        log,
      ),
    });
    const rendered = await (deps.renderer ?? getPdfRenderer()).render({
      html: page.html,
      footerHtml: page.footerHtml,
    });
    if (rendered.blockedRequests.length > 0) {
      log.warn(
        { client_id: client.id, mes: month, bloqueadas: rendered.blockedRequests.length },
        'Relatório mensal: a página tentou buscar recursos na rede (bloqueados)',
      );
    }
    if (rendered.pdf.subarray(0, 4).toString('latin1') !== '%PDF') {
      throw new PdfRenderError('render', 'O Chromium não devolveu um PDF.');
    }
    pdf = rendered.pdf;
  } catch (error) {
    await failRequest(request.id, REPORT_MESSAGES.generateFailed, clock());
    log.error(
      {
        client_id: client.id,
        mes: month,
        motivo: error instanceof PdfRenderError ? error.kind : 'erro',
        err: error,
      },
      'Relatório mensal: não foi possível gerar o PDF',
    );
    throw error;
  }

  const storage = getStorage();
  const path = newReportPath(client.id, month);
  try {
    await storage.write(path, pdf);
  } catch (error) {
    await failRequest(request.id, REPORT_MESSAGES.generateFailed, clock());
    log.error(
      { client_id: client.id, mes: month, err: error },
      'Relatório mensal: o PDF não foi gravado no disco',
    );
    throw error;
  }

  const outbox = new MailOutbox();
  const now = clock();
  const { periodStart, periodEnd } = reportPeriodOf(month);
  let result: SaveResult;
  try {
    result = await saveGeneratedReport({
      clientId: client.id,
      month,
      requestId: request.id,
      path,
      sizeBytes: pdf.length,
      periodStart,
      periodEnd,
      now,
      outbox,
      logger: log,
    });
  } catch (error) {
    // O banco recusou a gravação (queda, trava, restrição): nada foi gravado. O arquivo novo sai e
    // o pedido diz o que fazer, como nas outras falhas (sem ficar "Gerando…" até virar interrompido).
    await storage.delete(path).catch(() => undefined);
    await failRequest(request.id, REPORT_MESSAGES.generateFailed, clock()).catch(() => undefined);
    log.error(
      { client_id: client.id, mes: month, err: error },
      'Relatório mensal: o PDF não foi gravado no banco',
    );
    throw error;
  }

  if (result.kind !== 'saved') {
    await storage.delete(path);
    log.info(
      { client_id: client.id, mes: month, resultado: result.kind },
      'Relatório mensal: PDF descartado',
    );
    return result.kind;
  }
  if (result.oldPath !== null && result.oldPath !== path) {
    await storage.delete(result.oldPath);
  }
  log.info({ client_id: client.id, mes: month, bytes: pdf.length }, 'Relatório mensal gerado');
  if (!result.send) {
    return 'generated';
  }
  if (result.recipients === 0) {
    return 'no_recipients';
  }
  const flushed = await outbox.flush();
  if (flushed.mails.queued === 0 && flushed.mails.failed > 0) {
    // Nenhum e-mail entrou na fila: o envio não aconteceu, e uma nova execução deve mandar.
    await getDb()
      .update(reports)
      .set({ sentAt: null })
      .where(and(eq(reports.id, result.reportId), isNotNull(reports.sentAt)));
    log.error(
      { client_id: client.id, mes: month, falharam: flushed.mails.failed },
      'Relatório mensal: os e-mails não entraram na fila; o envio fica para uma nova execução',
    );
    return 'generated';
  }
  return 'sent';
}

type SaveResult =
  | { kind: 'superseded' | 'client_unavailable' | 'already_sent' }
  | { kind: 'saved'; reportId: number; oldPath: string | null; recipients: number; send: boolean };

/**
 * A gravação, numa transação travada por cliente e mês (etapa 6). O `send` e quem pediu são
 * **relidos da linha travada do pedido**, não do payload nem do que foi lido ao assumir: o envio
 * do dia 1 que encontra o pedido do "Gerar PDF" já em impressão liga o `send` e este job manda o
 * e-mail (METRICAS-166, METRICAS-280); quem pediu e foi apagado de vez sai como nulo.
 */
async function saveGeneratedReport(input: {
  clientId: number;
  month: string;
  requestId: number;
  path: string;
  sizeBytes: number;
  periodStart: string;
  periodEnd: string;
  now: Date;
  outbox: MailOutbox;
  logger: Logger;
}): Promise<SaveResult> {
  const { clientId, month, path, periodStart, periodEnd, now, outbox } = input;
  return withTransaction(async (tx) => {
    await lockReportMonth(tx, clientId, month);
    const [current] = await tx
      .select({ deletedAt: clients.deletedAt })
      .from(clients)
      .where(and(tenantScope(systemContext(), clients.id), eq(clients.id, clientId)))
      .for('key share')
      .limit(1);
    const [stillPending] = await tx
      .select({
        id: reportRequests.id,
        send: reportRequests.send,
        requestedBy: reportRequests.requestedBy,
      })
      .from(reportRequests)
      .where(
        and(
          eq(reportRequests.id, input.requestId),
          eq(reportRequests.status, ReportRequestStatus.Pending),
        ),
      )
      .for('update')
      .limit(1);
    if (stillPending === undefined) {
      return { kind: 'superseded' as const };
    }
    if (current === undefined || current.deletedAt !== null) {
      await markRequestFailed(tx, input.requestId, REPORT_MESSAGES.clientArchived, now);
      return { kind: 'client_unavailable' as const };
    }
    const send = stillPending.send;
    const existing = await findMonthReport(tx, clientId, month, { forUpdate: true });
    if (send && existing?.sentAt != null) {
      await tx.delete(reportRequests).where(eq(reportRequests.id, input.requestId));
      return { kind: 'already_sent' as const };
    }
    const values = {
      periodStart,
      periodEnd,
      path,
      sizeBytes: input.sizeBytes,
      generatedBy: stillPending.requestedBy,
      generatedAt: now,
      updatedAt: now,
    };
    let reportId: number;
    if (existing !== null) {
      await tx.update(reports).set(values).where(eq(reports.id, existing.id));
      reportId = existing.id;
    } else {
      const [inserted] = await tx
        .insert(reports)
        .values({ ...values, ulid: newUlid(), clientId, createdAt: now })
        .returning({ id: reports.id });
      if (inserted === undefined) {
        throw new Error('O relatório não foi gravado.');
      }
      reportId = inserted.id;
    }
    await tx
      .delete(reportRequests)
      .where(
        and(eq(reportRequests.clientId, clientId), eq(reportRequests.periodStart, periodStart)),
      );
    let recipients = 0;
    if (send) {
      recipients = await notifyMonthlyReportReady(tx, outbox, { reportId, logger: input.logger });
      if (recipients > 0) {
        await tx
          .update(reports)
          .set({ sentAt: now })
          .where(and(eq(reports.id, reportId), isNull(reports.sentAt)));
      }
    }
    return {
      kind: 'saved' as const,
      reportId,
      oldPath: existing?.path ?? null,
      recipients,
      send,
    };
  });
}
