import { queueHref } from '../approval-queue-view';
import { GALLERY_ROUTES } from '../galleries-view';
import { POST_ROUTES } from '../posts-view';
import { captionExcerpt } from './approvals';
import { limitText } from './text';

/**
 * Web Push do PWA (acréscimo do webapp, adaptação 13 da paridade de
 * aprovação; docs/ARQUITETURA.md §8 e seção 23): o aprovador (client_admin)
 * recebe "post aguardando aprovação" e a equipe recebe "decidiu um post" (e,
 * na Fase C, a falha de publicação). Código puro: o servidor monta as
 * mensagens com estas funções e o navegador usa as mesmas regras de endereço.
 *
 * O conteúdo de um push passa pelo serviço do navegador (cifrado de ponta a
 * ponta, mas é bom ser mínimo): só o nome do cliente, o começo da legenda e
 * um caminho do próprio site. **Nunca** o link mágico (token), id inteiro,
 * nem nada técnico (fila, API) — o portal não mostra nada técnico ao cliente.
 */

/** O que o service worker recebe (`public/sw.js`: `{ title, body, url, tag }`). */
export interface PushMessage {
  title: string;
  body: string;
  /** Caminho do próprio site (o service worker recusa outra origem). */
  url: string;
  /**
   * Agrupa no aparelho: um push com a mesma `tag` substitui o anterior, então
   * reenviar o mesmo pedido não empilha avisos repetidos.
   */
  tag: string;
}

export const PUSH_LIMITS = Object.freeze({ title: 120, body: 180, tag: 64 });

function message(title: string, body: string, url: string, tag: string): PushMessage {
  return {
    title: limitText(title, PUSH_LIMITS.title),
    body: limitText(body, PUSH_LIMITS.body),
    url,
    tag: tag.slice(0, PUSH_LIMITS.tag),
  };
}

interface PostPushInput {
  clientName: string;
  caption: string | null;
  /** Rótulo do tipo, usado quando não há legenda ("Reel"). */
  typeLabel: string;
  postUlid: string;
  version: number;
}

/**
 * "Aprovação pendente — {cliente}" para o aprovador: leva ao cartão do post
 * na fila do portal (`/portal/aprovacoes?post=…#post-…`, contrato da seção
 * 22), nunca ao link mágico.
 */
export function approvalRequestedPush(input: PostPushInput): PushMessage {
  return message(
    `Aprovação pendente — ${input.clientName}`,
    `Um post espera o seu aval: ${captionExcerpt(input.caption, 90, input.typeLabel)}`,
    queueHref('portal', { post: input.postUlid }),
    `aprovacao-${input.postUlid}-v${input.version}`,
  );
}

/** "{quem} {aprovou|reprovou|pediu ajustes em} um post — {cliente}" para a equipe. */
export function decisionPush(
  input: PostPushInput & { deciderName: string | null; verb: string },
): PushMessage {
  return message(
    `${input.deciderName ?? 'O cliente'} ${input.verb} um post — ${input.clientName}`,
    captionExcerpt(input.caption, 120, input.typeLabel),
    POST_ROUTES.show(input.postUlid),
    `decisao-${input.postUlid}-v${input.version}`,
  );
}

/** "Post não publicado — {cliente}" para a equipe (Fase C, com o e-mail de falha). */
export function publishFailedPush(input: PostPushInput): PushMessage {
  return message(
    `Post não publicado — ${input.clientName}`,
    `${captionExcerpt(input.caption, 90, input.typeLabel)}: abra o post para ver o motivo e reagendar.`,
    POST_ROUTES.show(input.postUlid),
    `falha-${input.postUlid}-v${input.version}`,
  );
}

/**
 * "Escolha recebida — {cliente}" para a equipe (ESPEC-FASES-2-4, F.9): leva à aba "Escolha" da
 * galeria no painel; a `tag` com o ULID e a rodada não empilha avisos do mesmo envio.
 */
