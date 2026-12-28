import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getDb } from '@/server/db/client';
import { commercialLinks } from '@/server/db/schema';
import { QueueName } from '@/server/jobs/queues';
import { revokeCommercialLinksOfEmail } from '@/server/modules/commercial/revoke';
import { changeUserRole } from '@/server/modules/users/actions/change-user-role';
import { unlinkUserFromClient } from '@/server/modules/users/actions/client-membership';
import { CommercialLinkRevokedReason, RoleName } from '@/shared/enums';
import { resetDb, resetRedis } from '../../helpers/db';
import { createClient, createUser } from '../../helpers/factories';
import { obliterateQueues } from '../../helpers/failed-jobs';
import { useInlineMail } from '../../helpers/mail';
import { setupTemporaryStorage } from '../../helpers/media';
import { resetFakeRequest } from '../../helpers/next';
import { quoteWorld, sentQuote } from '../../helpers/quote-flow';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);

/**
 * Revogação ao perder acesso (ESPEC-FASES-2-4, A.4; passo C9): "Remover acesso" e "Mudar papel"
 * revogam, na mesma transação, os links de orçamento e contrato enviados ao e-mail da pessoa
 * (sem diferenciar maiúsculas) nos clientes de que ela saiu — os de outro cliente continuam.
 */

setupTemporaryStorage('rj-comercial-acesso-');

async function linksOf(quoteId: number) {
  return getDb().select().from(commercialLinks).where(eq(commercialLinks.quoteId, quoteId));
}

describe('links comerciais ao perder acesso', () => {
  useInlineMail();

  beforeEach(async () => {
    await resetDb();
    await resetRedis();
    await obliterateQueues([QueueName.Mail, QueueName.Reports]);
    resetFakeRequest();
  });

  it('"Remover acesso" revoga o link de orçamento do cliente (access_removed) e deixa o de outro cliente', async () => {
    const world = await quoteWorld();
    const person = world.clientAdmin;
    const otherClient = await createClient();
    const mine = await sentQuote(world, {
      recipients: [{ name: person.name, email: person.email.toUpperCase() }],
    });
    const other = await sentQuote(
      { ...world, client: otherClient },
      { recipients: [{ name: person.name, email: person.email }] },
    );

    const result = await unlinkUserFromClient(world.ownerCtx, world.client.ulid, person.ulid);
    expect(result.revokedLinks).toBeGreaterThanOrEqual(1);
    expect(result.message).toContain('links de orçamento ou contrato');
    const [revoked] = await linksOf(mine.quote.id);
    expect(revoked?.revokedAt).not.toBeNull();
    expect(revoked?.revokedReason).toBe(CommercialLinkRevokedReason.AccessRemoved);
    const [kept] = await linksOf(other.quote.id);
    expect(kept?.revokedAt).toBeNull();
  });

  it('"Mudar papel" de aprovador para visualizador revoga os links comerciais dele', async () => {
    const world = await quoteWorld();
    const person = world.clientAdmin;
    const sent = await sentQuote(world, {
      recipients: [{ name: person.name, email: person.email }],
    });

    const result = await changeUserRole(world.ownerCtx, person.ulid, {
      role: RoleName.ClientViewer,
    });
    expect(result.message).toContain('orçamento ou contrato');
    const [link] = await linksOf(sent.quote.id);
    expect(link?.revokedReason).toBe(CommercialLinkRevokedReason.AccessRemoved);
  });

  it('com "todos os clientes" alcança qualquer orçamento do e-mail; e-mail vazio ou lista vazia não revoga nada', async () => {
    const world = await quoteWorld();
    const sent = await sentQuote(world);
    const email = (await linksOf(sent.quote.id))[0]?.recipientEmail ?? '';
    const now = new Date();

    expect(
      await revokeCommercialLinksOfEmail(getDb(), { email: '  ', clientIds: 'all', now }),
    ).toBe(0);
    expect(await revokeCommercialLinksOfEmail(getDb(), { email, clientIds: [], now })).toBe(0);
    expect(
      await revokeCommercialLinksOfEmail(getDb(), {
        email: ` ${email.toUpperCase()} `,
        clientIds: 'all',
        now,
      }),
    ).toBe(1);
    expect(await revokeCommercialLinksOfEmail(getDb(), { email, clientIds: 'all', now })).toBe(0);
    const outsider = await createUser({ role: RoleName.Gestor });
    expect(outsider.id).toBeGreaterThan(0);
  });
});
