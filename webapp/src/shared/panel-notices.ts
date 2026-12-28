import { APPROVAL_MESSAGES } from './rules/approvals';
import { BRIEF_MESSAGES } from './rules/briefs';
import { CAMPAIGN_MESSAGES } from './rules/campaigns';
import { CLOUD_MESSAGES } from './rules/cloud';
import { AGENCY_DOCUMENT_NOTICES } from './rules/commercial/agency-screens';
import { COMMERCIAL_MESSAGES } from './rules/commercial/messages';
import { COMMERCIAL_SCREEN_MESSAGES } from './rules/commercial/screens';
import { CONSENT_MESSAGES } from './rules/consents';
import { GALLERY_MESSAGES } from './rules/galleries';
import { INSTAGRAM_CONNECTION_MESSAGES } from './rules/integrations';
import { LGPD_MESSAGES } from './rules/lgpd';
import { MATERIAL_MESSAGES } from './rules/material-requests';
import { LOGO_MESSAGES } from './schemas/clients';

/**
 * Avisos de sucesso do painel depois de um redirecionamento (o
 * `session('status')` do Laravel, mostrado no alerta verde do topo,
 * CLIENTES-148): `/painel/clientes/<ulid>?aviso=cliente-criado`. Só chaves
 * conhecidas — a URL nunca carrega o texto, para ninguém montar um link com
 * mensagem falsa (mesma regra de `STATUS_NOTICES` da tela de login).
 */
export const PANEL_NOTICE_PARAM = 'aviso';

export const PANEL_NOTICES = Object.freeze({
  'cliente-criado':
    'Cliente cadastrado. Agora configure a aprovação, envie a logo e convide quem aprova.',
  // Envio da logo sem JavaScript (o route handler redireciona de volta).
  'logo-salva': LOGO_MESSAGES.saved,
  // "Salvar rascunho" do composer (POSTS-073, POSTS-135).
  'rascunho-salvo': 'Rascunho salvo.',
  'rascunho-salvo-irmaos':
    'Rascunho salvo. Cada conta marcada em "Publicar também em" ganhou um post próprio, em rascunho, com o mesmo conteúdo; eles aparecem nos últimos posts do cliente.',
  // Planejamento (Fase B, passo C3): campanhas, briefings e eventos do calendário.
  'campanha-criada': CAMPAIGN_MESSAGES.created,
  'campanha-salva': CAMPAIGN_MESSAGES.saved,
  'briefing-criado': BRIEF_MESSAGES.created,
  'evento-criado': 'Evento criado. Ele aparece no calendário, no dia escolhido.',
  'evento-salvo': 'Evento salvo.',
  'evento-excluido': 'Evento excluído do calendário.',
  // Envio para aprovação pelo composer (POSTS-135, APROVACAO-049, APROVACAO-050).
  'enviado-revisao-interna': APPROVAL_MESSAGES.sentToInternalReview,
  'pedido-sem-aprovador': APPROVAL_MESSAGES.sentWithoutApprover,
  // O pedido foi aberto, mas o e-mail não entrou na fila (serviço interno fora do ar, B-14).
  'enviado-sem-email': APPROVAL_MESSAGES.emailNotSentFromComposer,
  // Retorno do OAuth do Instagram quando o aviso com texto (`?retorno=`) não pôde ser guardado.
  'instagram-conectado': INSTAGRAM_CONNECTION_MESSAGES.connectedGeneric,
  // Idem para a nuvem (Google Drive e OneDrive, seção 26).
  'nuvem-conectada': CLOUD_MESSAGES.connectedGeneric,
  // Exclusão LGPD (§30): sem o aviso com texto (Redis fora), e o clique repetido.
  'cliente-excluido': 'Cliente excluído definitivamente. Isto não pode ser desfeito.',
  'cliente-ja-excluido': LGPD_MESSAGES.alreadyDeleted,
  // Galerias (Fase 2, ESPEC-FASES-2-4 F.2.1-A e I).
  'galeria-criada': GALLERY_MESSAGES.created,
  'galeria-excluida': 'Galeria excluída. As fotos continuam na biblioteca do cliente.',
  'galeria-excluida-fotos-apagadas': GALLERY_MESSAGES.deletedWithPurgeNotice,
  // Comercial (Fase 3, ESPEC-FASES-2-4 G.2.1 e G.2.2; passo C10a): catálogo e contatos.
  'servico-criado': COMMERCIAL_MESSAGES.catalog.saved,
  'servico-arquivado': COMMERCIAL_MESSAGES.catalog.archived,
  'contato-criado': COMMERCIAL_SCREEN_MESSAGES.leads.created,
  'contato-excluido': COMMERCIAL_SCREEN_MESSAGES.leads.erasedNotice,
  // Orçamento e contrato (Fase 3, ESPEC-FASES-2-4 G.2.2 e G.2.4; passo C10b).
  'orcamento-criado': AGENCY_DOCUMENT_NOTICES.quoteCreated,
  'orcamento-nova-versao': AGENCY_DOCUMENT_NOTICES.quoteRevised,
  'orcamento-descartado': AGENCY_DOCUMENT_NOTICES.quoteDiscarded,
  'contrato-criado': AGENCY_DOCUMENT_NOTICES.contractCreated,
  'contrato-enviado-assine': AGENCY_DOCUMENT_NOTICES.contractSentSignNow,
  'contrato-enviado': AGENCY_DOCUMENT_NOTICES.contractSentWaiting,
  'contrato-corrigido': AGENCY_DOCUMENT_NOTICES.contractCorrected,
  // Financeiro (Fase 4, ESPEC-FASES-2-4 H.2.2; passos F4-10 e F4-11): o texto exato ("2 parcelas
  // criadas.") vai como retorno de leitura única; estes são os de quando o Redis está fora.
  'lancamento-criado': 'Lançamento criado. Ele já aparece na lista, pelo vencimento.',
  'fee-criado': 'Fee criado. As parcelas da janela já estão em A receber.',
  // Pedidos de material (Fase 5, ESPEC-FASE-5 FA.5; trilha A2): "Salvar rascunho".
  'pedido-material-salvo': MATERIAL_MESSAGES.savedNotice,
  // Autorizações de imagem (Fase 5, ESPEC-FASE-5 C.5; trilha C1).
  'autorizacao-cadastrada': CONSENT_MESSAGES.created,
  'autorizacao-com-termo': CONSENT_MESSAGES.fileReceived,
  'autorizacao-excluida': CONSENT_MESSAGES.deleted,
  'autorizacao-sem-termo': CONSENT_MESSAGES.createdFileFailed,
});
export type PanelNotice = keyof typeof PANEL_NOTICES;

