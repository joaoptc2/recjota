import { FinanceTaxRegime } from './enums/finance-tax-regime';
import {
  FINANCE_ROUTES,
  type FinanceDueFilter,
  type FinanceStatusFilter,
  type FinanceTab,
} from './finance-view';
import {
  FINANCE_MESSAGES,
  type FinanceTaxView,
  formatCalendarDate,
  taxNameTitle,
} from './rules/finance';
import { formatBps, formatBrl } from './rules/money';

/**
 * Telas do financeiro no painel (ESPEC-FASES-2-4, H.2 e H.7; passos F4-10 e F4-11): endereços que
 * as telas montam além de `FINANCE_ROUTES` (o filtro de situação, o "Novo fee mensal", a seção do
 * cliente), os textos das telas e os rótulos dos botões. Código puro: as páginas (servidor) e os
 * componentes cliente importam daqui. As mensagens dos casos de uso continuam em
 * `FINANCE_MESSAGES`/`FINANCE_CORE_MESSAGES`; aqui só o que é da tela.
 */

const enc = encodeURIComponent;

export interface FinanceScreenListQuery {
  filtro?: FinanceDueFilter | null;
  situacao?: FinanceStatusFilter | null;
  cliente?: string | null;
  pagina?: number | null;
}

/** Lista com o filtro de situação (o `listHref` de `finance-view.ts` não leva `situacao`). */
function listWith(base: string, query: FinanceScreenListQuery = {}): string {
  const params = new URLSearchParams();
  if (query.filtro && query.filtro !== 'todos') params.set('filtro', query.filtro);
  if (query.situacao && query.situacao !== 'abertos') params.set('situacao', query.situacao);
  if (query.cliente) params.set('cliente', query.cliente);
  if (query.pagina && query.pagina > 1) params.set('pagina', String(query.pagina));
  const search = params.toString();
  return search === '' ? base : `${base}?${search}`;
}

export const FINANCE_SCREEN_ROUTES = Object.freeze({
  receivables: (query: FinanceScreenListQuery = {}) =>
    listWith('/painel/financeiro/receber', query),
  payables: (query: FinanceScreenListQuery = {}) => listWith('/painel/financeiro/pagar', query),
  /** **Novo fee mensal** (da seção do cliente, com ele já escolhido). */
  feeNew: (clientUlid?: string | null) =>
    clientUlid
      ? `/painel/financeiro/fees/novo?cliente=${enc(clientUlid)}`
      : '/painel/financeiro/fees/novo',
  /** A seção **Financeiro** da página do cliente (contato de cobrança, fees, títulos). */
  clientFinance: (clientUlid: string) => `/painel/clientes/${enc(clientUlid)}#financeiro`,
  /** Fluxo com a simulação "e se {cliente} atrasar N dias". */
  cashflow: (query: {
    horizonte?: number;
    vencidos?: boolean;
    cliente?: string;
    atraso?: number;
  }) => {
    const params = new URLSearchParams();
    if (query.horizonte !== undefined && query.horizonte !== 30) {
      params.set('horizonte', String(query.horizonte));
    }
    if (query.vencidos) params.set('vencidos', '1');
    if (query.cliente) params.set('cliente', query.cliente);
    if (query.atraso !== undefined && query.cliente) params.set('atraso', String(query.atraso));
    const search = params.toString();
    return search === '' ? FINANCE_ROUTES.cashflow : `${FINANCE_ROUTES.cashflow}?${search}`;
  },
  margin: (period: string) =>
    period === 'mes' ? FINANCE_ROUTES.margin : `${FINANCE_ROUTES.margin}?periodo=${enc(period)}`,
  /** Emissor Nacional da NFS-e (abre em aba nova). */
  emissorNacional: 'https://www.nfse.gov.br/EmissorNacional',
});

