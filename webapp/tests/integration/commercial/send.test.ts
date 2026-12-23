import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getDb } from '@/server/db/client';
import {
  commercialEvents,
  commercialLinks,
  commercialSettings,
  quotes,
  quoteVersions,
} from '@/server/db/schema';
import { getQueue, JobName, QueueName } from '@/server/jobs/queues';
import { ConflictError, ValidationError } from '@/server/lib/errors';
import { logger } from '@/server/lib/logger';
import { reissueQuoteLink, revokeQuoteLink } from '@/server/modules/commercial/actions/quote-links';
import { registerReportedAcceptance } from '@/server/modules/commercial/actions/reported-acceptance';
import {
  renderCommercialPdf,
  reopenFailedCommercialPdf,
  resolveQuoteVersionPdf,
} from '@/server/modules/commercial/pdf-job';
import { openQuoteLink } from '@/server/modules/commercial/public-quote';
import { PdfRenderError, setPdfRenderer } from '@/server/modules/reports/pdf';
import {
  CommercialEventType,
  CommercialPdfStatus,
  QuoteStatus,
  QuoteVersionStatus,
} from '@/shared/enums';
import { COMMERCIAL_MESSAGES } from '@/shared/rules/commercial/messages';
import { QUOTE_BLOCKER_MESSAGES } from '@/shared/rules/commercial/quote-blockers';
import { QUOTE_FLOW_MESSAGES } from '@/shared/rules/commercial/quote-flow';
import { resetDb, resetRedis } from '../../helpers/db';
import { obliterateQueues } from '../../helpers/failed-jobs';
import { useInlineMail } from '../../helpers/mail';
import { setupTemporaryStorage } from '../../helpers/media';
import { resetFakeRequest } from '../../helpers/next';
import {
  ANA,
  draftQuote,
  quoteWorld,
  sendDraft,
  sentQuote,
  tokenOf,
} from '../../helpers/quote-flow';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);

/**
 * Orçamento pela agência (ESPEC-FASES-2-4, A.7, A.8, G.2.2 e G.5.3; passo C5): rascunho, bloqueios,
 * envio com número por último (sem buraco na corrida nem no rollback), congelamento, links,
 * revisão, descarte, cancelamento, aceite informado sem anexo e o PDF da versão pelo job.
 */

setupTemporaryStorage('rj-orcamento-envio-');

const FAKE_PDF = Buffer.from('%PDF-1.7\n% recjota teste\n%%EOF\n');

function numberOf(row: { numberYear: number | null; numberSeq: number | null }): number {
  return Number(row.numberSeq);
}

