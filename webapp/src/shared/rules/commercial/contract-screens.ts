import type { ConnectionMessages } from '../connection';
import { COMMERCIAL_MESSAGES } from './messages';

/**
 * Textos e nomes de campo das telas do contrato para o cliente (ESPEC-FASES-2-4, G.2.6 a G.2.8;
 * passo C11b): o link `/contrato/<token>`, a assinatura no portal, a verificação pública
 * `/verificar` e o cartão do "Seu painel". Os textos da ESPEC ao pé da letra continuam em
 * `messages.ts`; os estados que o servidor devolve, em `contract-flow.ts`. Nenhum texto promete
 * validade de cartório nem cita a Lei 14.063: assinatura eletrônica simples com evidências (código
 * por e-mail, IP, hora do servidor e trilha encadeada por hash). Código puro.
 */

/** Campos dos formulários (os mesmos nomes do Zod em `schemas/commercial.ts`). */
export const CONTRACT_SIGN_FIELDS = Object.freeze({
  documentConfirm: 'documentConfirm',
  readConfirmed: 'readConfirmed',
  esignConfirmed: 'esignConfirmed',
  contentSha256: 'contentSha256',
  challengeUlid: 'challengeUlid',
  code: 'code',
  reason: 'reason',
});

export const CONTRACT_PUBLIC_MESSAGES = Object.freeze({
  pageTitle: (agency: string) => `Contrato · ${agency}`,
  notFoundTitle: 'Contrato não encontrado',
  contactMessage: 'Olá! Recebi um link de contrato de vocês e preciso de ajuda.',
  stateTitles: Object.freeze({
    client_archived: 'Este contrato não aceita mais assinatura',
    superseded: 'Este contrato foi corrigido',
    revoked: 'Este link foi desativado',
    canceled: 'Este contrato foi cancelado',
    link_expired: 'O prazo para assinar terminou',
    signed: 'Contrato assinado',
    declined: 'Você não vai assinar este contrato',
    already_signed: 'Sua assinatura já está registrada',
    waiting_agency: 'Aguardando a assinatura da RecJota',
  }),
  throttledTitle: 'Muitas tentativas em pouco tempo',
  throttled: (wait: string) => COMMERCIAL_MESSAGES.otp.tooMany(wait),
  serviceDownTitle: 'Não conseguimos abrir o contrato agora',
  serviceDown:
    'Um serviço interno está fora do ar neste momento. Espere alguns minutos e abra o link de novo. Se continuar assim, fale com a RecJota pelo WhatsApp.',
  integrityTitle: 'Não conseguimos mostrar este contrato agora',
  documentTitle: (number: string) => `Documento do contrato ${number}`,
  documentCode: (code: string) => `Código do documento: ${code}`,
  pdf: 'Baixar PDF',
  pdfPreparing:
    'O PDF está sendo preparado e fica pronto em alguns segundos. Atualize a página daqui a pouco para baixar.',
  finalPdf: 'Baixar contrato assinado',
  finalPreparing:
    'O PDF final, com a página de evidências, fica pronto em alguns segundos e também vai para o seu e-mail. Atualize a página daqui a pouco para baixar.',
  whatHappensTitle: 'O que acontece quando você assina',
  signerLine: (name: string, maskedEmail: string) =>
    `Quem assina: ${name}. O código vai para ${maskedEmail}.`,
  deadline: (date: string) => `Prazo para assinar: até ${date}.`,
  sign: 'Assinar contrato',
  decline: 'Não vou assinar',
  actionsLabel: 'O que você quer fazer com este contrato',
  step1Title: 'Confirme seu CPF',
  step1Lead: 'Passo 1 de 2',
  cpfLabel: 'Confirme seu CPF',
  cpfHint:
    'O mesmo CPF que a RecJota cadastrou para quem assina. Só os números ou com pontos e traço.',
  sendCode: 'Enviar código',
  sendingCode: 'Enviando código…',
  cancel: 'Voltar',
  step2Title: 'Digite o código',
  step2Lead: 'Passo 2 de 2',
  otpLabel: 'Código de 6 números',
  confirm: 'Confirmar assinatura',
  confirming: 'Confirmando…',
  resend: 'Enviar outro código',
  resendIn: (time: string) => `Enviar outro código (em ${time})`,
  resent: (masked: string) => `Enviamos um código novo para ${masked}. Use o último que chegou.`,
  doneTitle: 'Assinatura registrada',
  declineTitle: 'Não vou assinar',
  declineReason: 'Quer contar o motivo? (opcional)',
  declineSubmit: 'Enviar resposta',
  refresh: 'Ver a situação atual',
  signedOn: (date: string) => `Assinado em ${date}`,
  completedLine: (date: string, time: string) =>
    `Assinado por todos em ${date} às ${time} (horário de Recife).`,
  verifyDownTitle: 'Não conseguimos verificar agora',
  verifyDown:
    'Um serviço interno está fora do ar neste momento. Espere alguns minutos e tente de novo.',
});

