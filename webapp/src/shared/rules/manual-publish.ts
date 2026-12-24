import { PostStatus } from '../enums/post-status';

/**
 * "Marcar como publicado" (Fase 1, o organizador; ARQUITETURA §34): a equipe posta à mão no
 * Instagram e registra no sistema quando o post foi ao ar e, se quiser, o link dele. Regras puras
 * e textos (servidor, tela e testes usam os mesmos).
 */

/** Teto do link guardado (`posts.external_permalink` é `text`; um link do Instagram tem ~50). */
export const PERMALINK_MAX = 500;

/**
 * Folga para o "agora" da tela: o campo `datetime-local` tem minutos, e quem marca às 10:00:59
 * manda "10:00" — no passado. Mais que isso adiante do relógio do servidor é data futura.
 */
export const PUBLISHED_AT_FUTURE_TOLERANCE_MS = 60_000;

const INSTAGRAM_HOSTS = new Set(['instagram.com', 'www.instagram.com']);

export const MANUAL_PUBLISH_MESSAGES = Object.freeze({
  publishedAt:
    'A data e a hora da publicação não são válidas. Escolha de novo no campo "Publicado em" (ou deixe vazio para usar agora).',
  publishedAtFuture:
    'A data de publicação está no futuro. Informe a data e a hora em que o post foi ao ar no Instagram (agora ou antes).',
  permalink: `O link do post precisa ser um endereço https do Instagram, como https://www.instagram.com/p/ABC123/. Copie o link pelo menu "Compartilhar" do post no Instagram, ou deixe o campo vazio. Até ${PERMALINK_MAX} caracteres.`,
  version:
    'Não foi possível conferir a versão do post que está na tela. Recarregue a página e tente de novo.',
  /** Neutra quanto à causa: outra aba, outra pessoa, uma decisão do cliente ou o motor. */
  conflict:
    'Este post mudou depois que esta tela abriu (em outra aba, por outra pessoa ou por uma decisão do cliente). Recarregue a página para ver a situação atual e, se ainda fizer sentido, marque de novo.',
  locked:
    'O sistema está publicando este post no Instagram agora. Espere alguns minutos e atualize a página: se ele sair, já aparece como publicado.',
  done: 'Post marcado como publicado.',
  /** Auditoria (`activity_log.description`). */
  auditDescription: 'Marcado como publicado',
});

/**
 * Por que não dá para marcar como publicado, e o que fazer, conforme a situação atual do post.
 * Só aprovado e agendado são marcáveis (`PostStatus.canBeMarkedPublished`).
 */
export function notMarkableMessage(status: PostStatus): string {
  const head = `Este post está "${PostStatus.label(status)}" e só pode ser marcado como publicado quando está "Aprovado" ou "Agendado".`;
  switch (status) {
    case PostStatus.Published:
      return 'Este post já está marcado como publicado. Atualize a página para ver a data e o link.';
    case PostStatus.Publishing:
      return `${head} O sistema está publicando este post agora: atualize a página em alguns minutos.`;
    case PostStatus.Failed:
      return `${head} Reagende o post pelo calendário para ele voltar a "Agendado" e marque de novo.`;
    case PostStatus.Canceled:
      return `${head} Volte o post para rascunho, envie para aprovação e marque depois que o cliente aprovar.`;
    default:
      return `${head} Envie o post para aprovação e marque depois que o cliente aprovar.`;
  }
}

/**
 * Link do post no Instagram: `https://instagram.com/...` ou `https://www.instagram.com/...`, com
 * caminho (o perfil inteiro ou o post), sem usuário/senha na URL e até `PERMALINK_MAX`
 * caracteres. Devolve o endereço normalizado (o `href` do WHATWG URL) ou `null` se não serve.
 * Vazio não chega aqui (o schema o troca por `null`).
 */
export function parseInstagramPermalink(value: string): string | null {
  const text = value.trim();
  if (text === '' || text.length > PERMALINK_MAX) {
    return null;
  }
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (
    url.protocol !== 'https:' ||
    !INSTAGRAM_HOSTS.has(url.hostname) ||
    url.port !== '' ||
    url.username !== '' ||
    url.password !== '' ||
    url.pathname === '/' ||
    url.pathname === ''
  ) {
    return null;
  }
  return url.href.length > PERMALINK_MAX ? null : url.href;
}

/**
 * O "Publicado em" que conta: o campo chega preenchido com o "agora" de quando a página abriu
 * (`shown`, no fuso do cliente). Mandado sem mexer, quer dizer "foi ao ar agora" — o agora do
 * envio, não o da abertura (a página pode ter ficado horas aberta). Vazio também é agora (`null`);
 * trocado, vale a data escolhida.
 */
export function chosenPublishedAt(publishedAt: string | null, shown: string | null): string | null {
  if (publishedAt === null || (shown !== null && publishedAt === shown)) {
    return null;
  }
  return publishedAt;
}

/** A data informada passa do "agora" do servidor (além da folga do minuto da tela)? */
export function isPublishedAtInFuture(publishedAt: Date, now: Date): boolean {
  return publishedAt.getTime() > now.getTime() + PUBLISHED_AT_FUTURE_TOLERANCE_MS;
}