describe('rascunho e envio', () => {
  useInlineMail();

  beforeEach(async () => {
    await resetDb();
    await resetRedis();
    await obliterateQueues([QueueName.Mail, QueueName.Reports]);
    resetFakeRequest();
  });

  afterEach(() => {
    setPdfRenderer(null);
  });

  it('envio congela a versão, numera, emite um link por destinatário e enfileira o PDF', async () => {
    const world = await quoteWorld();
    const { quote, version, sent, tokens } = await sentQuote(world);

    expect(sent.number).toMatch(/^\d{4}\/\d+$/);
    expect(sent.recipients).toHaveLength(1);
    expect(sent.recipients[0]?.whatsAppUrl).toContain('wa.me');
    const [frozen] = await getDb()
      .select()
      .from(quoteVersions)
      .where(eq(quoteVersions.id, version.id));
    expect(frozen?.status).toBe(QuoteVersionStatus.Sent);
    expect(frozen?.frozenAt).not.toBeNull();
    expect(frozen?.contentSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(frozen?.pdfStatus).toBe(CommercialPdfStatus.Pending);
    const links = await getDb()
      .select()
      .from(commercialLinks)
      .where(eq(commercialLinks.quoteId, quote.id));
    expect(links).toHaveLength(1);
    expect(links[0]?.tokenHash).not.toBe(tokens[0]);
    const jobs = await getQueue(QueueName.Reports).getJobs(['waiting', 'prioritized', 'delayed']);
    expect(jobs.some((job) => job.name === JobName.RenderCommercialPdf)).toBe(true);
    const types = (
      await getDb().select().from(commercialEvents).where(eq(commercialEvents.quoteId, quote.id))
    ).map((event) => event.type);
    expect(types).toEqual(
      expect.arrayContaining([
        CommercialEventType.QuoteVersionFrozen,
        CommercialEventType.QuoteSent,
        CommercialEventType.QuoteLinkIssued,
      ]),
    );
  });

  it('com a contratada incompleta (CNPJ inválido) o envio é bloqueado com a lista e não gasta número', async () => {
    const world = await quoteWorld();
    await getDb().update(commercialSettings).set({ contractorDocument: '41882106000147' });
    const draft = await draftQuote(world.client.id);
    const error = await sendDraft(world.ownerCtx, draft).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ValidationError);
    expect((error as ValidationError).message).toBe(QUOTE_FLOW_MESSAGES.blocked);
    const [still] = await getDb().select().from(quotes).where(eq(quotes.id, draft.quote.id));
    expect(still?.numberSeq).toBeNull();
  });

  it('com o CNPJ da contratada em branco (as configurações nascem assim) o envio é bloqueado no campo contratada, sem número, link nem evento', async () => {
    const world = await quoteWorld();
    // 1) Linha salva com o CNPJ em branco; 2) linha ainda não criada (os padrões, sem CNPJ).
    for (const setup of [
      () => getDb().update(commercialSettings).set({ contractorDocument: '' }),
      () => getDb().delete(commercialSettings),
    ]) {
      await setup();
      const draft = await draftQuote(world.client.id);
      const error = await sendDraft(world.ownerCtx, draft).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(ValidationError);
      expect((error as ValidationError).message).toBe(QUOTE_FLOW_MESSAGES.blocked);
      expect((error as ValidationError).fieldErrors.contratada).toEqual([
        QUOTE_BLOCKER_MESSAGES.contratada('CNPJ'),
      ]);
      const [still] = await getDb().select().from(quotes).where(eq(quotes.id, draft.quote.id));
      expect(still?.numberSeq).toBeNull();
      const [version] = await getDb()
        .select()
        .from(quoteVersions)
        .where(eq(quoteVersions.id, draft.version.id));
      expect(version?.status).toBe(QuoteVersionStatus.Draft);
      expect(
        await getDb()
          .select()
          .from(commercialLinks)
          .where(eq(commercialLinks.quoteId, draft.quote.id)),
      ).toHaveLength(0);
      const events = await getDb()
        .select()
        .from(commercialEvents)
        .where(eq(commercialEvents.quoteId, draft.quote.id));
      expect(events.map((event) => event.type)).not.toContain(CommercialEventType.QuoteSent);
    }
  });

  it('dois envios ao mesmo tempo ganham N e N+1; o envio que falha depois (versão velha) não deixa buraco', async () => {
    const world = await quoteWorld();
    const a = await draftQuote(world.client.id);
    const b = await draftQuote(world.client.id);
    const c = await draftQuote(world.client.id);

    await Promise.all([sendDraft(world.ownerCtx, a), sendDraft(world.ownerCtx, b)]);
    await expect(
      sendDraft(world.ownerCtx, {
        ...c,
        version: { ...c.version, lockVersion: c.version.lockVersion + 7 },
      }),
    ).rejects.toBeInstanceOf(ConflictError);
    await sendDraft(world.ownerCtx, c);

    const rows = await getDb().select().from(quotes);
    const numbers = rows.map(numberOf).sort((x, y) => x - y);
    expect(numbers).toHaveLength(3);
    expect(numbers[1]).toBe((numbers[0] as number) + 1);
    expect(numbers[2]).toBe((numbers[0] as number) + 2);
  });

  it('reenviar o link derruba o anterior do mesmo e-mail; revogar mostra "desativado"', async () => {
    const world = await quoteWorld();
    const { quote, tokens } = await sentQuote(world);
    const [link] = await getDb()
      .select()
      .from(commercialLinks)
      .where(eq(commercialLinks.quoteId, quote.id));

    const reissued = await reissueQuoteLink(world.ownerCtx, { linkUlid: link?.ulid });
    expect((await openQuoteLink(tokens[0] as string)).state).toBe('revoked');
    const fresh = tokenOf(reissued.url);
    expect((await openQuoteLink(fresh)).state).toBe('open');

    await revokeQuoteLink(world.ownerCtx, { linkUlid: reissued.linkUlid });
    expect((await openQuoteLink(fresh)).state).toBe('revoked');
    await expect(
      revokeQuoteLink(world.ownerCtx, { linkUlid: reissued.linkUlid }),
    ).rejects.toBeInstanceOf(ConflictError);
  });

  it('aceite informado sem o anexo responde 422 e não muda o orçamento', async () => {
    const world = await quoteWorld();
    const { quote, version } = await sentQuote(world);
    const error = await registerReportedAcceptance(world.ownerCtx, {
      quoteUlid: quote.ulid,
      versionUlid: version.ulid,
      signerName: ANA.name,
      signerDocument: '52998224725',
      signerRole: 'Sócia',
      acceptedAtLocal: '2026-12-20T10:00',
      channel: 'whatsapp',
      note: '',
      evidenceUploadUlid: '01J0000000000000000000000A',
    }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ValidationError);
    const [after] = await getDb().select().from(quotes).where(eq(quotes.id, quote.id));
    expect(after?.status).toBe(QuoteStatus.Sent);
  });
});

