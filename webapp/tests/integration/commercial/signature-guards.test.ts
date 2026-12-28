import { desc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getDb, withTransaction } from '@/server/db/client';
import { commercialOtpChallenges, users } from '@/server/db/schema';
import { QueueName } from '@/server/jobs/queues';
import { ConflictError, ValidationError } from '@/server/lib/errors';
import {
  confirmAgencySignature,
  requestAgencySignatureCode,
} from '@/server/modules/commercial/actions/contract-signatures';
import { remindSigner } from '@/server/modules/commercial/actions/contracts';
import { createCommercialOtpChallenge } from '@/server/modules/commercial/otp';
import {
  portalContractDetail,
  requestPortalSignatureCode,
  signContractInPortal,
} from '@/server/modules/commercial/portal-contract';
import { confirmSignature } from '@/server/modules/commercial/public-contract';
import { CommercialOtpPurpose, RoleName, SignerParty, SignerStatus } from '@/shared/enums';
import { CONTRACT_FLOW_MESSAGES } from '@/shared/rules/commercial/contract-flow';
import { contextFor } from '../../helpers/auth';
import { TEST_CPF } from '../../helpers/commercial';
import {
  contractWorld,
  requestCodeByLink,
  sentContract,
  signAsAgency,
  signersOf,
  versionRow,
} from '../../helpers/contract-flow';
import { resetDb, resetRedis } from '../../helpers/db';
import { createUser } from '../../helpers/factories';
import { obliterateQueues } from '../../helpers/failed-jobs';
import { mailsTo, useInlineMail } from '../../helpers/mail';
import { setupTemporaryStorage } from '../../helpers/media';
import { resetFakeRequest } from '../../helpers/next';
import { ANA, lastCodeTo, tokenOf } from '../../helpers/quote-flow';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);

/**
 * As guardas da assinatura que a revisão desligou sem que nada quebrasse (C15-07, passo C16):
 *
 * - M10: "já assinou" (`signatureBlocker`) — a RecJota que já assinou não pede código novo nem
 *   confirma um desafio que sobrou: 409 com a mensagem amigável, nunca o 500 do gatilho;
 * - M08: o desafio do portal é de quem o pediu (`requestedByUserId`) — o e-mail da signatária
 *   passou a ser de outra conta do mesmo cliente, e essa conta não usa o código pedido pela outra;
 * - M07: o desafio é do link em que foi pedido (`linkId`) — o código do portal não serve pelo link
 *   público, e o do link antigo não serve pelo link reemitido.
 */

setupTemporaryStorage('rj-c16-assinatura-');

function otpMailsTo(email: string): number {
  return mailsTo(email).filter((mail) => mail.template === 'email-otp').length;
}

async function contratanteOf(versionUlid: string) {
  const version = await versionRow(versionUlid);
  const signer = (await signersOf(version.id)).find((row) => row.party === SignerParty.Contratante);
  if (signer === undefined) {
    throw new Error('sem contratante');
  }
  return signer;
}

async function caught(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise;
  } catch (error) {
    return error as Error;
  }
  throw new Error('esperava erro');
}

