import type { BrDocumentKind } from '../../enums/br-document-kind';
import type { CommercialLinkRevokedReason } from '../../enums/commercial-link-revoked-reason';
import type { QuoteStatus } from '../../enums/quote-status';
import type { QuoteVersionStatus } from '../../enums/quote-version-status';
import { COMMERCIAL_MESSAGES } from './messages';

/**
 * Regras puras do fluxo do orçamento depois do rascunho (ESPEC-FASES-2-4, G.2.2 a G.2.5, G.5.3 e
 * G.5.4; passos C5 e C6): o estado que a página do link mostra (na ordem de A.4), os textos das
 * caixas do aceite, o código curto do documento, os nomes dos arquivos e os textos novos desta
 * frente (os de G.2 continuam em `messages.ts`). Código puro: o servidor e a tela usam o mesmo.
 */

export const QUOTE_FLOW_MESSAGES = Object.freeze({
  blocked:
    'O orçamento ainda não pode sair. Resolva as pendências da lista e toque em "Enviar orçamento" de novo.',
  versionNotFound:
    'Não encontramos esta versão do orçamento. Atualize a página para ver as versões atuais.',
  draftDeleted: 'Rascunho apagado. O orçamento nunca enviado saiu da lista.',
  draftDiscarded: (version: number) =>
    `Rascunho da versão ${version} descartado. A versão enviada continua valendo.`,
  canceled: (number: string) =>
    `Orçamento ${number} cancelado. Os links de aceite foram desativados.`,
  canceledDraft: 'Orçamento cancelado.',
  linkRevoked: (recipient: string) =>
    `Link de ${recipient} desativado. Quem abrir o link antigo vê o aviso e o caminho para pedir outro.`,
  linkReissued: (recipient: string) =>
    `Link novo enviado para ${recipient}. O link anterior deixou de valer. Mande também pelo WhatsApp:`,
  linkAlreadyRevoked: 'Este link já estava desativado. Atualize a página para ver os links atuais.',
  reportedBeforeSend:
    'A data do aceite não pode ser antes do envio desta versão. Confira a data e a hora da conversa.',
  reportedRegistered: (name: string, number: string) =>
    `Aceite de ${name} registrado no orçamento ${number}. O comprovante fica com o selo de aceite informado pela agência.`,
  pdfRegenerating: 'Gerando o PDF de novo… leva alguns segundos.',
  pdfAlreadyReady: 'O PDF já está pronto. Atualize a página para baixar.',
  receiptNotReady: 'O comprovante ainda está sendo gerado. Tente de novo em alguns segundos.',
  receiptFailed:
    'O comprovante não foi gerado (o gerador de PDF falhou). Avise a RecJota para gerar de novo; o aceite já está registrado.',
  noReceipt: 'Este orçamento ainda não tem aceite, então não há comprovante para baixar.',
  portalCodeAction: (number: string) => `aceitar o orçamento ${number}`,
  integrityBroken:
    'Não conseguimos mostrar este orçamento agora (o documento não confere com o registro). A RecJota foi avisada; tente de novo mais tarde.',
  powersRoleRequired: 'Informe o seu cargo na empresa (ex.: sócia, diretora, gerente).',
  pjSignerCpf: 'Informe o seu CPF (a pessoa que aceita em nome da empresa).',
  signerCpf:
    'Informe o seu CPF (11 números). Para aceitar em nome de uma empresa, peça à RecJota um orçamento com o CNPJ.',
  powersRequired: 'Marque que tem poderes para contratar em nome da empresa.',
  portalAccountEmail:
    'Sua conta não tem e-mail para receber o código. Fale com a RecJota para corrigir o cadastro.',
  restoreBlocked: (date: string) => COMMERCIAL_MESSAGES.quote.restoreAttention(date),
});

/** Estados da página do link do orçamento (G.2.5, tabela de situações). */
export type PublicQuoteState =
  | 'not_found'
  | 'client_archived'
  | 'superseded'
  | 'revoked'
  | 'canceled'
  | 'link_expired'
  | 'accepted'
  | 'declined'
  | 'expired'
  | 'open';

export interface PublicQuoteStateInput {
  /** O link existe (token bem formado, do propósito certo)? */
  found: boolean;
  clientArchived: boolean;
  link: {
    revokedAt: Date | null;
    revokedReason: CommercialLinkRevokedReason | null;
    expiresAt: Date;
  } | null;
  quote: { status: QuoteStatus; acceptedVersion: number | null } | null;
  version: { version: number; status: QuoteVersionStatus; expiresAt: Date | null } | null;
  now: Date;
}

