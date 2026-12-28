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
  /**
   * O e-mail fala de um cliente (nome, legenda, link)? Então o job leva o ULID dele
   * (`clientUlid`, fora dos dados do template), o marcador pelo qual a exclusão LGPD tira da
   * fila os e-mails do cliente que ainda não saíram (`purgeClientMailJobs`, ARQUITETURA §30):
   * o pedido e o prazo de aprovação e o convite não trazem ULID nenhum nos dados. Sem o
   * marcador, `prepareMail` recusa (erro de programação, na requisição).
   */
  aboutClient?(data: z.output<S>): boolean;
}

export function define<S extends z.ZodType>(definition: MailTemplateDefinition<S>) {
  return definition;
}
