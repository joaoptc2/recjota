import 'server-only';
import { getRequestContext } from '@/server/authz/context';
import { type ActionResult, actionFailure, formText } from '@/server/lib/action-result';
import { FLASH_PARAM, putFlash } from '@/server/lib/flash';
import { FINANCE_ROUTES } from '@/shared/finance-view';
import { type PanelNotice, withPanelNotice } from '@/shared/panel-notices';
import { FINANCE_FORM_FIELDS as F } from '@/shared/schemas/finance';
import { archiveAccount, createAccount, updateAccount } from './accounts';
import { archiveCategory, createCategory, renameCategory } from './categories';
import {
  chargeWhatsApp,
  copyChargePix,
  issueChargeLink,
  pauseReminders,
  recordCollectionNote,
  resumeReminders,
  revokeChargeLinks,
  sendChargeEmail,
} from './charge';
import { cancelEntry, createEntry, reopenEntry, updateEntry } from './entries';
import { removeFinanceFile, setFinanceFileVisibility } from './files';
import { setInstallmentDueDate } from './from-quote';
import { cancelInvoice, clearInvoiceWaiver, registerInvoice, waiveInvoice } from './invoices';
import { registerPayment, voidPayment } from './payments';
import { upsertClientFinanceProfile } from './profiles';
import {
  adjustRecurrence,
  createRecurrence,
  endRecurrence,
  pauseRecurrence,
  resumeRecurrence,
} from './recurrences';
import { savePixKey, saveReminderSettings, saveTaxSettings } from './settings';

/**
 * Funções prontas para as Server Actions do Financeiro no painel (`src/app/_actions/finance.ts`;
 * ESPEC-FASES-2-4, H.5 e H.7; passos F4-10 e F4-11): leem o `FormData` (ou os argumentos ligados
 * por `.bind`), chamam o caso de uso com o contexto da requisição e devolvem `ActionResult` com a
 * mensagem da tela. Nenhuma regra de negócio aqui: só tradução de formulário. Os campos digitados
 * voltam no erro (nunca a senha).
 */

type Fields = Record<string, string>;

/** Os campos de texto do formulário (arquivos fora; a senha nunca volta). */
function textFields(formData: FormData, omit: readonly string[] = []): Fields {
  const out: Fields = {};
  for (const [name, value] of formData.entries()) {
    if (typeof value === 'string' && !name.startsWith('$') && !omit.includes(name)) {
      out[name] = value;
    }
  }
  return out;
}

function success<T = undefined>(message: string, data?: T): ActionResult<T> {
  return data === undefined ? { ok: true, message } : { ok: true, message, data };
}

/**
 * Para onde ir depois de criar, com o aviso exato ("2 parcelas criadas.") guardado como retorno de
 * leitura única; com o Redis fora, a chave fixa do aviso (texto genérico).
 */
async function noticeRedirect(
  ctx: Awaited<ReturnType<typeof getRequestContext>>,
  path: string,
  message: string,
  fallback: PanelNotice,
): Promise<string> {
  const id = ctx.user === null ? null : await putFlash(ctx.user.id, { tone: 'success', message });
  if (id === null) {
    return withPanelNotice(path, fallback);
  }
  return `${path}${path.includes('?') ? '&' : '?'}${FLASH_PARAM}=${encodeURIComponent(id)}`;
}

async function run<T>(
  work: (ctx: Awaited<ReturnType<typeof getRequestContext>>) => Promise<ActionResult<T>>,
  values?: Fields,
): Promise<ActionResult<T>> {
  try {
    const ctx = await getRequestContext();
    return await work(ctx);
  } catch (error) {
    return actionFailure(error, values === undefined ? {} : { values });
  }
}

// ---------------------------------------------------------------------------
// Títulos

/** **Criar lançamento** / **Criar N parcelas**: abre o título criado (ou a lista, no plano). */
export async function createEntryAction(formData: FormData): Promise<ActionResult> {
  const values = textFields(formData);
  return run(async (ctx) => {
    const created = await createEntry(ctx, values);
    const first = created.entries[0];
    const target =
      created.entries.length === 1 && first !== undefined
        ? FINANCE_ROUTES.entry(first.ulid)
        : first?.direction === 'payable'
          ? FINANCE_ROUTES.payables()
          : FINANCE_ROUTES.receivables();
    return {
      ok: true,
      message: created.message,
      redirectTo: await noticeRedirect(ctx, target, created.message, 'lancamento-criado'),
    };
  }, values);
}

