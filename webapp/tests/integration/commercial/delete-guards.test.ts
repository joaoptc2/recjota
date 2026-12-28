import { and, desc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getDb, getPool, withTransaction } from '@/server/db/client';
import {
  commercialEvents,
  commercialLeads,
  contractSigners,
  contracts,
  contractVersions,
  quoteAcceptances,
  quotes,
  quoteVersions,
} from '@/server/db/schema';
import { QueueName } from '@/server/jobs/queues';
import { discardQuoteDraft } from '@/server/modules/commercial/actions/quotes';
import {
  appendCommercialEvent,
  quoteDocumentKey,
  verifyCommercialTrail,
} from '@/server/modules/commercial/events';
import { eraseClient } from '@/server/modules/lgpd/erase';
import { SignerStatus } from '@/shared/enums';
import { createLead, createQuote, createQuoteVersion } from '../../helpers/commercial';
import { acceptedQuote, contractWorld, signedContract } from '../../helpers/contract-flow';
import { resetDb, resetRedis } from '../../helpers/db';
import { createClient } from '../../helpers/factories';
import { obliterateQueues } from '../../helpers/failed-jobs';
import { sqlState } from '../../helpers/locks';
import { useInlineMail } from '../../helpers/mail';
import { setupTemporaryStorage } from '../../helpers/media';
import { resetFakeRequest } from '../../helpers/next';
import { draftQuote } from '../../helpers/quote-flow';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);

/**
 * Prova não sai por DELETE direto (C15-03, passo C16; migração 0011): a trilha e o aceite nunca;
 * a versão congelada, o signatário que assinou e o documento numerado também não. A revisão
 * trocou o aceite com DELETE + INSERT (a 0009 só guardava o UPDATE) e apagou o fim da trilha sem
 * aviso. A cascata da exclusão LGPD (cliente e contato) e o descarte do rascunho nunca enviado
 * continuam passando. A cabeça da trilha só muda pelo banco, sem somar no lock_version.
 */

setupTemporaryStorage('rj-c16-delete-');

async function refused(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise;
  } catch (error) {
    expect(sqlState(error), (error as Error).message).toBe('P0001');
    return error as Error;
  }
  throw new Error('esperava que o banco recusasse o DELETE');
}

const q = (text: string, values: unknown[] = []) => getPool().query(text, values);

