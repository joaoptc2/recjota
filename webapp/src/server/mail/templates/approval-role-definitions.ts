import 'server-only';

/**
 * Pessoas da aprovação (ESPEC-FASE-5, frente A, A-D1 a A-D12): os e-mails "revise" e "acompanhe" por papel.
 * Grupo criado vazio pela trilha F0 e preenchido pela trilha A1: `definitions.ts` já junta
 * `...approvalRoleTemplates` (e `render.tsx`, `...approvalRoleMailComponents`), então a trilha só edita este
 * arquivo e `approval-role-mails.tsx`. Cada template: `define({ schema, subject, text, sensitive,
 * aboutClient })`, como em `finance-recurrence-definitions.ts`.
 */
export const approvalRoleTemplates = {} as const;
