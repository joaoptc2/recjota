import type { CommercialLinkRevokedReason } from '../../enums/commercial-link-revoked-reason';
import type { ContractStatus } from '../../enums/contract-status';
import type { ContractVersionStatus } from '../../enums/contract-version-status';
import type { SignerStatus } from '../../enums/signer-status';
import { AGENCY_TIMEZONE, addCalendarDays, agencyToday, endOfAgencyDay } from '../agency-time';
import { isValidCpf } from '../br-document';
import { formatIn } from '../datetime';
import type { ContractTerms, ContractTermsIssue } from './contract-terms';
import { COMMERCIAL_MESSAGES } from './messages';
import { type ContratadaRequired, contratadaBlocker } from './quote-blockers';
import { documentCodeOf } from './quote-flow';

/**
 * Regras puras do contrato depois do rascunho (ESPEC-FASES-2-4, G.2.4, G.2.6, G.2.8, G.5.5 e
 * G.5.6; passos C7a e C7b): o estado da página do link de assinatura (na ordem de A.4), os textos
 * exatos das caixas da assinatura, a vez de cada signatário (RecJota primeiro, contratante fecha,
 * C-D7), o prazo para assinar em Recife, os nomes dos arquivos, as iniciais da verificação pública
 * e o que a Fase 2 lê do contrato assinado (`entitlementsFromTerms`). Os textos de G.2 continuam
 * em `messages.ts`; aqui ficam os novos desta frente.
 *
 * Assinatura eletrônica simples com evidências (código por e-mail, IP, hora do banco, hash
 * encadeado), base MP 2.200-2/2001, art. 10, §2º. Nenhum texto promete validade de cartório nem
 * cita a Lei 14.063/2020 como base. Minuta `contrato-v1` a revisar com advogado. Código puro.
 */

