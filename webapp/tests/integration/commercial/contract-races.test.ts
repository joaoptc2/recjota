import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getDb } from '@/server/db/client';
import { commercialEvents, contractSigners, quotes } from '@/server/db/schema';
import { QueueName } from '@/server/jobs/queues';
import { ConflictError, GoneError } from '@/server/lib/errors';
import { cancelContract, correctContract } from '@/server/modules/commercial/actions/contracts';
import {
  portalContractDetail,
  requestPortalSignatureCode,
  signContractInPortal,
} from '@/server/modules/commercial/portal-contract';
import { confirmSignature } from '@/server/modules/commercial/public-contract';
import {
  CommercialEventType,
  ContractStatus,
  RoleName,
  SignerParty,
  SignerStatus,
} from '@/shared/enums';
import { COMMERCIAL_MESSAGES } from '@/shared/rules/commercial/messages';
import { contextFor } from '../../helpers/auth';
import { TEST_CPF } from '../../helpers/commercial';
import {
  contractRow,
  contractWorld,
  requestCodeByLink,
  sentContract,
  signAsAgency,
} from '../../helpers/contract-flow';
import { resetDb, resetRedis } from '../../helpers/db';
import { createUser } from '../../helpers/factories';
import { obliterateQueues } from '../../helpers/failed-jobs';
import { useInlineMail } from '../../helpers/mail';
import { setupTemporaryStorage } from '../../helpers/media';
import { resetFakeRequest } from '../../helpers/next';
import { ANA, lastCodeTo, type QuoteWorld } from '../../helpers/quote-flow';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);

/**
 * Corridas da assinatura do contrato (ESPEC-FASES-2-4, A.3 e G.5.5; passo C7b): tudo se resolve
 * nas travas na ordem global (quotes → contracts → contract_versions → contract_signers →
 * commercial_links → commercial_otp_challenges). Quem chega depois relê o estado e recebe 409/410
 * com o que fazer: nunca duas conclusões, nunca assinatura numa versão corrigida ou num contrato
 * cancelado, e a cobrança é liberada uma vez só.
 */

setupTemporaryStorage('rj-contratos-corridas-');

/** Contrato com a RecJota assinada e o código do contratante pedido pelo link. */
async function readyForContratante(world: QuoteWorld) {
  const contract = await sentContract(world);
  const { token } = await signAsAgency(world, contract.contractUlid);
  const { sent } = await requestCodeByLink(token);
  return {
    ...contract,
    token,
    challenge: { challengeUlid: sent.challengeUlid, code: lastCodeTo(ANA.email) },
  };
}

async function contratanteSignatures(contractUlid: string): Promise<number> {
  const rows = await getDb()
    .select()
    .from(commercialEvents)
    .where(eq(commercialEvents.type, CommercialEventType.ContractSignerSigned));
  return rows.filter(
    (row) =>
      row.documentKey === `contract:${contractUlid}` &&
      (row.data as { party?: string }).party === SignerParty.Contratante,
  ).length;
}

async function completions(): Promise<number> {
  const rows = await getDb()
    .select()
    .from(commercialEvents)
    .where(eq(commercialEvents.type, CommercialEventType.ContractCompleted));
  return rows.length;
}

