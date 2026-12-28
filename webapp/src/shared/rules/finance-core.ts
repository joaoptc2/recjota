import type { FinanceDirection } from '../enums/finance-direction';
import type { FinanceFileKind } from '../enums/finance-file-kind';
import { formatBrl } from './money';

/**
 * Regras e textos do núcleo do financeiro (ESPEC-FASES-2-4, H.2 e H.5; passos F4-3 e F4-4) que
 * faltavam em `finance.ts` (F4-1): mensagens dos casos de uso de contas, categorias, títulos,
 * recebimentos, notas e arquivos, e os tipos de arquivo aceitos em cada envio. Código puro
 * (servidor e navegador). Ficam num arquivo próprio para a junção com as outras frentes do
 * financeiro ser simples.
 */

// ---------------------------------------------------------------------------
// Arquivos (A.12 e H.3.2: PDF, JPEG, PNG e WebP; XML só no `invoice_xml`)

/** Tipos de anexo da porta `/api/anexos/enviar` (os mesmos de `ATTACHMENT_KINDS`). */
export type FinanceAttachmentKind = 'pdf' | 'jpeg' | 'png' | 'webp' | 'xml';

export const FINANCE_FILE_LIMITS = Object.freeze({
  /** Comprovante, boleto, PDF da nota: até 10 MB. */
  maxBytes: 10 * 1024 * 1024,
  /** XML da nota: até 1 MB. */
  xmlMaxBytes: 1024 * 1024,
});

/** Os tipos de arquivo que cada alvo aceita, por `tipo` (`FinanceFileKind`). */
const KINDS_BY_FILE_KIND: Readonly<Record<FinanceFileKind, readonly FinanceAttachmentKind[]>> =
  Object.freeze({
    receipt: Object.freeze<FinanceAttachmentKind[]>(['pdf', 'jpeg', 'png', 'webp']),
    boleto: Object.freeze<FinanceAttachmentKind[]>(['pdf', 'jpeg', 'png', 'webp']),
    other: Object.freeze<FinanceAttachmentKind[]>(['pdf', 'jpeg', 'png', 'webp']),
    invoice_pdf: Object.freeze<FinanceAttachmentKind[]>(['pdf']),
    invoice_xml: Object.freeze<FinanceAttachmentKind[]>(['xml']),
  });

/** O alvo do envio (título ou nota) aceita este `tipo`? O título nunca leva arquivo de nota. */
export function financeFileKindAllowed(
  target: 'finance_entry' | 'finance_invoice',
  kind: FinanceFileKind,
): boolean {
  const invoiceFile = kind === 'invoice_pdf' || kind === 'invoice_xml';
  return target === 'finance_invoice' ? invoiceFile : !invoiceFile;
}

/** Tipos aceitos, teto e textos do 413/415 de um envio do financeiro. */
export function financeUploadRules(kind: FinanceFileKind): {
  kinds: readonly FinanceAttachmentKind[];
  maxBytes: number;
  messages: { tooLarge: string; badType: string };
} {
  if (kind === 'invoice_xml') {
    return {
      kinds: KINDS_BY_FILE_KIND.invoice_xml,
      maxBytes: FINANCE_FILE_LIMITS.xmlMaxBytes,
      messages: {
        tooLarge: FINANCE_CORE_MESSAGES.xmlTooLarge,
        badType: FINANCE_CORE_MESSAGES.xmlBadType,
      },
    };
  }
  if (kind === 'invoice_pdf') {
    return {
      kinds: KINDS_BY_FILE_KIND.invoice_pdf,
      maxBytes: FINANCE_FILE_LIMITS.maxBytes,
      messages: {
        tooLarge: FINANCE_CORE_MESSAGES.fileTooLarge,
        badType: FINANCE_CORE_MESSAGES.invoicePdfBadType,
      },
    };
  }
  return {
    kinds: KINDS_BY_FILE_KIND[kind],
    maxBytes: FINANCE_FILE_LIMITS.maxBytes,
    messages: {
      tooLarge: FINANCE_CORE_MESSAGES.fileTooLarge,
      badType: FINANCE_CORE_MESSAGES.badType,
    },
  };
}

/**
 * Pasta do arquivo (A.12): o a receber e a nota ficam com o cliente
 * (`clients/<id>/financeiro`, saem com ele); o a pagar fica com a agência
 * (`agencia/financeiro/<AAAA>`, pelo ano da competência).
 */