export const CONTRACT_FLOW_MESSAGES = Object.freeze({
  versionNotFound:
    'Não encontramos esta versão do contrato. Atualize a página para ver a versão atual.',
  signerNotFound: 'Não encontramos este signatário. Atualize a página e tente de novo.',
  quoteNotAccepted:
    'Só orçamento aceito vira contrato. Espere o aceite do cliente ou registre o aceite informado.',
  contractNotRequired:
    'Este orçamento foi aceito sem exigir contrato: a cobrança já foi liberada no aceite.',
  clientArchived:
    'Este cliente está arquivado. Reative o cliente para fazer ou enviar um contrato.',
  created: (quoteNumber: string) =>
    `Contrato criado em rascunho a partir do orçamento ${quoteNumber}. Confira os campos e envie para assinatura.`,
  alreadyExistsDraft:
    'Este orçamento já tem um contrato em rascunho. Abra o contrato existente para continuar.',
  saved:
    'Rascunho do contrato salvo. Ele só vai para o cliente quando você enviar para assinatura.',
  deadlinePassed:
    "O prazo para assinar esta versão terminou. Toque em 'Corrigir contrato' para abrir um prazo novo.",
  notDraft:
    "Este contrato já foi enviado e não muda mais. Para mudar, toque em 'Corrigir contrato'.",
  blocked:
    "O contrato ainda não pode sair. Resolva as pendências da lista e toque em 'Enviar para assinatura' de novo.",
  sentAgencyNow: (number: string) =>
    `Contrato ${number} enviado para assinatura. Agora assine pela RecJota: toque em 'Assinar pela RecJota' e confirme com o código do seu e-mail.`,
  sentAgencyNotified: (number: string, signer: string) =>
    `Contrato ${number} enviado para assinatura. ${signer} recebeu o aviso para assinar pela RecJota; depois disso o link vai sozinho para o contratante.`,
  signerNameRequired: 'Informe o nome de quem assina pelo contratante.',
  signerCpfRequired:
    'Informe o CPF de quem assina pelo contratante (11 números). O CPF é conferido na hora de assinar.',
  signerEmailRequired:
    'Informe o e-mail de quem assina pelo contratante. O link e o código de confirmação vão para ele.',
  corrected: (version: number) =>
    `Contrato corrigido: a versão ${version} começa como rascunho, copiada da anterior. As assinaturas já feitas foram anuladas e todos assinam de novo.`,
  canceled: (label: string) =>
    `Contrato ${label} cancelado. Os links de assinatura foram desativados.`,
  alreadyCanceled: 'Este contrato já foi cancelado. Atualize a página para ver a situação atual.',
  notAwaiting:
    'Este contrato não está aguardando assinaturas. Atualize a página para ver a situação atual.',
  emailReplaced: (masked: string) => `E-mail do signatário trocado para ${masked}.`,
  emailReplacedWithLink: (masked: string) =>
    `E-mail do signatário trocado para ${masked}. O link anterior deixou de valer e o novo já foi enviado. Mande também pelo WhatsApp:`,
  emailReplaceSigned: 'Só dá para trocar o e-mail de quem ainda não assinou.',
  emailReplaceAgency:
    'O e-mail da RecJota é o do representante em Configurações → Comercial. Para trocar, mude o representante lá.',
  emailUnchanged: 'O e-mail informado é o mesmo de antes. Nada foi alterado.',
  reminded: (name: string) =>
    `Lembrete enviado para ${name}, com um link novo (o anterior deixou de valer). Mande também pelo WhatsApp:`,
  remindedAgency: (name: string) => `Lembrete enviado para ${name}, que assina pela RecJota.`,
  remindNotPending:
    'Este signatário não tem assinatura pendente. Atualize a página para ver a situação atual.',
  remindNotSent:
    'O contrato ainda não foi enviado para assinatura. Envie primeiro; o lembrete vem depois.',
  remindNotYourTurn:
    'O contratante só recebe o link depois que a RecJota assina. Lembre primeiro o representante da RecJota.',
  alreadySigned: 'Esta assinatura já foi registrada. Atualize a página para ver a situação atual.',
  codeAction: (number: string) => `assinar o contrato ${number}`,
  agencyCodeAction: (number: string) => `assinar o contrato ${number} pela RecJota`,
  codeSent: (maskedEmail: string) =>
    `Enviamos um código de 6 números para ${maskedEmail}. Ele vale por 10 minutos. Não chegou? Confira a caixa de spam.`,
  publicNotFound: COMMERCIAL_MESSAGES.publicQuote.notFound,
  publicRevoked:
    'Este link foi desativado pela RecJota. Fale com ela pelo WhatsApp para receber um link novo.',
  publicExpired:
    'O prazo para assinar este contrato terminou. Fale com a RecJota para receber um link novo.',
  publicCanceled:
    'Este contrato foi cancelado pela RecJota. Se tiver dúvidas, fale com ela pelo WhatsApp.',
  publicWaitingAgency:
    'A RecJota ainda não assinou este contrato. Assim que ela assinar, você recebe o link para assinar por e-mail.',
  publicDeclined:
    'Você informou que não vai assinar este contrato. Se mudou de ideia, fale com a RecJota para receber um link novo.',
  publicAlreadySigned:
    'Sua assinatura já está registrada. Assim que todos assinarem, o PDF final chega por e-mail.',
  publicSigned: (date: string, time: string) =>
    `Contrato assinado por todos em ${date} às ${time} (horário de Recife).`,
  finalPdfFailed:
    "O PDF final não foi gerado (o gerador de PDF falhou). A assinatura já está registrada; toque em 'Gerar PDF de novo' ou avise a RecJota.",
  finalPdfNotSigned: 'O PDF assinado só existe depois que todos assinam.',
  integrityBroken:
    'Não conseguimos mostrar este contrato agora (o documento não confere com o registro). A RecJota foi avisada; tente de novo mais tarde.',
  pdfRegenerating: 'Gerando o PDF de novo… leva alguns segundos.',
  pdfAlreadyReady: 'O PDF já está pronto. Atualize a página para baixar.',
  verifySituationSigned: (date: string, time: string) =>
    `Assinado por todos em ${date} ${time} (Recife)`,
  verifySituationAwaiting: 'Aguardando assinaturas',
  verifySituationSuperseded: 'Substituído por uma versão corrigida (esta versão não vale mais)',
  verifySituationCanceled: 'Cancelado pela RecJota antes da conclusão',
});