/** O endereço de cada aba do Financeiro. */
export function financeTabHref(tab: FinanceTab): string {
  switch (tab) {
    case 'resumo':
      return FINANCE_ROUTES.summary;
    case 'receber':
      return FINANCE_ROUTES.receivables();
    case 'pagar':
      return FINANCE_ROUTES.payables();
    case 'fees':
      return FINANCE_ROUTES.fees;
    case 'fluxo':
      return FINANCE_ROUTES.cashflow;
    case 'margem':
      return FINANCE_ROUTES.margin;
    case 'notas':
      return FINANCE_ROUTES.invoices;
    case 'exportar':
      return FINANCE_ROUTES.export;
    default:
      return FINANCE_ROUTES.settings;
  }
}

/** "3 títulos" / "1 título". */
export function entriesCountText(count: number): string {
  return count === 1 ? '1 título' : `${count} títulos`;
}

/** "2 clientes" / "1 cliente". */
export function clientsCountText(count: number): string {
  return count === 1 ? '1 cliente' : `${count} clientes`;
}

/** "R$ 4.500,00 · 3 títulos". */
export function amountAndCountText(amountCents: number, count: number): string {
  return `${formatBrl(amountCents)} · ${entriesCountText(count)}`;
}

/** Botão do plano: "Criar 3 parcelas" ou "Criar lançamento" (H.2.2-C). */
export function createEntryLabel(installments: number): string {
  return installments > 1 ? `Criar ${installments} parcelas` : 'Criar lançamento';
}

/** "A receber até domingo (12/01)". */
export function weekCardLabel(weekEnd: string): string {
  return `A receber até domingo (${formatCalendarDate(weekEnd).slice(0, 5)})`;
}

/** Valor da nota e soma dos títulos marcados (aviso que não bloqueia). */
export function invoiceSumText(selectedCents: number): string {
  return `Títulos marcados: ${formatBrl(selectedCents)}.`;
}

// ---------------------------------------------------------------------------
// Imposto pelo regime (ESPEC-FASE-5, D-D6 a D-D8; decisão 8 do dono): no Simples Nacional o imposto
// se chama "DAS"; em outro regime, "imposto". A alíquota pode estar em branco ("não informada"): a
// provisão fica "indisponível" e o texto diz o próximo passo (pedir ao contador). Nenhum número de
// alíquota aparece aqui (D-D7).

/** "O DAS vence no dia" ou "O imposto vence no dia". */
export function taxDueDayField(regime: FinanceTaxRegime): string {
  return regime === FinanceTaxRegime.SimplesNacional
    ? 'O DAS vence no dia'
    : 'O imposto vence no dia';
}

/** A dica do campo da alíquota: a do Simples (Anexo III ou V, Fator R) ou a geral. */
export function taxRateHint(regime: FinanceTaxRegime): string {
  return regime === FinanceTaxRegime.SimplesNacional
    ? FINANCE_MESSAGES.taxHelpSimples
    : FINANCE_MESSAGES.taxHelp;
}

/** Configurações › Imposto com a alíquota em branco: o que falta e o próximo passo. */
export function taxRateMissingText(regime: FinanceTaxRegime): string {
  const name = FinanceTaxRegime.taxName(regime);
  return `Alíquota do ${name}: não informada. Peça o número ao contador e preencha acima. Até lá, a provisão do ${name} no fluxo de caixa fica indisponível.`;
}

/**
 * A linha só de leitura do Administrador: "Regime: Simples Nacional · Alíquota do DAS: não
 * informada (a provisão fica indisponível) · DAS no dia 20." (ou com a alíquota).
 */
export function taxSummaryText(tax: FinanceTaxView): string {
  const name = FinanceTaxRegime.taxName(tax.regime);
  const rate =
    tax.effectiveRateBps === null
      ? 'não informada (a provisão fica indisponível)'
      : formatBps(tax.effectiveRateBps);
  return `Regime: ${FinanceTaxRegime.label(tax.regime)} · Alíquota do ${name}: ${rate} · ${taxNameTitle(tax.regime)} no dia ${tax.dasDueDay}.`;
}

