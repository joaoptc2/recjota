import 'server-only';
import { getRequestContext } from '@/server/authz/context';
import { type ActionResult, actionFailure, formText } from '@/server/lib/action-result';
import { COMMERCIAL_ROUTES } from '@/shared/commercial-view';
import { withPanelNotice } from '@/shared/panel-notices';
import { QUOTE_EDITOR_MESSAGES } from '@/shared/rules/commercial/agency-screens';
import type { ContractTermsIssue } from '@/shared/rules/commercial/contract-terms';
import type { QuoteBlocker } from '@/shared/rules/commercial/quote-blockers';
import { confirmAgencySignature, requestAgencySignatureCode } from './actions/contract-signatures';
import {
  cancelContract,
  correctContract,
  createContractFromQuote,
  remindSigner,
  replaceSignerEmail,
  saveContractDraft,
  sendContractForSignature,
} from './actions/contracts';
import { reissueQuoteLink, revokeQuoteLink } from './actions/quote-links';
import {
  cancelQuote,
  createQuote,
  discardQuoteDraft,
  reviseQuote,
  saveQuoteDraft,
} from './actions/quotes';
import { registerReportedAcceptance } from './actions/reported-acceptance';
import { sendQuote } from './actions/send-quote';
import { regenerateContractPdf } from './contract-pdf';
import { regenerateQuotePdf } from './pdf-job';

/**
 * Funções prontas das Server Actions das telas da agência do orçamento e do contrato
 * (ESPEC-FASES-2-4, G.2.2, G.2.4 e G.5; passo C10b; `src/app/_actions/commercial-documents.ts`):
 * leem o `FormData` ou o objeto que o editor monta, chamam o caso de uso com o contexto da
 * requisição e devolvem `ActionResult` com a mensagem da tela. O erro de domínio vira a mensagem
 * dele (com os erros por campo do Zod e das pendências do envio); nada de regra de negócio aqui.
 * O token do link só volta no instante em que é emitido (envio, reemissão, troca de e-mail,
 * lembrete, assinatura da RecJota), para o "Copiar link" e o WhatsApp.
 */

function checked(formData: FormData, name: string): boolean {
  const value = formText(formData, name);
  return value === 'on' || value === 'true' || value === '1';
}

function objectOf(input: unknown): Record<string, unknown> {
  return typeof input === 'object' && input !== null ? (input as Record<string, unknown>) : {};
}

// ---------------------------------------------------------------------------
// Orçamento

/** "Criar orçamento" (rascunho sem número) → o editor. */
export async function createQuoteAction(formData: FormData): Promise<ActionResult> {
  const party = formText(formData, 'party') ?? '';
  const [kind, ulid] = party.split(':');
  const values = { party, title: formText(formData, 'title') ?? '' };
  try {
    const ctx = await getRequestContext();
    const created = await createQuote(ctx, {
      clientUlid: kind === 'client' ? (ulid ?? '') : null,
      leadUlid: kind === 'lead' ? (ulid ?? '') : null,
      title: values.title,
    });
    return {
      ok: true,
      redirectTo: withPanelNotice(
        COMMERCIAL_ROUTES.quoteEdit(created.quote.ulid),
        'orcamento-criado',
      ),
    };
  } catch (error) {
    const failure = actionFailure(error, { values });
    // O Zod aponta "clientUlid"/"leadUlid"; a tela tem um campo só para a parte.
    const partyErrors = [
      ...(failure.ok ? [] : (failure.errors.clientUlid ?? [])),
      ...(failure.ok ? [] : (failure.errors.leadUlid ?? [])),
    ];
    if (!failure.ok && partyErrors.length > 0) {
      failure.errors = { ...failure.errors, party: partyErrors };
    }
    return failure;
  }
}

export interface SavedDraftData {
  lockVersion: number;
  blockers: QuoteBlocker[];
}