// ---------------------------------------------------------------------------
// Caixas da assinatura (G.2.6)

/** Versão dos textos das caixas da assinatura (gravada no payload e no signatário). */
export const SIGNATURE_CONSENT_VERSION = 'assinatura-v1' as const;

export interface SignatureConsentInput {
  number: string;
  version: number;
  contentSha256: string;
}

/**
 * Os textos exatos das caixas que o signatário marca (G.2.6), como ficam nas evidências: ler o
 * contrato (com o código do documento) e assinar eletronicamente com código no e-mail.
 */
export function signatureConsentTexts(input: SignatureConsentInput): Record<string, string> {
  return {
    read: COMMERCIAL_MESSAGES.publicContract.readConfirm(
      input.number,
      input.version,
      documentCodeOf(input.contentSha256),
    ),
    esign: COMMERCIAL_MESSAGES.publicContract.esignConfirm,
  };
}

// ---------------------------------------------------------------------------
// Vez de cada signatário (C-D7: RecJota primeiro, contratante fecha)

export interface SignerTurnRow {
  status: SignerStatus;
  signOrder: number;
}

/** O próximo a assinar (o primeiro pendente pela ordem), ou `null` quando ninguém falta. */
export function nextSignerOf<T extends SignerTurnRow>(signers: readonly T[]): T | null {
  const pending = signers
    .filter((signer) => signer.status === 'pending')
    .sort((a, b) => a.signOrder - b.signOrder);
  return pending[0] ?? null;
}

/** Quantas assinaturas, de ordem menor que a deste signatário, ainda não aconteceram. */
export function earlierPendingCount(signers: readonly SignerTurnRow[], signOrder: number): number {
  return signers.filter((signer) => signer.signOrder < signOrder && signer.status !== 'signed')
    .length;
}

/** Todos assinaram? (Nenhum pendente, recusado ou anulado na versão.) */
export function allSigned(signers: readonly SignerTurnRow[]): boolean {
  return signers.length > 0 && signers.every((signer) => signer.status === 'signed');
}

// ---------------------------------------------------------------------------
// Estado da página do link (G.2.6)

export type PublicContractState =
  | 'not_found'
  | 'client_archived'
  | 'superseded'
  | 'revoked'
  | 'canceled'
  | 'link_expired'
  | 'signed'
  | 'declined'
  | 'already_signed'
  | 'waiting_agency'
  | 'open';

export interface PublicContractStateInput {
  found: boolean;
  clientArchived: boolean;
  link: {
    revokedAt: Date | null;
    revokedReason: CommercialLinkRevokedReason | null;
    expiresAt: Date;
  } | null;
  contract: { status: ContractStatus } | null;
  version: { status: ContractVersionStatus } | null;
  signer: SignerTurnRow | null;
  /** Assinaturas de ordem menor ainda não feitas (a da RecJota, para o contratante). */
  earlierPending: number;
  now: Date;
}

/**
 * O estado da página, na ordem de A.4 (inexistente → cliente arquivado → substituído → revogado →
 * vencido → encerrado) e depois a situação do contrato e do signatário: assinado por todos,
 * versão corrigida, recusa, assinatura já feita, vez da RecJota e, por fim, aberto para assinar.
 */
