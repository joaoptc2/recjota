import 'server-only';
import { getRequestContext } from '@/server/authz/context';
import { type ActionResult, actionFailure, formText } from '@/server/lib/action-result';
import { agencyDateTimeBr } from '@/shared/commercial-view';
import {
  QUOTE_ACCEPT_FIELDS as F,
  QUOTE_ACCEPT_TEXT_FIELDS,
} from '@/shared/rules/commercial/quote-screens';
import { acceptQuoteInPortal, requestPortalAcceptanceCode } from './portal-quote';
import {
  type AcceptanceCodeSent,
  type AcceptanceDone,
  confirmAcceptance,
  declineQuote,
  requestAcceptanceCode,
  requestQuoteChange,
  requestUpdatedQuote,
} from './public-quote';

/**
 * Funções prontas das Server Actions do aceite do orçamento (ESPEC-FASES-2-4, G.2.5 e G.2.7; passo
 * C11a): o link público (`src/app/_actions/quote-link.ts`, com o token ligado por `.bind`) e o
 * portal (`src/app/_actions/portal-commercial.ts`, com o ULID do orçamento e o contexto da
 * sessão). Só leem o `FormData`, chamam o caso de uso do C6 e devolvem `ActionResult` com a
 * mensagem da tela; o erro de domínio vira a mensagem dele, com os campos de texto digitados de
 * volta (nunca o código). O token nunca volta no retorno.
 */

/** O que a tela do passo 2 precisa depois do "Enviar código". */
export type CodeSentData = Pick<
  AcceptanceCodeSent,
  'challengeUlid' | 'maskedEmail' | 'message' | 'resendInSeconds'
>;

/** A tela "Pronto" (data e hora já em Recife). */
export interface AcceptanceDoneData {
  message: string;
  number: string;
  maskedEmail: string | null;
  acceptedDate: string;
  acceptedTime: string;
}

/** Caixa marcada chega como "on"; desmarcada não chega (o Zod recusa com o texto da caixa). */
function checked(formData: FormData, name: string): true | undefined {
  const value = formData.get(name);
  return value === 'on' || value === 'true' || value === '1' ? true : undefined;
}

function typedValues(formData: FormData): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of QUOTE_ACCEPT_TEXT_FIELDS) {
    out[name] = formText(formData, name) ?? '';
  }
  return out;
}

function step1Input(formData: FormData, withEmail: boolean) {
  return {
    name: formText(formData, F.name),
    document: formText(formData, F.document),
    role: formText(formData, F.role) ?? null,
    ...(withEmail ? { email: formText(formData, F.email) } : {}),
    readConfirmed: checked(formData, F.readConfirmed),
    esignConfirmed: checked(formData, F.esignConfirmed),
    powersConfirmed: checked(formData, F.powersConfirmed),
    contentSha256: formText(formData, F.contentSha256),
  };
}

function sentData(sent: AcceptanceCodeSent): CodeSentData {
  return {
    challengeUlid: sent.challengeUlid,
    maskedEmail: sent.maskedEmail,
    message: sent.message,
    resendInSeconds: sent.resendInSeconds,
  };
}

function doneData(done: AcceptanceDone): AcceptanceDoneData {
  const when = agencyDateTimeBr(new Date(done.acceptedAt));
  return {
    message: done.message,
    number: done.number,
    maskedEmail: done.maskedEmail,
    acceptedDate: when.date,
    acceptedTime: when.time,
  };
}

function confirmInput(formData: FormData) {
  return {
    challengeUlid: formText(formData, F.challengeUlid),
    code: (formText(formData, F.code) ?? '').replace(/\D/g, ''),
  };
}

// ---------------------------------------------------------------------------
// Link público (`/orcamento/<token>`)

/** Passo 1: "Enviar código" (também o "Enviar outro código", com os mesmos dados). */
export async function requestQuoteCodeByLink(
  token: string,
  formData: FormData,
): Promise<ActionResult<CodeSentData>> {
  try {
    const sent = await requestAcceptanceCode(token, step1Input(formData, true));
    return { ok: true, message: sent.message, data: sentData(sent) };
  } catch (error) {
    return actionFailure(error, { values: typedValues(formData) });
  }
}

/** Passo 2: "Confirmar aceite". */
export async function confirmQuoteByLink(
  token: string,
  formData: FormData,
): Promise<ActionResult<AcceptanceDoneData>> {
  try {
    const done = await confirmAcceptance(token, confirmInput(formData));
    return { ok: true, message: done.message, data: doneData(done) };
  } catch (error) {
    return actionFailure(error);
  }
}

/** "Não vou seguir". */
export async function declineQuoteByLink(token: string, formData: FormData): Promise<ActionResult> {
  const note = formText(formData, F.note) ?? '';
  try {
    const result = await declineQuote(token, {
      reason: formText(formData, F.reason),
      note,
    });
    return { ok: true, message: result.message };
  } catch (error) {
    return actionFailure(error, { values: { note } });
  }
}

/** "Pedir ajuste" (o status não muda). */
export async function requestQuoteChangeByLink(
  token: string,
  formData: FormData,
): Promise<ActionResult> {
  const message = formText(formData, F.message) ?? '';
  try {
    const result = await requestQuoteChange(token, { message });
    return { ok: true, message: result.message };
  } catch (error) {
    return actionFailure(error, { values: { message } });
  }
}

/** "Pedir versão atualizada" / "Pedir o link novo" (vencido ou substituído). */
export async function requestUpdatedQuoteByLink(
  token: string,
  formData: FormData,
): Promise<ActionResult> {
  const message = formText(formData, F.message) ?? '';
  try {
    const result = await requestUpdatedQuote(token, { message });
    return { ok: true, message: result.message };
  } catch (error) {
    return actionFailure(error, { values: { message } });
  }
}

// ---------------------------------------------------------------------------
// Portal (`/portal/contratos/orcamentos/<ulid>`)

/** Passo 1 no portal: o código vai para o e-mail da conta (sem campo de e-mail). */
export async function requestQuoteCodeInPortal(
  quoteUlid: string,
  formData: FormData,
): Promise<ActionResult<CodeSentData>> {
  try {
    const ctx = await getRequestContext();
    const sent = await requestPortalAcceptanceCode(ctx, {
      ...step1Input(formData, false),
      quoteUlid,
    });
    return { ok: true, message: sent.message, data: sentData(sent) };
  } catch (error) {
    return actionFailure(error, { values: typedValues(formData) });
  }
}

/** Passo 2 no portal: "Confirmar aceite" (`channel='portal'`). */
export async function confirmQuoteInPortal(
  quoteUlid: string,
  formData: FormData,
): Promise<ActionResult<AcceptanceDoneData>> {
  try {
    const ctx = await getRequestContext();
    const done = await acceptQuoteInPortal(ctx, { ...confirmInput(formData), quoteUlid });
    return { ok: true, message: done.message, data: doneData(done) };
  } catch (error) {
    return actionFailure(error);
  }
}
