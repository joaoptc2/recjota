import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getDb } from '@/server/db/client';
import { quotes } from '@/server/db/schema';
import { QueueName } from '@/server/jobs/queues';
import { ConflictError } from '@/server/lib/errors';
import {
  cancelQuote,
  createQuote,
  discardQuoteDraft,
  reviseQuote,
} from '@/server/modules/commercial/actions/quotes';
import { openQuoteLink } from '@/server/modules/commercial/public-quote';
import { BrDocumentKind, QuoteStatus, QuoteVersionStatus } from '@/shared/enums';
import { createLead } from '../../helpers/commercial';
import { resetDb, resetRedis } from '../../helpers/db';
import { createClient } from '../../helpers/factories';
import { obliterateQueues } from '../../helpers/failed-jobs';
import { useInlineMail } from '../../helpers/mail';
import { setupTemporaryStorage } from '../../helpers/media';
import { resetFakeRequest } from '../../helpers/next';
import { quoteWorld, sentQuote } from '../../helpers/quote-flow';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);

/**
 * Rascunho do orçamento (ESPEC-FASES-2-4, G.2.2 e G.5.3; passo C5): criar com a v1 em rascunho,
 * descartar a v1 nunca enviada (apaga o orçamento), revisão idempotente (o mesmo rascunho volta),
 * descarte da revisão (a versão enviada continua valendo) e cancelamento com o status esperado.
 */

setupTemporaryStorage('rj-orcamento-rascunho-');

describe('rascunho do orçamento', () => {
  useInlineMail();

  beforeEach(async () => {
    await resetDb();
    await resetRedis();
    await obliterateQueues([QueueName.Mail, QueueName.Reports]);
    resetFakeRequest();
  });

  it('cria o orçamento com a v1 em rascunho; descartar a v1 nunca enviada apaga o orçamento', async () => {
    const world = await quoteWorld();
    const created = await createQuote(world.ownerCtx, {
      clientUlid: world.client.ulid,
      title: 'Cobertura do lançamento',
    });
    expect(created.version.status).toBe(QuoteVersionStatus.Draft);
    expect(created.quote.status).toBe(QuoteStatus.Draft);

    const discarded = await discardQuoteDraft(world.ownerCtx, {
      versionUlid: created.version.ulid,
      lockVersion: created.version.lockVersion,
    });
    expect(discarded.deleted).toBe(true);
    expect(await getDb().select().from(quotes).where(eq(quotes.id, created.quote.id))).toHaveLength(
      0,
    );
  });

  it('revisão devolve o mesmo rascunho; descartá-lo mantém a v1 valendo', async () => {
    const world = await quoteWorld();
    const { quote, tokens } = await sentQuote(world);
    const first = await reviseQuote(world.ownerCtx, { quoteUlid: quote.ulid });
    const again = await reviseQuote(world.ownerCtx, { quoteUlid: quote.ulid });
    expect(first.existing).toBe(false);
    expect(again.existing).toBe(true);
    expect(again.version.id).toBe(first.version.id);

    await discardQuoteDraft(world.ownerCtx, {
      versionUlid: first.version.ulid,
      lockVersion: first.version.lockVersion,
    });
    const [after] = await getDb().select().from(quotes).where(eq(quotes.id, quote.id));
    expect(after?.currentVersion).toBe(1);
    expect((await openQuoteLink(tokens[0] as string)).state).toBe('open');
  });

  it('cancelar com o status velho responde 409; cancelar de verdade derruba os links', async () => {
    const world = await quoteWorld();
    const { quote, tokens } = await sentQuote(world);
    await expect(
      cancelQuote(world.ownerCtx, {
        quoteUlid: quote.ulid,
        expectedStatus: QuoteStatus.Draft,
        reason: '',
        notifyRecipients: false,
      }),
    ).rejects.toBeInstanceOf(ConflictError);
    await cancelQuote(world.ownerCtx, {
      quoteUlid: quote.ulid,
      expectedStatus: QuoteStatus.Sent,
      reason: 'Fechou com outra agência.',
      notifyRecipients: false,
    });
    expect((await openQuoteLink(tokens[0] as string)).state).toBe('canceled');
  });

  it('contratante do rascunho: CNPJ primeiro e documento do cliente normalizado (ESPEC-FASE-5, D-D1 e D-D4)', async () => {
    const world = await quoteWorld();
    // Contato sem documento e sem clínica: antes caía em PF; agora começa em "Empresa (CNPJ)".
    const lead = await createLead({ organizationName: null, document: null, documentKind: null });
    const fromLead = await createQuote(world.ownerCtx, { leadUlid: lead.ulid, title: 'Contato' });
    expect(fromLead.version.contratante).toMatchObject({
      kind: BrDocumentKind.Cnpj,
      name: lead.contactName,
      document: null,
      representativeName: lead.contactName,
    });
    // Contato com CPF continua PF.
    const pfLead = await createLead({ document: '12345678909', documentKind: BrDocumentKind.Cpf });
    const fromPfLead = await createQuote(world.ownerCtx, { leadUlid: pfLead.ulid, title: 'PF' });
    expect(fromPfLead.version.contratante).toMatchObject({
      kind: BrDocumentKind.Cpf,
      document: '12345678909',
      representativeName: null,
    });

    // Cliente com CPF gravado formatado (cadastro antigo): o retrato leva o normalizado e o tipo.
    const pf = await createClient({ name: 'Dra. Ana', document: '123.456.789-09' });
    const fromPf = await createQuote(world.ownerCtx, { clientUlid: pf.ulid, title: 'Ensaio' });
    expect(fromPf.version.contratante).toMatchObject({
      kind: BrDocumentKind.Cpf,
      document: '12345678909',
    });
    // Valor antigo que não fecha como CNPJ nem CPF não vai para o orçamento (fica para preencher).
    const legacy = await createClient({ name: 'Antigo', document: 'abc-123' });
    const fromLegacy = await createQuote(world.ownerCtx, {
      clientUlid: legacy.ulid,
      title: 'Velho',
    });
    expect(fromLegacy.version.contratante).toMatchObject({
      kind: BrDocumentKind.Cnpj,
      document: null,
    });
  });
});