describe('corridas da assinatura', () => {
  useInlineMail();

  beforeEach(async () => {
    await resetDb();
    await resetRedis();
    await obliterateQueues([QueueName.Mail, QueueName.Reports]);
    resetFakeRequest({
      headers: { 'x-forwarded-for': '198.51.100.21', 'user-agent': 'Mozilla/5.0 (Linux) Firefox' },
    });
  });

  it('duas assinaturas finais ao mesmo tempo (link e portal): uma conclui, a outra recebe 409; a cobrança é liberada uma vez', async () => {
    const world = await contractWorld();
    const ready = await readyForContratante(world);
    const ana = await createUser({
      role: RoleName.ClientAdmin,
      name: ANA.name,
      email: ANA.email,
      clients: [world.client],
    });
    const anaCtx = await contextFor(ana);
    const detail = await portalContractDetail(anaCtx, ready.contractUlid);
    // O portal pede o próprio código (outro desafio, sem link).
    resetFakeRequest({ headers: { 'x-forwarded-for': '198.51.100.22' } });
    const portalCode = await requestPortalSignatureCode(anaCtx, {
      contractUlid: ready.contractUlid,
      documentConfirm: TEST_CPF,
      readConfirmed: true,
      esignConfirmed: true,
      contentSha256: detail.contentSha256,
    });
    const portalChallenge = {
      challengeUlid: portalCode.challengeUlid,
      code: lastCodeTo(ANA.email),
    };

    const results = await Promise.allSettled([
      confirmSignature(ready.token, ready.challenge),
      signContractInPortal(anaCtx, { contractUlid: ready.contractUlid, ...portalChallenge }),
    ]);
    const fulfilled = results.filter((result) => result.status === 'fulfilled');
    const rejected = results.filter((result) => result.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(ConflictError);

    expect(await contratanteSignatures(ready.contractUlid)).toBe(1);
    expect(await completions()).toBe(1);
    const contract = await contractRow(ready.contractUlid);
    expect(contract.status).toBe(ContractStatus.Signed);
    const [quote] = await getDb().select().from(quotes).where(eq(quotes.id, ready.quote.id));
    expect(quote?.billingReleasedAt?.getTime()).toBe(contract.signedAt?.getTime());
  });

  it('o mesmo código confirmado duas vezes ao mesmo tempo grava uma assinatura só', async () => {
    const world = await contractWorld();
    const ready = await readyForContratante(world);
    const results = await Promise.allSettled([
      confirmSignature(ready.token, ready.challenge),
      confirmSignature(ready.token, ready.challenge),
    ]);
    expect(results.some((result) => result.status === 'fulfilled')).toBe(true);
    for (const result of results) {
      if (result.status === 'rejected') {
        expect(result.reason).toBeInstanceOf(ConflictError);
      }
    }
    expect(await contratanteSignatures(ready.contractUlid)).toBe(1);
    expect(await completions()).toBe(1);
  });

  it('assinatura × cancelamento: ou assina (e o cancelamento recebe 409) ou cancela (e a assinatura recebe 410); nunca os dois', async () => {
    const world = await contractWorld();
    const ready = await readyForContratante(world);
    const [signature, cancel] = await Promise.allSettled([
      confirmSignature(ready.token, ready.challenge),
      cancelContract(world.ownerCtx, { contractUlid: ready.contractUlid, reason: 'Desistiu.' }),
    ]);
    const contract = await contractRow(ready.contractUlid);
    if (contract.status === ContractStatus.Signed) {
      expect(signature.status).toBe('fulfilled');
      expect(cancel.status).toBe('rejected');
      expect((cancel as PromiseRejectedResult).reason).toBeInstanceOf(ConflictError);
      expect(await completions()).toBe(1);
    } else {
      expect(contract.status).toBe(ContractStatus.Canceled);
      expect(cancel.status).toBe('fulfilled');
      expect(signature.status).toBe('rejected');
      expect((signature as PromiseRejectedResult).reason).toBeInstanceOf(GoneError);
      expect(await contratanteSignatures(ready.contractUlid)).toBe(0);
      const [quote] = await getDb().select().from(quotes).where(eq(quotes.id, ready.quote.id));
      expect(quote?.billingReleasedAt).toBeNull();
    }
  });

  it('cancelado antes de confirmar: a assinatura responde 410 "cancelado" e nada é assinado', async () => {
    const world = await contractWorld();
    const ready = await readyForContratante(world);
    await cancelContract(world.ownerCtx, { contractUlid: ready.contractUlid, reason: 'Desistiu.' });
    const error = await confirmSignature(ready.token, ready.challenge).catch(
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(GoneError);
    expect(await contratanteSignatures(ready.contractUlid)).toBe(0);
  });

  it('assinatura × correção: ou assina (e a correção recebe 409) ou corrige (a assinatura recebe 410 "corrigiu" e não fica gravada)', async () => {
    const world = await contractWorld();
    const ready = await readyForContratante(world);
    const before = await contractRow(ready.contractUlid);
    const [signature, correction] = await Promise.allSettled([
      confirmSignature(ready.token, ready.challenge),
      correctContract(world.ownerCtx, {
        contractUlid: ready.contractUlid,
        lockVersion: before.lockVersion,
        reason: 'Prazo errado.',
      }),
    ]);
    const contract = await contractRow(ready.contractUlid);
    if (contract.status === ContractStatus.Signed) {
      expect(signature.status).toBe('fulfilled');
      expect(correction.status).toBe('rejected');
      expect((correction as PromiseRejectedResult).reason).toBeInstanceOf(ConflictError);
    } else {
      expect(contract).toMatchObject({ status: ContractStatus.Draft, currentVersion: 2 });
      expect(signature.status).toBe('rejected');
      expect((signature as PromiseRejectedResult).reason).toBeInstanceOf(GoneError);
      const signed = await getDb()
        .select()
        .from(contractSigners)
        .where(
          and(
            eq(contractSigners.party, SignerParty.Contratante),
            eq(contractSigners.status, SignerStatus.Signed),
          ),
        );
      expect(signed).toHaveLength(0);
      expect(await completions()).toBe(0);
    }
  });

  it('corrigido antes de confirmar: 410 "A RecJota corrigiu este contrato…"', async () => {
    const world = await contractWorld();
    const ready = await readyForContratante(world);
    const before = await contractRow(ready.contractUlid);
    await correctContract(world.ownerCtx, {
      contractUlid: ready.contractUlid,
      lockVersion: before.lockVersion,
      reason: 'Prazo errado.',
    });
    const error = await confirmSignature(ready.token, ready.challenge).catch(
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(GoneError);
    expect((error as GoneError).message).toBe(COMMERCIAL_MESSAGES.publicContract.corrected);
    expect(await contratanteSignatures(ready.contractUlid)).toBe(0);
  });
});
