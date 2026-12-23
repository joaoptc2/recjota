import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getDb } from '@/server/db/client';
import { quoteAcceptances, quotes, quoteVersions } from '@/server/db/schema';
import { QueueName } from '@/server/jobs/queues';
import { ConflictError, GoneError } from '@/server/lib/errors';
import { dbClock } from '@/server/lib/evidence';
import { cancelQuote, reviseQuote } from '@/server/modules/commercial/actions/quotes';
import {
  confirmAcceptance,
  openQuoteLink,
  requestAcceptanceCode,
} from '@/server/modules/commercial/public-quote';
import { QuoteStatus, QuoteVersionStatus } from '@/shared/enums';
import { COMMERCIAL_MESSAGES } from '@/shared/rules/commercial/messages';
import { resetDb, resetRedis } from '../../helpers/db';
import { obliterateQueues } from '../../helpers/failed-jobs';
import { useInlineMail } from '../../helpers/mail';
import { setupTemporaryStorage } from '../../helpers/media';
import { resetFakeRequest } from '../../helpers/next';
import {
  ANA,
  BETO,
  forceVersionExpiresAt,
  lastCodeTo,
  pjCodeInput,
  quoteWorld,
  sendDraft,
  sentQuote,
} from '../../helpers/quote-flow';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);

/**
 * Corridas do aceite (ESPEC-FASES-2-4, A.3 e G.5.4; passo C6): tudo se resolve na trava do
 * orçamento (quotes → quote_versions → links → desafio). Quem chega depois relê o estado e recebe
 * 409/410 com o que fazer; nada fica aceito pela metade e nunca há dois aceites.
 */

setupTemporaryStorage('rj-aceite-corridas-');

async function codeRequested(token: string, email = ANA.email, name = ANA.name) {
  const opened = await openQuoteLink(token);
  if (opened.state !== 'open') {
    throw new Error(`Link não está aberto: ${opened.state}`);
  }
  const sent = await requestAcceptanceCode(
    token,
    pjCodeInput(opened.view.contentSha256, { email, name }),
  );
  return { challengeUlid: sent.challengeUlid, code: lastCodeTo(email) };
}

async function acceptanceCount(quoteId: number): Promise<number> {
  return (
    await getDb().select().from(quoteAcceptances).where(eq(quoteAcceptances.quoteId, quoteId))
  ).length;
}

describe('corridas do aceite', () => {
  useInlineMail();

  beforeEach(async () => {
    await resetDb();
    await resetRedis();
    await obliterateQueues([QueueName.Mail, QueueName.Reports]);
    resetFakeRequest();
  });

  it('aceite × revisão em rascunho: o aceite vale e o rascunho da v2 é descartado com aviso', async () => {
    const world = await quoteWorld();
    const { tokens, quote } = await sentQuote(world);
    const token = tokens[0] as string;
    const challenge = await codeRequested(token);
    const revision = await reviseQuote(world.ownerCtx, { quoteUlid: quote.ulid });

    const done = await confirmAcceptance(token, challenge);
    expect(done.discardedDraftVersion).toBe(2);
    const [draft] = await getDb()
      .select()
      .from(quoteVersions)
      .where(eq(quoteVersions.id, revision.version.id));
    expect(draft?.status).toBe(QuoteVersionStatus.Discarded);
    const [after] = await getDb().select().from(quotes).where(eq(quotes.id, quote.id));
    expect(after?.status).toBe(QuoteStatus.Accepted);
    expect(after?.acceptedVersion).toBe(1);
  });

  it('aceite × revisão enviada: a v1 deixou de valer (410) e nada foi aceito', async () => {
    const world = await quoteWorld();
    const { tokens, quote } = await sentQuote(world);
    const token = tokens[0] as string;
    const challenge = await codeRequested(token);
    const revision = await reviseQuote(world.ownerCtx, { quoteUlid: quote.ulid });
    await sendDraft(world.ownerCtx, { quote, version: revision.version });

    const error = await confirmAcceptance(token, challenge).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(GoneError);
    expect((error as GoneError).message).toBe(COMMERCIAL_MESSAGES.publicQuote.superseded);
    expect(await acceptanceCount(quote.id)).toBe(0);
  });

  it('aceite × vencimento às 23:59:59: um milissegundo depois responde 410 "venceu"', async () => {
    const world = await quoteWorld();
    const { tokens, quote, version } = await sentQuote(world);
    const token = tokens[0] as string;
    const challenge = await codeRequested(token);
    // O fim do dia de Recife acabou de passar: a versão venceu entre o pedido e a confirmação.
    await forceVersionExpiresAt(version.id, new Date((await dbClock(getDb())).getTime() - 1));

    const error = await confirmAcceptance(token, challenge).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(GoneError);
    expect((error as GoneError).message).toMatch(/^Este orçamento venceu em /);
    expect(await acceptanceCount(quote.id)).toBe(0);
  });

  it('aceite × cancelamento: os links caem com o orçamento e a confirmação responde 410', async () => {
    const world = await quoteWorld();
    const { tokens, quote } = await sentQuote(world);
    const token = tokens[0] as string;
    const challenge = await codeRequested(token);
    await cancelQuote(world.ownerCtx, {
      quoteUlid: quote.ulid,
      expectedStatus: QuoteStatus.Sent,
      reason: 'Cliente desistiu por telefone.',
      notifyRecipients: false,
    });

    const error = await confirmAcceptance(token, challenge).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(GoneError);
    expect((error as GoneError).message).toBe(COMMERCIAL_MESSAGES.publicQuote.canceled);
    expect(await acceptanceCount(quote.id)).toBe(0);
  });

  it('dois aceites ao mesmo tempo (dois destinatários): um vale, o outro recebe 409', async () => {
    const world = await quoteWorld();
    const { tokens, quote } = await sentQuote(world, { recipients: [ANA, BETO] });
    const ana = await codeRequested(tokens[0] as string, ANA.email, ANA.name);
    const beto = await codeRequested(tokens[1] as string, BETO.email, BETO.name);

    const results = await Promise.allSettled([
      confirmAcceptance(tokens[0] as string, ana),
      confirmAcceptance(tokens[1] as string, beto),
    ]);
    const fulfilled = results.filter((result) => result.status === 'fulfilled');
    const rejected = results.filter((result) => result.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(ConflictError);
    expect(await acceptanceCount(quote.id)).toBe(1);
  });

  it('o mesmo código confirmado duas vezes ao mesmo tempo grava um aceite só', async () => {
    const world = await quoteWorld();
    const { tokens, quote } = await sentQuote(world);
    const token = tokens[0] as string;
    const challenge = await codeRequested(token);

    const results = await Promise.allSettled([
      confirmAcceptance(token, challenge),
      confirmAcceptance(token, challenge),
    ]);
    const ulids = results
      .filter((result) => result.status === 'fulfilled')
      .map((result) => (result as PromiseFulfilledResult<{ acceptanceUlid: string }>).value);
    expect(ulids.length).toBeGreaterThan(0);
    expect(new Set(ulids.map((done) => done.acceptanceUlid)).size).toBe(1);
    expect(await acceptanceCount(quote.id)).toBe(1);
  });
});