export function gallerySubmittedPush(input: {
  clientName: string;
  galleryTitle: string;
  galleryUlid: string;
  round: number;
  itemCount: number;
}): PushMessage {
  const count = input.itemCount === 1 ? '1 foto' : `${input.itemCount} fotos`;
  return message(
    `Escolha recebida — ${input.clientName}`,
    `${count} em "${input.galleryTitle}". Abra para copiar os nomes e preparar a entrega.`,
    GALLERY_ROUTES.show(input.galleryUlid, 'escolha'),
    `galeria-${input.galleryUlid}-r${input.round}`,
  );
}

/**
 * "Prazo de escolha vencido — {cliente}" para a equipe (ESPEC-FASES-2-4, G-D8 e F.7): a rotina das
 * galerias avisa uma vez quando o prazo passa sem a escolha enviada. Leva à aba "Atividade" (quem
 * abriu, quem falta); a `tag` com o ULID e a rodada não empilha avisos da mesma galeria.
 */
export function galleryDeadlinePassedPush(input: {
  clientName: string;
  galleryTitle: string;
  galleryUlid: string;
  round: number;
  /** "15/01": o dia do prazo no fuso do cliente. */
  dueLabel: string;
  /**
   * O link expirou (G5-D7)? Com fotos já liberadas (G5-D9) o link segue abrindo e só a escolha
   * trava.
   */
  linkExpired: boolean;
}): PushMessage {
  return message(
    `Prazo de escolha vencido — ${input.galleryTitle}`,
    input.linkExpired
      ? `O link de ${input.clientName} expirou: prazo vencido em ${input.dueLabel}. As fotos continuam guardadas. Prorrogue o prazo ou registre a escolha.`
      : `O prazo de ${input.clientName} venceu em ${input.dueLabel}: a escolha travou e as fotos liberadas seguem para baixar. Prorrogue o prazo ou registre a escolha.`,
    GALLERY_ROUTES.show(input.galleryUlid, 'atividade'),
    `galeria-prazo-${input.galleryUlid}-r${input.round}`,
  );
}

// ---------------------------------------------------------------------------
// Fase 5 (ESPEC-FASE-5, A.5; trilha F0): os textos de push dos 10 avisos novos ficam todos aqui
// (decisão 21 da ESPEC: as frentes G, C e A só chamam). Mesmas regras de sempre: só o nome do
// cliente, o título do registro e um caminho do próprio site. **Nunca** nome de paciente ou de
// quem aparece num termo de imagem (CFM-D11), token ou nada técnico.

const enc = encodeURIComponent;

/** Caminhos das telas da Fase 5 que os avisos abrem (as telas são das trilhas A2, A3 e C1). */
export const FASE5_PUSH_ROUTES = Object.freeze({
  consent: (clientUlid: string, consentUlid: string) =>
    `/painel/clientes/${enc(clientUlid)}/autorizacoes/${enc(consentUlid)}`,
  agencyContentPlan: (clientUlid: string, month: string) =>
    `/painel/pauta/${enc(clientUlid)}/${enc(month)}`,
  portalContentPlan: (month: string) => `/portal/pauta/${enc(month)}`,
  agencyMaterialRequest: (requestUlid: string) => `/painel/pedidos/${enc(requestUlid)}`,
  portalMaterialRequest: (requestUlid: string) => `/portal/pedidos/${enc(requestUlid)}`,
});

function postsCount(count: number): string {
  return count === 1 ? '1 post' : `${count} posts`;
}

/** "Fotos de galeria serão apagadas — {cliente}" para a equipe (guarda das galerias, G5-D11). */
export function galleryPurgeScheduledPush(input: {
  clientName: string;
  galleryTitle: string;
  galleryUlid: string;
  /** Data já formatada no fuso da agência ("12/03"). */
  purgeDateLabel: string;
  /** Estágio do aviso (1 = 15 dias antes, 2 = 1 dia antes): um push por estágio. */
  stage: number;
}): PushMessage {
  return message(
    `Fotos de galeria serão apagadas — ${input.clientName}`,
    `"${input.galleryTitle}": as fotos saem do servidor em ${input.purgeDateLabel}. Para guardar, abra a galeria e ligue "Guardar até eu excluir".`,
    GALLERY_ROUTES.show(input.galleryUlid),
    `galeria-guarda-${input.galleryUlid}-${input.stage}`,
  );
}

