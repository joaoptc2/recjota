import { z } from 'zod';
import { ApprovalLinkAccess } from '../enums/approval-link-access';
import { ApprovalRole } from '../enums/approval-role';
import { ApprovalStatus } from '../enums/approval-status';
import { PostStatus } from '../enums/post-status';
import { APPROVAL_ROLE_MESSAGES } from '../rules/approval-roles';
import { APPROVAL_LIMITS, APPROVAL_MESSAGES } from '../rules/approvals';
import { captionLength } from '../rules/posts';
import { cleanMultilineText, cleanSingleLineText } from '../rules/text';
import { parseTimecode, ROUND_REASON_MAX, VIDEO_REVIEW_MESSAGES } from '../rules/video-review';
import { postComposerSchema } from './posts';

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
  /** "Aprovar todos": um campo por post da lista (`ulid:versão`). */
  item: 'item',
  // Revisão de vídeo (ESPEC-FASE-5, frente V)
  /** Mídia do post comentada (vídeo ou foto do carrossel). */
  mediaUlid: 'mediaUlid',
  /** "Momento do vídeo (m:ss)". */
  timecode: 'timecode',
  /** Comentário de "Marcar como feito". */
  commentUlid: 'commentUlid',
  done: 'done',
  /** Número da entrega (V1 = 1) de "Não contar esta rodada". */
  delivery: 'delivery',
  counted: 'counted',
  reason: 'reason',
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
  /**
   * Versão que o cartão do **lote** mostrava (o link de lote não é preso à
   * versão): a decisão confere com o post travado e recusa (409) se a equipe
   * editou e reenviou depois que a tela abriu. O link de um post já é preso à
   * versão (`bound_version`) e ignora o campo. Ausente ou inválida = `null`.
   */
  expectedVersion: z.coerce.number().int().positive().optional().nullable().catch(null),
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
  /**
   * Versão que a tela mostrava (passo D2): o portal não tem link preso à
   * versão, e sem isto quem abriu a fila antes de a equipe editar e reenviar
   * aprovaria a versão nova sem tê-la visto. Ausente ou inválida = não confere.
   */
  expectedVersion: z.coerce.number().int().positive().optional().nullable().catch(null),
});
export type PortalDecisionInput = z.input<typeof portalDecisionSchema>;

/** Máximo de posts num "Aprovar todos" (a fila não pagina; a lista vem da própria tela). */
export const APPROVE_ALL_MAX_ITEMS = 500;

/**
 * "Aprovar todos" do portal: os posts **e as versões** que a tela mostrava
 * (`ulid:versão`). Só esses são aprovados, cada um se ainda estiver na mesma
 * versão: um post editado e reenviado depois de a lista abrir não é aprovado
 * sem ser visto. Item malformado é ignorado (é a tela que monta a lista) e o
 * mesmo post repetido conta uma vez. Passando de `APPROVE_ALL_MAX_ITEMS`,
 * valem os primeiros (a tela manda no máximo esses e diz quantos ficam para
 * a próxima vez): antes a lista inteira era descartada e nada era aprovado.
 */
export const approveAllSchema = z.object({
  items: z
    .array(z.unknown())
    .catch([])
    .transform((items) => {
      const seen = new Set<string>();
      const parsed: { postUlid: string; version: number }[] = [];
      for (const item of items) {
        if (parsed.length >= APPROVE_ALL_MAX_ITEMS) {
          break;
        }
        const match =
          typeof item === 'string'
            ? /^([0-9A-HJKMNP-TV-Z]{26}):([1-9][0-9]{0,8})$/.exec(item.trim())
            : null;
        const postUlid = match?.[1];
        if (match === null || postUlid === undefined || seen.has(postUlid)) {
          continue;
        }
        seen.add(postUlid);
        parsed.push({ postUlid, version: Number(match[2]) });
      }
      return parsed;
    }),
});
export type ApproveAllInput = z.input<typeof approveAllSchema>;

/** Texto do comentário: obrigatório, até 2000 caracteres, sem controles. */
const commentBody = z
  .string(APPROVAL_MESSAGES.commentRequired)
  .transform((value) => cleanMultilineText(value))
  .refine((value) => value.trim() !== '', APPROVAL_MESSAGES.commentRequired)
  .refine((value) => captionLength(value) <= COMMENT_BODY_MAX, APPROVAL_MESSAGES.commentTooLong)
  .transform((value) => value.trim());

/**
 * "Momento do vídeo (m:ss)" (ESPEC-FASE-5, V-D2): vazio = sem marca de tempo; "12", "0:12",
 * "1:05" ou "1:02:03" viram milissegundos; qualquer outra coisa é recusada com o que fazer.
 */
export const timecodeField = z
  .string()
  .optional()
  .nullable()
  .transform((value, context) => {
    const text = cleanSingleLineText(value ?? '').trim();
    if (text === '') {
      return null;
    }
    const ms = parseTimecode(text);
    if (ms === null) {
      context.addIssue({ code: 'custom', message: VIDEO_REVIEW_MESSAGES.timecodeInvalid });
      return z.NEVER;
    }
    return ms;
  });

