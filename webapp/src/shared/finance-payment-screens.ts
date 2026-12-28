import type { FinancePortalTab } from './finance-view';

/**
 * Textos das telas de pagamento do cliente (ESPEC-FASES-2-4, H.2.5, H.2.6 e H.7; passo F4-12): a
 * página pública `/pagar/<token>` e o portal `/portal/pagamentos/**`. Código puro (os componentes
 * cliente importam). Os textos que vêm da cobrança (F4-6) continuam em `FINANCE_MESSAGES` e
 * `CHARGE_MESSAGES` (Pix copiado, recebedor, "Já paguei", estados do link); aqui ficam os rótulos e
 * os títulos que só as telas usam. Nada técnico: quem paga não vê token, fila nem API.
 */

export const PAYMENT_SCREEN_TEXT = Object.freeze({
  // Página pública (H.2.5)
  clientLine: (name: string) => `Cliente: ${name}`,
  balanceLabel: 'Valor a pagar',
  paidLabel: 'Valor pago',
  pixTitle: 'Pagar com Pix',
  pixCodeLabel: 'Pix copia e cola',
  copyPix: 'Copiar código Pix',
  showQr: 'Ver QR Code',
  qrTitle: 'QR Code do Pix',
  qrHint: 'Aponte a câmera do app do banco para o código.',
  pixUnavailable:
    'O Pix desta cobrança não está disponível agora. Fale com a RecJota pelo WhatsApp para combinar o pagamento.',
  boletoTitle: 'Boleto',
  /** "Abrir boleto (bb.com.br)"; a seta ↗ e o "(abre em nova aba)" do leitor de tela vêm à parte. */
  openBoleto: (host: string | null) => (host === null ? 'Abrir boleto' : `Abrir boleto (${host})`),
  newTab: '(abre em nova aba)',
  copyBoletoLine: 'Copiar linha digitável',
  boletoLineLabel: 'Linha digitável',
  boletoLineCopied: 'Linha digitável copiada. No app do banco, escolha Pagar boleto e cole.',
  boletoLineCopyFailed:
    'Não deu para copiar automaticamente. Toque e segure na linha acima para copiar.',
  downloadBoleto: 'Baixar boleto (PDF)',
  filesTitle: 'Arquivos',
  downloadFile: (kind: string) => `Baixar ${kind.toLocaleLowerCase('pt-BR')}`,
  invoicePdf: 'Baixar nota fiscal (PDF)',
  alreadyPaidOpen: 'Já paguei, avisar a RecJota',
  payerMessageLabel: 'Algum recado? (opcional)',
  payerMessageHint: (max: number) =>
    `Até ${max} caracteres. Não precisa mandar o comprovante aqui.`,
  payerSubmit: 'Avisar que paguei',
  payerPending: 'Avisando…',
  payerCancel: 'Cancelar',
  talkOnWhatsApp: 'Falar no WhatsApp',
  charactersLeft: (left: number) =>
    left === 1 ? 'Resta 1 caractere.' : `Restam ${left} caracteres.`,

  // Estados da página (200; o texto de cada um vem da cobrança)
  stateTitles: Object.freeze({
    paid: 'Pagamento confirmado',
    canceled: 'Cobrança cancelada',
    unavailable: 'Este link não vale mais',
    rate_limited: 'Muitas tentativas em pouco tempo',
  }),
  serviceDownTitle: 'Não conseguimos abrir a cobrança agora',
  serviceDown:
    'Um serviço interno está fora do ar neste momento. Espere alguns minutos e abra o link de novo. Se continuar assim, fale com a RecJota pelo WhatsApp.',
  notFoundTitle: 'Cobrança não encontrada',
  notFound:
    'Não encontramos esta cobrança. Confira se o link chegou inteiro (às vezes o WhatsApp corta o fim) ou peça um link novo à RecJota pelo WhatsApp.',
  contactMessage: 'Olá! Recebi um link de cobrança de vocês e preciso de ajuda.',

  // Portal (H.2.6)
  portalTitle: 'Pagamentos',
  portalSubtitle: 'Suas cobranças com o Pix pronto, os pagamentos confirmados e as notas fiscais',
  portalTabsLabel: 'Pagamentos',
  portalTabCount: (label: string, count: number) => `${label} (${count})`,
  payWithPix: 'Pagar com Pix',
  seeDetails: 'Ver detalhes',
  paidOn: (date: string) => `Pago em ${date}`,
  invoiceLine: (number: string, date: string) => `NFS-e ${number} · emitida em ${date}`,
  invoiceDownload: 'Baixar PDF',
  invoiceNoPdf: 'O PDF desta nota ainda não foi enviado pela RecJota.',
  portalEmptyOpenTitle: 'Nada em aberto',
  portalEmptyPaidTitle: 'Nenhum pagamento confirmado',
  portalEmptyInvoicesTitle: 'Nenhuma nota fiscal ainda',
  portalBack: 'Voltar para Pagamentos',
  competence: (label: string) => `Competência: ${label}`,
  invoiceTitle: 'Nota fiscal',
  portalNotFoundTitle: 'Pagamento não encontrado',
  portalNotFound:
    'Não encontramos esta cobrança. O endereço pode estar incompleto, ou ela é de um perfil que não está mais ativo.',
  portalNotFoundTodo:
    'Veja em Pagamentos as cobranças da RecJota para você. Se acha que é um engano, fale com ela.',
  portalListLink: 'Ver pagamentos e notas fiscais',

  // Cartão do "Seu painel" (A.18, H.10)
  homeCardTotal: (amount: string) => `Total em aberto: ${amount}`,
  homeCardHint: 'O Pix de cada cobrança já está pronto para copiar.',
  homeCardLink: 'Ver pagamentos',
});

/** Rótulo da aba com a contagem ("Em aberto (2)"). */
export function portalTabLabel(label: string, count: number): string {
  return PAYMENT_SCREEN_TEXT.portalTabCount(label, count);
}

/** Título de cada estado vazio do portal, por aba. */
export const PORTAL_EMPTY_TITLES: Readonly<Record<FinancePortalTab, string>> = Object.freeze({
  aberto: PAYMENT_SCREEN_TEXT.portalEmptyOpenTitle,
  pagos: PAYMENT_SCREEN_TEXT.portalEmptyPaidTitle,
  notas: PAYMENT_SCREEN_TEXT.portalEmptyInvoicesTitle,
});
