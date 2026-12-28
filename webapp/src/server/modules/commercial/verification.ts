import 'server-only';
import { and, asc, eq, ne } from 'drizzle-orm';
import { RATE_LIMITS, rateLimitIp, throttle } from '@/server/auth/rate-limit';
import { type DbOrTx, getDb } from '@/server/db/client';
import { contractSigners, contracts, contractVersions } from '@/server/db/schema';
import { requestEvidence } from '@/server/lib/evidence';
import { formatVerificationCode, normalizeVerificationCode } from '@/shared/commercial-view';
import { ContractStatus, SignerStatus } from '@/shared/enums';
import { signerInitials, verificationSituation } from '@/shared/rules/commercial/contract-flow';
import { COMMERCIAL_MESSAGES } from '@/shared/rules/commercial/messages';
import { documentNumberOf } from './numbering';

/**
 * Verificação pública do documento (`/verificar/<código>`; ESPEC-FASES-2-4, G.2.8; passo C7b):
 * quem tem o PDF digita os 16 caracteres impressos e vê **só o permitido** — tipo, número, versão,
 * situação, data da conclusão, as iniciais dos signatários e os hashes (do conteúdo, do PDF
 * enviado e do PDF final assinado). Nada de nome completo, CPF, e-mail, IP ou valores. O arquivo
 * é conferido no navegador (o SHA-256 do arquivo escolhido contra `finalPdfSha256`): o arquivo
 * não sai do aparelho. Limite `verifyDocumentIp` (30 por hora por IP) antes de qualquer consulta.
 * Contrato rascunho não tem código; o de um contrato cancelado aparece como cancelado.
 */

export type VerifiedDocument =
  | { status: 'not_found'; message: string }
  | {
      status: 'found';
      kind: 'contract';
      /** "2026/045". */
      number: string;
      version: number;
      /** "Assinado por todos em 16/01/2027 15:20 (Recife)", "Aguardando assinaturas", … */
      situation: string;
      signed: boolean;
      completedAt: string | null;
      /** "A. S." e "R. J.", na ordem de assinatura (só quem assinou). */
      signerInitials: string[];
      /** "XXXX-XXXX-XXXX-XXXX". */
      code: string;
      contentSha256: string | null;
      versionPdfSha256: string | null;
      finalPdfSha256: string | null;
    };

/** A consulta (sem limite): o código já normalizado. */
export async function findVerifiedDocument(
  code: string,
  db: DbOrTx = getDb(),
): Promise<VerifiedDocument> {
  const notFound = {
    status: 'not_found',
    message: COMMERCIAL_MESSAGES.verify.notFound,
  } as const;
  const [row] = await db
    .select({ version: contractVersions, contract: contracts })
    .from(contractVersions)
    .innerJoin(contracts, eq(contracts.id, contractVersions.contractId))
    .where(and(eq(contractVersions.verificationCode, code), ne(contractVersions.status, 'draft')))
    .limit(1);
  const number = row === undefined ? null : documentNumberOf('contract', row.contract);
  if (row === undefined || number === null || row.version.frozenAt === null) {
    return notFound;
  }
  const { version, contract } = row;
  const signers = await db
    .select({ name: contractSigners.name })
    .from(contractSigners)
    .where(
      and(
        eq(contractSigners.contractVersionId, version.id),
        eq(contractSigners.status, SignerStatus.Signed),
      ),
    )
    .orderBy(asc(contractSigners.signOrder), asc(contractSigners.id));
  const signed =
    version.status === 'signed' &&
    contract.status === ContractStatus.Signed &&
    version.completedAt !== null;
  return {
    status: 'found',
    kind: 'contract',
    number,
    version: version.version,
    situation: verificationSituation({
      contractStatus: contract.status,
      versionStatus: version.status,
      completedAt: version.completedAt,
    }),
    signed,
    completedAt: version.completedAt?.toISOString() ?? null,
    signerInitials: signers.map((signer) => signerInitials(signer.name)),
    code: formatVerificationCode(code),
    contentSha256: version.contentSha256,
    versionPdfSha256: version.pdfSha256,
    finalPdfSha256: signed ? version.finalPdfSha256 : null,
  };
}

/** `verifyDocument(código)`: o que a página pública mostra (código malformado = não encontrado). */
export async function verifyDocument(rawCode: unknown): Promise<VerifiedDocument> {
  const evidence = await requestEvidence();
  await throttle(RATE_LIMITS.verifyDocumentIp, rateLimitIp(evidence.ip));
  const code = typeof rawCode === 'string' ? normalizeVerificationCode(rawCode) : null;
  if (code === null) {
    return { status: 'not_found', message: COMMERCIAL_MESSAGES.verify.notFound };
  }
  return findVerifiedDocument(code);
}

/** O arquivo escolhido é o PDF final assinado? (SHA-256 em hexadecimal, sem diferenciar caixa.) */
export function matchesSignedPdf(document: VerifiedDocument, fileSha256: string): boolean {
  return (
    document.status === 'found' &&
    document.finalPdfSha256 !== null &&
    document.finalPdfSha256.toLowerCase() === fileSha256.trim().toLowerCase()
  );
}