/** "Extras pagas — {cliente}" para a equipe: o título de extras da galeria foi quitado (G.4). */
export function galleryExtrasPaidPush(input: {
  clientName: string;
  galleryTitle: string;
  galleryUlid: string;
  /** ULID do título quitado: um push por título. */
  entryUlid: string;
}): PushMessage {
  return message(
    `Extras pagas — ${input.clientName}`,
    `As fotos extras de "${input.galleryTitle}" foram pagas. Abra a galeria para liberar os downloads.`,
    GALLERY_ROUTES.show(input.galleryUlid, 'escolha'),
    `galeria-extras-${input.entryUlid}`,
  );
}

interface ConsentPushInput {
  clientName: string;
  clientUlid: string;
  consentUlid: string;
  /** Posts que dependem do termo (aguardando, aprovados ou agendados). */
  postCount: number;
}

/** "Autorização de imagem revogada — {cliente}" para quem cuida das autorizações (CFM-D13). */
export function imageConsentRevokedPush(input: ConsentPushInput): PushMessage {
  return message(
    `Autorização de imagem revogada — ${input.clientName}`,
    input.postCount > 0
      ? `${postsCount(input.postCount)} usava${input.postCount === 1 ? '' : 'm'} as mídias deste termo e saíram do fluxo. Abra o termo para conferir e registrar a retirada do que já foi publicado.`
      : 'Nenhum post em andamento usava as mídias deste termo. Abra o termo para conferir.',
    FASE5_PUSH_ROUTES.consent(input.clientUlid, input.consentUlid),
    `termo-revogado-${input.consentUlid}`,
  );
}

/** "Autorização de imagem vence em breve — {cliente}" (rotina `conferir-autorizacoes`, C.6). */
export function imageConsentExpiringPush(
  input: ConsentPushInput & { validUntilLabel: string },
): PushMessage {
  return message(
    `Autorização de imagem vence em breve — ${input.clientName}`,
    `Vence em ${input.validUntilLabel}; ${postsCount(input.postCount)} depende${input.postCount === 1 ? '' : 'm'} dela. Abra o termo para renovar ou trocar as mídias.`,
    FASE5_PUSH_ROUTES.consent(input.clientUlid, input.consentUlid),
    `termo-vencendo-${input.consentUlid}`,
  );
}

/** "Autorização de imagem vencida — {cliente}": os posts que dependiam saíram do fluxo (C.6). */
export function imageConsentExpiredPush(input: ConsentPushInput): PushMessage {
  return message(
    `Autorização de imagem vencida — ${input.clientName}`,
    input.postCount > 0
      ? `${postsCount(input.postCount)} saíra${input.postCount === 1 ? '' : 'm'} do fluxo de aprovação. Abra o termo para renovar ou trocar as mídias.`
      : 'Nenhum post em andamento dependia dela. Abra o termo para renovar, se for usar as mídias de novo.',
    FASE5_PUSH_ROUTES.consent(input.clientUlid, input.consentUlid),
    `termo-vencido-${input.consentUlid}`,
  );
}

/** "Pauta para aprovar — {cliente}" para quem decide no portal (A-D16). */
export function contentPlanAwaitingPush(input: {
  clientName: string;
  /** Mês da pauta (`AAAA-MM`) e o rótulo dele ("março de 2026"). */
  month: string;
  monthLabel: string;
  ideaCount: number;
}): PushMessage {
  const ideas = input.ideaCount === 1 ? '1 tema' : `${input.ideaCount} temas`;
  return message(
    `Pauta para aprovar — ${input.clientName}`,
    `A pauta de ${input.monthLabel} tem ${ideas} esperando a sua resposta.`,
    FASE5_PUSH_ROUTES.portalContentPlan(input.month),
    `pauta-${input.month}`,
  );
}

