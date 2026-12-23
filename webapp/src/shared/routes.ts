import type { UserType } from './enums/user-type';

/**
 * Endereços das telas de autenticação e das áreas do sistema (mesmos
 * caminhos do Laravel, ver ../routes/web.php). Código puro: usado pelo
 * servidor (redirecionamentos, links de e-mail) e pela interface.
 */
export const ROUTES = Object.freeze({
  home: '/',
  /** Página inicial pública da RecJota (raiz dos domínios de `SITE_HOSTS`). */
  site: '/site',
  login: '/entrar',
  logout: '/sair',
  forgotPassword: '/esqueci-a-senha',
  firstAccess: '/primeiro-acesso',
  agencyHome: '/painel',
  clientHome: '/portal',
  resetPassword: (token: string, email?: string) =>
    `/redefinir-senha/${encodeURIComponent(token)}${
      email ? `?email=${encodeURIComponent(email)}` : ''
    }`,
  invitation: (token: string) => `/convite/${encodeURIComponent(token)}`,
});

/** Parâmetro da tela de login com a URL que o visitante tentou abrir (`intended`). */
export const RETURN_TO_PARAM = 'voltar';

/**
 * Motivo mostrado na tela de login quando a sessão foi derrubada
 * (`/entrar?conta=desativada`): ver `LOGIN_NOTICES`.
 */
export const LOGIN_NOTICE_PARAM = 'conta';

export const LOGIN_NOTICES = Object.freeze({
  /** Conta desativada com sessão aberta (EnsureUserIsActive do Laravel). */
  desativada: 'Sua conta foi desativada. Fale com a agência para reativá-la.',
});
export type LoginNotice = keyof typeof LOGIN_NOTICES;

/**
 * Aviso de sucesso mostrado depois de um redirecionamento (o `session('status')`
 * do Laravel): `/entrar?aviso=senha-redefinida`. Só chaves conhecidas — a URL
 * nunca carrega o texto, para ninguém montar um link com mensagem falsa.
 */
export const STATUS_PARAM = 'aviso';

export const STATUS_NOTICES = Object.freeze({
  'senha-redefinida': 'Senha redefinida. Faça login com a nova senha.',
});
export type StatusNotice = keyof typeof STATUS_NOTICES;

/** Texto do aviso `?aviso=` (ou `null` para chave ausente/desconhecida). */
export function statusNoticeText(value: unknown): string | null {
  return typeof value === 'string' && Object.hasOwn(STATUS_NOTICES, value)
    ? STATUS_NOTICES[value as StatusNotice]
    : null;
}

/** Texto do aviso `?conta=` da tela de login (ou `null`). */
export function loginNoticeText(value: unknown): string | null {
  return typeof value === 'string' && Object.hasOwn(LOGIN_NOTICES, value)
    ? LOGIN_NOTICES[value as LoginNotice]
    : null;
}

/** `/entrar?aviso=<chave>`. */
export function loginWithStatus(notice: StatusNotice): string {
  return `${ROUTES.login}?${STATUS_PARAM}=${encodeURIComponent(notice)}`;
}

/** Área inicial de cada tipo de usuário: agência → /painel, cliente → /portal. */
export function homeFor(type: UserType): string {
  return type === 'client' ? ROUTES.clientHome : ROUTES.agencyHome;
}

/**
 * Aceita só caminho relativo do próprio site ("/painel/posts?x=1"); qualquer
 * outra coisa (URL absoluta, "//host", "/\\host", texto vazio) vira `null`.
 * Evita redirecionamento aberto ao seguir a URL pretendida depois do login.
 */
export function safeRedirectPath(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const path = value.trim();
  if (
    path === '' ||
    path.length > 2000 ||
    !path.startsWith('/') ||
    path.startsWith('//') ||
    path.startsWith('/\\') ||
    // biome-ignore lint/suspicious/noControlCharactersInRegex: recusa caracteres de controle no caminho
    /[\u0000-\u001f\u007f\\]/.test(path)
  ) {
    return null;
  }
  return path;
}

/** `/entrar?voltar=<caminho>` (ou só `/entrar` se o caminho não for seguro). */
export function loginUrl(returnTo?: string | null, notice?: LoginNotice): string {
  const params = new URLSearchParams();
  const safe = safeRedirectPath(returnTo);
  if (safe !== null && safe !== ROUTES.home) {
    params.set(RETURN_TO_PARAM, safe);
  }
  if (notice !== undefined) {
    params.set(LOGIN_NOTICE_PARAM, notice);
  }
  const query = params.toString();
  return query === '' ? ROUTES.login : `${ROUTES.login}?${query}`;
}
