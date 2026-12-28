import 'server-only';
import type { RateLimit } from '@/server/auth/rate-limit';
import type { RequestContext } from '@/server/authz/context';

/**
 * Tipos e formatos dos anexos (ESPEC-FASES-2-4, A.12; passo C3), num arquivo sem dependência de
 * módulo: o registro `ATTACHMENT_TARGETS` (`attachments.ts`) importa os alvos das áreas, e os alvos
 * importam daqui (sem ciclo de importação).
 */

export const ATTACHMENT_KINDS = Object.freeze(['pdf', 'jpeg', 'png', 'webp', 'xml'] as const);
export type AttachmentKind = (typeof ATTACHMENT_KINDS)[number];

/** Tipo servido e extensão de cada tipo de anexo. */
export const ATTACHMENT_FORMATS: Readonly<
  Record<AttachmentKind, { mimeType: string; extension: string }>
> = Object.freeze({
  pdf: { mimeType: 'application/pdf', extension: 'pdf' },
  jpeg: { mimeType: 'image/jpeg', extension: 'jpg' },
  png: { mimeType: 'image/png', extension: 'png' },
  webp: { mimeType: 'image/webp', extension: 'webp' },
  xml: { mimeType: 'application/xml', extension: 'xml' },
});

/** O que `authorize` devolve: a pasta de destino (relativa ao storage) e o cliente, se houver. */
export interface AttachmentDestination {
  directory: string;
  clientId: number | null;
  /**
   * Restrições deste envio (Fase 4, F4-4): o `tipo` pedido na URL estreita os tipos aceitos e o
   * teto (o XML só no `invoice_xml`, com 1 MB). Ausentes, valem os do alvo.
   */
  kinds?: readonly AttachmentKind[];
  maxBytes?: number;
  messages?: { tooLarge: string; badType: string };
}

/** O arquivo já guardado, entregue ao `register` do alvo (Fase 4, F4-4). */
export interface StoredAttachment {
  /** O ULID do arquivo (o nome guardado é `<uploadUlid>.<ext>`). */
  uploadUlid: string;
  /** Caminho relativo ao storage. */
  relativePath: string;
  kind: AttachmentKind;
  size: number;
  sha256: string;
  /** O nome original (`X-Filename`), limpo; `arquivo` sem o cabeçalho. */
  originalName: string;
  /** Os parâmetros da URL do envio (`alvo`, `id`, `tipo` e os do alvo). */
  params: URLSearchParams;
}

/** Um alvo de anexo (o registro `ATTACHMENT_TARGETS`). */
export interface AttachmentTarget {
  name: string;
  maxBytes: number;
  kinds: readonly AttachmentKind[];
  messages: { tooLarge: string; badType: string };
  /**
   * Autoriza e resolve o destino **antes de ler o corpo**; recusa lançando `DomainError`. Os
   * parâmetros da URL vêm em `params` (o `tipo` do financeiro, F4-4).
   */
  authorize(
    ctx: RequestContext,
    id: string,
    params: URLSearchParams,
  ): Promise<AttachmentDestination>;
  /**
   * Opcional (Fase 4, F4-4): grava o registro do arquivo na mesma requisição, depois de guardado.
   * Se lançar, o arquivo guardado é apagado e a resposta é a do erro. O que devolver vai junto do
   * `uploadUlid` na resposta.
   */
  register?(ctx: RequestContext, stored: StoredAttachment): Promise<Record<string, unknown>>;
  /** Limite de envios por pessoa (padrão: `RATE_LIMITS.commercialUpload`). */
  rateLimit?: RateLimit;
}

/** O tipo de anexo pela extensão do caminho guardado (para a entrega). */
export function attachmentKindOfPath(relativePath: string): AttachmentKind | null {
  const extension = relativePath.slice(relativePath.lastIndexOf('.') + 1).toLowerCase();
  const entry = Object.entries(ATTACHMENT_FORMATS).find(
    ([, format]) => format.extension === extension,
  );
  return entry === undefined ? null : (entry[0] as AttachmentKind);
}
