/**
 * O comercial na exclusão LGPD do cliente (ESPEC-FASES-2-4, A.14, C-D6 e G.9; passo C9): com
 * contrato assinado, a tela LGPD mostra o aviso e exige a caixa marcada antes de excluir — os
 * contratos e as evidências de assinatura saem junto, e a agência baixa os PDFs assinados antes.
 * Código puro (servidor e navegador).
 */

/** O campo da caixa no formulário "Excluir definitivamente". */
export const SIGNED_CONTRACTS_FIELD = 'contratosBaixados';

/** "Este cliente tem 2 contratos assinados. A exclusão apaga também…" (G.9). */
export function signedContractsWarning(count: number): string {
  const many = count === 1 ? '1 contrato assinado' : `${count} contratos assinados`;
  return `Este cliente tem ${many}. A exclusão apaga também os contratos e as evidências de assinatura. Baixe os PDFs assinados antes, em Comercial → Contratos.`;
}

export const COMMERCIAL_LGPD_TEXT = Object.freeze({
  checkboxLabel:
    'Já baixei os PDFs assinados (ou não preciso deles) e entendo que os contratos e as evidências de assinatura serão apagados.',
  checkboxRequired:
    'Marque a caixa confirmando que baixou os PDFs assinados (Comercial → Contratos) antes de excluir. Nada foi apagado.',
} as const);