/** "Salvar rascunho" (o objeto do editor; o Zod do servidor confere tudo). */
export async function saveQuoteDraftAction(
  quoteUlid: string,
  input: unknown,
): Promise<ActionResult<SavedDraftData>> {
  try {
    const ctx = await getRequestContext();
    const saved = await saveQuoteDraft(ctx, { ...objectOf(input), quoteUlid });
    return {
      ok: true,
      message:
        saved.blockers.length === 0
          ? QUOTE_EDITOR_MESSAGES.saved
          : QUOTE_EDITOR_MESSAGES.savedWithBlockers(saved.blockers.length),
      data: { lockVersion: saved.version.lockVersion, blockers: saved.blockers },
    };
  } catch (error) {
    return actionFailure(error);
  }
}

export interface SentQuoteData {
  number: string;
  validUntil: string;
  messages: string[];
  recipients: Array<{
    name: string;
    email: string;
    url: string;
    whatsAppUrl: string;
    mailQueued: boolean;
  }>;
}

/** "Enviar orçamento": número por último; devolve os links e o WhatsApp de cada destinatário. */
export async function sendQuoteAction(
  quoteUlid: string,
  input: unknown,
): Promise<ActionResult<SentQuoteData>> {
  try {
    const ctx = await getRequestContext();
    const sent = await sendQuote(ctx, { ...objectOf(input), quoteUlid });
    return {
      ok: true,
      message: sent.messages.join(' '),
      data: {
        number: sent.number,
        validUntil: sent.validUntil,
        messages: sent.messages,
        recipients: sent.recipients.map((recipient) => ({
          name: recipient.name,
          email: recipient.email,
          url: recipient.url,
          whatsAppUrl: recipient.whatsAppUrl,
          mailQueued: recipient.mailQueued,
        })),
      },
    };
  } catch (error) {
    return actionFailure(error);
  }
}

/** "Criar nova versão" → o editor da versão nova (ou a que já estava em rascunho). */
export async function reviseQuoteAction(quoteUlid: string): Promise<ActionResult> {
  try {
    const ctx = await getRequestContext();
    const revised = await reviseQuote(ctx, { quoteUlid });
    return {
      ok: true,
      message: revised.message,
      redirectTo: withPanelNotice(COMMERCIAL_ROUTES.quoteEdit(quoteUlid), 'orcamento-nova-versao'),
    };
  } catch (error) {
    return actionFailure(error);
  }
}

/** "Descartar rascunho" (a v1 nunca enviada apaga o orçamento e volta para a lista). */
export async function discardQuoteDraftAction(
  versionUlid: string,
  lockVersion: number,
): Promise<ActionResult> {
  try {
    const ctx = await getRequestContext();
    const result = await discardQuoteDraft(ctx, { versionUlid, lockVersion });
    return result.deleted
      ? {
          ok: true,
          message: result.message,
          redirectTo: withPanelNotice(COMMERCIAL_ROUTES.hub(), 'orcamento-descartado'),
        }
      : { ok: true, message: result.message };
  } catch (error) {
    return actionFailure(error);
  }
}

/** "Cancelar orçamento" (com a situação vista na tela; motivo e aviso opcionais). */
export async function cancelQuoteAction(
  quoteUlid: string,
  expectedStatus: string,
  formData: FormData,
): Promise<ActionResult> {
  const reason = formText(formData, 'reason') ?? '';
  try {
    const ctx = await getRequestContext();
    const result = await cancelQuote(ctx, {
      quoteUlid,
      expectedStatus,
      reason,
      notifyRecipients: checked(formData, 'notifyRecipients'),
    });
    return { ok: true, message: result.message };
  } catch (error) {
    return actionFailure(error, { values: { reason } });
  }
}

export interface IssuedLinkData {
  url: string | null;
  whatsAppUrl: string | null;
}

/** "Reenviar link" (revoga os outros do mesmo e-mail nesta versão). */
export async function reissueQuoteLinkAction(
  linkUlid: string,
): Promise<ActionResult<IssuedLinkData>> {
  try {
    const ctx = await getRequestContext();
    const issued = await reissueQuoteLink(ctx, { linkUlid });
    return {
      ok: true,
      message: issued.message,
      data: { url: issued.url, whatsAppUrl: issued.whatsAppUrl },
    };
  } catch (error) {
    return actionFailure(error);
  }
}

