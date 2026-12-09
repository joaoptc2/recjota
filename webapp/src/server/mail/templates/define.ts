import 'server-only';
import type { z } from 'zod';
import type { AgencyBranding } from '../branding';

/** Anexo de um e-mail: arquivo em `STORAGE_PATH`, lido pelo worker na hora do envio. */
export interface MailAttachmentRef {
  /** Caminho relativo a `STORAGE_PATH` (conferido por `resolveStoragePath`). */
  storagePath: string;
  filename: string;
  contentType: string;
}

export interface MailTemplateDefinition<S extends z.ZodType> {
  schema: S;
  subject(data: z.output<S>, branding: AgencyBranding): string;
  text(data: z.output<S>, branding: AgencyBranding): string;
  /**
   * O conteúdo tem segredo (link com token)? O job é apagado do Redis assim
   * que termina, com sucesso ou falha (AUTH-024).
   */
  sensitive: boolean;
  /**
   * Anexos do e-mail. O arquivo é lido na entrega; se não existir mais, o
   * e-mail sai sem ele (como o `Storage::exists` do `MonthlyReportReady`).
   */
  attachments?(data: z.output<S>): MailAttachmentRef[];
}

export function define<S extends z.ZodType>(definition: MailTemplateDefinition<S>) {
  return definition;
}
