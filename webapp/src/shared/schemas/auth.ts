import { z } from 'zod';
import { AppModule } from '../enums/app-module';
import { RoleName } from '../enums/role-name';
import { cleanSingleLineText } from '../rules/text';

/**
 * Schemas zod dos formulários de autenticação, convite e primeiro acesso.
 * Código puro: a interface pode validar no navegador com os mesmos schemas
 * que o servidor usa nos casos de uso (src/server/modules/users/actions).
 *
 * Mensagens em pt-BR iguais às do Laravel quando ele as define
 * (LoginRequest, PasswordResetController, InvitationController,
 * AgencySettings, InstallController). Onde o Laravel mostrava a chave crua
 * de tradução (AUTH-225), aqui há texto que diz o que fazer.
 *
 * Regras de entrada (AUTH-302): e-mail e nome são aparados (`trim`); senha
 * nunca é aparada (um espaço no fim faz parte da senha). Nomes perdem os
 * caracteres de controle e de direção (`cleanSingleLineText`: o NUL dava
 * erro 500 no Postgres); senha e token ficam como vieram (a senha vira hash
 * e o token é conferido pelo hash).
 */

const MAX_TEXT = 255;
/** Nome de pessoa (convite, aceite, primeiro acesso) e e-mail: string 255. */
export const NAME_MAX_LENGTH = MAX_TEXT;
export const EMAIL_MAX_LENGTH = MAX_TEXT;
/** Teto de tamanho da senha: protege o hash (argon2) de entradas gigantes. */
export const PASSWORD_MAX_LENGTH = 1024;

/** E-mail aparado e validado (sem trocar maiúsculas: a busca usa `lower()`). */
export function emailField(messages: { required: string; invalid: string }) {
  return z
    .string({ error: messages.required })
    .trim()
    .min(1, { error: messages.required, abort: true })
    .max(MAX_TEXT, 'O e-mail pode ter no máximo 255 caracteres. Confira o endereço digitado.')
    .pipe(z.email({ error: messages.invalid }));
}

/** E-mail normalizado como o Laravel grava no convite: `trim` + minúsculas. */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** Opções da política de senha (`Password::defaults()` do Laravel, AUTH-018). */
export interface PasswordPolicyOptions {
  /** Em produção: mínimo 10, ao menos uma letra e um número. Fora: mínimo 8. */
  production: boolean;
}

export function passwordMinLength(options: PasswordPolicyOptions): number {
  return options.production ? 10 : 8;
}

/**
 * Senha nova (aceite de convite e redefinição). A checagem de senha vazada
 * (`uncompromised`) roda no servidor (src/server/auth/pwned-passwords.ts).
 */
export function newPasswordField(options: PasswordPolicyOptions, requiredMessage: string) {
  const min = passwordMinLength(options);
  let schema = z
    .string({ error: requiredMessage })
    .min(1, { error: requiredMessage, abort: true })
    .min(min, `A senha precisa de pelo menos ${min} caracteres. Escolha uma senha mais longa.`)
    .max(
      PASSWORD_MAX_LENGTH,
      `A senha pode ter no máximo ${PASSWORD_MAX_LENGTH} caracteres. Escolha uma senha mais curta.`,
    );
  if (options.production) {
    schema = schema
      .regex(/\p{L}/u, 'A senha precisa ter ao menos uma letra. Inclua uma letra e tente de novo.')
      .regex(/\p{N}/u, 'A senha precisa ter ao menos um número. Inclua um número e tente de novo.');
  }
  return schema;
}

const PASSWORD_MISMATCH = 'A confirmação da senha não confere.';

function confirmationField() {
  return z.string({ error: 'Repita a senha no campo de confirmação.' });
}

// ---------------------------------------------------------------------------
// Login (AUTH-106)

export const loginSchema = z.object({
  email: emailField({ required: 'Informe seu e-mail.', invalid: 'Informe um e-mail válido.' }),
  password: z
    .string({ error: 'Informe sua senha.' })
    .min(1, { error: 'Informe sua senha.', abort: true })
    .max(PASSWORD_MAX_LENGTH, 'E-mail ou senha incorretos.'),
  /** URL que o visitante tentou abrir antes do login (validada por safeRedirectPath). */
  returnTo: z.string().optional(),
});
export type LoginInput = z.input<typeof loginSchema>;

// ---------------------------------------------------------------------------
// Esqueci a senha e redefinição (AUTH-111, AUTH-113)

export const forgotPasswordSchema = z.object({
  email: emailField({ required: 'Informe seu e-mail.', invalid: 'Informe um e-mail válido.' }),
});
export type ForgotPasswordInput = z.input<typeof forgotPasswordSchema>;

