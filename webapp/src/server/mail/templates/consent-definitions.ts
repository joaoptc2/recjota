import 'server-only';

/**
 * Autorizações de imagem (ESPEC-FASE-5, frente C, C.6): revogação, vencimento próximo e vencido, sempre sem nome de pessoa (CFM-D11).
 * Grupo criado vazio pela trilha F0 e preenchido pela trilha C1: `definitions.ts` já junta
 * `...consentTemplates` (e `render.tsx`, `...consentMailComponents`), então a trilha só edita este
 * arquivo e `consent-mails.tsx`. Cada template: `define({ schema, subject, text, sensitive,
 * aboutClient })`, como em `finance-recurrence-definitions.ts`.
 */
export const consentTemplates = {} as const;
