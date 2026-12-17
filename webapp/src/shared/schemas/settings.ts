import { z } from 'zod';
import { cleanSingleLineText } from '../rules/text';
import { emailField } from './auth';

/**
 * Formulário "Dados e branding da agência" (Configurações). Regras e
 * mensagens de `../app/Livewire/Settings/AgencySettings.php` (CLIENTES-089,
 * CLIENTES-090): nome até 80, e-mail até 255, cor `#RRGGBB`. Onde o Laravel
 * mostrava a chave crua de tradução (`validation.max.string`), aqui há texto
 * que diz o que fazer. Gravação: nome aparado, e-mail aparado em minúsculas
 * e cor em maiúsculas (CLIENTES-045).
 */

export const AGENCY_NAME_MAX = 80;

/** `#RRGGBB` (seis dígitos, como a regra `regex:/^#[0-9a-fA-F]{6}$/` do Laravel). */
export const HEX_COLOR_6 = /^#[0-9a-fA-F]{6}$/;

export const COLOR_FORMAT_MESSAGE = 'A cor precisa estar no formato #RRGGBB, por exemplo #4F46E5.';

export const agencyBrandingSchema = z.object({
  agencyName: z
    .string({ error: 'Informe o nome da agência.' })
    .overwrite(cleanSingleLineText)
    .trim()
    .min(1, { error: 'Informe o nome da agência.', abort: true })
    .max(
      AGENCY_NAME_MAX,
      `O nome da agência pode ter no máximo ${AGENCY_NAME_MAX} caracteres. Abrevie e tente de novo.`,
    ),
  supportEmail: emailField({
    required: 'Informe o e-mail de suporte.',
    invalid: 'O e-mail de suporte não parece válido.',
  }).transform((value) => value.toLowerCase()),
  primaryColor: z
    .string({ error: 'Escolha a cor primária.' })
    .trim()
    .min(1, { error: 'Escolha a cor primária.', abort: true })
    .regex(HEX_COLOR_6, COLOR_FORMAT_MESSAGE)
    .transform((value) => value.toUpperCase()),
});

export type AgencyBrandingInput = z.input<typeof agencyBrandingSchema>;
export type AgencyBrandingData = z.output<typeof agencyBrandingSchema>;
