import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getDb } from '@/server/db/client';
import { commercialEvents } from '@/server/db/schema';
import { QueueName } from '@/server/jobs/queues';
import { getEnv } from '@/server/lib/env';
import { logger } from '@/server/lib/logger';
import { resolveContractPdf } from '@/server/modules/commercial/contract-pdf';
import {
  renderCommercialPdf,
  reopenFailedCommercialPdf,
} from '@/server/modules/commercial/pdf-job';
import { resolvePublicContractPdf } from '@/server/modules/commercial/public-contract';
import { matchesSignedPdf, verifyDocument } from '@/server/modules/commercial/verification';
import {
  ChromiumPdfRenderer,
  PdfRenderError,
  type PdfRenderInput,
  resolveChromiumExecutable,
  setPdfRenderer,
} from '@/server/modules/reports/pdf';
import { formatVerificationCode } from '@/shared/commercial-view';
import { CommercialEventType, CommercialPdfStatus } from '@/shared/enums';
import { CONTRACT_FLOW_MESSAGES } from '@/shared/rules/commercial/contract-flow';
import { COMMERCIAL_MESSAGES } from '@/shared/rules/commercial/messages';
import {
  contractRow,
  contractWorld,
  sentContract,
  signedContract,
  versionRow,
} from '../../helpers/contract-flow';
import { resetDb, resetRedis } from '../../helpers/db';
import { obliterateQueues } from '../../helpers/failed-jobs';
import { isCi } from '../../helpers/ffmpeg';
import { mailsTo, useInlineMail } from '../../helpers/mail';
import { setupTemporaryStorage } from '../../helpers/media';
import { resetFakeRequest } from '../../helpers/next';
import { ANA } from '../../helpers/quote-flow';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);

/**
 * PDF final do contrato (ESPEC-FASES-2-4, A.7, G.2.4, G.2.8 e G.7; passo C7b): o PDF da versão
 * enviada, o final com a página de evidências (signatários com IP e hora, trilha encadeada
 * conferida, código e endereço da verificação), gravado uma vez só, o e-mail `contract-signed` com o
 * anexo, a falha do gerador e o "Tentar de novo", e a verificação pública: o SHA-256 do arquivo
 * gravado bate com o publicado e muda se um único byte mudar.
 */

setupTemporaryStorage('rj-contratos-final-');

const chromium = await resolveChromiumExecutable();

/** Renderizador falso: o "PDF" carrega o hash do HTML (muda quando o HTML muda). */
function fakeRenderer(seen: PdfRenderInput[]) {
  return {
    render: async (input: PdfRenderInput) => {
      seen.push(input);
      const digest = createHash('sha256').update(input.html).digest('hex');
      return { pdf: Buffer.from(`%PDF-1.7\n% ${digest}\n%%EOF\n`), blockedRequests: [] };
    },
  };
}

function storageRoot(): string {
  return getEnv().STORAGE_PATH;
}

