import type { ConnectionMessages } from '../connection';
import { documentHeaderDate } from '../document-number';
import {
  COMMERCIAL_MESSAGES,
  QUOTE_DECLINE_REASON_LABELS,
  QUOTE_DECLINE_REASONS,
} from './messages';

/**
 * Textos e nomes de campo das telas do orçamento para o cliente (ESPEC-FASES-2-4, G.2.5 e G.2.7;
 * passo C11a): a página pública `/orcamento/<token>`, o aceite no portal (`/portal/contratos`) e
 * o cartão "Orçamento ou contrato aguardando você" do "Seu painel". Código puro: as telas (cliente
 * e servidor) e as funções prontas das Server Actions usam os mesmos nomes. Os textos que o
 * servidor devolve (estados, erros do código) continuam em `messages.ts` e `quote-flow.ts`.
 */

/** Campos dos formulários (os mesmos nomes das chaves do Zod em `schemas/commercial.ts`). */
export const QUOTE_ACCEPT_FIELDS = Object.freeze({
  name: 'name',
  document: 'document',
  role: 'role',
  email: 'email',
  readConfirmed: 'readConfirmed',
  esignConfirmed: 'esignConfirmed',
  powersConfirmed: 'powersConfirmed',
  contentSha256: 'contentSha256',
  challengeUlid: 'challengeUlid',
  code: 'code',
  reason: 'reason',
  note: 'note',
  message: 'message',
});

/** Os campos de texto do passo 1 que voltam preenchidos no erro (nunca o código). */
export const QUOTE_ACCEPT_TEXT_FIELDS = Object.freeze([
  'name',
  'document',
  'role',
  'email',
] as const);

export const QUOTE_DECLINE_OPTIONS: ReadonlyArray<{ value: string; label: string }> = Object.freeze(
  QUOTE_DECLINE_REASONS.map((value) => ({ value, label: QUOTE_DECLINE_REASON_LABELS[value] })),
);

/** "0:45" a partir dos segundos (contagem do "Enviar outro código"). */
export function countdownLabel(seconds: number): string {
  const safe = Math.max(0, Math.ceil(seconds));
  const minutes = Math.floor(safe / 60);
  const rest = safe % 60;
  return `${minutes}:${String(rest).padStart(2, '0')}`;
}

/** "1 minuto", "3 minutos", "30 segundos": a espera do limite de tentativas. */
export function waitLabel(seconds: number): string {
  const safe = Math.max(1, Math.ceil(seconds));
  if (safe < 60) {
    return safe === 1 ? '1 segundo' : `${safe} segundos`;
  }
  const minutes = Math.ceil(safe / 60);
  return minutes === 1 ? '1 minuto' : `${minutes} minutos`;
}

/**
 * "ORÇAMENTO 2026/113 · v2 · 24 DEZ 2026 · VÁLIDO ATÉ 08 JAN 2027" (G.2.5, item 1), a partir do
 * número já formatado e das datas `AAAA-MM-DD` do envio; sem data, a parte some.
 */
export function quoteEyebrowOf(input: {
  number: string;
  version: number;
  issuedOn: string | null;
  validUntil: string | null;
}): string {
  return [
    `ORÇAMENTO ${input.number}`,
    `v${input.version}`,
    input.issuedOn === null ? null : documentHeaderDate(input.issuedOn),
    input.validUntil === null ? null : `VÁLIDO ATÉ ${documentHeaderDate(input.validUntil)}`,
  ]
    .filter((part): part is string => part !== null)
    .join(' · ');
}

