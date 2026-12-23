import { beforeEach, describe, expect, it, vi } from 'vitest';
import { QueueName } from '@/server/jobs/queues';
import { ForbiddenError, ValidationError } from '@/server/lib/errors';
import { resolveQuoteReceipt, resolveQuoteVersionPdf } from '@/server/modules/commercial/pdf-job';
import {
  acceptQuoteInPortal,
  portalQuoteDetail,
  requestPortalAcceptanceCode,
} from '@/server/modules/commercial/portal-quote';
import {
  confirmAcceptance,
  openQuoteLink,
  requestAcceptanceCode,
} from '@/server/modules/commercial/public-quote';
import { RoleName } from '@/shared/enums';
import { COMMERCIAL_MESSAGES } from '@/shared/rules/commercial/messages';
import { contextFor } from '../../helpers/auth';
import { resetDb, resetRedis } from '../../helpers/db';
import { createClient, createUser } from '../../helpers/factories';
import { obliterateQueues } from '../../helpers/failed-jobs';
import { useInlineMail } from '../../helpers/mail';
import { setupTemporaryStorage } from '../../helpers/media';
import { resetFakeRequest } from '../../helpers/next';
import {
  ANA,
  draftQuote,
  lastCodeTo,
  pjCodeInput,
  quoteWorld,
  sendDraft,
  sentQuote,
} from '../../helpers/quote-flow';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);

/**
 * Isolamento entre clientes no orçamento (ESPEC-FASES-2-4, Parte 0 e G.5.4; passo C6): o desafio de
 * um link não confirma em outro, ULID de outro cliente responde 403 pela policy (agência e portal) e
 * o portal de um cliente nunca alcança o orçamento de outro.
 */

setupTemporaryStorage('rj-orcamento-tenancy-');

async function otherClientQuote(world: Awaited<ReturnType<typeof quoteWorld>>) {
  const other = await createClient();
  const draft = await draftQuote(other.id);
  const sent = await sendDraft(world.ownerCtx, draft, [{ name: 'Rui', email: 'rui@outra.test' }]);
  return { other, quote: draft.quote, sent };
}

describe('isolamento do orçamento', () => {
  useInlineMail();

  beforeEach(async () => {
    await resetDb();
    await resetRedis();
    await obliterateQueues([QueueName.Mail, QueueName.Reports]);
    resetFakeRequest();
  });

  it('o código pedido no link de A não confirma no link de B', async () => {
    const world = await quoteWorld();
    const a = await sentQuote(world);
    const b = await otherClientQuote(world);
    const tokenB = new URL(b.sent.recipients[0]?.url as string).pathname.split('/').pop() as string;

    const opened = await openQuoteLink(a.tokens[0] as string);
    if (opened.state !== 'open') {
      throw new Error('link A fechado');
    }
    const sent = await requestAcceptanceCode(
      a.tokens[0] as string,
      pjCodeInput(opened.view.contentSha256),
    );
    const error = await confirmAcceptance(tokenB, {
      challengeUlid: sent.challengeUlid,
      code: lastCodeTo(ANA.email),
    }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ValidationError);
    expect((error as ValidationError).fieldErrors.code).toEqual([COMMERCIAL_MESSAGES.otp.expired]);
  });

  it('gestor de A pedindo o PDF ou o comprovante do orçamento de B por ULID recebe 403', async () => {
    const world = await quoteWorld();
    await sentQuote(world);
    const b = await otherClientQuote(world);
    const gestor = await createUser({ role: RoleName.Gestor, clients: [world.client] });
    const ctx = await contextFor(gestor);

    await expect(resolveQuoteVersionPdf(ctx, b.quote.ulid, '1')).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    await expect(resolveQuoteReceipt(ctx, b.quote.ulid)).rejects.toBeInstanceOf(ForbiddenError);
  });

  it('portal de A abrindo ou aceitando o orçamento de B recebe 403', async () => {
    const world = await quoteWorld();
    const b = await otherClientQuote(world);
    const ctx = await contextFor(world.clientAdmin);

    await expect(portalQuoteDetail(ctx, b.quote.ulid)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(
      requestPortalAcceptanceCode(ctx, { ...pjCodeInput('a'.repeat(64)), quoteUlid: b.quote.ulid }),
    ).rejects.toBeInstanceOf(ForbiddenError);
    await expect(
      acceptQuoteInPortal(ctx, {
        quoteUlid: b.quote.ulid,
        challengeUlid: '01J0000000000000000000000A',
        code: '123456',
      }),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });

  it('o desafio do portal de A não confirma o orçamento de B nem o de outra pessoa', async () => {
    const world = await quoteWorld();
    const a = await sentQuote(world);
    const ctx = await contextFor(world.clientAdmin);
    const detail = await portalQuoteDetail(ctx, a.quote.ulid);
    const sent = await requestPortalAcceptanceCode(ctx, {
      ...pjCodeInput(detail.contentSha256 as string),
      quoteUlid: a.quote.ulid,
    });
    const colleague = await createUser({ role: RoleName.ClientAdmin, clients: [world.client] });

    const error = await acceptQuoteInPortal(await contextFor(colleague), {
      quoteUlid: a.quote.ulid,
      challengeUlid: sent.challengeUlid,
      code: lastCodeTo(world.clientAdmin.email),
    }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ValidationError);
  });
});