describe('PDF final e verificação', () => {
  useInlineMail();

  beforeEach(async () => {
    await resetDb();
    await resetRedis();
    await obliterateQueues([QueueName.Mail, QueueName.Reports]);
    resetFakeRequest({
      headers: { 'x-forwarded-for': '203.0.113.5', 'user-agent': 'Mozilla/5.0 (iPad) Safari' },
    });
  });

  afterEach(() => {
    setPdfRenderer(null);
  });

  it('o PDF da versão enviada é gravado uma vez só e a agência baixa pelo tipo "enviado"', async () => {
    const world = await contractWorld();
    const { contractUlid, versionUlid } = await sentContract(world);
    await expect(resolveContractPdf(world.ownerCtx, contractUlid, 'enviado')).rejects.toThrow(
      COMMERCIAL_MESSAGES.quote.pdfNotReady,
    );
    const seen: PdfRenderInput[] = [];
    setPdfRenderer(fakeRenderer(seen));
    const version = await versionRow(versionUlid);
    expect(
      (await renderCommercialPdf({ kind: 'contract_version', id: version.id }, logger)).outcome,
    ).toBe('ready');
    expect(
      (await renderCommercialPdf({ kind: 'contract_version', id: version.id }, logger)).outcome,
    ).toBe('already_ready');
    expect(seen).toHaveLength(1);
    const ready = await versionRow(versionUlid);
    expect(ready.pdfStatus).toBe(CommercialPdfStatus.Ready);
    expect(ready.pdfPath).toMatch(
      /^clients\/\d+\/comercial\/contratos\/[0-9A-Z]{26}\/v1-[0-9a-f]{8}\.pdf$/,
    );
    const file = await resolveContractPdf(world.ownerCtx, contractUlid, 'enviado');
    expect(file.filename).toMatch(/^contrato-\d{4}-\d+-v1\.pdf$/);
    // Antes da conclusão não existe PDF assinado.
    await expect(resolveContractPdf(world.ownerCtx, contractUlid, 'assinado')).rejects.toThrow();
  });

  it('o PDF final junta o contrato e as evidências (signatários, IP, trilha íntegra, código, verificação) e vai por e-mail com o anexo', async () => {
    const world = await contractWorld();
    const signed = await signedContract(world);
    const version = await versionRow(signed.versionUlid);
    await expect(
      resolveContractPdf(world.ownerCtx, signed.contractUlid, 'assinado'),
    ).rejects.toThrow(COMMERCIAL_MESSAGES.contract.finalPdfPreparing);

    const seen: PdfRenderInput[] = [];
    setPdfRenderer(fakeRenderer(seen));
    const result = await renderCommercialPdf({ kind: 'contract_final', id: version.id }, logger);
    expect(result.outcome).toBe('ready');
    expect(seen).toHaveLength(1);
    const html = seen[0]?.html ?? '';
    expect(html).toContain('EVIDÊNCIAS DA ASSINATURA ELETRÔNICA');
    expect(html).toContain(formatVerificationCode(version.verificationCode ?? ''));
    expect(html).toContain('Trilha íntegra');
    expect(html).toContain('203.0.113.5');
    expect(html).toContain(version.contentSha256 ?? 'x');
    expect(html).toContain('/verificar');
    expect(html).toContain(ANA.name);
    // O documento congelado vem antes das evidências, igual ao que foi assinado.
    expect(html.indexOf(signed.sent.number)).toBeLessThan(html.indexOf('EVIDÊNCIAS'));
    expect(html).not.toMatch(/cart[óo]rio|14\.063/i);

    const final = await versionRow(signed.versionUlid);
    expect(final.finalPdfStatus).toBe(CommercialPdfStatus.Ready);
    expect(final.finalPdfPath).toMatch(/\/final-[0-9a-f]{8}\.pdf$/);
    const generated = await getDb()
      .select()
      .from(commercialEvents)
      .where(eq(commercialEvents.type, CommercialEventType.ContractFinalPdfGenerated));
    expect(generated).toHaveLength(1);

    for (const email of [ANA.email, world.owner.email]) {
      const mail = mailsTo(email).find((sent) => sent.template === 'contract-signed');
      expect(mail, `contract-signed para ${email}`).toBeDefined();
      expect(mail?.attachments?.length ?? 0).toBe(1);
      expect(mail?.text).toContain(final.finalPdfSha256 ?? 'x');
    }

    // De novo: já pronto, nada é refeito nem reenviado.
    expect(
      (await renderCommercialPdf({ kind: 'contract_final', id: version.id }, logger)).outcome,
    ).toBe('already_ready');
    expect(seen).toHaveLength(1);
    expect(mailsTo(ANA.email).filter((sent) => sent.template === 'contract-signed')).toHaveLength(
      1,
    );

    const agencyFile = await resolveContractPdf(world.ownerCtx, signed.contractUlid, 'assinado');
    expect(agencyFile.filename).toMatch(/assinado\.pdf$/);
    const publicFile = await resolvePublicContractPdf(signed.agency.token);
    expect(publicFile.relativePath).toBe(final.finalPdfPath);
  });

  it('verificação: o SHA-256 do arquivo gravado bate com o publicado; um byte mudado não bate mais', async () => {
    const world = await contractWorld();
    const signed = await signedContract(world);
    setPdfRenderer(fakeRenderer([]));
    const version = await versionRow(signed.versionUlid);
    await renderCommercialPdf({ kind: 'contract_final', id: version.id }, logger);
    const final = await versionRow(signed.versionUlid);
    const bytes = await readFile(join(storageRoot(), final.finalPdfPath ?? ''));
    const sha = createHash('sha256').update(bytes).digest('hex');
    expect(sha).toBe(final.finalPdfSha256);

    const verified = await verifyDocument(formatVerificationCode(final.verificationCode ?? ''));
    expect(verified.status).toBe('found');
    if (verified.status !== 'found') {
      return;
    }
    expect(verified.finalPdfSha256).toBe(sha);
    expect(matchesSignedPdf(verified, sha.toUpperCase())).toBe(true);

    const tampered = Buffer.from(bytes);
    tampered[tampered.length - 2] = (tampered[tampered.length - 2] ?? 0) ^ 0x01;
    const tamperedSha = createHash('sha256').update(tampered).digest('hex');
    expect(tamperedSha).not.toBe(sha);
    expect(matchesSignedPdf(verified, tamperedSha)).toBe(false);
    expect((await contractRow(signed.contractUlid)).status).toBe('signed');
  });

  it('o gerador falhou: PDF final "failed" (409 com o que fazer); "Tentar de novo" reabre e o próximo job resolve', async () => {
    const world = await contractWorld();
    const signed = await signedContract(world);
    const version = await versionRow(signed.versionUlid);
    setPdfRenderer({
      render: async () => {
        throw new PdfRenderError('launch', 'navegador não abriu');
      },
    });
    await expect(
      renderCommercialPdf({ kind: 'contract_final', id: version.id }, logger),
    ).rejects.toBeInstanceOf(PdfRenderError);
    expect((await versionRow(signed.versionUlid)).finalPdfStatus).toBe(CommercialPdfStatus.Failed);
    await expect(
      resolveContractPdf(world.ownerCtx, signed.contractUlid, 'assinado'),
    ).rejects.toThrow(CONTRACT_FLOW_MESSAGES.finalPdfFailed);

    expect(await reopenFailedCommercialPdf({ kind: 'contract_final', id: version.id })).toBe(
      'reopened',
    );
    setPdfRenderer(fakeRenderer([]));
    await renderCommercialPdf({ kind: 'contract_final', id: version.id }, logger);
    expect((await versionRow(signed.versionUlid)).finalPdfStatus).toBe(CommercialPdfStatus.Ready);
    expect(await reopenFailedCommercialPdf({ kind: 'contract_final', id: version.id })).toBe(
      'resolved',
    );
  });

  it.skipIf(chromium === null && !isCi())(
    'pelo Chromium de verdade: o PDF final é um PDF, sem requisição de rede, e o hash gravado é o do arquivo',
    async () => {
      expect(chromium, 'Chromium ausente: defina PLAYWRIGHT_CHROMIUM_PATH').not.toBeNull();
      const world = await contractWorld();
      const signed = await signedContract(world);
      setPdfRenderer(new ChromiumPdfRenderer());
      const version = await versionRow(signed.versionUlid);
      await renderCommercialPdf({ kind: 'contract_final', id: version.id }, logger);
      const final = await versionRow(signed.versionUlid);
      const bytes = await readFile(join(storageRoot(), final.finalPdfPath ?? ''));
      expect(bytes.subarray(0, 4).toString('latin1')).toBe('%PDF');
      expect(createHash('sha256').update(bytes).digest('hex')).toBe(final.finalPdfSha256);
    },
    120_000,
  );
});
