import 'server-only';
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
}

/** Um alvo de anexo (o registro `ATTACHMENT_TARGETS`). */
export interface AttachmentTarget {
  name: string;
  maxBytes: number;
  kinds: readonly AttachmentKind[];
  messages: { tooLarge: string; badType: string };
  /** Autoriza e resolve o destino **antes de ler o corpo**; recusa lançando `DomainError`. */
  authorize(ctx: RequestContext, id: string): Promise<AttachmentDestination>;
}

/** O tipo de anexo pela extensão do caminho guardado (para a entrega). */
export function attachmentKindOfPath(relativePath: string): AttachmentKind | null {
  const extension = relativePath.slice(relativePath.lastIndexOf('.') + 1).toLowerCase();
  const entry = Object.entries(ATTACHMENT_FORMATS).find(
    ([, format]) => format.extension === extension,
  );
  return entry === undefined ? null : (entry[0] as AttachmentKind);
}