export function financeFileDirectory(input: {
  direction: FinanceDirection | 'invoice';
  clientId: number | null;
  competence: string | null;
}): string {
  if (input.direction === 'payable') {
    const year = (input.competence ?? '').slice(0, 4);
    if (!/^\d{4}$/.test(year)) {
      throw new RangeError('O a pagar precisa da competência para achar a pasta do arquivo.');
    }
    return `agencia/financeiro/${year}`;
  }
  if (input.clientId === null || !Number.isSafeInteger(input.clientId) || input.clientId <= 0) {
    throw new RangeError('O arquivo do a receber e da nota precisa do cliente.');
  }
  return `clients/${input.clientId}/financeiro`;
}

// ---------------------------------------------------------------------------
// Recebimento: a data do último recebimento que vale

/** `paid_on` do título: a maior data entre os recebimentos não estornados (ou `null`). */
export function latestPaidOn(
  payments: ReadonlyArray<{ paidOn: string; voided: boolean }>,
): string | null {
  let latest: string | null = null;
  for (const payment of payments) {
    if (!payment.voided && (latest === null || payment.paidOn > latest)) {
      latest = payment.paidOn;
    }
  }
  return latest;
}

// ---------------------------------------------------------------------------
// Textos (o que aconteceu e o que fazer)

function plural(count: number, one: string, many: string): string {
  return count === 1 ? one : many;
}

