import 'server-only';
import type { Metadata } from 'next';

/**
 * Metadados das páginas abertas por token (`/galeria/<token>` e, nas fases seguintes, orçamento,
 * contrato e cobrança; ESPEC-FASES-2-4 A.4): título absoluto (sem o modelo do layout, que poria o
 * nome de um cliente), `noindex, nofollow` e `<meta name="referrer" content="no-referrer">` (o
 * cabeçalho `Referrer-Policy` sai do proxy; a meta cobre quem salva a página). Sem `openGraph` com
 * imagem nem descrição: a prévia do WhatsApp mostra só o título genérico, sem valor nem nome.
 */
export function publicPageMetadata({ title }: { title: string }): Metadata {
  return {
    title: { absolute: title },
    robots: { index: false, follow: false },
    referrer: 'no-referrer',
  };
}