export function publicContractState(input: PublicContractStateInput): PublicContractState {
  const { link, contract, version, signer } = input;
  if (!input.found || link === null || contract === null || version === null || signer === null) {
    return 'not_found';
  }
  if (input.clientArchived) {
    return 'client_archived';
  }
  if (link.revokedAt !== null) {
    switch (link.revokedReason) {
      case 'superseded':
        return 'superseded';
      case 'canceled':
        return 'canceled';
      default:
        return 'revoked';
    }
  }
  if (link.expiresAt.getTime() <= input.now.getTime()) {
    return 'link_expired';
  }
  if (contract.status === 'canceled') {
    return 'canceled';
  }
  if (contract.status === 'signed' && version.status === 'signed') {
    return 'signed';
  }
  if (version.status !== 'sent' || signer.status === 'voided') {
    return 'superseded';
  }
  if (signer.status === 'declined') {
    return 'declined';
  }
  if (signer.status === 'signed') {
    return 'already_signed';
  }
  if (input.earlierPending > 0) {
    return 'waiting_agency';
  }
  return contract.status === 'awaiting_signatures' ? 'open' : 'superseded';
}

// ---------------------------------------------------------------------------
// Pendências do signatário do contratante (somam-se a `validateContractTerms`)

export interface ContratanteSignerInput {
  name: string;
  document: string;
  documentKind: string;
  email: string;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** O que falta no signatário do contratante para o envio (nome, CPF válido e e-mail). */
export function contratanteSignerBlockers(
  signer: ContratanteSignerInput | null,
): ContractTermsIssue[] {
  const issues: ContractTermsIssue[] = [];
  if (signer === null || signer.name.trim().length < 3) {
    issues.push({
      field: 'signers.contratante.name',
      message: CONTRACT_FLOW_MESSAGES.signerNameRequired,
    });
  }
  if (signer === null || signer.documentKind !== 'cpf' || !isValidCpf(signer.document)) {
    issues.push({
      field: 'signers.contratante.document',
      message: CONTRACT_FLOW_MESSAGES.signerCpfRequired,
    });
  }
  if (signer === null || !EMAIL.test(signer.email.trim())) {
    issues.push({
      field: 'signers.contratante.email',
      message: CONTRACT_FLOW_MESSAGES.signerEmailRequired,
    });
  }
  return issues;
}

/**
 * O que impede o envio do contrato além dos termos: o signatário do contratante e a contratada
 * (razão social e CNPJ válido das Configurações → Comercial; o CNPJ nasce em branco, decisão C-D16,
 * com o mesmo texto do orçamento). A mesma lista no editor ao abrir, ao salvar e no envio.
 */
export function contractPartyBlockers(
  signer: ContratanteSignerInput | null,
  contratada: ContratadaRequired | null,
): ContractTermsIssue[] {
  const missing = contratadaBlocker(contratada);
  return [...contratanteSignerBlockers(signer), ...(missing === null ? [] : [missing])];
}

// ---------------------------------------------------------------------------
// Prazo, arquivos e verificação

/** Data do documento e prazo para assinar: N dias corridos, até 23:59:59 de Recife. */
export function signingDeadline(now: Date, days: number): { issuedOn: string; deadlineAt: Date } {
  if (!Number.isInteger(days) || days < 1) {
    throw new RangeError('O prazo para assinar precisa de pelo menos 1 dia.');
  }
  const issuedOn = agencyToday(now);
  return { issuedOn, deadlineAt: endOfAgencyDay(addCalendarDays(issuedOn, days)) };
}

/** Pasta dos PDFs do contrato (A.12 e G.6): sempre do cliente. */
export function contractDocumentsFolder(clientId: number, contractUlid: string): string {
  return `clients/${clientId}/comercial/contratos/${contractUlid}`;
}

/** "v1-3f2a91c0.pdf" (versão e os 8 primeiros do SHA-256 do PDF). */
export function contractVersionPdfName(version: number, pdfSha256: string): string {
  return `v${version}-${pdfSha256.slice(0, 8)}.pdf`;
}

/** "final-9b1e0c77.pdf" (PDF assinado, com a página de evidências). */
export function contractFinalPdfName(pdfSha256: string): string {
  return `final-${pdfSha256.slice(0, 8)}.pdf`;
}

/** "contrato-2026-045-v1.pdf". */
export function contractPdfFilename(number: string, version: number): string {
  return `contrato-${number.replace('/', '-')}-v${version}.pdf`;
}

/** "contrato-2026-045-assinado.pdf". */
export function contractFinalFilename(number: string): string {
  return `contrato-${number.replace('/', '-')}-assinado.pdf`;
}

/** "Ana Souza" → "A. S." (primeira e última palavra; a verificação pública não mostra nomes). */
export function signerInitials(name: string): string {
  const words = name
    .normalize('NFC')
    .trim()
    .split(/\s+/)
    .filter((word) => /\p{L}/u.test(word));
  if (words.length === 0) {
    return '';
  }
  const picked =
    words.length === 1 ? [words[0] as string] : [words[0] as string, words.at(-1) as string];
  return picked
    .map((word) => `${(word.match(/\p{L}/u)?.[0] ?? '').toLocaleUpperCase('pt-BR')}.`)
    .join(' ');
}

/** A situação que a verificação pública mostra (G.2.8). */
export function verificationSituation(input: {
  contractStatus: ContractStatus;
  versionStatus: ContractVersionStatus;
  completedAt: Date | null;
}): string {
  if (input.versionStatus === 'signed' && input.completedAt !== null) {
    return CONTRACT_FLOW_MESSAGES.verifySituationSigned(
      formatIn(input.completedAt, 'dd/MM/yyyy', AGENCY_TIMEZONE),
      formatIn(input.completedAt, 'HH:mm', AGENCY_TIMEZONE),
    );
  }
  if (input.versionStatus === 'superseded') {
    return CONTRACT_FLOW_MESSAGES.verifySituationSuperseded;
  }
  if (input.contractStatus === 'canceled') {
    return CONTRACT_FLOW_MESSAGES.verifySituationCanceled;
  }
  return CONTRACT_FLOW_MESSAGES.verifySituationAwaiting;
}

// ---------------------------------------------------------------------------
// O que as Fases 2 e 5 leem do contrato assinado (G.5.6)

export interface CommercialEntitlements {
  /** Fotos incluídas e preço da extra: a Nova galeria oferece o combinado (C12). */
  photosIncluded: number | null;
  extraPhotoCents: number | null;
  /** Nome do pacote de fotos do contrato (`terms.photoPackage`, ESPEC-FASE-5, G5-D6). */
  photoPackageName: string | null;
  piecesPerMonth: number | null;
  revisionRoundsPerPiece: number | null;
  extraPieceCents: number | null;
  extraRoundCents: number | null;
}

/**
 * O escopo contado dos termos assinados (nulos quando o contrato não tem pacote mensal). As fotos
 * vêm de `photoPackage` (o item "Pacote de fotos" do orçamento, em qualquer contrato; G5-D6) e, sem
 * ele, do pacote mensal (`monthly`): contratos assinados antes da Fase 5 não têm o campo e
 * continuam lendo o mensal.
 */
export function entitlementsFromTerms(
  terms: Pick<ContractTerms, 'monthly'> & Partial<Pick<ContractTerms, 'photoPackage'>>,
): CommercialEntitlements {
  const monthly = terms.monthly;
  const photoPackage = terms.photoPackage ?? null;
  return {
    photosIncluded: photoPackage?.photosIncluded ?? monthly?.photosIncluded ?? null,
    extraPhotoCents:
      photoPackage !== null ? photoPackage.extraPhotoCents : (monthly?.extraPhotoCents ?? null),
    photoPackageName: photoPackage?.name ?? null,
    piecesPerMonth: monthly?.piecesPerMonth ?? null,
    revisionRoundsPerPiece: monthly?.revisionRoundsPerPiece ?? null,
    extraPieceCents: monthly?.extraPieceCents ?? null,
    extraRoundCents: monthly?.extraRoundCents ?? null,
  };
}
