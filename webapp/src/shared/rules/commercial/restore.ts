import { DocumentSequenceScope } from '../../enums/document-sequence-scope';
import { formatDocumentNumber } from '../document-number';

/**
 * O comercial na guarda de restauração (ESPEC-FASES-2-4, A.15 e G.9; passo C9): os textos que o
 * `posts:before-restore` e o `posts:after-restore` imprimem, a linha de auditoria dos números
 * pulados e o aviso do `posts:laravel-rollback`. Código puro.
 */

const SCOPE_NOUN: Readonly<Record<DocumentSequenceScope, string>> = Object.freeze({
  [DocumentSequenceScope.Quote]: 'orçamento',
  [DocumentSequenceScope.Contract]: 'contrato',
  [DocumentSequenceScope.Receivable]: 'cobrança',
});

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** "Números 2026/114 a 2026/116 de orçamento pulados pela restauração" (auditoria e CLI). */
export function sequencesSkippedLine(
  scope: DocumentSequenceScope,
  year: number,
  from: number,
  to: number,
): string {
  const first = formatDocumentNumber(scope, year, from);
  const range = from === to ? first : `${first} a ${formatDocumentNumber(scope, year, to)}`;
  return `Números ${range} de ${SCOPE_NOUN[scope]} pulados pela restauração (já tinham sido usados depois do ponto; nenhum documento novo repete um deles).`;
}

/** "Reenvie ou confira: 2026/113 (Clínica Sol)". */
export function resendOrCheckLine(
  number: string | null,
  party: string | null,
  ulid: string,
): string {
  const label = number ?? ulid;
  return `Reenvie ou confira: ${label}${party ? ` (${party})` : ''}`;
}

/** A linha do documento que não existe no banco restaurado (criado depois do ponto). */
export function missingAfterRestoreLine(ulid: string): string {
  return `Não existe no banco restaurado (feito depois do ponto): ${ulid}. Confira com o cliente pelo comprovante enviado por e-mail.`;
}

export const COMMERCIAL_RESTORE_TEXT = Object.freeze({
  beforeHeading: 'Comercial:',
  acceptedQuotes: (count: number) =>
    `${plural(count, 'orçamento aceito', 'orçamentos aceitos')} depois do ponto (o aceite some com o banco e o documento fica marcado para conferência).`,
  signedContracts: (count: number) =>
    `${plural(count, 'contrato assinado', 'contratos assinados')} depois do ponto (a assinatura some com o banco e o documento fica marcado para conferência).`,
  sequences: (count: number) =>
    `${plural(count, 'numeração guardada', 'numerações guardadas')} (o after-restore não repete números já usados).`,
  linksRevoked: (count: number) =>
    `${plural(count, 'link de orçamento ou contrato revogado', 'links de orçamento ou contrato revogados')} (reenvie pelo painel o que ainda precisar de resposta).`,
  marked: (count: number) =>
    `${plural(count, 'documento marcado', 'documentos marcados')} para conferência ("Conferi o comprovante" libera).`,
  laravelRollback: (quotes: number, contracts: number) =>
    `${plural(quotes, 'orçamento', 'orçamentos')} e ${plural(contracts, 'contrato', 'contratos')} não existem no Laravel: depois da volta, eles só ficam nos PDFs e nos e-mails já enviados. Baixe os PDFs assinados antes, em Comercial → Contratos.`,
  cleared: 'Pronto: o documento foi conferido e voltou a aceitar envio, revisão e contrato.',
  notMarked: 'Este documento não estava marcado pela restauração. Nada mudou.',
  clearForbidden:
    'Só o proprietário ou um administrador da agência pode confirmar a conferência depois da restauração.',
} as const);
