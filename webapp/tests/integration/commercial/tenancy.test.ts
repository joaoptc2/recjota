import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QueueName } from '@/server/jobs/queues';
import { ForbiddenError, NotFoundError, ValidationError } from '@/server/lib/errors';
import { logger } from '@/server/lib/logger';
import { resolveContractPdf } from '@/server/modules/commercial/contract-pdf';
import {
  renderCommercialPdf,
  resolveQuoteReceipt,
  resolveQuoteVersionPdf,
} from '@/server/modules/commercial/pdf-job';
import {
  portalContractDetail,
  requestPortalSignatureCode,
  signContractInPortal,
} from '@/server/modules/commercial/portal-contract';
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
import { type PdfRenderInput, setPdfRenderer } from '@/server/modules/reports/pdf';
import { ContractStatus, RoleName } from '@/shared/enums';
import { COMMERCIAL_MESSAGES } from '@/shared/rules/commercial/messages';
import { contextFor } from '../../helpers/auth';
import { TEST_CPF } from '../../helpers/commercial';
import {
  contractRow,
  contractWorld,
  draftContract,
  sentContract,
  signAsAgency,
  signedContract,
  versionRow,
} from '../../helpers/contract-flow';
import { resetDb, resetRedis } from '../../helpers/db';
import { attachUserToClient, createClient, createUser } from '../../helpers/factories';
import { obliterateQueues } from '../../helpers/failed-jobs';
import { mailsTo, useInlineMail } from '../../helpers/mail';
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

/** Renderizador falso: o "PDF" carrega o hash do HTML (o arquivo existe sem o Chromium). */
const fakePdfRenderer = {
  render: async (input: PdfRenderInput) => ({
    pdf: Buffer.from(
      `%PDF-1.7\n% ${createHash('sha256').update(input.html).digest('hex')}\n%%EOF\n`,
    ),
    blockedRequests: [],
  }),
};

async function renderContractPdfs(versionUlid: string, kinds: Array<'version' | 'final'>) {
  const version = await versionRow(versionUlid);
  for (const kind of kinds) {
    const result = await renderCommercialPdf(
      { kind: kind === 'version' ? 'contract_version' : 'contract_final', id: version.id },
      logger,
    );
    expect(result.outcome).toBe('ready');
  }
}

/**
 * Isolamento do contrato (C15-01, passo C16): o PDF da agência (`/api/comercial/contratos/[ulid]/pdf`),
 * a página e o PDF do portal e a assinatura no portal respondem 403 pela policy a quem é de outro
 * cliente, em todo estado (rascunho, aguardando, assinado). A mesma pessoa, depois de vinculada ao
 * cliente do contrato, consegue — então a negativa vem do alcance, não de outro motivo.
 */