describe('PDF da versão (job render-commercial-pdf)', () => {
  useInlineMail();

  beforeEach(async () => {
    await resetDb();
    await resetRedis();
    await obliterateQueues([QueueName.Mail, QueueName.Reports]);
    resetFakeRequest();
  });

  afterEach(() => {
    setPdfRenderer(null);
  });

  it('antes do job o download responde 409 "sendo gerado"; o job grava caminho e hash uma vez só', async () => {
    const world = await quoteWorld();
    const { quote, version } = await sentQuote(world);
    await expect(resolveQuoteVersionPdf(world.ownerCtx, quote.ulid, '1')).rejects.toThrow(
      COMMERCIAL_MESSAGES.quote.pdfNotReady,
    );

    setPdfRenderer({ render: async () => ({ pdf: FAKE_PDF, blockedRequests: [] }) });
    await renderCommercialPdf({ kind: 'quote_version', id: version.id }, logger);
    await renderCommercialPdf({ kind: 'quote_version', id: version.id }, logger);
    const [ready] = await getDb()
      .select()
      .from(quoteVersions)
      .where(eq(quoteVersions.id, version.id));
    expect(ready?.pdfStatus).toBe(CommercialPdfStatus.Ready);
    expect(ready?.pdfPath).toMatch(/\.pdf$/);
    expect(ready?.pdfSha256).toMatch(/^[0-9a-f]{64}$/);

    const file = await resolveQuoteVersionPdf(world.ownerCtx, quote.ulid, '1');
    expect(file.filename).toContain('.pdf');
    await expect(resolveQuoteVersionPdf(world.ownerCtx, quote.ulid, '9')).rejects.toThrow(
      QUOTE_FLOW_MESSAGES.versionNotFound,
    );
  });

  it('Chromium falhou: marca failed (409 com "Gerar PDF de novo"); "Tentar de novo" reabre e o próximo job resolve', async () => {
    const world = await quoteWorld();
    const { quote, version } = await sentQuote(world);
    setPdfRenderer({
      render: async () => {
        throw new PdfRenderError('launch', 'navegador não abriu');
      },
    });
    await expect(
      renderCommercialPdf({ kind: 'quote_version', id: version.id }, logger),
    ).rejects.toBeInstanceOf(PdfRenderError);
    const [failed] = await getDb()
      .select()
      .from(quoteVersions)
      .where(eq(quoteVersions.id, version.id));
    expect(failed?.pdfStatus).toBe(CommercialPdfStatus.Failed);
    await expect(resolveQuoteVersionPdf(world.ownerCtx, quote.ulid, '1')).rejects.toThrow(
      COMMERCIAL_MESSAGES.quote.pdfFailed,
    );

    expect(await reopenFailedCommercialPdf({ kind: 'quote_version', id: version.id })).toBe(
      'reopened',
    );
    setPdfRenderer({ render: async () => ({ pdf: FAKE_PDF, blockedRequests: [] }) });
    await renderCommercialPdf({ kind: 'quote_version', id: version.id }, logger);
    expect(await reopenFailedCommercialPdf({ kind: 'quote_version', id: version.id })).toBe(
      'resolved',
    );
    const events = await getDb()
      .select()
      .from(commercialEvents)
      .where(and(eq(commercialEvents.quoteId, quote.id)));
    expect(events.length).toBeGreaterThan(0);
  });
});