export const QUOTE_SCREEN_MESSAGES = Object.freeze({
  /** Título genérico da aba e da prévia do WhatsApp (sem nome nem valor; A.4). */
  pageTitle: (agency: string) => `Orçamento · ${agency}`,
  notFoundTitle: 'Orçamento não encontrado',
  contactMessage: 'Olá! Recebi um link de orçamento de vocês e preciso de ajuda.',

  // Estados que não aceitam ação (o texto de cada um vem do servidor).
  stateTitles: Object.freeze({
    revoked: 'Este link foi desativado',
    superseded: 'Este orçamento foi atualizado',
    expired: 'Este orçamento venceu',
    link_expired: 'Este orçamento venceu',
    canceled: 'Este orçamento foi cancelado',
    client_archived: 'Este orçamento não aceita mais resposta',
    declined: 'Este orçamento foi recusado',
    accepted: 'Orçamento aceito',
  }),
  throttledTitle: 'Muitas tentativas em pouco tempo',
  throttled: (wait: string) => COMMERCIAL_MESSAGES.otp.tooMany(wait),
  serviceDownTitle: 'Não conseguimos abrir o orçamento agora',
  serviceDown:
    'Um serviço interno está fora do ar neste momento. Espere alguns minutos e abra o link de novo. Se continuar assim, fale com a RecJota pelo WhatsApp.',
  integrityTitle: 'Não conseguimos mostrar este orçamento agora',

  // Resumo e documento.
  totalLabel: 'Total',
  monthlyLabel: (amount: string) => `+ ${amount}/mês`,
  monthlyDueDay: (day: number) => `Fee mensal com vencimento todo dia ${day}.`,
  planTitle: 'Plano de pagamento',
  documentTitle: (number: string) => `Documento do orçamento ${number}`,
  documentCode: (code: string) => `Código do documento: ${code}`,
  pdf: 'Baixar PDF',
  pdfPreparing:
    'O PDF está sendo preparado e fica pronto em alguns segundos. Atualize a página daqui a pouco para baixar.',
  receipt: 'Baixar comprovante',
  receiptPreparing:
    'O comprovante fica pronto em alguns segundos e também vai para o seu e-mail. Atualize a página daqui a pouco para baixar.',

  // Ações do rodapé.
  accept: 'Aceitar orçamento',
  change: 'Pedir ajuste',
  decline: 'Não vou seguir',
  actionsLabel: 'O que você quer fazer com este orçamento',

  // Passo 1.
  step1Title: 'Confirme seus dados',
  step1Lead: 'Passo 1 de 2',
  nameLabel: 'Seu nome completo',
  cpfLabel: 'Seu CPF',
  cpfHint: 'Só os números ou com pontos e traço.',
  roleLabel: 'Seu cargo na empresa',
  roleHint: 'Ex.: sócia, diretora, gerente.',
  emailLabel: 'Seu e-mail (o código vai para ele)',
  accountEmail: (masked: string) =>
    `O código vai para o e-mail da sua conta (${masked}). Ele vale por 10 minutos.`,
  sendCode: 'Enviar código',
  sendingCode: 'Enviando código…',
  cancel: 'Voltar',

  // Passo 2.
  step2Title: 'Digite o código',
  step2Lead: 'Passo 2 de 2',
  otpLabel: 'Código de 6 números',
  otpDigit: (position: number) => `Número ${position} de 6`,
  confirm: 'Confirmar aceite',
  confirming: 'Confirmando…',
  resend: 'Enviar outro código',
  resendIn: (time: string) => `Enviar outro código (em ${time})`,
  changeEmail: 'Trocar e-mail',
  resent: (masked: string) => `Enviamos um código novo para ${masked}. Use o último que chegou.`,

  // Pronto.
  doneTitle: 'Orçamento aceito',

  // Pedir ajuste e recusar.
  changeTitle: 'Pedir ajuste',
  changeSubmit: 'Enviar pedido',
  declineTitle: 'Não vou seguir',
  declineReasonLabel: 'O que pesou na decisão?',
  declineNoteLabel: 'Quer contar mais? (opcional)',
  declineSubmit: 'Enviar resposta',
  charactersLeft: (left: number) =>
    left === 1 ? 'Resta 1 caractere.' : `Restam ${left.toLocaleString('pt-BR')} caracteres.`,

  // Vencido ou substituído.
  renewal: 'Pedir versão atualizada',
  renewalNewLink: 'Pedir o link novo',
  renewalNoteLabel: 'Quer deixar um recado? (opcional)',

  // Resposta que mudou o estado no meio do caminho.
  refresh: 'Ver a situação atual',

  // Portal.
  portalTitle: 'Contratos',
  portalSubtitle: 'Orçamentos e contratos com a RecJota',
  portalTabs: Object.freeze({ orcamentos: 'Orçamentos', contratos: 'Contratos' }),
  portalEmptyTitle: 'Nenhum orçamento ou contrato ainda',
  portalEmpty:
    'Nenhum orçamento ou contrato por aqui ainda. Quando a RecJota enviar um, ele aparece nesta tela e no seu e-mail.',
  portalContractsEmptyTitle: 'Nenhum contrato ainda',
  portalContractsEmpty:
    'Nenhum contrato por aqui ainda. Quando a RecJota enviar um contrato para assinatura, ele aparece nesta aba e no seu e-mail.',
  portalOpen: 'Ver orçamento',
  portalBack: 'Contratos',
  portalAcceptedBy: (name: string, date: string, time: string) =>
    `Aceito por ${name} em ${date} às ${time} (horário de Recife).`,
  portalAcceptedChannel: Object.freeze({
    link: 'pelo link enviado por e-mail',
    portal: 'pelo portal',
    reported: 'registrado pela RecJota',
  }),
  portalNotFoundTitle: 'Orçamento não disponível',
  portalNotFound:
    'Não encontramos este orçamento. O endereço pode estar incompleto, ou ele é de um perfil que não está mais ativo.',
  portalNotFoundTodo:
    'Veja em Contratos os orçamentos enviados para você. Se recebeu este endereço da RecJota e acha que é um engano, fale com ela.',
  portalListLink: 'Ver orçamentos e contratos',

  // Cartão do "Seu painel".
  pendingTitle: 'Orçamento ou contrato aguardando você',
  pendingHint: (count: number) =>
    count === 1
      ? 'Um orçamento espera a sua resposta.'
      : `${count} orçamentos esperam a sua resposta.`,
  pendingSeeAll: 'Ver todos em Contratos',
  validUntil: (date: string) => `Vale até ${date}`,
});

/** Situação do orçamento como o cliente lê (nunca "Enviado": para ele, é a vez dele). */
export const PORTAL_QUOTE_STATUS_LABELS = Object.freeze({
  open: 'Aguardando sua resposta',
  accepted: 'Aceito',
  declined: 'Recusado',
  expired: 'Vencido',
  canceled: 'Cancelado',
  superseded: 'Atualizado',
} as const);
export type PortalQuoteStatus = keyof typeof PORTAL_QUOTE_STATUS_LABELS;

/**
 * Falha de comunicação no aceite (sem rede, 502 do proxy no deploy): não dá para saber se chegou.
 * Mandar o mesmo código de novo é seguro (o desafio já consumido devolve o mesmo comprovante).
 */
export const QUOTE_CONNECTION_MESSAGES: ConnectionMessages = Object.freeze({
  offline:
    'Sem conexão com o servidor: não deu para confirmar se o pedido chegou. Confira a conexão e toque no botão de novo; se o aceite já tiver entrado, a página mostra o comprovante.',
  badResponse:
    'O servidor não respondeu direito (ele pode estar sendo atualizado) e não deu para confirmar se o pedido chegou. Aguarde alguns instantes e toque no botão de novo; se o aceite já tiver entrado, a página mostra o comprovante.',
});