/** ULID da mídia comentada (o formato é conferido no carregamento); vazio = nenhuma. */
const mediaRef = z
  .string()
  .optional()
  .nullable()
  .transform((value) => (value ?? '').trim() || null);

/** Comentário na conversa do post (fila, página do post, portal). */
export const commentSchema = z.object({
  postUlid: postRef,
  body: commentBody,
  /** Caixa "Interno — o cliente não vê": quem não pode tem a marca ignorada (APROVACAO-104). */
  internal: z
    .union([z.boolean(), z.string()])
    .optional()
    .nullable()
    .transform((value) => value === true || value === 'on' || value === '1' || value === 'true'),
  /** Mídia do post a que o comentário se refere (V-D2); com tempo, tem de ser vídeo. */
  mediaUlid: mediaRef,
  timecode: timecodeField,
});
export type CommentInput = z.input<typeof commentSchema>;

/**
 * Comentário avulso pelo link mágico (`commentByMagicLink`, V-D12): o nome vem do destinatário;
 * sem ele, "Seu nome" é obrigatório (conferido no caso de uso, que conhece o link). No lote, a
 * versão que o cartão mostrava (`expectedVersion`), como na decisão.
 */
export const magicLinkCommentSchema = z.object({
  postUlid: postRef,
  body: commentBody,
  name: z
    .string()
    .optional()
    .nullable()
    .transform((value) => cleanSingleLineText(value ?? '').trim())
    .refine((value) => captionLength(value) <= APPROVAL_NAME_MAX, APPROVAL_MESSAGES.nameTooLong)
    .transform((value) => (value === '' ? null : value)),
  mediaUlid: mediaRef,
  timecode: timecodeField,
  expectedVersion: z.coerce.number().int().positive().optional().nullable().catch(null),
});
export type MagicLinkCommentInput = z.input<typeof magicLinkCommentSchema>;

/** "Marcar como feito" / "Desfazer feito" num pedido do cliente (V-D14). */
export const commentDoneSchema = z.object({
  postUlid: postRef,
  commentUlid: z
    .string(APPROVAL_MESSAGES.postRequired)
    .trim()
    .min(1, VIDEO_REVIEW_MESSAGES.doneNoUlid),
  done: z
    .union([z.boolean(), z.string()])
    .transform((value) => value === true || value === 'on' || value === '1' || value === 'true'),
});
export type CommentDoneInput = z.input<typeof commentDoneSchema>;

/**
 * "Não contar esta rodada" / "Contar esta rodada de novo" (V-D8): a entrega pelo número V e, para
 * tirar da conta, o motivo (1 a 500 caracteres, só para a equipe).
 */
export const revisionRoundSchema = z
  .object({
    postUlid: postRef,
    delivery: z.coerce
      .number({ error: VIDEO_REVIEW_MESSAGES.deliveryNotFound })
      .int(VIDEO_REVIEW_MESSAGES.deliveryNotFound)
      .positive(VIDEO_REVIEW_MESSAGES.deliveryNotFound)
      .max(10_000, VIDEO_REVIEW_MESSAGES.deliveryNotFound),
    counted: z
      .union([z.boolean(), z.string()])
      .transform((value) => value === true || value === 'on' || value === '1' || value === 'true'),
    reason: z
      .string()
      .optional()
      .nullable()
      .transform((value) => cleanMultilineText(value ?? '').trim())
      .refine(
        (value) => captionLength(value) <= ROUND_REASON_MAX,
        VIDEO_REVIEW_MESSAGES.roundReasonRequired,
      )
      .transform((value) => (value === '' ? null : value)),
  })
  .superRefine((value, context) => {
    if (!value.counted && value.reason === null) {
      context.addIssue({
        code: 'custom',
        path: ['reason'],
        message: VIDEO_REVIEW_MESSAGES.roundReasonRequired,
      });
    }
  });
export type RevisionRoundInput = z.input<typeof revisionRoundSchema>;

/**
 * Situação do post que a tela mostrava (`expectedStatus`): só um valor de
 * `PostStatus`, aparado. Outro valor (vazio, desconhecido, com NUL) vale como
 * ausente: o campo é a trava contra o clique repetido e a aba antiga, não uma
 * credencial — quem monta o pedido à mão pode simplesmente omiti-lo.
 */
export const expectedStatusField = z
  .preprocess(
    (value) => (typeof value === 'string' ? value.trim() : value),
    z.enum(PostStatus.values).optional().nullable(),
  )
  .catch(null);

/**
 * Envio para aprovação pela página do post (e pela fila do passo D2): a
 * versão e a situação que estavam na tela, para um clique repetido (ou uma
 * tela antiga) não reabrir nem reenviar o que já mudou.
 */
export const submitApprovalSchema = z.object({
  postUlid: postRef,
  expectedVersion: z.coerce.number().int().positive().optional().nullable().catch(null),
  expectedStatus: expectedStatusField,
  /**
   * Sem decisor que receba o link, sai um link avulso (A-D7): "Gerar link" pergunta se ele serve
   * "Para decidir" (padrão) ou "Só para comentar" (A-D6).
   */
  anonymousAccess: z
    .enum([ApprovalLinkAccess.Decide, ApprovalLinkAccess.Comment])
    .optional()
    .nullable()
    .catch(null)
    .transform((value) => value ?? ApprovalLinkAccess.Decide),
});