export const VERIFY_MESSAGES = Object.freeze({
  title: 'Verificar documento',
  pageTitle: (agency: string) => `Verificar documento · ${agency}`,
  intro:
    'Digite o código de verificação impresso no PDF do contrato (16 caracteres, em grupos de 4) para ver a situação do documento e conferir o seu arquivo.',
  codeLabel: 'Código de verificação',
  codeHint: 'Ex.: 7K2M-9QXA-4T8C-PN3W. Letras e números, com ou sem os traços.',
  submit: 'Verificar',
  invalid: 'Código de verificação inválido. Confira os 16 caracteres impressos no documento.',
  resultTitle: (number: string, version: number) => `Contrato ${number} v${version}`,
  situation: 'Situação',
  signers: 'Signatários',
  signersNone: 'Nenhuma assinatura registrada ainda.',
  contentHash: 'SHA-256 do conteúdo',
  sentPdfHash: 'SHA-256 do PDF enviado',
  signedPdfHash: 'SHA-256 do PDF assinado',
  hashUnavailable: 'indisponível',
  checkTitle: 'Confira seu arquivo',
  checkIntro: COMMERCIAL_MESSAGES.verify.fileStaysHere,
  checkPick: 'Escolher PDF',
  checkWorking: 'Calculando…',
  checkNotSigned:
    'Este contrato ainda não foi assinado por todos: não há PDF assinado para comparar.',
  checkUnsupported:
    'Este navegador não calcula o código do arquivo. Abra esta página num navegador atualizado.',
  checkFailed: 'Não deu para ler o arquivo. Escolha o PDF de novo.',
  another: 'Verificar outro código',
  notFoundTitle: 'Documento não encontrado',
});

/** Situação do contrato como o cliente lê no portal. */
export const PORTAL_CONTRACT_STATUS_LABELS = Object.freeze({
  open: 'Aguardando sua assinatura',
  waiting_agency: 'Aguardando a RecJota',
  waiting_others: 'Aguardando as outras assinaturas',
  signed: 'Assinado',
  canceled: 'Cancelado',
} as const);
export type PortalContractStatus = keyof typeof PORTAL_CONTRACT_STATUS_LABELS;

export const PORTAL_CONTRACT_MESSAGES = Object.freeze({
  open: 'Ver contrato',
  back: 'Contratos',
  notFoundTitle: 'Contrato não disponível',
  notFound:
    'Não encontramos este contrato. O endereço pode estar incompleto, ou ele é de um perfil que não está mais ativo.',
  notFoundTodo:
    'Veja em Contratos os contratos enviados para você. Se recebeu este endereço da RecJota e acha que é um engano, fale com ela.',
  signersTitle: 'Assinaturas',
  signerParty: Object.freeze({ contratada: 'RecJota', contratante: 'Contratante' }),
  pendingContracts: (count: number) =>
    count === 1
      ? 'Um contrato espera a sua assinatura.'
      : `${count} contratos esperam a sua assinatura.`,
  accountEmail: (masked: string) =>
    `O código vai para o e-mail da sua conta (${masked}). Ele vale por 10 minutos.`,
});

/**
 * Falha de comunicação na assinatura (sem rede, 502 do proxy): não dá para saber se chegou.
 * Mandar o mesmo código de novo é seguro (o desafio já consumido devolve a mesma assinatura).
 */
export const CONTRACT_CONNECTION_MESSAGES: ConnectionMessages = Object.freeze({
  offline:
    'Sem conexão com o servidor: não deu para confirmar se o pedido chegou. Confira a conexão e toque no botão de novo; se a assinatura já tiver entrado, a página mostra a situação atual.',
  badResponse:
    'O servidor não respondeu direito (ele pode estar sendo atualizado) e não deu para confirmar se o pedido chegou. Aguarde alguns instantes e toque no botão de novo; se a assinatura já tiver entrado, a página mostra a situação atual.',
});

/** Bytes do `crypto.subtle.digest` → SHA-256 em hexadecimal minúsculo (a conferência no navegador). */
export function hexOfDigest(digest: ArrayBuffer | Uint8Array): string {
  const bytes = digest instanceof Uint8Array ? digest : new Uint8Array(digest);
  let out = '';
  for (const byte of bytes) {
    out += byte.toString(16).padStart(2, '0');
  }
  return out;
}

/** O arquivo conferido no navegador é o PDF assinado? (Sem diferenciar maiúsculas.) */
export function sameSha256(a: string | null, b: string | null): boolean {
  return a !== null && b !== null && a.trim().toLowerCase() === b.trim().toLowerCase();
}
