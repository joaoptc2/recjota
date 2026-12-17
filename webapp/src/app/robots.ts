import type { MetadataRoute } from 'next';

/**
 * `/robots.txt` (TELAS-390, ARQUITETURA §15): libera tudo, como o `public/robots.txt`
 * do Laravel (`Disallow:` vazio). Quem tira as telas da busca é o `noindex, nofollow`
 * do layout raiz — e o buscador só o lê se puder abrir a página (com `Disallow: /`, a
 * URL achada num link de fora ainda entraria no índice, sem conteúdo). Também não
 * bloqueia `/m/<token>`, que a Meta baixa para publicar.
 */
export default function robots(): MetadataRoute.Robots {
  return { rules: { userAgent: '*', allow: '/' } };
}