/** "{quem} respondeu a pauta — {cliente}" para a equipe (A-D14). */
export function contentPlanDecidedPush(input: {
  clientName: string;
  clientUlid: string;
  month: string;
  monthLabel: string;
  deciderName: string | null;
  approved: number;
  changesRequested: number;
  rejected: number;
}): PushMessage {
  const parts = [
    input.approved > 0 ? `${input.approved} aprovado${input.approved === 1 ? '' : 's'}` : null,
    input.changesRequested > 0
      ? `${input.changesRequested} com ajuste${input.changesRequested === 1 ? '' : 's'}`
      : null,
    input.rejected > 0 ? `${input.rejected} descartado${input.rejected === 1 ? '' : 's'}` : null,
  ].filter((part): part is string => part !== null);
  return message(
    `${input.deciderName ?? 'O cliente'} respondeu a pauta — ${input.clientName}`,
    parts.length > 0
      ? `Pauta de ${input.monthLabel}: ${parts.join(', ')}.`
      : `Pauta de ${input.monthLabel}: abra para ver a resposta.`,
    FASE5_PUSH_ROUTES.agencyContentPlan(input.clientUlid, input.month),
    `pauta-decidida-${input.clientUlid}-${input.month}`,
  );
}

/** "Pedido de material — {cliente}" para quem envia no portal (A-D19). */
export function materialRequestedPush(input: {
  clientName: string;
  requestTitle: string;
  requestUlid: string;
  /** Prazo já formatado ("12/03") ou nulo sem prazo. */
  dueLabel: string | null;
}): PushMessage {
  return message(
    `Pedido de material — ${input.clientName}`,
    input.dueLabel === null
      ? `A agência pediu: "${input.requestTitle}". Abra para enviar os arquivos.`
      : `A agência pediu: "${input.requestTitle}", até ${input.dueLabel}. Abra para enviar os arquivos.`,
    FASE5_PUSH_ROUTES.portalMaterialRequest(input.requestUlid),
    `pedido-${input.requestUlid}`,
  );
}

/** "{quem} respondeu um item — {cliente}" para quem criou o pedido e os gestores (A-D25). */
export function materialItemMarkedPush(input: {
  clientName: string;
  requestTitle: string;
  requestUlid: string;
  itemLabel: string;
  markerName: string | null;
  /** `sent` = enviou; `unavailable` = "Não tenho isso". */
  outcome: 'sent' | 'unavailable';
}): PushMessage {
  const who = input.markerName ?? 'O cliente';
  return message(
    `${who} respondeu um item — ${input.clientName}`,
    input.outcome === 'sent'
      ? `"${input.itemLabel}" chegou em "${input.requestTitle}". Abra o pedido para conferir.`
      : `"${input.itemLabel}" em "${input.requestTitle}": o cliente não tem. Abra o pedido para combinar outra saída.`,
    FASE5_PUSH_ROUTES.agencyMaterialRequest(input.requestUlid),
    `pedido-item-${input.requestUlid}`,
  );
}

/** "Material pronto para conferir — {cliente}": todos os itens obrigatórios chegaram (A-D25). */
export function materialRequestReadyPush(input: {
  clientName: string;
  requestTitle: string;
  requestUlid: string;
}): PushMessage {
  return message(
    `Material pronto para conferir — ${input.clientName}`,
    `Todos os itens obrigatórios de "${input.requestTitle}" chegaram. Abra o pedido para aceitar ou pedir de novo.`,
    FASE5_PUSH_ROUTES.agencyMaterialRequest(input.requestUlid),
    `pedido-pronto-${input.requestUlid}`,
  );
}

/**
 * Serviços de push dos navegadores (o endereço da inscrição é sempre de um
 * deles): Chrome, Edge Android, Opera, Samsung e Brave usam o FCM; Firefox, o
 * da Mozilla; Safari, o da Apple; Edge no Windows, o WNS. A lista impede que
 * uma inscrição forjada faça o worker mandar requisições para qualquer
 * endereço (SSRF): só HTTPS, porta padrão, sem usuário e senha na URL.
 */
