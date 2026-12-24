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
import { QuoteStatus, QuoteVersionStatus } from '@/shared/enums';
import { resetDb, resetRedis } from '../../helpers/db';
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
});