describe('guardas de DELETE do comercial', () => {
  useInlineMail();

  beforeEach(async () => {
    await resetDb();
    await resetRedis();
    await obliterateQueues([QueueName.Mail, QueueName.Reports]);
    resetFakeRequest({ headers: { 'x-forwarded-for': '203.0.113.20', 'user-agent': 'Vitest' } });
  });

  it('aceite: DELETE recusado, então o DELETE + INSERT com outro nome não troca o comprovante', async () => {
    const world = await contractWorld();
    const quote = await acceptedQuote(world);
    const [acceptance] = await getDb()
      .select()
      .from(quoteAcceptances)
      .where(eq(quoteAcceptances.quoteId, quote.id));
    if (acceptance === undefined) {
      throw new Error('sem aceite');
    }
    await refused(q('delete from quote_acceptances where id = $1', [acceptance.id]));
    const error = await refused(
      withTransaction(async (tx) => {
        await tx.delete(quoteAcceptances).where(eq(quoteAcceptances.id, acceptance.id));
        const { id: _id, ...rest } = acceptance;
        await tx.insert(quoteAcceptances).values({ ...rest, signerName: 'Mallory Trocada' });
      }),
    );
    const reason = (error as Error & { cause?: Error }).cause?.message ?? error.message;
    expect(reason).toMatch(/quote_acceptances não aceita exclusão direta/);
    const [after] = await getDb()
      .select({ signerName: quoteAcceptances.signerName })
      .from(quoteAcceptances)
      .where(eq(quoteAcceptances.quoteId, quote.id));
    expect(after?.signerName).toBe(acceptance.signerName);
  });

  it('trilha: o último evento não sai por DELETE e a conferência continua íntegra', async () => {
    const world = await contractWorld();
    const quote = await acceptedQuote(world);
    const key = quoteDocumentKey(quote.ulid);
    const [last] = await getDb()
      .select({ id: commercialEvents.id })
      .from(commercialEvents)
      .where(eq(commercialEvents.documentKey, key))
      .orderBy(desc(commercialEvents.seq))
      .limit(1);
    await refused(q('delete from commercial_events where id = $1', [last?.id]));
    await refused(q('delete from commercial_events where document_key = $1', [key]));
    expect((await verifyCommercialTrail(getDb(), key)).ok).toBe(true);
  });

  it('versão congelada, signatário que assinou, orçamento e contrato numerados não saem por DELETE', async () => {
    const world = await contractWorld();
    const signed = await signedContract(world);
    const contract = (
      await getDb().select().from(contracts).where(eq(contracts.ulid, signed.contractUlid))
    )[0];
    if (contract === undefined) {
      throw new Error('sem contrato');
    }
    const [frozenQuoteVersion] = await getDb()
      .select({ id: quoteVersions.id })
      .from(quoteVersions)
      .where(eq(quoteVersions.quoteId, contract.quoteId));
    const [frozenContractVersion] = await getDb()
      .select({ id: contractVersions.id })
      .from(contractVersions)
      .where(eq(contractVersions.contractId, contract.id));
    const [signer] = await getDb()
      .select({ id: contractSigners.id })
      .from(contractSigners)
      .where(
        and(
          eq(contractSigners.contractVersionId, frozenContractVersion?.id ?? 0),
          eq(contractSigners.status, SignerStatus.Signed),
        ),
      );

    await refused(q('delete from quote_versions where id = $1', [frozenQuoteVersion?.id]));
    await refused(q('delete from contract_versions where id = $1', [frozenContractVersion?.id]));
    await refused(q('delete from contract_signers where id = $1', [signer?.id]));
    await refused(q('delete from contracts where id = $1', [contract.id]));
    await refused(q('delete from quotes where id = $1', [contract.quoteId]));
    expect(await getDb().select({ id: quotes.id }).from(quotes)).toHaveLength(1);
  });

  it('AUD-02: o número do orçamento e do contrato não some nem muda depois de emitido (era o que deixava o DELETE levar tudo em cascata)', async () => {
    const world = await contractWorld();
    const signed = await signedContract(world);
    const contract = (
      await getDb().select().from(contracts).where(eq(contracts.ulid, signed.contractUlid))
    )[0];
    if (contract === undefined || contract.numberSeq === null) {
      throw new Error('sem contrato numerado');
    }
    await refused(q('update contracts set number_seq = null where id = $1', [contract.id]));
    await refused(
      q('update contracts set number_seq = number_seq + 1000 where id = $1', [contract.id]),
    );
    await refused(
      q('update contracts set number_year = number_year + 1 where id = $1', [contract.id]),
    );
    await refused(
      q('update quotes set number_seq = null, number_year = null where id = $1', [
        contract.quoteId,
      ]),
    );
    await refused(
      q('update quotes set number_seq = number_seq + 1000 where id = $1', [contract.quoteId]),
    );
    // Regravar o mesmo número (a revisão do orçamento faz isso) passa.
    await q('update quotes set number_seq = number_seq, number_year = number_year where id = $1', [
      contract.quoteId,
    ]);
    await q('update contracts set number_seq = number_seq where id = $1', [contract.id]);
    await refused(q('delete from contracts where id = $1', [contract.id]));
    await refused(q('delete from quotes where id = $1', [contract.quoteId]));
    const [after] = await getDb().select().from(contracts).where(eq(contracts.id, contract.id));
    expect(after?.numberSeq).toBe(contract.numberSeq);
  });

  it('a cascata passa: exclusão LGPD do cliente, exclusão do contato e o rascunho nunca enviado', async () => {
    const world = await contractWorld();
    await signedContract(world);
    await eraseClient(world.client.id, { causerId: world.owner.id });
    expect(await getDb().select({ id: quotes.id }).from(quotes)).toHaveLength(0);
    expect(await getDb().select({ id: commercialEvents.id }).from(commercialEvents)).toHaveLength(
      0,
    );

    const lead = await createLead();
    const leadQuote = await createQuote({
      clientId: null,
      leadId: lead.id,
      numberYear: 2026,
      numberSeq: 7,
    });
    await createQuoteVersion({ quote: leadQuote, frozen: true });
    await getDb().delete(commercialLeads).where(eq(commercialLeads.id, lead.id));
    expect(await getDb().select({ id: quotes.id }).from(quotes)).toHaveLength(0);

    const client = await createClient();
    const draft = await draftQuote(client.id);
    const result = await discardQuoteDraft(world.ownerCtx, {
      versionUlid: draft.version.ulid,
      lockVersion: draft.version.lockVersion,
    });
    expect(result.deleted).toBe(true);
  });

  it('cabeça da trilha: avança com o evento sem somar no lock_version; UPDATE direto é recusado', async () => {
    const world = await contractWorld();
    const quote = await acceptedQuote(world);
    const key = quoteDocumentKey(quote.ulid);
    const [before] = await getDb().select().from(quotes).where(eq(quotes.id, quote.id));
    const event = await withTransaction((tx) =>
      appendCommercialEvent(tx, {
        documentKey: key,
        type: 'quote.link_opened',
        actor: { kind: 'system', label: 'Sistema' },
        refs: { quoteId: quote.id },
      }),
    );
    const [after] = await getDb().select().from(quotes).where(eq(quotes.id, quote.id));
    expect(after?.trailSeq).toBe(event.seq);
    expect(after?.trailHash).toBe(event.hash);
    expect(after?.lockVersion).toBe(before?.lockVersion);

    await refused(q('update quotes set trail_seq = 1 where id = $1', [quote.id]));
    await refused(q(`update quotes set trail_hash = 'x', title = 'y' where id = $1`, [quote.id]));
    // Um UPDATE comum continua somando 1 e não mexe na cabeça.
    await q(`update quotes set title = 'Outro título' where id = $1`, [quote.id]);
    const [edited] = await getDb().select().from(quotes).where(eq(quotes.id, quote.id));
    expect(edited?.lockVersion).toBe((before?.lockVersion ?? 0) + 1);
    expect(edited?.trailSeq).toBe(event.seq);
  });

  it('evento gravado com a chave de um documento e a FK de outro não avança cabeça nenhuma (a trilha aparece alterada)', async () => {
    const world = await contractWorld();
    const a = await acceptedQuote(world);
    const other = await createClient();
    const b = await createQuote({ clientId: other.id });
    const [bBefore] = await getDb().select().from(quotes).where(eq(quotes.id, b.id));
    await withTransaction((tx) =>
      appendCommercialEvent(tx, {
        documentKey: quoteDocumentKey(a.ulid),
        type: 'quote.link_opened',
        actor: { kind: 'system', label: 'Sistema' },
        refs: { quoteId: b.id },
      }),
    );
    const [bAfter] = await getDb().select().from(quotes).where(eq(quotes.id, b.id));
    expect(bAfter?.trailSeq).toBe(bBefore?.trailSeq);
    expect((await verifyCommercialTrail(getDb(), quoteDocumentKey(a.ulid))).ok).toBe(false);
  });
});