/** Texto do aviso `?aviso=` (ou `null` para chave ausente/desconhecida). */
export function panelNoticeText(value: unknown): string | null {
  return typeof value === 'string' && Object.hasOwn(PANEL_NOTICES, value)
    ? PANEL_NOTICES[value as PanelNotice]
    : null;
}

/**
 * Avisos de erro depois de um redirecionamento (alerta vermelho do topo),
 * pelo mesmo princípio: `?erro=<chave conhecida>`: o envio da logo sem
 * JavaScript, que não tem como devolver o erro ao formulário, e a
 * biblioteca aberta sem nenhum cliente atribuído.
 */
export const PANEL_ERROR_PARAM = 'erro';

export const PANEL_ERRORS = Object.freeze({
  'logo-recusada':
    'A logo não foi salva: envie uma imagem PNG, JPEG ou WebP de até 2 MB e tente de novo.',
  'logo-falhou':
    'Não foi possível salvar a logo agora. Tente de novo em alguns minutos; se continuar, avise o responsável pelo sistema.',
  // Biblioteca sem nenhum cliente acessível (MIDIA-128, TELAS-054): volta para Clientes.
  'sem-cliente-biblioteca': 'Você precisa de ao menos um cliente atribuído para usar a biblioteca.',
  // Relatórios sem nenhum cliente acessível (METRICAS-081, TELAS-054).
  'sem-cliente-relatorios': 'Você precisa de ao menos um cliente atribuído para ver relatórios.',
  // Novo post sem nenhum cliente acessível (POSTS-142, TELAS-054).
  'sem-cliente-posts': 'Você precisa de ao menos um cliente atribuído para criar posts.',
  // Conexão do Instagram (seção 24): sem as credenciais no .env, sem o Redis para guardar o
  // pedido, ou o retorno com texto que não pôde ser guardado.
  'instagram-nao-configurado': INSTAGRAM_CONNECTION_MESSAGES.notConfigured,
  'instagram-indisponivel':
    'Não foi possível começar a conexão com o Instagram agora porque um serviço interno está fora do ar. Tente de novo em instantes.',
  'instagram-falhou': INSTAGRAM_CONNECTION_MESSAGES.failedGeneric,
  // Conexão da nuvem (seção 26): Redis fora no início, ou o retorno sem o aviso com texto.
  'nuvem-indisponivel': CLOUD_MESSAGES.unavailable,
  'nuvem-falhou': CLOUD_MESSAGES.failedGeneric,
});
export type PanelError = keyof typeof PANEL_ERRORS;