export const PUSH_SERVICE_HOSTS = Object.freeze([
  'fcm.googleapis.com',
  'android.googleapis.com',
  'push.services.mozilla.com',
  'push.apple.com',
  'notify.windows.com',
]);

export const PUSH_ENDPOINT_MAX = 2048;

/**
 * Evento da janela que o botão "Avisos neste aparelho" dispara ao ativar
 * (detalhe: o endereço da inscrição) ou desativar (detalhe: `null`). O
 * botão "Sair" escuta para mandar ao servidor o endereço atual — sem isso,
 * quem ativava e saía sem recarregar a página continuava inscrito.
 */
export const PUSH_SUBSCRIPTION_EVENT = 'recjota:avisos-neste-aparelho';

/**
 * Só ASCII imprimível, sem espaço: o endereço que o navegador entrega é uma
 * URL serializada (não ASCII sai em %XX), então nada se perde. Assim o
 * limite em caracteres é também em bytes (o índice único btree do Postgres
 * aceita até ~2,7 KB por linha: 2.000 caracteres CJK, 6 KB, passavam no Zod e
 * derrubavam o INSERT com erro 500), e o `new URL` não descarta nada nas
 * pontas (um NUL no fim virava erro de banco).
 */
const PRINTABLE_ASCII = /^[\x21-\x7e]+$/;

export function isAllowedPushEndpoint(value: string): boolean {
  if (value.length === 0 || value.length > PUSH_ENDPOINT_MAX || !PRINTABLE_ASCII.test(value)) {
    return false;
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' || url.username !== '' || url.password !== '') {
    return false;
  }
  if (url.port !== '' && url.port !== '443') {
    return false;
  }
  const host = url.hostname.toLowerCase();
  return PUSH_SERVICE_HOSTS.some((base) => host === base || host.endsWith(`.${base}`));
}

/** Curva P-256 (secp256r1): y² = x³ − 3x + b (mod p). */
const P256_P = BigInt('0xffffffff00000001000000000000000000000000ffffffffffffffffffffffff');
const P256_B = BigInt('0x5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604b');

function base64UrlToBytes(value: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]*$/.test(value)) {
    return null;
  }
  const padded = `${value}${'='.repeat((4 - (value.length % 4)) % 4)}`;
  try {
    const raw = atob(padded.replaceAll('-', '+').replaceAll('_', '/'));
    return Uint8Array.from(raw, (char) => char.charCodeAt(0));
  } catch {
    return null;
  }
}

function bytesToBigInt(bytes: Uint8Array): bigint {
  let result = BigInt(0);
  for (const byte of bytes) {
    result = (result << BigInt(8)) | BigInt(byte);
  }
  return result;
}

/**
 * A chave `p256dh` da inscrição é um ponto da curva P-256 (65 bytes, 0x04 +
 * x + y, com y² = x³ − 3x + b)? O formato sozinho ("B" + 86 caracteres
 * base64url) aceitava qualquer coisa — `B` + "A"×86 passava — e o
 * `web-push` lançava "Public key is not valid for specified curve" ao cifrar
 * no worker, derrubando o job inteiro (os outros aparelhos da pessoa ficavam
 * sem o aviso). Código puro (BigInt), o mesmo no servidor e no navegador.
 */
export function isP256PublicKey(value: string): boolean {
  const bytes = base64UrlToBytes(value);
  if (bytes === null || bytes.length !== 65 || bytes[0] !== 0x04) {
    return false;
  }
  const x = bytesToBigInt(bytes.subarray(1, 33));
  const y = bytesToBigInt(bytes.subarray(33, 65));
  if (x >= P256_P || y >= P256_P) {
    return false;
  }
  const left = (y * y) % P256_P;
  const right = (((x * x * x - BigInt(3) * x + P256_B) % P256_P) + P256_P) % P256_P;
  return left === right;
}