/** "Revogar link". */
export async function revokeQuoteLinkAction(linkUlid: string): Promise<ActionResult> {
  try {
    const ctx = await getRequestContext();
    const result = await revokeQuoteLink(ctx, { linkUlid });
    return { ok: true, message: result.message };
  } catch (error) {
    return actionFailure(error);
  }
}

const REPORTED_FIELDS = [
  'signerName',
  'signerDocument',
  'signerRole',
  'acceptedAtLocal',
  'channel',
  'note',
] as const;

/** "Registrar aceite informado" (o anexo já foi enviado por `/api/anexos/enviar`). */
export async function registerReportedAcceptanceAction(
  quoteUlid: string,
  versionUlid: string,
  formData: FormData,
): Promise<ActionResult> {
  const values: Record<string, string> = {};
  for (const name of REPORTED_FIELDS) {
    values[name] = formText(formData, name) ?? '';
  }
  try {
    const ctx = await getRequestContext();
    const result = await registerReportedAcceptance(ctx, {
      ...values,
      signerRole: values.signerRole === '' ? null : values.signerRole,
      note: values.note === '' ? null : values.note,
      quoteUlid,
      versionUlid,
      evidenceUploadUlid: formText(formData, 'evidenceUploadUlid') ?? '',
    });
    return {
      ok: true,
      message: result.notice === null ? result.message : `${result.message} ${result.notice}`,
    };
  } catch (error) {
    return actionFailure(error, { values });
  }
}

/** "Gerar PDF de novo" de uma versão enviada. */
export async function regenerateQuotePdfAction(
  quoteUlid: string,
  version: number,
): Promise<ActionResult> {
  try {
    const ctx = await getRequestContext();
    const result = await regenerateQuotePdf(ctx, { quoteUlid, version });
    return { ok: true, message: result.message };
  } catch (error) {
    return actionFailure(error);
  }
}

// ---------------------------------------------------------------------------
// Contrato

/** "Gerar contrato" → o editor do contrato. */
export async function createContractAction(quoteUlid: string): Promise<ActionResult> {
  try {
    const ctx = await getRequestContext();
    const created = await createContractFromQuote(ctx, { quoteUlid });
    return {
      ok: true,
      message: created.message,
      redirectTo: withPanelNotice(
        COMMERCIAL_ROUTES.contractEdit(created.contractUlid),
        'contrato-criado',
      ),
    };
  } catch (error) {
    return actionFailure(error);
  }
}

export interface SavedContractData {
  lockVersion: number;
  adjustments: string[];
  warnings: string[];
  blockers: ContractTermsIssue[];
}

/** "Salvar rascunho do contrato" (o objeto do editor por campos). */
export async function saveContractDraftAction(
  contractUlid: string,
  input: unknown,
): Promise<ActionResult<SavedContractData>> {
  try {
    const ctx = await getRequestContext();
    const saved = await saveContractDraft(ctx, { ...objectOf(input), contractUlid });
    return {
      ok: true,
      message: saved.message,
      data: {
        lockVersion: saved.lockVersion,
        adjustments: saved.adjustments,
        warnings: saved.warnings,
        blockers: saved.blockers,
      },
    };
  } catch (error) {
    return actionFailure(error);
  }
}

export interface SentContractData {
  agencySignsNow: boolean;
  number: string;
}

/** "Enviar para assinatura" (com a confirmação da cessão dos autores). */
export async function sendContractAction(
  contractUlid: string,
  input: unknown,
): Promise<ActionResult<SentContractData>> {
  try {
    const ctx = await getRequestContext();
    const sent = await sendContractForSignature(ctx, { ...objectOf(input), contractUlid });
    return {
      ok: true,
      message: sent.message,
      redirectTo: withPanelNotice(
        COMMERCIAL_ROUTES.contract(contractUlid),
        sent.agencySignsNow ? 'contrato-enviado-assine' : 'contrato-enviado',
      ),
      data: { agencySignsNow: sent.agencySignsNow, number: sent.number },
    };
  } catch (error) {
    return actionFailure(error);
  }
}

