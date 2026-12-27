import 'server-only';

/**
 * Pedidos de material (ESPEC-FASE-5, frente A, A-D19 a A-D26): pedido enviado, lembretes do prazo e "Pronto para conferir".
 * Grupo criado vazio pela trilha F0 e preenchido pela trilha A2: `definitions.ts` já junta
 * `...materialTemplates` (e `render.tsx`, `...materialMailComponents`), então a trilha só edita este
 * arquivo e `material-mails.tsx`. Cada template: `define({ schema, subject, text, sensitive,
 * aboutClient })`, como em `finance-recurrence-definitions.ts`.
 */
export const materialTemplates = {} as const;