/** Editar título (com a versão lida). */
export async function updateEntryAction(
  entryUlid: string,
  formData: FormData,
): Promise<ActionResult> {
  const values = textFields(formData);
  return run(async (ctx) => {
    const result = await updateEntry(ctx, { ...values, entryUlid });
    return success(result.message);
  }, values);
}

/** Cancelar ou reabrir (motivo obrigatório). */
export async function cancelEntryAction(
  entryUlid: string,
  lockVersion: number,
  formData: FormData,
): Promise<ActionResult> {
  const values = textFields(formData);
  return run(async (ctx) => {
    const result = await cancelEntry(ctx, { entryUlid, lockVersion, reason: values.reason ?? '' });
    return success(result.message);
  }, values);
}

export async function reopenEntryAction(
  entryUlid: string,
  lockVersion: number,
  formData: FormData,
): Promise<ActionResult> {
  const values = textFields(formData);
  return run(async (ctx) => {
    const result = await reopenEntry(ctx, { entryUlid, lockVersion, reason: values.reason ?? '' });
    return success(result.message);
  }, values);
}

/** **Definir vencimento** da parcela "na entrega" (vira o título que faltava). */
export async function setInstallmentDueDateAction(
  quoteInstallmentUlid: string,
  formData: FormData,
): Promise<ActionResult<{ entryUlid: string }>> {
  const values = textFields(formData);
  return run(async (ctx) => {
    const result = await setInstallmentDueDate(ctx, {
      quoteInstallmentUlid,
      dueOn: values[F.dueOn] ?? '',
    });
    return success(result.message, { entryUlid: result.entry.ulid });
  }, values);
}

// ---------------------------------------------------------------------------
// Recebimento e estorno

export interface PaymentActionData {
  alreadyRecorded: boolean;
  paymentUlid: string;
  /** Faltou o comprovante? A tela oferece o envio ligado a este recebimento. */
  paid: boolean;
}

/** **Registrar recebimento** / **Registrar pagamento** (idempotente pela chave do formulário). */
export async function registerPaymentAction(
  entryUlid: string,
  formData: FormData,
): Promise<ActionResult<PaymentActionData>> {
  const values = textFields(formData);
  return run(async (ctx) => {
    const result = await registerPayment(ctx, { ...values, entryUlid });
    return success(result.message, {
      alreadyRecorded: result.alreadyRecorded,
      paymentUlid: result.payment.ulid,
      paid: result.entry.status === 'paid',
    });
  }, values);
}

/** **Estornar** (motivo obrigatório); com nota registrada, o aviso vai junto da mensagem. */
export async function voidPaymentAction(
  paymentUlid: string,
  formData: FormData,
): Promise<ActionResult> {
  const values = textFields(formData);
  return run(async (ctx) => {
    const result = await voidPayment(ctx, { paymentUlid, reason: values.reason ?? '' });
    return success(
      result.warning === null ? result.message : `${result.message} ${result.warning}`,
    );
  }, values);
}

// ---------------------------------------------------------------------------
// Cobrança (folha Cobrar)

/** **Copiar link**: o link novo só no retorno (nunca na página). */
export async function copyChargeLinkAction(
  entryUlid: string,
): Promise<ActionResult<{ url: string }>> {
  return run(async (ctx) => {
    const result = await issueChargeLink(ctx, { entryUlid });
    return success(result.message, { url: result.url });
  });
}

/** **Cobrar no WhatsApp**: o `wa.me` com o texto e o link novo. */
export async function chargeWhatsAppAction(
  entryUlid: string,
): Promise<ActionResult<{ whatsAppUrl: string }>> {
  return run(async (ctx) => {
    const result = await chargeWhatsApp(ctx, { entryUlid });
    return success('', { whatsAppUrl: result.whatsAppUrl });
  });
}

