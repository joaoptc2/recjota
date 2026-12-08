import { z } from 'zod';
import { ApprovalStatus } from '../enums/approval-status';
import { APPROVAL_LIMITS, APPROVAL_MESSAGES } from '../rules/approvals';
import { captionLength } from '../rules/posts';
import { cleanMultilineText, cleanSingleLineText } from '../rules/text';

/**
 * Entradas do subsistema de aprovação (link mágico, portal, comentários e
 * links), com mensagens em pt-BR que dizem o que fazer (no Laravel, a chave
 * crua `validation.max.string`, APROVACAO-072). Texto livre passa pela
 * limpeza de controles e marcas de direção (`src/shared/rules/text.ts`): um
 * NUL na nota não pode virar erro 500. O post chega por ULID, nunca pelo id
 * inteiro (APROVACAO-214).
 */

export const APPROVAL_FORM_FIELDS = Object.freeze({
  postUlid: 'postUlid',
  decision: 'decision',
  note: 'note',
  name: 'name',
  body: 'body',
  internal: 'internal',
  linkUlid: 'linkUlid',
  expectedVersion: 'expectedVersion',
  expectedStatus: 'expectedStatus',
});

export const APPROVAL_NOTE_MAX = APPROVAL_LIMITS.noteMax;
export const APPROVAL_NAME_MAX = APPROVAL_LIMITS.nameMax;
export const COMMENT_BODY_MAX = APPROVAL_LIMITS.commentMax;

const DECISIONS = [
  ApprovalStatus.Approved,
  ApprovalStatus.Rejected,
  ApprovalStatus.ChangesRequested,
] as const;

/** Várias linhas: quebras ficam (como `\n`), o resto inseguro sai; só espaços = vazio (`null`). */
function multiline(max: number, message: string) {
  return z
    .string()
    .optional()
    .nullable()
    .transform((value) => cleanMultilineText(value ?? ''))
    .refine((value) => captionLength(value) <= max, message)
    .transform((value) => (value.trim() === '' ? null : value.trim()));
}

/** ULID do post do formulário (o formato é conferido no carregamento: malformado → 404). */
const postRef = z
  .string(APPROVAL_MESSAGES.postRequired)
  .trim()
  .min(1, APPROVAL_MESSAGES.postRequired);

/** Decisão (fora das três saídas → "Decisão inválida.", APROVACAO-071/073). */
const decision = z.enum(DECISIONS, { error: APPROVAL_MESSAGES.invalidDecision });

/** Decisão pelo link mágico (POST `/aprovar/{token}/decidir` do Laravel, APROVACAO-071). */
export const magicLinkDecisionSchema = z.object({
  postUlid: postRef,
  decision,
  note: multiline(APPROVAL_NOTE_MAX, APPROVAL_MESSAGES.noteTooLong),
  name: z
    .string()
    .optional()
    .nullable()
    .transform((value) => cleanSingleLineText(value ?? '').trim())
    .refine((value) => captionLength(value) <= APPROVAL_NAME_MAX, APPROVAL_MESSAGES.nameTooLong)
    .transform((value) => (value === '' ? null : value)),
});
export type MagicLinkDecisionInput = z.input<typeof magicLinkDecisionSchema>;

/**
 * Decisão no portal/fila (passo D2): o mesmo limite e a mesma limpeza da nota
 * nos dois canais (no Laravel a fila não validava nada, APROVACAO-327).
 */
export const portalDecisionSchema = z.object({
  postUlid: postRef,
  decision,
  note: multiline(APPROVAL_NOTE_MAX, APPROVAL_MESSAGES.noteTooLong),
});
export type PortalDecisionInput = z.input<typeof portalDecisionSchema>;

/** Comentário na conversa do post (fila, página do post). */
export const commentSchema = z.object({
  postUlid: postRef,
  body: z
    .string(APPROVAL_MESSAGES.commentRequired)
    .transform((value) => cleanMultilineText(value))
    .refine((value) => value.trim() !== '', APPROVAL_MESSAGES.commentRequired)
    .refine((value) => captionLength(value) <= COMMENT_BODY_MAX, APPROVAL_MESSAGES.commentTooLong)
    .transform((value) => value.trim()),
  /** Caixa "Interno — o cliente não vê": quem não pode tem a marca ignorada (APROVACAO-104). */
  internal: z
    .union([z.boolean(), z.string()])
    .optional()
    .nullable()
    .transform((value) => value === true || value === 'on' || value === '1' || value === 'true'),
});
export type CommentInput = z.input<typeof commentSchema>;

/**
 * Envio para aprovação pela página do post (e pela fila do passo D2): a
 * versão e a situação que estavam na tela, para um clique repetido (ou uma
 * tela antiga) não reabrir nem reenviar o que já mudou.
 */
export const submitApprovalSchema = z.object({
  postUlid: postRef,
  expectedVersion: z.coerce.number().int().positive().optional().nullable().catch(null),
  expectedStatus: z.string().trim().max(32).optional().nullable().catch(null),
});
export type SubmitApprovalInput = z.input<typeof submitApprovalSchema>;

/** Link emitido (revogar, reemitir). ULID malformado → "não encontrado". */
export const approvalLinkRefSchema = z.object({
  linkUlid: z.string(APPROVAL_MESSAGES.linkNotFound).trim().min(1, APPROVAL_MESSAGES.linkNotFound),
});
