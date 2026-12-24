import { and, asc, eq, inArray } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getDb } from '@/server/db/client';
import {
  commercialEvents,
  commercialLinks,
  commercialOtpChallenges,
  commercialSettings,
  contractSigners,
  documentSequences,
  NotificationType,
  notifications,
  quotes,
} from '@/server/db/schema';
import { QueueName } from '@/server/jobs/queues';
import { ConflictError, ForbiddenError, ValidationError } from '@/server/lib/errors';
import { requestAgencySignatureCode } from '@/server/modules/commercial/actions/contract-signatures';
import {
  cancelContract,
  correctContract,
  createContractFromQuote,
  remindSigner,
  replaceSignerEmail,
  saveContractDraft,
} from '@/server/modules/commercial/actions/contracts';
import {
  activeCommercialTermsOfClient,
  installmentsOfReleasedQuote,
  listReleasedQuotes,
} from '@/server/modules/commercial/billing';
import { contractDocumentKey, verifyCommercialTrail } from '@/server/modules/commercial/events';
import {
  portalContractDetail,
  requestPortalSignatureCode,
  signContractInPortal,
} from '@/server/modules/commercial/portal-contract';
import {
  confirmSignature,
  declineSignature,
  openContractLink,
} from '@/server/modules/commercial/public-contract';
import { verifyDocument } from '@/server/modules/commercial/verification';
import {
  BillingReleasedReason,
  CommercialEventType,
  ContractStatus,
  ContractVersionStatus,
  RoleName,
  SignerParty,
  SignerStatus,
} from '@/shared/enums';
import { CONTRACT_FLOW_MESSAGES } from '@/shared/rules/commercial/contract-flow';
import { COMMERCIAL_MESSAGES } from '@/shared/rules/commercial/messages';
import { QUOTE_BLOCKER_MESSAGES } from '@/shared/rules/commercial/quote-blockers';
import { contextFor } from '../../helpers/auth';
import { TEST_CONTRACTOR_CNPJ, TEST_CPF } from '../../helpers/commercial';
import {
  acceptedQuote,
  contractRow,
  contractWorld,
  draftContract,
  requestCodeByLink,
  SIGNER_TITLE,
  sendDraftContract,
  sentContract,
  signAsAgency,
  signedContract,
  signersOf,
  termsForm,
  versionRow,
} from '../../helpers/contract-flow';
import { resetDb, resetRedis } from '../../helpers/db';
import { createUser } from '../../helpers/factories';
import { obliterateQueues } from '../../helpers/failed-jobs';
import { mailsTo, useInlineMail } from '../../helpers/mail';
import { setupTemporaryStorage } from '../../helpers/media';
import { resetFakeRequest } from '../../helpers/next';
import { ANA, lastCodeTo, quoteWorld, sentQuote, wrongCode } from '../../helpers/quote-flow';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);

/**
 * Contrato (ESPEC-FASES-2-4, G.2.4, G.2.6, G.2.7, G.2.8, G.5.5 e G.5.6; passos C7a e C7b):
 * rascunho a partir do orçamento aceito (consumidor por padrão em PF, portfólio desligado),
 * salvar, enviar (número por último, HTML congelado com hash, código de verificação, prazo),
 * assinatura da RecJota primeiro e do contratante depois, conclusão (cobrança liberada, gancho do
 * financeiro, trilha íntegra), recusa, correção, cancelamento, troca de e-mail, lembrete, portal,
 * verificação pública e a API de leitura das Fases 2, 4 e 5.
 */

setupTemporaryStorage('rj-contratos-');

function useContractTestSetup() {
  useInlineMail();
  beforeEach(async () => {
    await resetDb();
    await resetRedis();
    await obliterateQueues([QueueName.Mail, QueueName.Reports]);
    resetFakeRequest({
      headers: { 'x-forwarded-for': '198.51.100.9', 'user-agent': 'Mozilla/5.0 (Android) Chrome' },
    });
  });
}

