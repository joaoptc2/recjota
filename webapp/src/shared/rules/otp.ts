/**
 * Código por e-mail na tela (ESPEC-FASES-2-4, A.5; passo C11a): o código tem 6 números e o campo
 * aceita o que a pessoa colar do e-mail ("482 913", "482-913", com espaços nas pontas), guardando
 * só os dígitos. Código puro: o `OtpInput` e os testes usam o mesmo.
 */
export const OTP_LENGTH = 6;

/** Só os dígitos, no máximo 6. */
export function sanitizeOtp(value: string): string {
  return value.replace(/\D/g, '').slice(0, OTP_LENGTH);
}
