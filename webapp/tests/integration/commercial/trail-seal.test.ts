import { and, eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getDb, withTransaction } from '@/server/db/client';
import { commercialEvents } from '@/server/db/schema';
import { QueueName } from '@/server/jobs/queues';
import { loadContractDetailPage } from '@/server/modules/commercial/contract-screens';
import {
  appendCommercialEvent,
  contractDocumentKey,
  quoteDocumentKey,
  verifyCommercialTrail,
} from '@/server/modules/commercial/events';
import { loadQuoteDetailPage } from '@/server/modules/commercial/quote-screens';
import { contextFor } from '../../helpers/auth';
import { acceptedQuote, contractWorld, signedContract } from '../../helpers/contract-flow';
import { resetDb, resetRedis } from '../../helpers/db';
import { obliterateQueues } from '../../helpers/failed-jobs';
import { useInlineMail } from '../../helpers/mail';
import { setupTemporaryStorage } from '../../helpers/media';
import { resetFakeRequest } from '../../helpers/next';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);

/**
 * O selo "Trilha íntegra" das telas da agência (C15-02, passo C16): a conferência usa as âncoras
 * gravadas fora da trilha — o `event_hash` do aceite e dos signatários e a cabeça da trilha
 * (`trail_seq`/`trail_hash` do orçamento, do contrato e do contato, mantidas pelo banco a cada
 * evento). Apagar o último evento (com os gatilhos desligados, como faria quem tem o banco na mão)
 * troca o selo pelo aviso de trilha alterada, mesmo quando o evento apagado não é o do aceite.
 */

setupTemporaryStorage('rj-c16-selo-');

/** Apaga o último evento da trilha passando por cima dos gatilhos (superusuário, réplica). */
async function deleteLastEvent(documentKey: string): Promise<string> {
  return withTransaction(async (tx) => {
    await tx.execute(sql`set local session_replication_role = replica`);
    const [last] = await tx
      .select({ id: commercialEvents.id, seq: commercialEvents.seq, type: commercialEvents.type })
      .from(commercialEvents)
      .where(eq(commercialEvents.documentKey, documentKey))
      .orderBy(sql`${commercialEvents.seq} desc`)
      .limit(1);
    if (last === undefined) {
      throw new Error('trilha vazia');
    }
    await tx
      .delete(commercialEvents)
      .where(and(eq(commercialEvents.documentKey, documentKey), eq(commercialEvents.id, last.id)));
    return last.type;
  });
}

describe('selo da trilha nas telas da agência', () => {
  useInlineMail();

  beforeEach(async () => {
    await resetDb();
    await resetRedis();
    await obliterateQueues([QueueName.Mail, QueueName.Reports]);
    resetFakeRequest({ headers: { 'x-forwarded-for': '203.0.113.9', 'user-agent': 'Vitest' } });
  });

  it('orçamento aceito: apagar o último evento (o do aceite) troca o selo pelo aviso', async () => {
    const world = await contractWorld();
    const quote = await acceptedQuote(world);
    const key = quoteDocumentKey(quote.ulid);

    const before = await loadQuoteDetailPage(await contextFor(world.owner), quote.ulid);
    expect(before.trail?.intact).toBe(true);

    expect(await deleteLastEvent(key)).toBe('quote.accepted');
    const after = await loadQuoteDetailPage(await contextFor(world.owner), quote.ulid);
    expect(after.trail?.intact).toBe(false);
    expect(await verifyCommercialTrail(getDb(), key)).toMatchObject({ ok: false });
  });

  it('orçamento: apagar um evento posterior ao aceite (sem âncora própria) também aparece', async () => {
    const world = await contractWorld();
    const quote = await acceptedQuote(world);
    const key = quoteDocumentKey(quote.ulid);
    await withTransaction((tx) =>
      appendCommercialEvent(tx, {
        documentKey: key,
        type: 'quote.link_opened',
        actor: { kind: 'system', label: 'Sistema' },
        refs: { quoteId: quote.id },
      }),
    );
    expect(
      (await loadQuoteDetailPage(await contextFor(world.owner), quote.ulid)).trail?.intact,
    ).toBe(true);

    expect(await deleteLastEvent(key)).toBe('quote.link_opened');
    expect(
      (await loadQuoteDetailPage(await contextFor(world.owner), quote.ulid)).trail?.intact,
    ).toBe(false);
  });

  it('contrato assinado: apagar o último evento troca o selo pelo aviso', async () => {
    const world = await contractWorld();
    const signed = await signedContract(world);
    const key = contractDocumentKey(signed.contractUlid);
    expect(
      (await loadContractDetailPage(await contextFor(world.owner), signed.contractUlid)).trail
        ?.intact,
    ).toBe(true);

    await deleteLastEvent(key);
    expect(
      (await loadContractDetailPage(await contextFor(world.owner), signed.contractUlid)).trail
        ?.intact,
    ).toBe(false);
  });

  it('contrato: apagar um evento posterior à última assinatura também aparece', async () => {
    const world = await contractWorld();
    const signed = await signedContract(world);
    const key = contractDocumentKey(signed.contractUlid);
    const [contract] = await getDb()
      .select({ id: sql<number>`id` })
      .from(sql`contracts`)
      .where(sql`ulid = ${signed.contractUlid}`);
    await withTransaction((tx) =>
      appendCommercialEvent(tx, {
        documentKey: key,
        type: 'contract.final_pdf_generated',
        actor: { kind: 'system', label: 'Sistema' },
        refs: { contractId: Number(contract?.id) },
      }),
    );

    expect(await deleteLastEvent(key)).toBe('contract.final_pdf_generated');
    expect(
      (await loadContractDetailPage(await contextFor(world.owner), signed.contractUlid)).trail
        ?.intact,
    ).toBe(false);
  });
});