/** **Copiar código Pix para colar no WhatsApp** (o código não vai para a página). */
export async function copyChargePixAction(
  entryUlid: string,
): Promise<ActionResult<{ brcode: string }>> {
  return run(async (ctx) => {
    const result = await copyChargePix(ctx, { entryUlid });
    return success(result.message, { brcode: result.brcode });
  });
}

/** **Enviar por e-mail** (para o contato de cobrança). */
export async function sendChargeEmailAction(entryUlid: string): Promise<ActionResult> {
  return run(async (ctx) => success((await sendChargeEmail(ctx, { entryUlid })).message));
}

/** **Registrar contato** (nota livre). */
export async function recordCollectionNoteAction(
  entryUlid: string,
  formData: FormData,
): Promise<ActionResult> {
  const values = textFields(formData);
  return run(async (ctx) => {
    const result = await recordCollectionNote(ctx, { entryUlid, message: values[F.message] ?? '' });
    return success(result.message);
  }, values);
}

/** **Pausar lembretes** até uma data ou sem prazo. */
export async function pauseRemindersAction(
  entryUlid: string,
  formData: FormData,
): Promise<ActionResult> {
  const values = textFields(formData);
  return run(async (ctx) => {
    const result = await pauseReminders(ctx, { entryUlid, until: values[F.until] ?? '' });
    return success(result.message);
  }, values);
}

export async function resumeRemindersAction(entryUlid: string): Promise<ActionResult> {
  return run(async (ctx) => success((await resumeReminders(ctx, { entryUlid })).message));
}

export async function revokeChargeLinksAction(entryUlid: string): Promise<ActionResult> {
  return run(async (ctx) => success((await revokeChargeLinks(ctx, { entryUlid })).message));
}

/** **Editar contato de cobrança** (na seção Financeiro do cliente). */
export async function saveChargeProfileAction(
  clientUlid: string,
  formData: FormData,
): Promise<ActionResult> {
  const values = textFields(formData);
  return run(async (ctx) => {
    const result = await upsertClientFinanceProfile(ctx, { ...values, clientUlid });
    return success(result.message);
  }, values);
}

// ---------------------------------------------------------------------------
// Notas e arquivos

/** **Registrar nota emitida** (os títulos cobertos vêm marcados na lista). */
export async function registerInvoiceAction(formData: FormData): Promise<ActionResult> {
  const values = textFields(formData, [F.entryUlids]);
  return run(async (ctx) => {
    const result = await registerInvoice(ctx, {
      ...values,
      entryUlids: formData.getAll(F.entryUlids).filter((v) => typeof v === 'string'),
    });
    return success(
      result.warning === null ? result.message : `${result.message} ${result.warning}`,
    );
  }, values);
}

export async function cancelInvoiceAction(
  invoiceUlid: string,
  formData: FormData,
): Promise<ActionResult> {
  const values = textFields(formData);
  return run(async (ctx) => {
    const result = await cancelInvoice(ctx, { invoiceUlid, reason: values.reason ?? '' });
    return success(result.message);
  }, values);
}

/** **Nota não exigida** (motivo) e o desfazer. */
export async function waiveInvoiceAction(
  entryUlid: string,
  formData: FormData,
): Promise<ActionResult> {
  const values = textFields(formData);
  return run(async (ctx) => {
    const result = await waiveInvoice(ctx, { entryUlid, reason: values.reason ?? '' });
    return success(result.message);
  }, values);
}

export async function clearInvoiceWaiverAction(entryUlid: string): Promise<ActionResult> {
  return run(async (ctx) => success((await clearInvoiceWaiver(ctx, { entryUlid })).message));
}

export async function removeFinanceFileAction(fileUlid: string): Promise<ActionResult> {
  return run(async (ctx) => success((await removeFinanceFile(ctx, { fileUlid })).message));
}

export async function setFinanceFileVisibilityAction(
  fileUlid: string,
  visibleToClient: boolean,
): Promise<ActionResult> {
  return run(async (ctx) =>
    success((await setFinanceFileVisibility(ctx, { fileUlid, visibleToClient })).message),
  );
}

// ---------------------------------------------------------------------------
// Fee mensal