/** Host do serviço (para log: o endereço inteiro funciona como credencial da inscrição). */
export function pushEndpointHost(value: string): string {
  try {
    return new URL(value).hostname;
  } catch {
    return 'desconhecido';
  }
}

/** Textos do botão "Avisos neste aparelho" (painel e portal). */
export const PUSH_MESSAGES = Object.freeze({
  title: 'Avisos neste aparelho',
  agencyDescription:
    'Receba aqui, além do e-mail, o aviso de quando um cliente decide um post que você acompanha e de quando uma publicação no Instagram falha.',
  portalDescription:
    'Receba aqui, além do e-mail, o aviso de quando um post precisar da sua aprovação.',
  enable: 'Ativar avisos',
  disable: 'Desativar avisos',
  enabling: 'Ativando…',
  disabling: 'Desativando…',
  checking: 'Conferindo este aparelho…',
  on: 'Avisos ativados neste aparelho.',
  off: 'Avisos desativados neste aparelho.',
  enabled: 'Pronto: os avisos chegam neste aparelho.',
  disabled: 'Pronto: este aparelho não recebe mais avisos.',
  unsupported:
    'Este navegador não recebe avisos. No iPhone, adicione o sistema à Tela de Início (Compartilhar › Adicionar à Tela de Início) e abra por lá; no computador, use Chrome, Edge, Firefox ou Safari atualizados.',
  /**
   * Bloqueado: o caminho no navegador (o cadeado ao lado do endereço) e no app instalado na Tela
   * de Início, que não tem barra de endereço nem botão de recarregar (os ajustes do aparelho).
   */
  blocked:
    'Os avisos estão bloqueados para este site. Libere as notificações e abra o sistema de novo: no navegador, pelo cadeado ao lado do endereço › Notificações › Permitir; no app instalado na Tela de Início, pelos ajustes do aparelho › Notificações › o app do sistema › Permitir.',
  dismissed:
    'O navegador não deu permissão para os avisos. Clique de novo em "Ativar avisos" e escolha "Permitir".',
  unavailableAgency:
    'Os avisos no aparelho ainda não foram configurados neste servidor. Peça ao responsável pelo servidor para definir as chaves VAPID (VAPID_PUBLIC_KEY e VAPID_PRIVATE_KEY).',
  unavailablePortal:
    'Os avisos no aparelho estão indisponíveis no momento. Você continua recebendo tudo por e-mail.',
  failed:
    'Não foi possível ativar os avisos agora. Confira a conexão e tente de novo; o e-mail continua chegando normalmente.',
  disableFailed: 'Não foi possível desativar os avisos agora. Confira a conexão e tente de novo.',
  sessionEnded:
    'Sua sessão neste aparelho terminou, por isso os avisos não foram ativados. Recarregue a página, entre de novo e ative os avisos.',
  offline:
    'Sem conexão com o servidor: não deu para confirmar a mudança. Confira a conexão e tente de novo.',
});

/**
 * Nome curto do app instalado (`short_name` do manifesto, `src/app/manifest.ts`), que o aparelho
 * mostra embaixo do ícone: até 12 caracteres, cortado na última palavra inteira que cabe (no meio
 * da palavra, "Bonsai Studio" virava "Bonsai Studi"). Uma primeira palavra maior que o limite é
 * cortada nela mesma, sem reticências (o aparelho já corta o que não cabe).
 */
export const PWA_SHORT_NAME_MAX = 12;

export function pwaShortName(name: string): string {
  const trimmed = name.trim().replace(/\s+/g, ' ');
  if ([...trimmed].length <= PWA_SHORT_NAME_MAX) {
    return trimmed;
  }
  let short = '';
  for (const word of trimmed.split(' ')) {
    const next = short === '' ? word : `${short} ${word}`;
    if ([...next].length > PWA_SHORT_NAME_MAX) {
      break;
    }
    short = next;
  }
  return short !== '' ? short : [...trimmed].slice(0, PWA_SHORT_NAME_MAX).join('').trim();
}