/**
 * "Enviar para aprovação" do composer: o formulário do composer (salvo na
 * mesma transação) mais a situação que ele mostrava.
 */
export const composerSubmitSchema = postComposerSchema.extend({
  expectedStatus: expectedStatusField,
});
export type SubmitApprovalInput = z.input<typeof submitApprovalSchema>;

/** Link emitido (revogar, reemitir). ULID malformado → "não encontrado". */
export const approvalLinkRefSchema = z.object({
  linkUlid: z.string(APPROVAL_MESSAGES.linkNotFound).trim().min(1, APPROVAL_MESSAGES.linkNotFound),
});

// ---------------------------------------------------------------------------
// Pessoas da aprovação (ESPEC-FASE-5, trilha A1: A-D1 a A-D12)

export const APPROVAL_PEOPLE_FIELDS = Object.freeze({
  clientUlid: 'clientUlid',
  userUlid: 'userUlid',
  guestUlid: 'guestUlid',
  personUlid: 'personUlid',
  role: 'role',
  receivesEmail: 'receivesEmail',
  name: 'name',
  email: 'email',
  phone: 'phone',
  /** "Gerar link" sem decisor: o acesso do link avulso (`decide` ou `comment`, A-D6). */
  anonymousAccess: 'anonymousAccess',
});

export const APPROVAL_GUEST_NAME_MAX = 80;

/** ULID de um registro do formulário (o formato é conferido no carregamento: malformado → 404). */
const recordRef = z
  .string(APPROVAL_ROLE_MESSAGES.personNotFound)
  .trim()
  .min(1, APPROVAL_ROLE_MESSAGES.personNotFound);

const approvalRole = z.enum(ApprovalRole.values, { error: APPROVAL_ROLE_MESSAGES.invalidRole });

/**
 * Papel e e-mail de uma pessoa **com conta** num cliente (`client_user.approval_role` e
 * `approval_emails`): `default` volta ao padrão derivado do papel da conta (coluna nula).
 */
export const memberApprovalRoleSchema = z.object({
  clientUlid: recordRef,
  userUlid: recordRef,
  role: z.union([z.literal('default'), approvalRole], {
    error: APPROVAL_ROLE_MESSAGES.invalidRole,
  }),
  receivesEmail: z.enum(['default', 'yes', 'no'], {
    error: APPROVAL_ROLE_MESSAGES.invalidReceives,
  }),
});
export type MemberApprovalRoleInput = z.input<typeof memberApprovalRoleSchema>;

/**
 * Pessoa **sem conta** (`approval_guests`): nome de 1 a 80 caracteres (texto limpo), e-mail
 * obrigatório em minúsculas, WhatsApp opcional só com os dígitos (10 a 13), papel e "recebe
 * e-mail" (caixa marcada = sim). `guestUlid` vazio = cadastro novo.
 */
export const approvalGuestSchema = z.object({
  clientUlid: recordRef,
  guestUlid: z
    .string()
    .optional()
    .nullable()
    .transform((value) => (value ?? '').trim() || null),
  name: z
    .string()
    .optional()
    .nullable()
    .transform((value) => cleanSingleLineText(value ?? '').trim())
    .refine((value) => value !== '', APPROVAL_ROLE_MESSAGES.guestNameRequired)
    .refine(
      (value) => captionLength(value) <= APPROVAL_GUEST_NAME_MAX,
      APPROVAL_ROLE_MESSAGES.guestNameTooLong,
    ),
  email: z
    .string()
    .optional()
    .nullable()
    .transform((value) =>
      cleanSingleLineText(value ?? '')
        .trim()
        .toLowerCase(),
    )
    .refine((value) => value !== '', APPROVAL_ROLE_MESSAGES.guestEmailRequired)
    .pipe(z.email({ error: APPROVAL_ROLE_MESSAGES.guestEmailInvalid }).max(255)),
  phone: z
    .string()
    .optional()
    .nullable()
    .transform((value) => (value ?? '').replace(/\D+/g, ''))
    .refine(
      (value) => value === '' || (value.length >= 10 && value.length <= 13),
      APPROVAL_ROLE_MESSAGES.guestPhoneInvalid,
    )
    .transform((value) => (value === '' ? null : value)),
  role: approvalRole,
  receivesEmail: z
    .union([z.boolean(), z.string()])
    .optional()
    .nullable()
    .transform((value) => value === true || value === 'on' || value === '1' || value === 'true'),
});
export type ApprovalGuestInput = z.input<typeof approvalGuestSchema>;

export const approvalGuestRefSchema = z.object({ guestUlid: recordRef });

/**
 * "Gerar link para {pessoa}" na página do post (A-D10): o post, a versão da tela e a pessoa (ULID
 * da conta ou da pessoa sem conta).
 */
export const personLinkSchema = z.object({
  postUlid: postRef,
  personUlid: recordRef,
  expectedVersion: z.coerce.number().int().positive().optional().nullable().catch(null),
});
