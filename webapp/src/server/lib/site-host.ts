import 'server-only';
import { getEnv } from './env';

/**
 * Domínios que servem a página inicial pública na raiz (`SITE_HOSTS`, separados por
 * vírgula, ex.: `recjota.com.br,www.recjota.com.br`). Vazio: nenhum (o `/` segue o fluxo
 * do painel: login ou tela inicial do usuário).
 */
export function siteHosts(raw: string = getEnv().SITE_HOSTS): ReadonlySet<string> {
  return new Set(
    raw
      .split(',')
      .map((host) => host.trim().toLowerCase())
      .filter((host) => host !== ''),
  );
}

/** O `Host` da requisição (sem porta) é um domínio do site? */
export function isSiteHost(
  hostHeader: string | null,
  hosts: ReadonlySet<string> = siteHosts(),
): boolean {
  if (hostHeader === null || hosts.size === 0) {
    return false;
  }
  const host = hostHeader.trim().toLowerCase().replace(/:\d+$/, '');
  return hosts.has(host);
}