/** "Corrigir contrato" → o editor da versão nova. */
export async function correctContractAction(
  contractUlid: string,
  lockVersion: number,
  formData: FormData,
): Promise<ActionResult> {
  const reason = formText(formData, 'reason') ?? '';
  try {
    const ctx = await getRequestContext();
    const corrected = await correctContract(ctx, { contractUlid, lockVersion, reason });
    return {
      ok: true,
      message: corrected.message,
      redirectTo: withPanelNotice(
        COMMERCIAL_ROUTES.contractEdit(contractUlid),
        'contrato-corrigido',
      ),
    };
  } catch (error) {
    return actionFailure(error, { values: { reason } });
  }
}

/** "Cancelar contrato". */
export async function cancelContractAction(
  contractUlid: string,
  formData: FormData,
): Promise<ActionResult> {
  const reason = formText(formData, 'reason') ?? '';
  try {
    const ctx = await getRequestContext();
    const result = await cancelContract(ctx, { contractUlid, reason });
    return { ok: true, message: result.message };
  } catch (error) {
    return actionFailure(error, { values: { reason } });
  }
}

/** "Trocar e-mail do signatário" (revoga o link anterior e emite um novo). */
export async function replaceSignerEmailAction(
  signerUlid: string,
  formData: FormData,
): Promise<ActionResult<IssuedLinkData>> {
  const email = formText(formData, 'email') ?? '';
  try {
    const ctx = await getRequestContext();
    const result = await replaceSignerEmail(ctx, { signerUlid, email });
    return {
      ok: true,
      message: result.message,
      data: { url: result.url, whatsAppUrl: result.whatsAppUrl },
    };
  } catch (error) {
    return actionFailure(error, { values: { email } });
  }
}

/** "Lembrar signatário" (com link novo para o contratante). */
export async function remindSignerAction(
  signerUlid: string,
): Promise<ActionResult<IssuedLinkData>> {
  try {
    const ctx = await getRequestContext();
    const result = await remindSigner(ctx, { signerUlid });
    return {
      ok: true,
      message: result.message,
      data: { url: result.url, whatsAppUrl: result.whatsAppUrl },
    };
  } catch (error) {
    return actionFailure(error);
  }
}

export interface AgencyCodeData {
  challengeUlid: string;
  maskedEmail: string;
  message: string;
  resendInSeconds: number;
}

/** "Assinar pela RecJota" → o código vai para o e-mail do representante. */
export async function requestAgencySignatureCodeAction(
  contractUlid: string,
): Promise<ActionResult<AgencyCodeData>> {
  try {
    const ctx = await getRequestContext();
    const sent = await requestAgencySignatureCode(ctx, { contractUlid });
    return {
      ok: true,
      message: sent.message,
      data: {
        challengeUlid: sent.challengeUlid,
        maskedEmail: sent.maskedEmail,
        message: sent.message,
        resendInSeconds: sent.resendInSeconds,
      },
    };
  } catch (error) {
    return actionFailure(error);
  }
}

export interface AgencySignedData {
  completed: boolean;
  url: string | null;
  whatsAppUrl: string | null;
}

/** "Confirmar assinatura" da RecJota (o código do e-mail do representante). */
export async function confirmAgencySignatureAction(
  contractUlid: string,
  formData: FormData,
): Promise<ActionResult<AgencySignedData>> {
  try {
    const ctx = await getRequestContext();
    const done = await confirmAgencySignature(ctx, {
      contractUlid,
      challengeUlid: formText(formData, 'challengeUlid'),
      code: (formText(formData, 'code') ?? '').replace(/\D/g, ''),
    });
    return {
      ok: true,
      message: done.message,
      data: { completed: done.completed, url: done.url, whatsAppUrl: done.whatsAppUrl },
    };
  } catch (error) {
    return actionFailure(error);
  }
}

/** "Gerar PDF de novo" do contrato (o enviado ou o assinado). */
export async function regenerateContractPdfAction(
  contractUlid: string,
  kind: 'enviado' | 'assinado',
): Promise<ActionResult> {
  try {
    const ctx = await getRequestContext();
    const result = await regenerateContractPdf(ctx, { contractUlid, kind });
    return { ok: true, message: result.message };
  } catch (error) {
    return actionFailure(error);
  }
}