/** **Criar fee mensal**: abre o fee com o aviso de quantas parcelas saíram. */
export async function createRecurrenceAction(formData: FormData): Promise<ActionResult> {
  const values = textFields(formData);
  return run(async (ctx) => {
    const result = await createRecurrence(ctx, values);
    return {
      ok: true,
      message: result.message,
      redirectTo: await noticeRedirect(
        ctx,
        FINANCE_ROUTES.fee(result.recurrence.ulid),
        result.message,
        'fee-criado',
      ),
    };
  }, values);
}

/** **Aplicar reajuste** (percentual ou valor novo); lista os títulos com recebimento parcial. */
export async function adjustRecurrenceAction(
  recurrenceUlid: string,
  formData: FormData,
): Promise<ActionResult<{ keptPartial: number }>> {
  const values = textFields(formData);
  return run(async (ctx) => {
    const result = await adjustRecurrence(ctx, { ...values, recurrenceUlid });
    return success(result.message, { keptPartial: result.keptPartial.length });
  }, values);
}

export async function pauseRecurrenceAction(
  recurrenceUlid: string,
  lockVersion: number,
): Promise<ActionResult> {
  return run(async (ctx) =>
    success((await pauseRecurrence(ctx, { recurrenceUlid, lockVersion })).message),
  );
}

export async function resumeRecurrenceAction(
  recurrenceUlid: string,
  lockVersion: number,
): Promise<ActionResult> {
  return run(async (ctx) =>
    success((await resumeRecurrence(ctx, { recurrenceUlid, lockVersion })).message),
  );
}

/** **Encerrar fee** (último mês; cancela ou não as parcelas em aberto depois dele). */
export async function endRecurrenceAction(
  recurrenceUlid: string,
  formData: FormData,
): Promise<ActionResult> {
  const values = textFields(formData);
  return run(async (ctx) => {
    const result = await endRecurrence(ctx, { ...values, recurrenceUlid });
    return success(result.message);
  }, values);
}

// ---------------------------------------------------------------------------
// Configurações → Financeiro

export async function createAccountAction(formData: FormData): Promise<ActionResult> {
  const values = textFields(formData);
  return run(async (ctx) => success((await createAccount(ctx, values)).message), values);
}

export async function updateAccountAction(
  accountUlid: string,
  formData: FormData,
): Promise<ActionResult> {
  const values = textFields(formData);
  return run(
    async (ctx) => success((await updateAccount(ctx, { ...values, accountUlid })).message),
    values,
  );
}

export async function archiveAccountAction(
  accountUlid: string,
  lockVersion: number,
): Promise<ActionResult> {
  return run(async (ctx) =>
    success((await archiveAccount(ctx, { accountUlid, lockVersion })).message),
  );
}

export async function createCategoryAction(formData: FormData): Promise<ActionResult> {
  const values = textFields(formData);
  return run(async (ctx) => success((await createCategory(ctx, values)).message), values);
}

export async function renameCategoryAction(
  categoryUlid: string,
  formData: FormData,
): Promise<ActionResult> {
  const values = textFields(formData);
  return run(
    async (ctx) =>
      success((await renameCategory(ctx, { categoryUlid, name: values.name ?? '' })).message),
    values,
  );
}

export async function archiveCategoryAction(categoryUlid: string): Promise<ActionResult> {
  return run(async (ctx) => success((await archiveCategory(ctx, { categoryUlid })).message));
}

/** **Salvar chave Pix** (só owner, com senha; a senha nunca volta ao formulário). */
export async function savePixKeyAction(formData: FormData): Promise<ActionResult> {
  const values = textFields(formData, [F.password]);
  return run(async (ctx) => {
    const result = await savePixKey(ctx, { ...values, password: formText(formData, F.password) });
    return success(result.message);
  }, values);
}

export async function saveTaxSettingsAction(formData: FormData): Promise<ActionResult> {
  const values = textFields(formData);
  return run(async (ctx) => success((await saveTaxSettings(ctx, values)).message), values);
}

export async function saveReminderSettingsAction(formData: FormData): Promise<ActionResult> {
  const values = textFields(formData, [F.reminderOffsets]);
  return run(async (ctx) => {
    const result = await saveReminderSettings(ctx, {
      ...values,
      reminderOffsets: formData.getAll(F.reminderOffsets).filter((v) => typeof v === 'string'),
    });
    return success(result.message);
  }, values);
}