describe('contrato: rascunho', () => {
  useContractTestSetup();

  it('nasce do orçamento aceito com os termos padrão: PF consumidor (multa 2%, juros legais, arrependimento), portfólio desligado e os dois signatários', async () => {
    const world = await contractWorld();
    const { contractUlid, versionUlid, quote } = await draftContract(world, { pf: true });
    const contract = await contractRow(contractUlid);
    const version = await versionRow(versionUlid);
    expect(contract.status).toBe(ContractStatus.Draft);
    expect(contract.numberSeq).toBeNull();
    expect(contract.quoteId).toBe(quote.id);
    expect(version.status).toBe(ContractVersionStatus.Draft);
    expect(version.templateVersion).toBe('contrato-v1');
    expect(version.terms.consumer.isConsumer).toBe(true);
    expect(version.terms.payment.lateFeeBps).toBeLessThanOrEqual(200);
    expect(version.terms.payment.interestMode).toBe('legal');
    expect(version.terms.license.portfolioUse).toBe(false);

    const signers = await signersOf(version.id);
    expect(signers.map((signer) => signer.party)).toEqual([
      SignerParty.Contratada,
      SignerParty.Contratante,
    ]);
    expect(signers[0]?.userId).toBe(world.owner.id);
    expect(signers[1]).toMatchObject({ name: ANA.name, email: ANA.email, document: TEST_CPF });

    const [created] = await getDb()
      .select()
      .from(commercialEvents)
      .where(eq(commercialEvents.type, CommercialEventType.ContractCreated));
    expect(created?.documentKey).toBe(contractDocumentKey(contractUlid));
  });

  it('um contrato aberto por orçamento (409); orçamento sem "Exige contrato" ou ainda não aceito não gera contrato', async () => {
    const world = await contractWorld();
    const { quote } = await draftContract(world);
    await expect(
      createContractFromQuote(world.ownerCtx, { quoteUlid: quote.ulid }),
    ).rejects.toThrow(CONTRACT_FLOW_MESSAGES.alreadyExistsDraft);

    const open = await sentQuote(world);
    await expect(
      createContractFromQuote(world.ownerCtx, { quoteUlid: open.quote.ulid }),
    ).rejects.toThrow(CONTRACT_FLOW_MESSAGES.quoteNotAccepted);
  });

  it('salvar exige o lock_version; só owner/admin desmarca "consumidor" em PF, com justificativa (evento)', async () => {
    const world = await contractWorld();
    const { contractUlid, versionUlid } = await draftContract(world, { pf: true });
    const version = await versionRow(versionUlid);
    const [, contratante] = await signersOf(version.id);
    const base = {
      contractUlid,
      versionUlid,
      terms: termsForm(version.terms),
      specialConditions: null,
      signers: {
        contratante: {
          name: contratante?.name ?? '',
          document: TEST_CPF,
          roleTitle: null,
          email: ANA.email,
        },
      },
    };

    await expect(
      saveContractDraft(world.ownerCtx, { ...base, lockVersion: version.lockVersion + 7 }),
    ).rejects.toThrow(COMMERCIAL_MESSAGES.contract.conflict);

    const gestor = await createUser({ role: RoleName.Gestor, clients: [world.client] });
    const unchecked = termsForm({
      ...version.terms,
      consumer: {
        isConsumer: false,
        withdrawalDays: 7,
        uncheckedReason: 'Contrata como empresa individual.',
      },
    });
    await expect(
      saveContractDraft(await contextFor(gestor), {
        ...base,
        terms: unchecked,
        lockVersion: version.lockVersion,
      }),
    ).rejects.toBeInstanceOf(ForbiddenError);

    const saved = await saveContractDraft(world.ownerCtx, {
      ...base,
      terms: unchecked,
      lockVersion: version.lockVersion,
    });
    expect(saved.blockers).toEqual([]);
    const events = await getDb()
      .select()
      .from(commercialEvents)
      .where(eq(commercialEvents.type, CommercialEventType.ConsumerUnchecked));
    expect(events).toHaveLength(1);
    expect(JSON.stringify(events[0]?.data)).not.toContain('empresa individual');
  });
});

describe('contrato: envio', () => {
  useContractTestSetup();

  it('congela a versão (HTML com hash, código de verificação, prazo), numera por último e avisa o representante quando quem envia é outra pessoa', async () => {
    const world = await contractWorld();
    const admin = await createUser({ role: RoleName.Admin, name: 'Paulo Admin' });
    const draft = await draftContract(world);
    const version = await versionRow(draft.versionUlid);
    const { sendContractForSignature } = await import(
      '@/server/modules/commercial/actions/contracts'
    );
    const sent = await sendContractForSignature(await contextFor(admin), {
      contractUlid: draft.contractUlid,
      versionUlid: draft.versionUlid,
      lockVersion: version.lockVersion,
      authorRightsAttested: true,
    });
    expect(sent.number).toMatch(/^\d{4}\/\d+$/);
    expect(sent.agencySignsNow).toBe(false);
    expect(sent.message).toBe(
      CONTRACT_FLOW_MESSAGES.sentAgencyNotified(sent.number, world.owner.name),
    );

    const frozen = await versionRow(draft.versionUlid);
    expect(frozen.status).toBe(ContractVersionStatus.Sent);
    expect(frozen.frozenAt).not.toBeNull();
    expect(frozen.contentSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(frozen.verificationCode).toMatch(/^[0-9A-HJKMNP-TV-Z]{16}$/);
    expect(frozen.signingDeadlineAt?.getTime()).toBeGreaterThan(Date.now());
    expect(frozen.documentHtml).toContain(sent.number);
    expect(frozen.documentHtml).not.toMatch(/cart[óo]rio|14\.063/i);
    const contract = await contractRow(draft.contractUlid);
    expect(contract.status).toBe(ContractStatus.AwaitingSignatures);

    const [agencySigner] = await signersOf(frozen.id);
    expect(agencySigner).toMatchObject({
      party: SignerParty.Contratada,
      userId: world.owner.id,
      roleTitle: SIGNER_TITLE,
    });
    const notified = await getDb()
      .select()
      .from(notifications)
      .where(eq(notifications.type, NotificationType.ContractSignatureNeeded));
    expect(notified).toHaveLength(1);
    expect(mailsTo(world.owner.email).map((mail) => mail.template)).toContain(
      'contract-agency-turn',
    );
    // O contratante só recebe o link depois da assinatura da RecJota (C-D7).
    expect(mailsTo(ANA.email).map((mail) => mail.template)).not.toContain(
      'contract-signature-request',
    );
  });

  it('sem representante configurado: 409; com pendência (portfólio com imagens de pacientes) responde 422 com a lista', async () => {
    const world = await quoteWorld();
    const draft = await draftContract(world);
    await expect(sendDraftContract(world, draft)).rejects.toThrow(
      COMMERCIAL_MESSAGES.contract.noSigner,
    );

    await getDb().update(commercialSettings).set({ signerUserId: world.owner.id });
    const pf = await draftContract(world, { pf: true });
    const version = await versionRow(pf.versionUlid);
    // salvar devolve a pendência sem travar; o envio é que recusa (422 com a lista)
    const [, contratante] = await signersOf(version.id);
    await saveContractDraft(world.ownerCtx, {
      contractUlid: pf.contractUlid,
      versionUlid: pf.versionUlid,
      lockVersion: version.lockVersion,
      terms: termsForm({
        ...version.terms,
        lgpd: { ...version.terms.lgpd, patientImages: true },
        license: { ...version.terms.license, portfolioUse: true },
      }),
      specialConditions: null,
      signers: {
        contratante: {
          name: contratante?.name ?? '',
          document: TEST_CPF,
          roleTitle: null,
          email: ANA.email,
        },
      },
    });
    const error = await sendDraftContract(world, pf).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ValidationError);
    expect((error as ValidationError).fieldErrors).toHaveProperty('license.portfolioUse');
  });
});

