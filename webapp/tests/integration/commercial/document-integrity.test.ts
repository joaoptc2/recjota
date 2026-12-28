import { eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { withTransaction } from '@/server/db/client';
import { contractVersions, quoteVersions } from '@/server/db/schema';
import { QueueName } from '@/server/jobs/queues';
import { logger } from '@/server/lib/logger';
import { loadPortalContractPage } from '@/server/modules/commercial/contract-public-screens';
import { renderCommercialPdf } from '@/server/modules/commercial/pdf-job';
import { requestPortalSignatureCode } from '@/server/modules/commercial/portal-contract';
import { requestPortalAcceptanceCode } from '@/server/modules/commercial/portal-quote';
import {
  ContractIntegrityError,
  openContractLink,
  requestSignatureCode,
} from '@/server/modules/commercial/public-contract';
import {
  CommercialIntegrityError,
  openQuoteLink,
  requestAcceptanceCode,
} from '@/server/modules/commercial/public-quote';
import { loadPublicQuotePage } from '@/server/modules/commercial/public-quote-page';
import { loadPortalQuotePage } from '@/server/modules/commercial/queries/portal';
import { type PdfRenderInput, setPdfRenderer } from '@/server/modules/reports/pdf';
import { RoleName } from '@/shared/enums';
import { contextFor } from '../../helpers/auth';
import { TEST_CPF } from '../../helpers/commercial';
import { contractWorld, sentContract, signAsAgency, versionRow } from '../../helpers/contract-flow';
import { resetDb, resetRedis } from '../../helpers/db';
import { createUser } from '../../helpers/factories';
import { obliterateQueues } from '../../helpers/failed-jobs';
import { mailsTo, useInlineMail } from '../../helpers/mail';
import { setupTemporaryStorage } from '../../helpers/media';
import { resetFakeRequest } from '../../helpers/next';
import { ANA, pjCodeInput, quoteWorld, sentQuote } from '../../helpers/quote-flow';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);

/**
 * O HTML guardado que não confere com o `content_sha256` do envio (C15-05, passo C16). A revisão
 * tirou a comparação de `public-quote.ts` e de `public-contract.ts` e nada quebrou; o portal do
 * contrato nem conferia (servia o HTML adulterado, com "Assinar contrato"). Aqui alguém com o banco
 * na mão (gatilhos desligados, como na revisão) troca o `document_html` de uma versão enviada, e
 * cada caminho que mostraria, aceitaria, assinaria ou imprimiria o documento recusa sem servir o
 * HTML: o link público, o pedido do código, o portal (página e código) e o PDF.
 */

setupTemporaryStorage('rj-c16-integridade-');

const TAMPER = '<p data-c16="adulterado">Valor total: R$ 1,00</p>';

async function tamper(table: 'quote_versions' | 'contract_versions', id: number): Promise<void> {
  await withTransaction(async (tx) => {
    await tx.execute(sql`set local session_replication_role = replica`);
    if (table === 'quote_versions') {
      await tx
        .update(quoteVersions)
        .set({ documentHtml: sql`${quoteVersions.documentHtml} || ${TAMPER}` })
        .where(eq(quoteVersions.id, id));
    } else {
      await tx
        .update(contractVersions)
        .set({ documentHtml: sql`${contractVersions.documentHtml} || ${TAMPER}` })
        .where(eq(contractVersions.id, id));
    }
  });
}

const rendered: string[] = [];
const recordingRenderer = {
  render: async (input: PdfRenderInput) => {
    rendered.push(input.html);
    return { pdf: Buffer.from('%PDF-1.7\n%%EOF\n'), blockedRequests: [] };
  },
};

function otpMailsTo(email: string): number {
  return mailsTo(email).filter((mail) => mail.template === 'email-otp').length;
}