export const FINANCE_CORE_MESSAGES = Object.freeze({
  // Registros não encontrados (404)
  entryNotFound:
    'Não encontramos este título. Confira o endereço ou volte para a lista do financeiro e tente de novo.',
  accountNotFound: 'Não encontramos esta conta. Atualize a página e escolha a conta de novo.',
  categoryNotFound:
    'Não encontramos esta categoria. Atualize a página e escolha a categoria de novo.',
  paymentNotFound:
    'Não encontramos este recebimento. Atualize a página do título para ver o histórico.',
  invoiceNotFound: 'Não encontramos esta nota. Atualize a página das notas e tente de novo.',
  fileNotFound: 'Não encontramos este arquivo. Atualize a página do título para ver os arquivos.',
  clientNotFound: 'Escolha um cliente da lista. Este cliente não existe mais ou foi arquivado.',

  // Contas
  accountNameTaken: (name: string) =>
    `Já existe uma conta chamada "${name}". Use outro nome ou arquive a conta antiga antes.`,
  accountKindLocked:
    'Esta conta já tem movimentos e não pode mudar de tipo. Crie uma conta nova e arquive esta.',
  accountArchived:
    'Esta conta foi arquivada e não recebe mais lançamentos. Escolha outra conta ativa.',
  accountConflict:
    'Esta conta mudou enquanto você editava. Atualize a página para ver os dados de agora e salve de novo.',
  accountArchivedDone:
    'Conta arquivada. Ela some dos formulários, mas os movimentos continuam no histórico.',
  cardOnlyForPayables:
    'O cartão de crédito só vale para despesas (a pagar). Escolha uma conta bancária ou o caixa.',
  cardCannotPay:
    'O pagamento sai da conta do banco ou do caixa, não do cartão. Escolha a conta de onde o dinheiro saiu.',
  cardCannotReceive: 'O dinheiro entra numa conta bancária ou no caixa. Escolha onde ele entrou.',

  // Categorias
  categoryNameTaken: (name: string) =>
    `Já existe uma categoria "${name}" deste tipo. Use outro nome ou escolha a que já existe.`,
  categoryArchived:
    'Esta categoria foi arquivada. Escolha outra categoria ou crie uma nova em Configurações → Categorias.',
  categorySaved: 'Categoria salva.',
  categoryArchivedDone: 'Categoria arquivada. Os lançamentos que já a usam continuam iguais.',

  // Perfil de cobrança
  profileSaved: 'Contato de cobrança salvo.',

  // Configurações
  taxSaved: 'Imposto salvo. A projeção do fluxo de caixa já usa estes dados.',
  /** Salvo com a alíquota em branco (D-D7): diz que a provisão fica indisponível e o que falta. */
  taxSavedWithoutRate: (taxName: 'DAS' | 'imposto') =>
    `Imposto salvo. A projeção do fluxo de caixa já usa estes dados. A provisão do ${taxName} fica indisponível até você informar a alíquota.`,
  remindersSaved: 'Lembretes salvos.',
  pixTooManyAttempts:
    'Muitas tentativas de senha em pouco tempo. Espere alguns minutos e tente de novo.',

  // Títulos
  clientArchived:
    'Este cliente está arquivado e não recebe lançamentos novos. Reative o cliente ou escolha outro.',
  entryCreated: (direction: FinanceDirection) =>
    direction === 'receivable' ? 'Lançamento a receber criado.' : 'Lançamento a pagar criado.',
  planCreated: (count: number) =>
    `${count} ${plural(count, 'parcela criada', 'parcelas criadas')}.`,
  entrySaved: 'Título salvo.',
  entryConflict: (paid: number, amount: number) =>
    `Este título mudou enquanto você editava (agora: ${formatBrl(paid)} de ${formatBrl(amount)} recebidos). Atualize a página e confira antes de salvar de novo.`,
  entryCanceledEdit: 'Este título foi cancelado. Reabra o título antes de editar.',
  entryCanceled: 'Título cancelado. Ele sai das cobranças e dos lembretes e continua no histórico.',
  entryCanceledPartial: (paid: number, balance: number) =>
    `Título cancelado. Já tinham entrado ${formatBrl(paid)}; o saldo de ${formatBrl(balance)} foi cancelado.`,
  entryReopened: 'Título reaberto. Ele volta para as cobranças e os lembretes.',
  entryAnonymized:
    'Este título é de um cliente excluído e fica guardado só para a retenção fiscal. Ele não muda mais.',

  // Recebimentos
  payableRecorded: (cents: number) => `Pagamento de ${formatBrl(cents)} registrado. Título pago.`,
  payablePartialRecorded: (cents: number, remaining: number) =>
    `Pagamento de ${formatBrl(cents)} registrado. Faltam ${formatBrl(remaining)}.`,
  paymentVoided:
    'Recebimento estornado. O título voltou a ficar em aberto e o estorno fica no histórico.',
  payableVoided:
    'Pagamento estornado. O título voltou a ficar em aberto e o estorno fica no histórico.',
  someoneFromTeam: 'a equipe',

  // Notas
  invoiceNumberTaken: (number: string) =>
    `Já existe uma nota emitida com o número ${number}. Confira o número no Emissor Nacional.`,
  invoiceAccessKeyTaken:
    'Esta chave de acesso já está em outra nota emitida. Confira a chave no Emissor Nacional.',
  invoiceEntryOtherClient:
    'Um dos títulos escolhidos é de outro cliente. Uma nota só cobre títulos do mesmo cliente.',
  invoiceEntryNotReceivable: 'A nota só cobre títulos a receber. Tire da lista o que for a pagar.',
  invoiceEntryCanceled: (code: string) =>
    `O título ${code} está cancelado e não entra na nota. Tire-o da lista ou reabra o título.`,
  invoiceEntryTaken: (code: string, number: string) =>
    `O título ${code} já está na nota ${number}. Cancele aquela nota antes ou tire o título da lista.`,
  invoiceCanceled: (number: string) =>
    `Nota ${number} cancelada. Os títulos dela voltaram para "Recebimentos sem nota".`,
  invoiceAlreadyCanceled:
    'Esta nota já está cancelada. Atualize a página para ver a situação atual.',
  invoiceWaived: 'Pronto: este título não precisa de nota. O motivo fica no histórico.',
  invoiceWaiverCleared: 'Pronto: este título volta para "Recebimentos sem nota".',
  invoiceWaiveHasInvoice: (number: string) =>
    `Este título já tem a nota ${number}. Para marcar "Nota não exigida", cancele a nota antes.`,
  invoiceNeedsReceivable: 'Só o título a receber tem nota fiscal.',

  // Arquivos
  fileTooLarge: 'O arquivo passa de 10 MB. Mande um PDF ou um print menor.',
  badType: 'Envie PDF, JPG, PNG ou WebP (XML só para a nota).',
  invoicePdfBadType: 'Envie o PDF da nota, como baixou do Emissor Nacional.',
  xmlTooLarge: 'O XML passa de 1 MB. Baixe de novo o XML da nota no Emissor Nacional.',
  xmlBadType: 'Envie o arquivo XML da nota, como baixou do Emissor Nacional.',
  fileKindInvalid:
    'Este tipo de arquivo não vai aqui. Os arquivos da nota (PDF e XML) vão na própria nota; o comprovante e o boleto vão no título.',
  fileDuplicate: 'Este arquivo já foi enviado aqui. Confira a lista de arquivos.',
  filePaymentMismatch:
    'Este recebimento não é deste título. Atualize a página e envie o comprovante de novo.',
  fileInvoiceCanceled: 'Esta nota foi cancelada e não recebe mais arquivos.',
  fileRemoved: 'Arquivo removido.',
  fileVisibilitySaved: (visible: boolean) =>
    visible ? 'Pronto: o cliente vê este arquivo.' : 'Pronto: o cliente não vê mais este arquivo.',
  filePayableNotVisible: 'O arquivo de um a pagar é só da agência: o cliente não vê.',
});