describe('isolamento do contrato', () => {
  useInlineMail();

  beforeEach(async () => {
    await resetDb();
    await resetRedis();
    await obliterateQueues([QueueName.Mail, QueueName.Reports]);
    resetFakeRequest();
    setPdfRenderer(fakePdfRenderer);
  });

  afterEach(() => {
    setPdfRenderer(null);
  });

  async function threeContracts() {
    const world = await contractWorld();
    const draft = await draftContract(world);
    const awaiting = await sentContract(world);
    await signAsAgency(world, awaiting.contractUlid);
    await renderContractPdfs(awaiting.versionUlid, ['version']);
    const signed = await signedContract(world);
    await renderContractPdfs(signed.versionUlid, ['version', 'final']);
    expect((await contractRow(draft.contractUlid)).status).toBe(ContractStatus.Draft);
    expect((await contractRow(awaiting.contractUlid)).status).toBe(
      ContractStatus.AwaitingSignatures,
    );
    expect((await contractRow(signed.contractUlid)).status).toBe(ContractStatus.Signed);
    return { world, draft, awaiting, signed };
  }

  it('gestor de outro cliente pedindo o PDF do contrato (rascunho, enviado, assinado) recebe 403; vinculado ao cliente, baixa', async () => {
    const { world, draft, awaiting, signed } = await threeContracts();
    const other = await createClient();
    const gestor = await createUser({ role: RoleName.Gestor, clients: [other] });
    const outsider = await contextFor(gestor);

    for (const tipo of ['enviado', 'assinado', null]) {
      for (const contractUlid of [draft.contractUlid, awaiting.contractUlid, signed.contractUlid]) {
        await expect(resolveContractPdf(outsider, contractUlid, tipo)).rejects.toBeInstanceOf(
          ForbiddenError,
        );
      }
    }

    await attachUserToClient(gestor, world.client);
    const insider = await contextFor(gestor);
    await expect(resolveContractPdf(insider, draft.contractUlid, 'enviado')).rejects.toBeInstanceOf(
      NotFoundError,
    );
    expect((await resolveContractPdf(insider, awaiting.contractUlid, 'enviado')).filename).toMatch(
      /^contrato-\d{4}-\d+-v1\.pdf$/,
    );
    expect((await resolveContractPdf(insider, signed.contractUlid, 'enviado')).filename).toMatch(
      /^contrato-\d{4}-\d+-v1\.pdf$/,
    );
    expect((await resolveContractPdf(insider, signed.contractUlid, null)).filename).toMatch(
      /assinado/,
    );
  });

  it('client_admin e client_viewer de outro cliente (mesmo com o e-mail do signatário) recebem 403 na página, no PDF e na assinatura do portal; vinculada ao cliente, a signatária assina', async () => {
    const { world, awaiting, signed } = await threeContracts();
    const other = await createClient();
    const ana = await createUser({
      role: RoleName.ClientAdmin,
      name: ANA.name,
      email: ANA.email,
      clients: [other],
    });
    const viewer = await createUser({ role: RoleName.ClientViewer, clients: [other] });
    const awaitingVersion = await versionRow(awaiting.versionUlid);
    const codesBefore = mailsTo(ANA.email).filter((mail) => mail.template === 'email-otp').length;

    for (const user of [ana, viewer]) {
      const ctx = await contextFor(user);
      for (const contractUlid of [awaiting.contractUlid, signed.contractUlid]) {
        await expect(portalContractDetail(ctx, contractUlid)).rejects.toBeInstanceOf(
          ForbiddenError,
        );
        for (const tipo of ['enviado', 'assinado', null]) {
          await expect(resolveContractPdf(ctx, contractUlid, tipo)).rejects.toBeInstanceOf(
            ForbiddenError,
          );
        }
      }
      await expect(
        requestPortalSignatureCode(ctx, {
          contractUlid: awaiting.contractUlid,
          documentConfirm: TEST_CPF,
          readConfirmed: true,
          esignConfirmed: true,
          contentSha256: awaitingVersion.contentSha256,
        }),
      ).rejects.toBeInstanceOf(ForbiddenError);
      await expect(
        signContractInPortal(ctx, {
          contractUlid: awaiting.contractUlid,
          challengeUlid: '01J0000000000000000000000A',
          code: '123456',
        }),
      ).rejects.toBeInstanceOf(ForbiddenError);
    }
    expect(mailsTo(ANA.email).filter((mail) => mail.template === 'email-otp')).toHaveLength(
      codesBefore,
    );

    await attachUserToClient(ana, world.client);
    const anaCtx = await contextFor(ana);
    const detail = await portalContractDetail(anaCtx, awaiting.contractUlid);
    expect(detail.canSign).toBe(true);
    expect((await resolveContractPdf(anaCtx, awaiting.contractUlid, null)).filename).toMatch(
      /^contrato-\d{4}-\d+-v1\.pdf$/,
    );
    expect((await resolveContractPdf(anaCtx, signed.contractUlid, null)).filename).toMatch(
      /assinado/,
    );
    const sent = await requestPortalSignatureCode(anaCtx, {
      contractUlid: awaiting.contractUlid,
      documentConfirm: TEST_CPF,
      readConfirmed: true,
      esignConfirmed: true,
      contentSha256: detail.contentSha256,
    });
    const done = await signContractInPortal(anaCtx, {
      contractUlid: awaiting.contractUlid,
      challengeUlid: sent.challengeUlid,
      code: lastCodeTo(ANA.email),
    });
    expect(done.completed).toBe(true);
  });
});
