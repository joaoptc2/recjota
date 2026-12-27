import 'server-only';

/**
 * Pauta do mês (ESPEC-FASE-5, frente A, A-D13 a A-D18): pauta para aprovar, lembrete e resposta do cliente.
 * Grupo criado vazio pela trilha F0 e preenchido pela trilha A3: `definitions.ts` já junta
 * `...contentPlanTemplates` (e `render.tsx`, `...contentPlanMailComponents`), então a trilha só edita este
 * arquivo e `content-plan-mails.tsx`. Cada template: `define({ schema, subject, text, sensitive,
 * aboutClient })`, como em `finance-recurrence-definitions.ts`.
 */
export const contentPlanTemplates = {} as const;
