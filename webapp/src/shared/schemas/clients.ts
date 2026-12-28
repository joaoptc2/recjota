import { z } from 'zod';
import { ClientStatus } from '../enums/client-status';
import { cleanMultilineText, cleanSingleLineText } from '../rules/text';
import { isKnownTimeZone } from '../rules/timezones';
import { COLOR_FORMAT_MESSAGE, HEX_COLOR_6 } from './settings';

/**
 * Formulários de cliente (cadastro/edição, configuração de aprovação e logo).
 * O Laravel não tem essas telas (CLIENTES-186): os campos e limites vêm da
 * migration de `clients`/`client_settings` e do que as telas exibem; a
 * decisão de criá-las está em docs/ARQUITETURA.md ("Fase B — clientes e
 * usuários"). Mensagens em pt-BR dizem o que aconteceu e o que fazer.
 */

/** Nome e razão social (string 255 da migration). */
export const CLIENT_TEXT_MAX = 255;
const MAX_TEXT = CLIENT_TEXT_MAX;
export const DOCUMENT_MAX = 32;
export const NOTES_MAX = 10_000;
export const GUIDELINES_MAX = 10_000;
export const DEADLINE_HOURS_MIN = 1;
/** 30 dias: o link mágico vale no máximo 168 h, mas o prazo pode ser maior. */
export const DEADLINE_HOURS_MAX = 720;

/**
 * Texto opcional limpo e aparado: vazio vira `null`. Sem os caracteres de
 * controle (o NUL dava erro 500 no Postgres) nem os de direção; o de várias
 * linhas mantém as quebras de linha.
 */
function optionalText(max: number, message: string, lines: 'single' | 'multi' = 'single') {
  return z
    .string()
    .overwrite(lines === 'multi' ? cleanMultilineText : cleanSingleLineText)
    .trim()
    .max(max, message)
    .optional()
    .nullable()
    .transform((value) => (value === undefined || value === null || value === '' ? null : value));
}

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Data `AAAA-MM-DD` que existe no calendário (31/02 não passa). */
export function isCalendarDate(value: string): boolean {
  const match = DATE_PATTERN.exec(value);
  if (match === null) {
    return false;
  }
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
}

export const clientFormSchema = z.object({
  name: z
    .string({ error: 'Informe o nome do cliente.' })
    .overwrite(cleanSingleLineText)
    .trim()
    .min(1, { error: 'Informe o nome do cliente.', abort: true })
    .max(MAX_TEXT, 'O nome pode ter no máximo 255 caracteres. Abrevie e tente de novo.'),
  legalName: optionalText(
    MAX_TEXT,
    'A razão social pode ter no máximo 255 caracteres. Abrevie e tente de novo.',
  ),
  document: optionalText(
    DOCUMENT_MAX,
    `O documento pode ter no máximo ${DOCUMENT_MAX} caracteres. Confira o CNPJ ou CPF digitado.`,
  ),
  timezone: z
    .string({ error: 'Escolha o fuso horário do cliente.' })
    .trim()
    .min(1, { error: 'Escolha o fuso horário do cliente.', abort: true })
    .refine(isKnownTimeZone, 'Fuso horário desconhecido. Escolha um fuso da lista.'),
  contractStart: z
    .string()
    .trim()
    .optional()
    .nullable()
    .transform((value) => (value === undefined || value === null || value === '' ? null : value))
    .refine(
      (value) => value === null || isCalendarDate(value),
      'Data inválida. Escolha a data de início do contrato no calendário ou deixe em branco.',
    ),
  status: z.enum(ClientStatus.values, { error: 'Escolha uma situação válida para o cliente.' }),
  notes: optionalText(
    NOTES_MAX,
    `As observações podem ter no máximo ${NOTES_MAX.toLocaleString('pt-BR')} caracteres. Resuma e tente de novo.`,
    'multi',
  ),
  /** Cor do cliente (`brand_colors.primary`); vazio = usa a cor da agência. */
  primaryColor: z
    .string()
    .trim()
    .optional()
    .nullable()
    .transform((value) => (value === undefined || value === null || value === '' ? null : value))
    .refine((value) => value === null || HEX_COLOR_6.test(value), COLOR_FORMAT_MESSAGE)
    .transform((value) => (value === null ? null : value.toUpperCase())),
});

/**
 * Textos do documento do cliente (ESPEC-FASE-5, D-D1, D-D3 e D.5; a revisão adversarial trocou o
 * "Ele é cobrado quando você enviar um orçamento", que era falso: o envio só exige o nome do
 * contratante). O cadastro valida e grava o CNPJ ou CPF normalizado; o rótulo do campo continua
 * "CNPJ ou CPF (opcional)". Servidor e navegador usam os mesmos textos.
 */