/**
 * O estado da página, na ordem de A.4 (inexistente → cliente arquivado → substituído → revogado →
 * vencido → encerrado) e depois a situação do orçamento: aceito (quem abre o link da versão aceita
 * vê o comprovante), recusado, vencido, cancelado e, por fim, a versão que deixou de valer.
 */
export function publicQuoteState(input: PublicQuoteStateInput): PublicQuoteState {
  if (!input.found || input.link === null || input.quote === null || input.version === null) {
    return 'not_found';
  }
  if (input.clientArchived) {
    return 'client_archived';
  }
  const { link, quote, version, now } = input;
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
  if (link.expiresAt.getTime() <= now.getTime()) {
    return 'link_expired';
  }
  switch (quote.status) {
    case 'accepted':
      return quote.acceptedVersion === version.version ? 'accepted' : 'superseded';
    case 'declined':
      return 'declined';
    case 'canceled':
      return 'canceled';
    case 'expired':
      return 'expired';
    case 'draft':
      return 'not_found';
    case 'sent':
      break;
  }
  if (version.status !== 'sent') {
    return 'superseded';
  }
  if (version.expiresAt !== null && now.getTime() > version.expiresAt.getTime()) {
    return 'expired';
  }
  return 'open';
}

/**
 * Código curto do documento a partir do SHA-256 do conteúdo, em grupos de 4 em caixa alta: 3
 * grupos na página ("Código do documento: 3F2A-91C0-7B1E") e 2 no rodapé do PDF ("cód. 3F2A-91C0").
 */
export function documentCodeOf(sha256: string, groups = 3): string {
  if (!/^[0-9a-f]{64}$/i.test(sha256)) {
    throw new RangeError('O código do documento vem de um SHA-256 em hexadecimal.');
  }
  const upper = sha256.toUpperCase();
  return Array.from({ length: groups }, (_, index) => upper.slice(index * 4, index * 4 + 4)).join(
    '-',
  );
}

/** Versão dos textos das caixas do aceite (gravada em `quote_acceptances.consent_version`). */
export const ACCEPTANCE_CONSENT_VERSION = 'aceite-v1' as const;

export interface AcceptanceConsentInput {
  number: string;
  version: number;
  contentSha256: string;
  /** Contratante PJ: a caixa de poderes entra, com a empresa. */
  contratante: { kind: BrDocumentKind; name: string };
}

/**
 * Os textos exatos das caixas que a pessoa marca (G.2.5, passo 1), como ficam no comprovante: ler o
 * documento, aceitar eletronicamente e, na PJ, ter poderes para contratar.
 */
export function acceptanceConsentTexts(input: AcceptanceConsentInput): Record<string, string> {
  const texts: Record<string, string> = {
    read: COMMERCIAL_MESSAGES.publicQuote.readConfirm(
      input.number,
      input.version,
      documentCodeOf(input.contentSha256),
    ),
    esign: COMMERCIAL_MESSAGES.publicQuote.esignConfirm,
  };
  if (input.contratante.kind === 'cnpj') {
    texts.powers = COMMERCIAL_MESSAGES.publicQuote.powersConfirm(input.contratante.name);
  }
  return texts;
}

/** "orcamento-2026-113-v2.pdf". */
export function quotePdfFilename(number: string, version: number): string {
  return `orcamento-${number.replace('/', '-')}-v${version}.pdf`;
}

/** "comprovante-orcamento-2026-113.pdf". */
export function quoteReceiptFilename(number: string): string {
  return `comprovante-orcamento-${number.replace('/', '-')}.pdf`;
}

/**
 * Pasta dos documentos do orçamento (A.12 e G.6): do cliente (`clients/<id>/comercial/orcamentos/
 * <quoteUlid>`) ou, antes da conversão, do contato (`agencia/contatos/<leadUlid>/orcamentos/
 * <quoteUlid>`; sai com "Excluir contato").
 */
export function quoteDocumentsFolder(input: {
  clientId: number | null;
  leadUlid: string | null;
  quoteUlid: string;
}): string {
  if (input.clientId !== null) {
    return `clients/${input.clientId}/comercial/orcamentos/${input.quoteUlid}`;
  }
  if (input.leadUlid === null) {
    throw new RangeError('Orçamento sem cliente nem contato não tem pasta.');
  }
  return `agencia/contatos/${input.leadUlid}/orcamentos/${input.quoteUlid}`;
}

/** "v2-3f2a91c0.pdf" (versão e os 8 primeiros do SHA-256 do PDF). */
export function quoteVersionPdfName(version: number, pdfSha256: string): string {
  return `v${version}-${pdfSha256.slice(0, 8)}.pdf`;
}

/** "comprovante-<aceiteUlid>.pdf". */
export function quoteReceiptPdfName(acceptanceUlid: string): string {
  return `comprovante-${acceptanceUlid}.pdf`;
}