describe('contrato: contratada sem CNPJ (o dono cadastra depois)', () => {
  useContractTestSetup();

  /** O que o envio gravaria: links, eventos da trilha do contrato, numeração, avisos e e-mails. */
  async function sideEffects(contractUlid: string, ownerEmail: string) {
    return {
      links: (await getDb().select().from(commercialLinks)).length,
      events: (
        await getDb()
          .select()
          .from(commercialEvents)
          .where(eq(commercialEvents.documentKey, contractDocumentKey(contractUlid)))
      ).map((event) => event.type),
      sequences: await getDb().select().from(documentSequences),
      notifications: (await getDb().select().from(notifications)).length,
      mails: mailsTo(ownerEmail).length,
    };
  }

  it('o rascunho nasce; o envio sem CNPJ válido (em branco ou o do material da marca) ou sem razão social recusa com a pendência e não grava nada; com CNPJ válido sai', async () => {
    const world = await contractWorld();
    const quote = await acceptedQuote(world);
    // O dono ainda não cadastrou o CNPJ: gerar o contrato (rascunho) continua permitido.
    await getDb().update(commercialSettings).set({ contractorDocument: '' });
    const created = await createContractFromQuote(world.ownerCtx, { quoteUlid: quote.ulid });
    const draft = { contractUlid: created.contractUlid, versionUlid: created.versionUlid };

    // Salvar o rascunho já devolve a pendência (a tela leva ao campo), sem travar.
    const draftVersion = await versionRow(draft.versionUlid);
    const [, contratante] = await signersOf(draftVersion.id);
    const saved = await saveContractDraft(world.ownerCtx, {
      ...draft,
      lockVersion: draftVersion.lockVersion,
      terms: termsForm(draftVersion.terms),
      specialConditions: null,
      signers: {
        contratante: {
          name: contratante?.name ?? '',
          document: contratante?.document ?? '',
          roleTitle: contratante?.roleTitle ?? null,
          email: contratante?.email ?? '',
        },
      },
    });
    expect(saved.blockers).toContainEqual({
      field: 'contratada',
      message: QUOTE_BLOCKER_MESSAGES.contratada('CNPJ'),
    });

    const versionBefore = await versionRow(draft.versionUlid);
    const contractBefore = await contractRow(draft.contractUlid);
    const signersBefore = await signersOf(versionBefore.id);
    const before = await sideEffects(draft.contractUlid, world.owner.email);
    const cases = [
      { document: '', legalName: 'RECJOTA COMUNICAÇÃO LTDA.', missing: 'CNPJ' },
      { document: '41882106000147', legalName: 'RECJOTA COMUNICAÇÃO LTDA.', missing: 'CNPJ' },
      { document: TEST_CONTRACTOR_CNPJ, legalName: '  ', missing: 'razão social' },
    ];
    for (const { document, legalName, missing } of cases) {
      await getDb()
        .update(commercialSettings)
        .set({ contractorDocument: document, contractorLegalName: legalName });
      const error = await sendDraftContract(world, draft).catch((caught: unknown) => caught);
      expect(error, document).toBeInstanceOf(ValidationError);
      expect((error as ValidationError).message).toBe(CONTRACT_FLOW_MESSAGES.blocked);
      expect((error as ValidationError).fieldErrors.contratada).toEqual([
        QUOTE_BLOCKER_MESSAGES.contratada(missing),
      ]);
      expect(await versionRow(draft.versionUlid)).toMatchObject({
        status: ContractVersionStatus.Draft,
        frozenAt: null,
        sentAt: null,
        documentHtml: null,
        verificationCode: null,
        contratada: null,
        lockVersion: versionBefore.lockVersion,
      });
      expect(await contractRow(draft.contractUlid)).toMatchObject({
        status: ContractStatus.Draft,
        numberYear: null,
        numberSeq: null,
        lockVersion: contractBefore.lockVersion,
      });
      expect(await signersOf(versionBefore.id)).toEqual(signersBefore);
      expect(await sideEffects(draft.contractUlid, world.owner.email)).toEqual(before);
    }

    await getDb().update(commercialSettings).set({
      contractorDocument: TEST_CONTRACTOR_CNPJ,
      contractorLegalName: 'RECJOTA COMUNICAÇÃO LTDA.',
    });
    const sent = await sendDraftContract(world, draft);
    expect(sent.number).toMatch(/^\d{4}\/\d+$/);
    const frozen = await versionRow(draft.versionUlid);
    expect(frozen.status).toBe(ContractVersionStatus.Sent);
    expect(frozen.contratada?.document).toBe(TEST_CONTRACTOR_CNPJ);
    expect(frozen.documentHtml).toContain('CNPJ 12.345.678/0001-95');
    const [agency] = await signersOf(frozen.id);
    expect(agency).toMatchObject({ party: SignerParty.Contratada, document: TEST_CONTRACTOR_CNPJ });
  });

  it('a versão corrigida (v2) também não sai sem CNPJ: continua rascunho com o mesmo número; com o CNPJ de volta, sai como v2', async () => {
    const world = await contractWorld();
    const { contractUlid, sent } = await sentContract(world);
    const before = await contractRow(contractUlid);
    const corrected = await correctContract(world.ownerCtx, {
      contractUlid,
      lockVersion: before.lockVersion,
      reason: 'Valor da parcela errado.',
    });
    await getDb().update(commercialSettings).set({ contractorDocument: '' });
    const draft = { contractUlid, versionUlid: corrected.versionUlid };
    const effects = await sideEffects(contractUlid, world.owner.email);
    const error = await sendDraftContract(world, draft).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ValidationError);
    expect((error as ValidationError).fieldErrors.contratada).toEqual([
      QUOTE_BLOCKER_MESSAGES.contratada('CNPJ'),
    ]);
    expect(await versionRow(corrected.versionUlid)).toMatchObject({
      status: ContractVersionStatus.Draft,
      frozenAt: null,
    });
    const contract = await contractRow(contractUlid);
    expect(contract.status).toBe(ContractStatus.Draft);
    expect(documentNumber(contract)).toBe(sent.number);
    expect(await sideEffects(contractUlid, world.owner.email)).toEqual(effects);

    await getDb().update(commercialSettings).set({ contractorDocument: TEST_CONTRACTOR_CNPJ });
    const resent = await sendDraftContract(world, draft);
    expect(resent).toMatchObject({ number: sent.number, version: 2 });
  });
});