export const CLIENT_DOCUMENT_TEXT = Object.freeze({
  label: 'CNPJ ou CPF (opcional)',
  hint: 'Quase todo cliente é empresa: digite o CNPJ. Para médico sem empresa, use o CPF. A pontuação entra sozinha.',
  /** Detalhe do cliente sem documento: a linha mostra "—" e este texto. */
  missing: 'Sem CNPJ ou CPF. Toque em Editar para cadastrar; ele entra no orçamento e no contrato.',
  /** Quem abre o cliente mas não edita (sem o botão "Editar"). */
  missingReadOnly:
    'Sem CNPJ ou CPF. Peça a quem cuida do cadastro do cliente para incluir; ele entra no orçamento e no contrato.',
  /** Valor antigo (importado do Laravel ou gravado antes da Fase 5) que não fecha: só na agência. */
  legacyInvalid:
    'Confira este documento: ele não fecha como CNPJ nem como CPF. Toque em Editar para corrigir.',
  legacyInvalidReadOnly:
    'Confira este documento: ele não fecha como CNPJ nem como CPF. Peça a quem cuida do cadastro do cliente para corrigir.',
  /** Linha do detalhe sem documento. */
  none: '—',
});

export type ClientFormInput = z.input<typeof clientFormSchema>;
export type ClientFormData = z.output<typeof clientFormSchema>;

/** Caixa de seleção do formulário: marcada chega como "on"/"true"/"1". */
const checkbox = z
  .union([z.boolean(), z.string(), z.null()])
  .optional()
  .transform((value) => value === true || value === 'on' || value === 'true' || value === '1');

export const clientSettingsFormSchema = z.object({
  approvalRequired: checkbox,
  internalReviewRequired: checkbox,
  autoPublishOnApproval: checkbox,
  approvalDeadlineHours: z.preprocess(
    (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
    z.coerce
      .number({ error: 'Informe o prazo de decisão em horas.' })
      .int(
        `O prazo de decisão precisa ser um número inteiro de horas, entre ${DEADLINE_HOURS_MIN} e ${DEADLINE_HOURS_MAX}.`,
      )
      .min(
        DEADLINE_HOURS_MIN,
        `O prazo de decisão precisa ser de pelo menos ${DEADLINE_HOURS_MIN} hora.`,
      )
      .max(
        DEADLINE_HOURS_MAX,
        `O prazo de decisão pode ser de no máximo ${DEADLINE_HOURS_MAX} horas (30 dias).`,
      ),
  ),
  brandGuidelines: optionalText(
    GUIDELINES_MAX,
    `As diretrizes podem ter no máximo ${GUIDELINES_MAX.toLocaleString('pt-BR')} caracteres. Resuma e tente de novo.`,
    'multi',
  ),
});

export type ClientSettingsFormInput = z.input<typeof clientSettingsFormSchema>;
export type ClientSettingsFormData = z.output<typeof clientSettingsFormSchema>;

// ---------------------------------------------------------------------------
// Logo do cliente

/** Tamanho máximo do arquivo enviado (o servidor converte para WebP 512 px). */
export const LOGO_MAX_BYTES = 2 * 1024 * 1024;
/**
 * Teto do corpo do envio (`POST /api/clientes/<ulid>/logo`): o arquivo mais a
 * sobra do multipart. Acima disso o servidor responde 413 sem ler o resto.
 */
export const LOGO_REQUEST_MAX_BYTES = LOGO_MAX_BYTES + 64 * 1024;
/** Tipos aceitos, conferidos pela assinatura do arquivo (file-type), não pela extensão. */
export const LOGO_ACCEPTED_MIME = Object.freeze(['image/png', 'image/jpeg', 'image/webp'] as const);
/** Lado máximo da logo gravada. */
export const LOGO_MAX_SIDE = 512;
/** Campo do formulário com o arquivo. */
export const LOGO_FIELD = 'logo';

const LOGO_MAX_MB = LOGO_MAX_BYTES / (1024 * 1024);

/** Textos do envio da logo (servidor e navegador usam os mesmos). */
export const LOGO_MESSAGES = Object.freeze({
  required: 'Escolha um arquivo de imagem (PNG, JPEG ou WebP) para a logo.',
  tooLarge: `A logo pode ter no máximo ${LOGO_MAX_MB} MB. Reduza a imagem e envie de novo.`,
  wrongType: 'Tipo de arquivo não aceito para a logo. Envie uma imagem PNG, JPEG ou WebP.',
  network:
    'Não foi possível enviar a logo: a conexão com o servidor falhou. Confira a internet e tente de novo.',
  unexpected:
    'Não foi possível salvar a logo agora por um erro inesperado. Tente de novo em alguns minutos; se continuar, avise o responsável pelo sistema.',
  sessionExpired: 'Sua sessão terminou. Entre de novo e envie a logo outra vez.',
  saved: 'Logo salva. Ela aparece no portal do cliente a partir da próxima página aberta.',
});

/**
 * Conferência no navegador antes de enviar: arquivo ausente, grande demais ou
 * de tipo que o navegador já sabe que não serve. O servidor confere tudo de
 * novo (o tipo pela assinatura do arquivo). Devolve a mensagem ou `null`.
 */
export function checkLogoFile(
  file: { size: number; type: string } | null | undefined,
): string | null {
  if (file === null || file === undefined || file.size === 0) {
    return LOGO_MESSAGES.required;
  }
  if (file.size > LOGO_MAX_BYTES) {
    return LOGO_MESSAGES.tooLarge;
  }
  // Tipo vazio (o navegador não reconheceu a extensão): o servidor decide.
  if (file.type !== '' && !(LOGO_ACCEPTED_MIME as readonly string[]).includes(file.type)) {
    return LOGO_MESSAGES.wrongType;
  }
  return null;
}
