/**
 * Caminho com percent-encoding inválido (C16, achado C15-04 da revisão adversarial da Fase 3).
 *
 * `/orcamento/%E0%A4%A`, `/verificar/%C0%AF` e afins não decodificam: o Next respondia 500 sem
 * página (e o 500 contava no alerta de erros e distinguia esse formato do token inexistente). O
 * proxy troca cada trecho que não decodifica por {@link MALFORMED_SEGMENT} e redireciona (307)
 * para esse caminho: a rota recebe um token que não existe e responde como a qualquer outro —
 * 404 com a página "não encontrado" (`/orcamento`, `/contrato`, `/galeria`, `/aprovar`, `/pagar`)
 * ou 200 "Documento não encontrado" (`/verificar`), com os mesmos cabeçalhos. Reescrever não
 * basta: o Next casa os parâmetros da rota dinâmica com a URL original mesmo depois da reescrita.
 */

/**
 * O trecho que entra no lugar do que não decodifica. Começa com `_`: no App Router uma pasta
 * `_nome` é privada (nunca vira rota), então ele só cai num segmento dinâmico, nunca numa página
 * fixa; e nenhum token, ULID ou código de verificação tem `_`.
 */
export const MALFORMED_SEGMENT = '_invalido';

function decodes(segment: string): boolean {
  try {
    decodeURIComponent(segment);
    return true;
  } catch {
    return false;
  }
}

/**
 * O caminho com cada trecho que não decodifica trocado por {@link MALFORMED_SEGMENT}; `null`
 * quando todos decodificam (nada a reescrever). Recebe o caminho cru da URL (sem a query).
 */
export function pathWithoutMalformedEncoding(pathname: string): string | null {
  if (!pathname.includes('%')) {
    return null;
  }
  const segments = pathname.split('/');
  let changed = false;
  const fixed = segments.map((segment) => {
    if (segment === '' || decodes(segment)) {
      return segment;
    }
    changed = true;
    return MALFORMED_SEGMENT;
  });
  return changed ? fixed.join('/') : null;
}