describe('guardas da assinatura do contrato', () => {
  useInlineMail();

  beforeEach(async () => {
    await resetDb();
    await resetRedis();
    await obliterateQueues([QueueName.Mail, QueueName.Reports]);
    resetFakeRequest({ headers: { 'x-forwarded-for': '203.0.113.41', 'user-agent': 'Vitest' } });
  });

  it('a RecJota que já assinou: pedir código novo ou confirmar um desafio que sobrou dá 409 "já registrada", sem e-mail e sem segunda assinatura', async () => {
    const world = await contractWorld();
    const contract = await sentContract(world);
    await signAsAgency(world, contract.contractUlid);
    const mailsBefore = otpMailsTo(world.owner.email);

    const again = await caught(
      requestAgencySignatureCode(world.ownerCtx, { contractUlid: contract.contractUlid }),
    );
    expect(again).toBeInstanceOf(ConflictError);
    expect(again.message).toBe(CONTRACT_FLOW_MESSAGES.alreadySigned);
    expect(otpMailsTo(world.owner.email)).toBe(mailsBefore);

    // Um desafio da RecJota que sobrou (dois pedidos que se cruzaram antes da assinatura).
    const version = await versionRow(contract.versionUlid);
    const agencySigner = (await signersOf(version.id)).find(
      (row) => row.party === SignerParty.Contratada,
    );
    if (agencySigner === undefined) {
      throw new Error('sem signatário da RecJota');
    }
    const [used] = await getDb()
      .select()
      .from(commercialOtpChallenges)
      .where(eq(commercialOtpChallenges.contractSignerId, agencySigner.id))
      .orderBy(desc(commercialOtpChallenges.id))
      .limit(1);
    if (used === undefined) {
      throw new Error('sem desafio da RecJota');
    }
    const leftover = await withTransaction((tx) =>
      createCommercialOtpChallenge(tx, {
        purpose: CommercialOtpPurpose.AgencySignature,
        contractSignerId: agencySigner.id,
        requestedByUserId: world.owner.id,
        email: used.email,
        payload: used.payload as Record<string, unknown>,
        ip: null,
        userAgent: null,
        now: new Date(Date.now() + 120_000),
      }),
    );
    const confirmed = await caught(
      confirmAgencySignature(world.ownerCtx, {
        contractUlid: contract.contractUlid,
        challengeUlid: leftover.challenge.ulid,
        code: leftover.code,
      }),
    );
    expect(confirmed).toBeInstanceOf(ConflictError);
    expect(confirmed.message).toBe(CONTRACT_FLOW_MESSAGES.alreadySigned);
    const after = (await signersOf(version.id)).find((row) => row.id === agencySigner.id);
    expect(after?.signedAt?.getTime()).toBe(agencySigner.signedAt?.getTime());
  });

  it('o código pedido no portal por uma conta não serve a outra conta do mesmo cliente (o e-mail mudou de dono) nem pelo link público', async () => {
    const world = await contractWorld();
    const contract = await sentContract(world);
    const agency = await signAsAgency(world, contract.contractUlid);
    const ana = await createUser({
      role: RoleName.ClientAdmin,
      name: ANA.name,
      email: ANA.email,
      clients: [world.client],
    });
    const anaCtx = await contextFor(ana);
    const detail = await portalContractDetail(anaCtx, contract.contractUlid);
    const sent = await requestPortalSignatureCode(anaCtx, {
      contractUlid: contract.contractUlid,
      documentConfirm: TEST_CPF,
      readConfirmed: true,
      esignConfirmed: true,
      contentSha256: detail.contentSha256,
    });
    const code = lastCodeTo(ANA.email);

    // O e-mail da signatária passa a ser de outra conta do mesmo cliente.
    await getDb()
      .update(users)
      .set({ email: `ana-antiga-${ana.id}@clinica.test` })
      .where(eq(users.id, ana.id));
    const beto = await createUser({
      role: RoleName.ClientAdmin,
      name: 'Beto Novo',
      email: ANA.email,
      clients: [world.client],
    });
    const betoCtx = await contextFor(beto);
    expect((await portalContractDetail(betoCtx, contract.contractUlid)).canSign).toBe(true);
    await expect(
      signContractInPortal(betoCtx, {
        contractUlid: contract.contractUlid,
        challengeUlid: sent.challengeUlid,
        code,
      }),
    ).rejects.toBeInstanceOf(ValidationError);

    // O mesmo código do portal pelo link público do contratante também não.
    await expect(
      confirmSignature(agency.token, { challengeUlid: sent.challengeUlid, code }),
    ).rejects.toBeInstanceOf(ValidationError);
    expect((await contratanteOf(contract.versionUlid)).status).toBe(SignerStatus.Pending);
  });

  it('o código pedido num link não serve pelo link reemitido ("Reenviar link")', async () => {
    const world = await contractWorld();
    const contract = await sentContract(world);
    const agency = await signAsAgency(world, contract.contractUlid);
    const { sent } = await requestCodeByLink(agency.token);
    const code = lastCodeTo(ANA.email);
    const contratante = await contratanteOf(contract.versionUlid);
    const reissued = await remindSigner(world.ownerCtx, { signerUlid: contratante.ulid });
    if (reissued.url === null) {
      throw new Error('o lembrete não reemitiu o link');
    }
    const token2 = tokenOf(reissued.url);
    expect(token2).not.toBe(agency.token);

    await expect(
      confirmSignature(token2, { challengeUlid: sent.challengeUlid, code }),
    ).rejects.toBeInstanceOf(ValidationError);
    expect((await contratanteOf(contract.versionUlid)).status).toBe(SignerStatus.Pending);
  });
});