describe('documento guardado que não confere com o hash do envio', () => {
  useInlineMail();

  beforeEach(async () => {
    await resetDb();
    await resetRedis();
    await obliterateQueues([QueueName.Mail, QueueName.Reports]);
    resetFakeRequest({ headers: { 'x-forwarded-for': '203.0.113.31', 'user-agent': 'Vitest' } });
    rendered.length = 0;
    setPdfRenderer(recordingRenderer);
  });

  afterEach(() => {
    setPdfRenderer(null);
  });

  it('orçamento: link público, código do aceite, portal (página e código) e PDF recusam, sem servir o HTML adulterado', async () => {
    const world = await quoteWorld();
    const sent = await sentQuote(world);
    const token = sent.tokens[0] as string;
    const opened = await openQuoteLink(token);
    if (opened.state !== 'open') {
      throw new Error(`link não abriu: ${opened.state}`);
    }
    const contentSha256 = opened.view.contentSha256;
    await tamper('quote_versions', sent.version.id);
    const codesBefore = otpMailsTo(ANA.email);

    await expect(openQuoteLink(token)).rejects.toBeInstanceOf(CommercialIntegrityError);
    const page = await loadPublicQuotePage(token);
    expect(page).toMatchObject({ kind: 'blocked', testId: 'quote-integrity' });
    expect(JSON.stringify(page)).not.toContain('adulterado');
    await expect(requestAcceptanceCode(token, pjCodeInput(contentSha256))).rejects.toBeInstanceOf(
      CommercialIntegrityError,
    );

    const portalCtx = await contextFor(world.clientAdmin);
    const portal = await loadPortalQuotePage(portalCtx, sent.quote.ulid);
    expect(portal.documentHtml).toBeNull();
    expect(portal.detail.canAccept).toBe(false);
    expect(portal.detail.consentTexts).toBeNull();
    await expect(
      requestPortalAcceptanceCode(portalCtx, {
        ...pjCodeInput(contentSha256),
        quoteUlid: sent.quote.ulid,
      }),
    ).rejects.toBeInstanceOf(CommercialIntegrityError);
    expect(otpMailsTo(ANA.email)).toBe(codesBefore);
    expect(otpMailsTo(world.clientAdmin.email)).toBe(0);

    await expect(
      renderCommercialPdf({ kind: 'quote_version', id: sent.version.id }, logger),
    ).rejects.toThrow(/integridade/);
    expect(rendered.some((html) => html.includes('adulterado'))).toBe(false);
  });

  it('contrato: link público, código da assinatura, portal (página e código) e PDF recusam, sem servir o HTML adulterado', async () => {
    const world = await contractWorld();
    const contract = await sentContract(world);
    const agency = await signAsAgency(world, contract.contractUlid);
    const version = await versionRow(contract.versionUlid);
    const opened = await openContractLink(agency.token);
    if (opened.state !== 'open') {
      throw new Error(`link não abriu: ${opened.state}`);
    }
    const contentSha256 = opened.view.contentSha256;
    // Ana (a signatária) também tem conta no portal do cliente.
    const ana = await createUser({
      role: RoleName.ClientAdmin,
      name: ANA.name,
      email: ANA.email,
      clients: [world.client],
    });
    const anaCtx = await contextFor(ana);
    const before = await loadPortalContractPage(anaCtx, contract.contractUlid);
    expect(before.documentHtml).not.toBeNull();
    expect(before.detail.canSign).toBe(true);

    await tamper('contract_versions', version.id);
    const codesBefore = otpMailsTo(ANA.email);

    await expect(openContractLink(agency.token)).rejects.toBeInstanceOf(ContractIntegrityError);
    await expect(
      requestSignatureCode(agency.token, {
        documentConfirm: TEST_CPF,
        readConfirmed: true,
        esignConfirmed: true,
        contentSha256,
      }),
    ).rejects.toBeInstanceOf(ContractIntegrityError);

    const portal = await loadPortalContractPage(await contextFor(ana), contract.contractUlid);
    expect(portal.documentHtml).toBeNull();
    expect(portal.detail.documentHtml).toBeNull();
    expect(portal.detail.canSign).toBe(false);
    expect(JSON.stringify(portal)).not.toContain('adulterado');
    await expect(
      requestPortalSignatureCode(anaCtx, {
        contractUlid: contract.contractUlid,
        documentConfirm: TEST_CPF,
        readConfirmed: true,
        esignConfirmed: true,
        contentSha256,
      }),
    ).rejects.toBeInstanceOf(ContractIntegrityError);
    expect(otpMailsTo(ANA.email)).toBe(codesBefore);

    await expect(
      renderCommercialPdf({ kind: 'contract_version', id: version.id }, logger),
    ).rejects.toThrow(/integridade/);
    expect(rendered.some((html) => html.includes('adulterado'))).toBe(false);
  });
});