/** Texto do erro `?erro=` (ou `null` para chave ausente/desconhecida). */
export function panelErrorText(value: unknown): string | null {
  return typeof value === 'string' && Object.hasOwn(PANEL_ERRORS, value)
    ? PANEL_ERRORS[value as PanelError]
    : null;
}

/** Parâmetro com quantos e-mails o envio enfileirou ("{n} e-mail(s) a caminho"). */
export const APPROVAL_EMAILS_PARAM = 'emails';
const APPROVAL_SENT_NOTICE = 'enviado-cliente';

/**
 * Destino do composer depois de "Enviar para aprovação": a página do post
 * com o aviso pela chave (revisão interna, sem aprovador, e-mail que não
 * saiu) ou, no envio ao cliente, a chave e o número de e-mails enfileirados
 * (só um número; o texto vem daqui).
 */
export function approvalSentNoticeUrl(
  path: string,
  result: {
    outcome: 'internal_review' | 'client';
    emails: number;
    withoutApprover: boolean;
    /** E-mails que não entraram na fila (B-14): o aviso não diz "a caminho". */
    emailsFailed?: number;
  },
): string {
  if (result.outcome === 'internal_review') {
    return withPanelNotice(path, 'enviado-revisao-interna');
  }
  if (result.withoutApprover) {
    return withPanelNotice(path, 'pedido-sem-aprovador');
  }
  if ((result.emailsFailed ?? 0) > 0 || result.emails === 0) {
    return withPanelNotice(path, 'enviado-sem-email');
  }
  const separator = path.includes('?') ? '&' : '?';
  return `${path}${separator}${PANEL_NOTICE_PARAM}=${APPROVAL_SENT_NOTICE}&${APPROVAL_EMAILS_PARAM}=${result.emails}`;
}

/** Texto do aviso da página do post: as chaves conhecidas e "Enviado para o cliente aprovar — {n} e-mail(s)". */
export function postPageNoticeText(
  params: Record<string, string | string[] | undefined>,
): string | null {
  const notice = params[PANEL_NOTICE_PARAM];
  if (notice === APPROVAL_SENT_NOTICE) {
    const raw = params[APPROVAL_EMAILS_PARAM];
    const count = Number(Array.isArray(raw) ? raw[0] : raw);
    return Number.isInteger(count) && count >= 1 && count <= 999
      ? APPROVAL_MESSAGES.sentToClient(count)
      : null;
  }
  return panelNoticeText(notice);
}

/** `caminho?erro=<chave>`. */
export function withPanelError(path: string, error: PanelError): string {
  const separator = path.includes('?') ? '&' : '?';
  return `${path}${separator}${PANEL_ERROR_PARAM}=${encodeURIComponent(error)}`;
}

/** `caminho?aviso=<chave>`. */
export function withPanelNotice(path: string, notice: PanelNotice): string {
  const separator = path.includes('?') ? '&' : '?';
  return `${path}${separator}${PANEL_NOTICE_PARAM}=${encodeURIComponent(notice)}`;
}

/** Endereços do módulo de clientes. */
export const CLIENT_ROUTES = Object.freeze({
  list: '/painel/clientes',
  create: '/painel/clientes/novo',
  show: (ulid: string) => `/painel/clientes/${encodeURIComponent(ulid)}`,
  edit: (ulid: string) => `/painel/clientes/${encodeURIComponent(ulid)}/editar`,
  /** Logo: GET entrega a imagem; POST recebe o envio (multipart, campo `logo`). */
  logo: (ulid: string) => `/api/clientes/${encodeURIComponent(ulid)}/logo`,
  /** Exportação LGPD (POST; o .zip sai em stream, §30). */
  exportData: (ulid: string) => `/painel/clientes/${encodeURIComponent(ulid)}/exportar-dados`,
  settings: '/painel/configuracoes',
});