describe('contrato: assinatura', () => {
  useContractTestSetup();

  it('só o representante assina pela RecJota (403 para outro admin); a assinatura dela emite o link e o e-mail do contratante', async () => {
    const world = await contractWorld();
    const { contractUlid } = await sentContract(world);
    const admin = await createUser({ role: RoleName.Admin });
    await expect(
      requestAgencySignatureCode(await contextFor(admin), { contractUlid }),
    ).rejects.toThrow(COMMERCIAL_MESSAGES.contract.onlySigner);
    const gestor = await createUser({ role: RoleName.Gestor, clients: [world.client] });
    await expect(
      requestAgencySignatureCode(await contextFor(gestor), { contractUlid }),
    ).rejects.toBeInstanceOf(ForbiddenError);

    const { done, token } = await signAsAgency(world, contractUlid);
    expect(done.completed).toBe(false);
    expect(done.whatsAppUrl).toContain('wa.me');
    expect(decodeURIComponent(done.whatsAppUrl ?? '')).toContain(`/contrato/${token}`);
    const request = mailsTo(ANA.email).find(
      (mail) => mail.template === 'contract-signature-request',
    );
    expect(request?.text).toContain(token);

    const opened = await openContractLink(token);
    expect(opened.state).toBe('open');
    if (opened.state === 'open') {
      expect(opened.view.agencySeal).toContain(`(${world.owner.name}, ${SIGNER_TITLE})`);
      expect(opened.view.consentTexts.read).toContain(opened.view.documentCode);
      expect(opened.view.signer.maskedEmail).not.toContain('ana@');
    }
  });

  it('CPF diferente do signatário: 422; código errado conta e não assina', async () => {
    const world = await contractWorld();
    const { contractUlid } = await sentContract(world);
    const { token } = await signAsAgency(world, contractUlid);
    const mismatch = await requestCodeByLink(token, { documentConfirm: '11144477735' }).catch(
      (caught: unknown) => caught,
    );
    expect(mismatch).toBeInstanceOf(ValidationError);
    expect((mismatch as ValidationError).fieldErrors.documentConfirm).toEqual([
      COMMERCIAL_MESSAGES.publicContract.documentMismatch,
    ]);

    const { sent } = await requestCodeByLink(token);
    const wrong = await confirmSignature(token, {
      challengeUlid: sent.challengeUlid,
      code: wrongCode(lastCodeTo(ANA.email)),
    }).catch((caught: unknown) => caught);
    expect((wrong as ValidationError).fieldErrors.code).toEqual([COMMERCIAL_MESSAGES.otp.wrong(4)]);
    const failed = await getDb()
      .select()
      .from(commercialEvents)
      .where(eq(commercialEvents.type, CommercialEventType.OtpFailed));
    expect(failed).toHaveLength(1);
    expect((await contractRow(contractUlid)).status).toBe(ContractStatus.AwaitingSignatures);
  });

  it('última assinatura: contrato e versão assinados, cobrança liberada (contract_signed), trilha íntegra com as âncoras e PDF final na fila', async () => {
    const world = await contractWorld();
    const result = await signedContract(world);
    expect(result.contratante.done.completed).toBe(true);
    expect(result.contratante.done.message).toBe(
      COMMERCIAL_MESSAGES.publicContract.done(
        result.sent.number,
        result.contratante.done.maskedEmail,
      ),
    );

    const contract = await contractRow(result.contractUlid);
    const version = await versionRow(result.versionUlid);
    expect(contract).toMatchObject({ status: ContractStatus.Signed, signedVersion: 1 });
    expect(version.status).toBe(ContractVersionStatus.Signed);
    expect(version.completedAt).not.toBeNull();
    expect(version.finalPdfStatus).toBe('pending');

    const [quote] = await getDb().select().from(quotes).where(eq(quotes.id, result.quote.id));
    expect(quote?.billingReleasedReason).toBe(BillingReleasedReason.ContractSigned);
    expect(quote?.billingReleasedAt?.getTime()).toBe(version.completedAt?.getTime());

    const signers = await signersOf(version.id);
    expect(signers.every((signer) => signer.status === SignerStatus.Signed)).toBe(true);
    const contratante = signers.find((signer) => signer.party === SignerParty.Contratante);
    expect(contratante).toMatchObject({ ip: '198.51.100.9' });
    expect(contratante?.emailVerifiedAt).not.toBeNull();
    expect(contratante?.consentTexts?.read).toContain('concordo com todas as cláusulas');
    const trail = await verifyCommercialTrail(
      getDb(),
      contractDocumentKey(result.contractUlid),
      signers.map((signer) => ({ hash: signer.eventHash as string })),
    );
    expect(trail.ok).toBe(true);
    const completed = await getDb()
      .select()
      .from(commercialEvents)
      .where(eq(commercialEvents.type, CommercialEventType.ContractCompleted));
    expect(completed).toHaveLength(1);
    const signedNotices = await getDb()
      .select()
      .from(notifications)
      .where(eq(notifications.type, NotificationType.ContractSigned));
    expect(signedNotices.length).toBeGreaterThan(0);

    // A página do link passa a mostrar "assinado por todos" e o link não assina de novo.
    const reopened = await openContractLink(result.agency.token);
    expect(reopened.state).toBe('signed');

    // API de leitura (G.5.6).
    const released = await listReleasedQuotes(getDb());
    expect(released.map((row) => row.quoteId)).toEqual([result.quote.id]);
    expect(released[0]?.contractSignedAt?.getTime()).toBe(contract.signedAt?.getTime());
    const installments = await installmentsOfReleasedQuote(getDb(), result.quote.id);
    expect(installments).toHaveLength(1);
    expect(installments[0]?.dueDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    const terms = await activeCommercialTermsOfClient(getDb(), world.client.id);
    expect(terms?.contractUlid).toBe(result.contractUlid);
    expect(terms?.entitlements).toMatchObject({ photosIncluded: null });
  });

  it('confirmar duas vezes com o mesmo código devolve "Pronto" sem assinar de novo', async () => {
    const world = await contractWorld();
    const { contractUlid } = await sentContract(world);
    const { token } = await signAsAgency(world, contractUlid);
    const { sent } = await requestCodeByLink(token);
    const code = lastCodeTo(ANA.email);
    const first = await confirmSignature(token, { challengeUlid: sent.challengeUlid, code });
    const second = await confirmSignature(token, { challengeUlid: sent.challengeUlid, code });
    expect(second.completed).toBe(first.completed);
    const signed = await getDb()
      .select()
      .from(commercialEvents)
      .where(eq(commercialEvents.type, CommercialEventType.ContractSignerSigned));
    expect(signed).toHaveLength(2);
  });

  it('"Não vou assinar": signatário recusado, equipe avisada; o link mostra a recusa', async () => {
    const world = await contractWorld();
    const { contractUlid } = await sentContract(world);
    const { token } = await signAsAgency(world, contractUlid);
    const result = await declineSignature(token, { reason: 'Prefiro conversar antes.' });
    expect(result.message).toBe(COMMERCIAL_MESSAGES.publicContract.declined);
    const opened = await openContractLink(token);
    expect(opened.state).toBe('declined');
    const declined = await getDb()
      .select()
      .from(notifications)
      .where(eq(notifications.type, NotificationType.ContractSignerDeclined));
    expect(declined.length).toBeGreaterThan(0);
    expect(mailsTo(world.owner.email).map((mail) => mail.template)).toContain(
      'contract-signer-declined',
    );
  });
});

describe('contrato: correção, cancelamento e signatários', () => {
  useContractTestSetup();

  it('corrigir anula a assinatura da RecJota, revoga o link (versão nova) e abre a v2 em rascunho com o mesmo número', async () => {
    const world = await contractWorld();
    const { contractUlid, sent } = await sentContract(world);
    const { token } = await signAsAgency(world, contractUlid);
    const before = await contractRow(contractUlid);
    const corrected = await correctContract(world.ownerCtx, {
      contractUlid,
      lockVersion: before.lockVersion,
      reason: 'Valor da parcela errado.',
    });
    expect(corrected.message).toBe(CONTRACT_FLOW_MESSAGES.corrected(2));
    const contract = await contractRow(contractUlid);
    expect(contract).toMatchObject({ status: ContractStatus.Draft, currentVersion: 2 });
    expect(documentNumber(contract)).toBe(sent.number);

    const opened = await openContractLink(token);
    expect(opened.state).toBe('superseded');
    const signers = await getDb().select().from(contractSigners).orderBy(asc(contractSigners.id));
    const voided = signers.filter((signer) => signer.status === SignerStatus.Voided);
    expect(voided.length).toBeGreaterThanOrEqual(2);
  });

  it('cancelar encerra antes da conclusão (link mostra "cancelado"); assinado não cancela nem corrige', async () => {
    const world = await contractWorld();
    const { contractUlid } = await sentContract(world);
    const { token } = await signAsAgency(world, contractUlid);
    await cancelContract(world.ownerCtx, { contractUlid, reason: 'Cliente desistiu.' });
    expect((await contractRow(contractUlid)).status).toBe(ContractStatus.Canceled);
    const opened = await openContractLink(token);
    expect(opened.state).toBe('canceled');

    const signed = await signedContract(world);
    const row = await contractRow(signed.contractUlid);
    await expect(
      cancelContract(world.ownerCtx, { contractUlid: signed.contractUlid, reason: 'x' }),
    ).rejects.toBeInstanceOf(ConflictError);
    await expect(
      correctContract(world.ownerCtx, {
        contractUlid: signed.contractUlid,
        lockVersion: row.lockVersion,
        reason: 'Mudar valor.',
      }),
    ).rejects.toBeInstanceOf(ConflictError);
  });

  it('trocar o e-mail do contratante depois da RecJota reemite o link (o antigo deixa de valer); lembrete tem limite por dia', async () => {
    const world = await contractWorld();
    const { contractUlid, versionUlid } = await sentContract(world);
    const { token } = await signAsAgency(world, contractUlid);
    const version = await versionRow(versionUlid);
    const contratante = (await signersOf(version.id)).find(
      (signer) => signer.party === SignerParty.Contratante,
    );
    const replaced = await replaceSignerEmail(world.ownerCtx, {
      signerUlid: contratante?.ulid,
      email: 'Ana.Nova@Clinica.test',
    });
    expect(replaced.url).not.toBeNull();
    expect((await openContractLink(token)).state).toBe('revoked');
    expect(mailsTo('ana.nova@clinica.test').map((mail) => mail.template)).toContain(
      'contract-signature-request',
    );

    for (let index = 0; index < 3; index += 1) {
      await remindSigner(world.ownerCtx, { signerUlid: contratante?.ulid });
    }
    await expect(remindSigner(world.ownerCtx, { signerUlid: contratante?.ulid })).rejects.toThrow(
      COMMERCIAL_MESSAGES.contract.remindLimit,
    );
    const links = await getDb()
      .select()
      .from(commercialLinks)
      .where(and(eq(commercialLinks.contractSignerId, contratante?.id ?? 0)));
    expect(links.filter((link) => link.revokedAt === null)).toHaveLength(1);
  });
});

describe('contrato: portal e verificação', () => {
  useContractTestSetup();

  it('portal: assina só quem tem o e-mail do signatário; os outros veem "a assinatura está com …"', async () => {
    const world = await contractWorld();
    const { contractUlid } = await sentContract(world);
    await signAsAgency(world, contractUlid);

    const otherCtx = await contextFor(world.clientAdmin);
    const other = await portalContractDetail(otherCtx, contractUlid);
    expect(other.canSign).toBe(false);
    expect(other.signerIsOther).toBe(COMMERCIAL_MESSAGES.portal.signerIsOther(ANA.name));
    expect(JSON.stringify(other)).not.toMatch(/198\.51|event_hash|token/);

    const ana = await createUser({
      role: RoleName.ClientAdmin,
      name: ANA.name,
      email: ANA.email,
      clients: [world.client],
    });
    const anaCtx = await contextFor(ana);
    const detail = await portalContractDetail(anaCtx, contractUlid);
    expect(detail.canSign).toBe(true);
    const sent = await requestPortalSignatureCode(anaCtx, {
      contractUlid,
      documentConfirm: TEST_CPF,
      readConfirmed: true,
      esignConfirmed: true,
      contentSha256: detail.contentSha256,
    });
    const done = await signContractInPortal(anaCtx, {
      contractUlid,
      challengeUlid: sent.challengeUlid,
      code: lastCodeTo(ANA.email),
    });
    expect(done.completed).toBe(true);
    expect((await contractRow(contractUlid)).status).toBe(ContractStatus.Signed);

    await expect(
      requestPortalSignatureCode(otherCtx, {
        contractUlid,
        documentConfirm: TEST_CPF,
        readConfirmed: true,
        esignConfirmed: true,
        contentSha256: detail.contentSha256,
      }),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });

  it('verificação pública: só o permitido (situação, iniciais, hashes); código desconhecido ou malformado = não encontrado', async () => {
    const world = await contractWorld();
    const result = await signedContract(world);
    const version = await versionRow(result.versionUlid);
    const found = await verifyDocument(version.verificationCode?.toLowerCase());
    expect(found.status).toBe('found');
    if (found.status === 'found') {
      expect(found.number).toBe(result.sent.number);
      expect(found.signed).toBe(true);
      expect(found.situation).toMatch(/^Assinado por todos em/);
      expect(found.signerInitials).toEqual(['M. D.', 'A. S.']);
      expect(found.contentSha256).toBe(version.contentSha256);
      expect(JSON.stringify(found)).not.toMatch(/ana@|52998224725|Ana Souza/);
    }
    expect((await verifyDocument('0000-0000-0000-0000')).status).toBe('not_found');
    expect((await verifyDocument('nada')).status).toBe('not_found');
  });

  it('versão corrigida aparece como substituída; token malformado no link do contrato = não encontrado', async () => {
    const world = await contractWorld();
    const { contractUlid, versionUlid } = await sentContract(world);
    const before = await contractRow(contractUlid);
    await correctContract(world.ownerCtx, {
      contractUlid,
      lockVersion: before.lockVersion,
      reason: 'Corrigir prazo.',
    });
    const old = await versionRow(versionUlid);
    const verified = await verifyDocument(old.verificationCode);
    expect(verified.status === 'found' && verified.situation).toBe(
      CONTRACT_FLOW_MESSAGES.verifySituationSuperseded,
    );
    const opened = await openContractLink('nao-e-token');
    expect(opened.state).toBe('not_found');
  });
});

/**
 * `signInPortal` com o contrato aberto para a contratante (achado FINAL-01): a RecJota já assinou e
 * o portal está no estado `open`, o ramo em que `lockPortalContext` confere a policy. Outra conta do
 * MESMO cliente (o `client_admin` com outro e-mail e um `client_viewer`) recebe 403 ao pedir o código
 * e ao confirmar; nada sai nem é gravado (código por e-mail, desafio, assinatura, evento na trilha).
 * A conta com o e-mail da signatária, com os mesmos dados, pede o código — então a negativa vem do
 * e-mail da conta, não da entrada.
 */
describe('contrato: portal com outra conta do mesmo cliente enquanto aguarda a contratante', () => {
  useContractTestSetup();

  async function awaitingContratante() {
    const world = await contractWorld();
    const { contractUlid, versionUlid } = await sentContract(world);
    await signAsAgency(world, contractUlid);
    const version = await versionRow(versionUlid);
    const contratante = (await signersOf(version.id)).find(
      (signer) => signer.party === SignerParty.Contratante,
    );
    if (contratante === undefined) {
      throw new Error('O contrato enviado não tem o signatário do contratante.');
    }
    expect(contratante).toMatchObject({
      status: SignerStatus.Pending,
      email: ANA.email,
      signedAt: null,
    });
    expect(world.clientAdmin.email).not.toBe(ANA.email);
    const viewer = await createUser({
      role: RoleName.ClientViewer,
      name: 'Vera Visualiza',
      email: `vera-${world.client.id}@clinica.test`,
      clients: [world.client],
    });
    const carlaCtx = await contextFor(world.clientAdmin);
    const seenByCarla = await portalContractDetail(carlaCtx, contractUlid);
    expect(seenByCarla.state).toBe('open');
    expect(seenByCarla.canSign).toBe(false);
    const outsiders = [
      { user: world.clientAdmin, ctx: carlaCtx },
      { user: viewer, ctx: await contextFor(viewer) },
    ];
    const codeInput = {
      contractUlid,
      documentConfirm: TEST_CPF,
      readConfirmed: true,
      esignConfirmed: true,
      contentSha256: version.contentSha256,
    };
    const signatory = await createUser({
      role: RoleName.ClientAdmin,
      name: ANA.name,
      email: ANA.email,
      clients: [world.client],
    });
    return {
      contractUlid,
      version,
      contratante,
      outsiders,
      codeInput,
      signatory,
      signatoryCtx: await contextFor(signatory),
    };
  }

  async function trailOf(contractUlid: string) {
    return getDb()
      .select({
        seq: commercialEvents.seq,
        type: commercialEvents.type,
        actorUserId: commercialEvents.actorUserId,
      })
      .from(commercialEvents)
      .where(eq(commercialEvents.documentKey, contractDocumentKey(contractUlid)))
      .orderBy(asc(commercialEvents.seq));
  }

  function otpMailsTo(email: string) {
    return mailsTo(email).filter((mail) => mail.template === 'email-otp');
  }

  async function expectStillAwaiting(contractUlid: string, versionUlid: string) {
    const contract = await contractRow(contractUlid);
    expect(contract.status).toBe(ContractStatus.AwaitingSignatures);
    expect(contract.signedVersion).toBeNull();
    const version = await versionRow(versionUlid);
    expect(version.completedAt).toBeNull();
    const contratante = (await signersOf(version.id)).find(
      (signer) => signer.party === SignerParty.Contratante,
    );
    expect(contratante).toMatchObject({
      status: SignerStatus.Pending,
      signedAt: null,
      otpChallengeId: null,
      emailVerifiedAt: null,
      eventHash: null,
    });
  }

  it('client_admin com outro e-mail e client_viewer do mesmo cliente recebem 403 ao pedir o código: nenhum código sai, nenhum desafio é gravado, o contrato continua aguardando e a trilha não muda; a signatária pede com os mesmos dados', async () => {
    const { contractUlid, version, contratante, outsiders, codeInput, signatory, signatoryCtx } =
      await awaitingContratante();
    const trailBefore = await trailOf(contractUlid);
    const challengesBefore = await getDb().select().from(commercialOtpChallenges);
    const mailsBefore = outsiders.map(({ user }) => mailsTo(user.email).length);

    for (const { ctx } of outsiders) {
      await expect(requestPortalSignatureCode(ctx, codeInput)).rejects.toBeInstanceOf(
        ForbiddenError,
      );
    }

    for (const [index, { user }] of outsiders.entries()) {
      expect(otpMailsTo(user.email)).toEqual([]);
      expect(mailsTo(user.email)).toHaveLength(mailsBefore[index] as number);
    }
    const outsiderIds = outsiders.map(({ user }) => user.id);
    expect(
      await getDb()
        .select()
        .from(commercialOtpChallenges)
        .where(inArray(commercialOtpChallenges.requestedByUserId, outsiderIds)),
    ).toEqual([]);
    expect(await getDb().select().from(commercialOtpChallenges)).toEqual(challengesBefore);
    expect(await trailOf(contractUlid)).toEqual(trailBefore);
    await expectStillAwaiting(contractUlid, version.ulid);

    const sent = await requestPortalSignatureCode(signatoryCtx, codeInput);
    const [challenge] = await getDb()
      .select()
      .from(commercialOtpChallenges)
      .where(eq(commercialOtpChallenges.ulid, sent.challengeUlid));
    expect(challenge).toMatchObject({
      requestedByUserId: signatory.id,
      contractSignerId: contratante.id,
      email: ANA.email,
      linkId: null,
    });
    expect(lastCodeTo(ANA.email)).toMatch(/^\d{6}$/);
    expect((await trailOf(contractUlid)).slice(trailBefore.length)).toEqual([
      expect.objectContaining({ type: CommercialEventType.OtpSent, actorUserId: signatory.id }),
    ]);
    for (const { user } of outsiders) {
      expect(otpMailsTo(user.email)).toEqual([]);
    }
  });

  it('client_admin com outro e-mail e client_viewer do mesmo cliente recebem 403 ao confirmar, mesmo com o desafio e o código que a signatária recebeu: nada é assinado e o código dela continua valendo', async () => {
    const { contractUlid, version, outsiders, codeInput, signatoryCtx } =
      await awaitingContratante();
    const sent = await requestPortalSignatureCode(signatoryCtx, codeInput);
    const code = lastCodeTo(ANA.email);
    const trailBefore = await trailOf(contractUlid);
    const [challengeBefore] = await getDb()
      .select()
      .from(commercialOtpChallenges)
      .where(eq(commercialOtpChallenges.ulid, sent.challengeUlid));

    for (const { ctx } of outsiders) {
      for (const attempt of [
        { challengeUlid: sent.challengeUlid, code },
        { challengeUlid: '01J0000000000000000000000A', code: '123456' },
      ]) {
        await expect(
          signContractInPortal(ctx, { contractUlid, ...attempt }),
        ).rejects.toBeInstanceOf(ForbiddenError);
      }
    }

    await expectStillAwaiting(contractUlid, version.ulid);
    expect(await trailOf(contractUlid)).toEqual(trailBefore);
    const [challengeAfter] = await getDb()
      .select()
      .from(commercialOtpChallenges)
      .where(eq(commercialOtpChallenges.ulid, sent.challengeUlid));
    expect(challengeAfter).toEqual(challengeBefore);
    expect(challengeAfter).toMatchObject({
      attempts: 0,
      verifiedAt: null,
      consumedAt: null,
      lockedAt: null,
    });
    for (const { user } of outsiders) {
      expect(otpMailsTo(user.email)).toEqual([]);
    }

    const done = await signContractInPortal(signatoryCtx, {
      contractUlid,
      challengeUlid: sent.challengeUlid,
      code,
    });
    expect(done.completed).toBe(true);
    expect((await contractRow(contractUlid)).status).toBe(ContractStatus.Signed);
  });
});

function documentNumber(row: { numberYear: number | null; numberSeq: number | null }) {
  return row.numberYear === null || row.numberSeq === null
    ? null
    : `${row.numberYear}/${String(row.numberSeq).padStart(3, '0')}`;
}