/** Fluxo de caixa sem alíquota: a provisão fica indisponível e o saldo projetado não a desconta. */
export function cashflowTaxUnavailable(regime: FinanceTaxRegime): string {
  return regime === FinanceTaxRegime.SimplesNacional
    ? 'Provisão do DAS indisponível: falta a alíquota efetiva do Simples Nacional, que o contador informa. O saldo projetado abaixo não desconta o DAS.'
    : 'Provisão de imposto indisponível: falta a alíquota efetiva que o contador usa. O saldo projetado abaixo não desconta o imposto.';
}

/** "DAS de jan/2027 em 20/02/2027" ou "Imposto de jan/2027 em 20/02/2027" (o valor vem depois). */
export function taxProvisionLabel(
  regime: FinanceTaxRegime,
  monthLabel: string,
  dueOn: string,
): string {
  return `${taxNameTitle(regime)} de ${monthLabel} em ${formatCalendarDate(dueOn)}`;
}

export const FINANCE_SCREEN_TEXT = Object.freeze({
  title: 'Financeiro',
  subtitle: 'A receber, a pagar, fee mensal, fluxo de caixa e notas da agência.',
  managerSubtitle: 'O que os seus clientes têm a pagar e as cobranças.',
  tabsLabel: 'Seções do Financeiro',
  more: 'Mais',

  // Resumo (H.2.2-A)
  overdueCard: 'Vencidos',
  companyBalanceCard: 'Saldo hoje (empresa)',
  withoutInvoiceCard: 'Sem nota',
  informBalances: 'Informar saldos das contas',
  dueThisWeekList: 'Vence até domingo',
  overdueList: 'Vencidos',
  noneDueThisWeek: 'Nada vence até domingo.',
  noneOverdue: 'Nenhuma cobrança vencida.',
  registerAccount: 'Cadastrar conta',
  configurePix: 'Configurar Pix',
  seeAllReceivables: 'Ver tudo em A receber',

  // Listas
  newReceivable: 'Novo a receber',
  newPayable: 'Novo a pagar',
  newFee: 'Novo fee mensal',
  filter: 'Filtrar',
  clearFilters: 'Limpar filtros',
  dueFilter: 'Vencimento',
  statusFilter: 'Situação',
  clientFilter: 'Cliente',
  allClients: 'Todos os clientes',
  filteredEmptyTitle: 'Nada com estes filtros',
  filteredEmpty: 'Nenhum título com estes filtros. Limpe os filtros para ver todos.',
  receivablesEmptyTitle: 'Nenhum título a receber',
  payablesEmptyTitle: 'Nada a pagar',
  totalsOf: (balanceCents: number, count: number) =>
    `Em aberto no recorte: ${formatBrl(balanceCents)} (${entriesCountText(count)}).`,
  collect: 'Cobrar',
  registerReceipt: 'Registrar recebimento',
  registerPayment: 'Registrar pagamento',
  open: 'Abrir',

  // Parcelas aguardando data (F4-8)
  pendingTitle: 'Parcelas aguardando data',
  pendingHelp:
    'Parcelas "na entrega" de orçamentos aceitos. Quando a entrega tiver data, defina o vencimento: a parcela vira um título em A receber.',
  setDueDate: 'Definir vencimento',
  dueDateLabel: 'Vencimento',
  pendingOnlyManagers: 'Quem define o vencimento é o financeiro da agência.',

  // Lançamento (H.2.2-C)
  newEntryReceivableTitle: 'Novo a receber',
  newEntryPayableTitle: 'Novo a pagar',
  clientField: 'Cliente',
  clientPick: 'Escolha o cliente',
  payableClientField: 'Cliente (opcional)',
  payableClientHint: 'Ligue a um cliente para entrar na margem.',
  noClient: 'Nenhum',
  counterpartyField: 'Favorecido (opcional)',
  categoryField: 'Categoria',
  categoryPick: 'Escolha a categoria',
  descriptionField: 'Descrição',
  amountField: 'Valor total',
  competenceField: 'Competência',
  firstDueField: '1º vencimento',
  spentOnField: 'Data da compra (no cartão)',
  installmentsField: 'Dividir em parcelas',
  downPaymentField: 'Sinal (%)',
  intervalField: 'Intervalo',
  accountField: 'Conta prevista (opcional)',
  accountNone: 'Sem conta definida',
  methodField: 'Forma de pagamento (opcional)',
  methodNone: 'Não definida',
  jobLabelField: 'Rótulo do job (opcional)',
  notesField: 'Observação interna (opcional)',
  clientVisibleField: 'Mostrar ao cliente no portal',
  boletoUrlField: 'Link do boleto (opcional)',
  boletoLineField: 'Linha digitável (opcional)',
  previewTitle: 'Prévia das parcelas',
  noCategoriesYet:
    'Ainda não há categoria para este tipo de lançamento. Cadastre uma em Configurações → Categorias.',
  noClientsYet: 'Cadastre um cliente antes de lançar um a receber.',

  // Detalhe do título
  backToReceivables: 'Voltar para A receber',
  backToPayables: 'Voltar para A pagar',
  values: 'Valores',
  amountLabel: 'Valor',
  paidLabel: 'Já entrou',
  balanceLabel: 'Em aberto',
  dueLabel: 'Vencimento',
  competenceLabel: 'Competência',
  categoryLabel: 'Categoria',
  accountLabel: 'Conta',
  jobLabel: 'Job',
  notesLabel: 'Observação interna',
  paymentsTitle: 'Recebimentos',
  payablePaymentsTitle: 'Pagamentos',
  noPayments: 'Nenhum recebimento registrado ainda.',
  noPayablePayments: 'Nenhum pagamento registrado ainda.',
  voided: 'Estornado',
  void: 'Estornar',
  voidReason: 'Motivo do estorno',
  filesTitle: 'Arquivos',
  noFiles: 'Nenhum arquivo. Envie o comprovante, o boleto do banco ou outro documento.',
  fileVisible: 'O cliente vê',
  fileHidden: 'Só a agência vê',
  showToClient: 'Mostrar ao cliente',
  hideFromClient: 'Esconder do cliente',
  remove: 'Remover',
  removeConfirm: 'Remover este arquivo? Ele sai do título e não pode ser recuperado.',
  invoiceTitle: 'Nota fiscal',
  invoiceNone: 'Sem nota registrada.',
  invoiceRegisteredAs: (number: string) => `NFS-e ${number} registrada.`,
  invoiceWaivedAs: (reason: string) => `Nota não exigida: ${reason}`,
  waiveInvoice: 'Nota não exigida',
  waiveReason: 'Por que não precisa de nota?',
  clearWaiver: 'Voltar a exigir nota',
  goToInvoices: 'Registrar nota emitida',
  collectionsTitle: 'Cobranças',
  noCollections: 'Nenhuma cobrança registrada ainda.',
  remindersPaused: 'Lembretes pausados sem prazo.',
  remindersSnoozed: (until: string) => `Lembretes pausados até ${formatCalendarDate(until)}.`,
  historyTitle: 'Histórico',
  noHistory: 'Nada no histórico ainda.',
  editTitle: 'Editar título',
  saveEntry: 'Salvar título',
  cancelEntry: 'Cancelar título',
  cancelReason: 'Motivo do cancelamento',
  reopenEntry: 'Reabrir título',
  reopenReason: 'Motivo da reabertura',
  anonymized:
    'Este título é de um cliente excluído e fica guardado só para a retenção fiscal. Ele não muda mais.',

  // Recebimento (H.2.2-D)
  paymentTitle: 'Registrar recebimento',
  payablePaymentTitle: 'Registrar pagamento',
  cashField: 'Valor recebido',
  payableCashField: 'Valor pago',
  paidOnField: 'Data do crédito',
  payablePaidOnField: 'Data do pagamento',
  paymentAccountField: 'Conta',
  paymentAccountPick: 'Escolha a conta',
  paymentMethodField: 'Forma',
  extrasToggle: 'Juros, multa ou desconto',
  chargesField: 'Juros e multa',
  discountField: 'Desconto',
  receiptField: 'Comprovante (opcional)',
  paymentNoteField: 'Observação (opcional)',
  saveReceipt: 'Registrar recebimento',
  savePayment: 'Registrar pagamento',
  noAccountsForPayment:
    'Cadastre a conta em que o dinheiro entra (Configurações → Contas) antes de registrar.',
  receiptUploadFailed:
    'O recebimento foi registrado, mas o comprovante não foi enviado. Envie de novo em Arquivos.',

  // Folha Cobrar (H.7)
  chargeTitle: 'Cobrar',
  chargeDescription: (description: string, amount: string) => `${description} · ${amount}`,
  chargeWhatsApp: 'Cobrar no WhatsApp',
  chargePix: 'Copiar código Pix para colar no WhatsApp',
  chargeEmail: 'Enviar por e-mail',
  chargeCopyLink: 'Copiar link',
  chargeLinkCopied: 'Link copiado. Ele vale até 60 dias depois do vencimento.',
  recordContact: 'Registrar contato',
  recordContactField: 'O que foi combinado',
  pauseReminders: 'Pausar lembretes',
  pauseUntilField: 'Pausar até (vazio = sem prazo)',
  resumeReminders: 'Retomar lembretes',
  revokeLinks: 'Revogar links',
  revokeConfirm:
    'Revogar os links de cobrança deste título? Quem abrir um deles vai ver que o link não vale mais.',
  editChargeContact: 'Editar contato de cobrança',
  chargeNotOpen: 'Só dá para cobrar um título em aberto.',

  // Nota (H.2.2-G)
  invoicesTitle: 'Notas',
  withoutInvoiceTitle: 'Recebimentos sem nota',
  registeredInvoicesTitle: 'Notas registradas',
  noInvoicesYet: 'Nenhuma nota registrada ainda.',
  openEmissor: 'Abrir Emissor Nacional ↗',
  copyData: 'Dados para copiar',
  /** Rótulo do documento quando o valor gravado não fecha como CNPJ nem CPF (ESPEC-FASE-5, D-D12). */
  copyDocumentFallbackLabel: 'CPF/CNPJ',
  copyPersonKind: 'Tipo de pessoa',
  copyDocumentInvalid:
    'Este documento não confere como CNPJ nem como CPF. Corrija no cadastro do cliente antes de emitir a nota.',
  invoiceFormTitle: 'Registrar nota emitida',
  invoiceClientField: 'Cliente da nota',
  invoiceNumberField: 'Número da nota',
  invoiceIssuedOnField: 'Data de emissão',
  invoiceAmountField: 'Valor da nota',
  invoiceAccessKeyField: 'Chave de acesso (opcional)',
  invoiceUrlField: 'Link de verificação (opcional)',
  invoiceTaxesField: 'Observação dos impostos (opcional)',
  invoiceEntriesField: 'Títulos que esta nota cobre',
  invoiceVisibleField: 'Mostrar a nota ao cliente em Pagamentos',
  invoiceSave: 'Registrar nota',
  invoiceCancel: 'Cancelar nota',
  invoiceCancelReason: 'Motivo do cancelamento da nota',
  invoiceFilesHint:
    'Depois de registrar, envie o PDF e o XML da nota na própria nota (lista abaixo).',
  invoicePdf: 'PDF da nota',
  invoiceXml: 'XML da nota',
  pickClientFirst:
    'Escolha um cliente da lista "Recebimentos sem nota" para registrar a nota dele.',

  // Arquivos
  uploadField: 'Arquivo',
  uploadKindField: 'Tipo',
  upload: 'Enviar arquivo',
  uploading: 'Enviando…',
  uploadPick: 'Escolha o arquivo antes de enviar.',
  uploadFailed:
    'Não deu para enviar o arquivo agora. Confira a internet e tente de novo; se continuar, mande um arquivo menor.',

  // Fee mensal (H.2.2-B)
  feesTitle: 'Fee mensal',
  feesEmpty:
    'Nenhum fee mensal ainda. Crie o fee de cada cliente na página dele, em Financeiro → Novo fee mensal.',
  feeNewTitle: 'Novo fee mensal',
  feeClientField: 'Cliente',
  feeDescriptionField: 'Descrição',
  feeAmountField: 'Valor',
  feeDueDayField: 'Vence todo dia',
  feeDueMonthField: 'Vence no',
  feeDueSameMonth: 'mês do serviço',
  feeDueNextMonth: 'mês seguinte',
  feeStartsField: 'Primeiro mês',
  feeEndsField: 'Último mês (opcional)',
  feeAdjustmentMonthField: 'Mês do reajuste',
  feeAdjustmentIndexField: 'Índice',
  feeMonthsAheadField: 'Gerar com quantos meses de antecedência',
  feeCategoryField: 'Categoria',
  feeCreate: 'Criar fee mensal',
  feeAmounts: 'Valores',
  feeEntries: 'Parcelas geradas',
  feeNoEntries: 'Nenhuma parcela gerada ainda. Elas saem sozinhas, nos meses certos.',
  adjust: 'Aplicar reajuste',
  adjustModePercent: 'Percentual (%)',
  adjustModeAmount: 'Valor novo',
  adjustFrom: 'A partir de',
  pause: 'Pausar fee',
  resume: 'Retomar fee',
  end: 'Encerrar fee',
  endLastMonth: 'Último mês',
  endCancelOpen: (month: string) => `Cancelar também as parcelas em aberto depois de ${month}?`,
  pixAutomaticNote:
    'Pix Automático (configurado no banco) é só informativo: a baixa continua manual.',
  feeReadOnly: 'Quem cria e muda o fee é o financeiro da agência.',

  // Fluxo (H.5, E7)
  cashflowTitle: 'Fluxo de caixa',
  realizedTitle: 'Realizado por mês',
  realizedHelp: 'Regime de caixa, pela data do crédito. Retirada e aporte ficam fora do resultado.',
  projectionTitle: 'Projeção',
  horizonField: 'Horizonte',
  countOverdueField: 'Contar vencidos na projeção',
  startBalance: 'Saldo de hoje (empresa)',
  overdueOutside: 'Vencidos (fora da soma)',
  negativeWeek: 'Saldo negativo',
  informTaxRate: 'Informar a alíquota',
  taxAskOwner: 'Peça ao proprietário para informar a alíquota em Configurações › Financeiro.',
  simulationTitle: 'Simular atraso',
  simulationClient: 'Se este cliente atrasar',
  simulationDays: 'Dias de atraso (0 a 90)',
  simulate: 'Simular',
  simulationNote: 'Nada é gravado: a simulação só desloca os títulos desse cliente.',
  simulationNoClients: 'Nenhum cliente com algo a receber para simular.',
  week: 'Semana',
  inflow: 'Entradas',
  outflow: 'Saídas',
  balance: 'Saldo',
  income: 'Receitas',
  refunds: 'Devoluções',
  expenses: 'Despesas',
  taxes: 'Impostos',
  draws: 'Retiradas',
  contributions: 'Aportes',
  result: 'Resultado',

  // Margem (E8)
  marginTitle: 'Margem por cliente',
  marginPeriodField: 'Período',
  marginReceived: 'Recebido',
  marginExpenses: 'Despesas ligadas',
  marginValue: 'Margem',

  // Exportar (E10)
  exportTitle: 'CSV para o contador',
  exportHelp:
    'Movimentos filtram pela data do crédito; títulos, pela competência. O arquivo abre no Excel com vírgula decimal.',
  exportFrom: 'De',
  exportTo: 'Até',
  exportKind: 'O que exportar',
  exportMovements: 'Movimentos (recebimentos e pagamentos)',
  exportEntries: 'Títulos (a receber e a pagar)',
  exportDownload: 'Baixar CSV',

  // Configurações
  settingsTitle: 'Configurações do financeiro',
  accountsTitle: 'Contas',
  accountsEmpty: 'Nenhuma conta ainda. Cadastre a conta PJ onde o dinheiro entra.',
  /** A primeira conta já vem com o Sicoob (D-D10): tudo editável, nada de agência ou número. */
  firstAccountHint: 'Já vem com a conta PJ do Sicoob. Mude o que precisar antes de salvar.',
  accountNameField: 'Nome',
  accountKindField: 'Tipo',
  accountBusinessField: 'Esta conta é da empresa',
  accountBalanceField: 'Saldo',
  accountBalanceOnField: 'Saldo em (data)',
  accountClosingField: 'Fecha no dia',
  accountDueField: 'Vence no dia',
  accountBankField: 'Banco (opcional)',
  saveAccount: 'Salvar conta',
  archiveAccount: 'Arquivar conta',
  archived: 'Arquivada',
  categoriesTitle: 'Categorias',
  categoryNameField: 'Nome',
  categoryKindField: 'Tipo',
  saveCategory: 'Salvar categoria',
  renameCategory: 'Renomear',
  archiveCategory: 'Arquivar',
  systemCategory: 'do sistema',
  pixTitle: 'Chave Pix',
  pixKeyField: 'Chave',
  pixNameField: 'Nome do recebedor',
  pixCityField: 'Cidade',
  pixPasswordField: 'Digite sua senha para confirmar',
  savePix: 'Salvar chave Pix',
  pixNone:
    'Nenhuma chave Pix configurada. As cobranças saem sem o código Pix até o proprietário configurar.',
  pixOnlyOwner: 'Só o proprietário troca a chave Pix, a alíquota e os lembretes.',
  taxTitle: 'Imposto',
  taxRegimeField: 'Regime tributário',
  taxRateField: 'Alíquota efetiva que o contador usa (%)',
  dasDayField: 'O DAS vence no dia',
  saveTax: 'Salvar imposto',
  taxOnlyOwner: 'Só o proprietário muda o regime, a alíquota e o dia.',
  remindersTitle: 'Lembretes',
  remindersEnabledField: 'Enviar lembretes por e-mail',
  remindersDaysField: 'Quando lembrar',
  saveReminders: 'Salvar lembretes',

  // Seção do cliente
  clientSectionTitle: 'Financeiro',
  clientCardTitle: 'A receber deste cliente',
  clientOpen: 'Em aberto',
  clientOverdue: 'Vencidos',
  clientNextDue: 'Próximo vencimento',
  clientNoNextDue: 'Nenhum vencimento à frente.',
  clientFees: 'Fee mensal',
  clientNoFees: 'Nenhum fee mensal ativo.',
  clientEntries: 'Títulos',
  clientNoEntries: 'Nenhum título deste cliente ainda.',
  chargeContactTitle: 'Contato de cobrança',
  contactNameField: 'Nome (opcional)',
  contactEmailField: 'E-mail de cobrança',
  contactPhoneField: 'WhatsApp de cobrança',
  contactRemindersField: 'Enviar lembretes por e-mail a este contato',
  contactReceiptField: 'Mandar recibo por e-mail quando o recebimento for registrado',
  saveContact: 'Salvar contato de cobrança',
  seeReceivablesOfClient: 'Ver tudo em A receber',

  // Painel inicial (A.18)
  dashboardTitle: 'Financeiro hoje',
  dashboardSubtitle: 'Vencem hoje e cobranças vencidas',
  dashboardDueToday: 'Vencem hoje',
  dashboardOverdue: 'Cobranças vencidas',
  dashboardSeeAll: (count: number) => `Ver as ${count} em A receber`,
});