export function resetPasswordSchema(options: PasswordPolicyOptions) {
  return z
    .object({
      token: z
        .string({ error: 'O link de redefinição está incompleto. Abra de novo o link do e-mail.' })
        .min(1, 'O link de redefinição está incompleto. Abra de novo o link do e-mail.')
        .max(MAX_TEXT, 'O link de redefinição é inválido. Peça um novo link.'),
      email: emailField({ required: 'Informe seu e-mail.', invalid: 'Informe um e-mail válido.' }),
      password: newPasswordField(options, 'Informe a nova senha.'),
      passwordConfirmation: confirmationField(),
    })
    .refine((value) => value.password === value.passwordConfirmation, {
      path: ['password'],
      message: PASSWORD_MISMATCH,
    });
}
export type ResetPasswordInput = z.input<ReturnType<typeof resetPasswordSchema>>;

// ---------------------------------------------------------------------------
// Aceite de convite (AUTH-116)

export function acceptInvitationSchema(options: PasswordPolicyOptions) {
  return z
    .object({
      name: z
        .string({ error: 'Informe seu nome.' })
        .overwrite(cleanSingleLineText)
        .trim()
        .min(1, { error: 'Informe seu nome.', abort: true })
        .max(MAX_TEXT, 'O nome pode ter no máximo 255 caracteres. Abrevie e tente de novo.'),
      password: newPasswordField(options, 'Escolha uma senha.'),
      passwordConfirmation: confirmationField(),
    })
    .refine((value) => value.password === value.passwordConfirmation, {
      path: ['password'],
      message: PASSWORD_MISMATCH,
    });
}
export type AcceptInvitationInput = z.input<ReturnType<typeof acceptInvitationSchema>>;

// ---------------------------------------------------------------------------
// Convite (AUTH-117)

export const inviteUserSchema = z.object({
  name: z
    .string()
    .overwrite(cleanSingleLineText)
    .trim()
    .max(MAX_TEXT, 'O nome pode ter no máximo 255 caracteres. Abrevie e tente de novo.')
    .optional()
    // Vazio vira nulo (AUTH-040).
    .transform((value) => (value === undefined || value === '' ? null : value)),
  email: emailField({
    required: 'Informe o e-mail de quem vai receber o convite.',
    invalid: 'O e-mail do convite não parece válido.',
  }).transform(normalizeEmail),
  role: z.enum(RoleName.values, { error: 'Escolha um papel válido.' }),
  /** ULID do cliente (obrigatório para papel de cliente). */
  clientUlid: z
    .string()
    .trim()
    .optional()
    .transform((value) => (value === undefined || value === '' ? null : value)),
  /**
   * Módulos do convite (ESPEC-FASE-5, P-D10; trilha P2): "todos que o papel permite" (`all`, o
   * padrão quando o bloco "Acesso" fica fechado) ou "Escolher módulos" (`custom`, com as caixas).
   * Só vale para quem pode editar módulos; para os outros, o caso de uso ignora e aplica o padrão.
   */
  modulesMode: z
    .enum(['all', 'custom'], {
      error: 'Escolha "todos os módulos que o papel permite" ou "Escolher módulos".',
    })
    .optional()
    .transform((value) => value ?? 'all'),
  modules: z
    .array(
      z.enum(AppModule.values, {
        error: 'Um dos módulos escolhidos não existe. Atualize a página e escolha de novo.',
      }),
    )
    .max(AppModule.values.length)
    .optional()
    .transform((value) => value ?? []),
});
export type InviteUserInput = z.input<typeof inviteUserSchema>;

// ---------------------------------------------------------------------------
// Primeiro proprietário (AUTH-100, AUTH-124)

export const OWNER_PASSWORD_MIN_LENGTH = 10;

export const firstOwnerSchema = z
  .object({
    name: z
      .string({ error: 'Informe seu nome.' })
      .overwrite(cleanSingleLineText)
      .trim()
      .min(1, { error: 'Informe seu nome.', abort: true })
      .max(MAX_TEXT, 'O nome pode ter no máximo 255 caracteres. Abrevie e tente de novo.'),
    email: emailField({ required: 'Informe seu e-mail.', invalid: 'Informe um e-mail válido.' }),
    password: z
      .string({ error: 'Escolha uma senha.' })
      .min(1, { error: 'Escolha uma senha.', abort: true })
      .min(
        OWNER_PASSWORD_MIN_LENGTH,
        'A senha do proprietário precisa de pelo menos 10 caracteres.',
      )
      .max(
        PASSWORD_MAX_LENGTH,
        `A senha pode ter no máximo ${PASSWORD_MAX_LENGTH} caracteres. Escolha uma senha mais curta.`,
      ),
    passwordConfirmation: confirmationField(),
  })
  .refine((value) => value.password === value.passwordConfirmation, {
    path: ['password'],
    message: PASSWORD_MISMATCH,
  });
export type FirstOwnerInput = z.input<typeof firstOwnerSchema>;
