import { sql } from 'drizzle-orm';
import { boolean, check, index, integer, pgTable, text } from 'drizzle-orm/pg-core';
import { ContentIdeaStatus } from '../../../shared/enums/content-idea-status';
import { DecisionChannel } from '../../../shared/enums/decision-channel';
import { PostType } from '../../../shared/enums/post-type';
import {
  bigintRef,
  enumCheck,
  primaryId,
  softDeletes,
  timestamps,
  timestamptz,
  ulidColumn,
} from './_helpers';
import { briefs } from './briefs';
import { campaigns } from './campaigns';
import { clients } from './clients';
import { users } from './users';

/**
 * Pauta do mês (ESPEC-FASE-5, frente A, A-D13 a A-D18; migration 0018). Um tema por linha, sem
 * tabela de "mês": o mês é coluna (`AAAA-MM`, no fuso do cliente) e o estado da pauta é derivado dos
 * itens. Só do webapp (o Laravel não tem). Os casos de uso são da trilha A3.
 *
 * Mesmo cliente (revisão adversarial, FA.3): sem gatilho; cada caso de uso resolve `campaign_id` e
 * `brief_id` por ULID e filtra pelo `client_id` do tema (o padrão de `resolveCampaign`).
 *
 * `involves_patient` e `mentions_price` pré-preenchem o rascunho da conferência CFM (trilha C2). A
 * decisão do cliente (`decided_*`) vale para uma versão (`version`): editar tema enviado ou decidido
 * soma 1, volta a rascunho e limpa a decisão.
 */
export const contentIdeas = pgTable(
  'content_ideas',
  {
    id: primaryId(),
    ulid: ulidColumn(),
    clientId: bigintRef('client_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    /** Mês da pauta, `AAAA-MM` (fuso do cliente). */
    month: text('month').notNull(),
    /** Dia previsto, `AAAA-MM-DD`, sempre dentro do mês. */
    plannedDate: text('planned_date'),
    /** 1 a 120 caracteres (Zod). */
    title: text('title').notNull(),
    /** Até 500 caracteres (Zod). */
    objective: text('objective'),
    format: text('format', { enum: PostType.values }),
    /** Até 2.000 caracteres (Zod). */
    notes: text('notes'),
    involvesPatient: boolean('involves_patient').notNull().default(false),
    mentionsPrice: boolean('mentions_price').notNull().default(false),
    campaignId: bigintRef('campaign_id').references(() => campaigns.id, { onDelete: 'set null' }),
    briefId: bigintRef('brief_id').references(() => briefs.id, { onDelete: 'set null' }),
    position: integer('position').notNull().default(0),
    status: text('status', { enum: ContentIdeaStatus.values })
      .notNull()
      .default(ContentIdeaStatus.Draft),
    version: integer('version').notNull().default(1),
    sentAt: timestamptz('sent_at'),
    /** "Responder até". */
    dueAt: timestamptz('due_at'),
    /** Lembrete de 24 h enviado (a rotina `lembrar-aprovacoes` reivindica por aqui). */
    remindedAt: timestamptz('reminded_at'),
    sentBy: bigintRef('sent_by').references(() => users.id, { onDelete: 'set null' }),
    decidedVersion: integer('decided_version'),
    decidedBy: bigintRef('decided_by').references(() => users.id, { onDelete: 'set null' }),
    decidedByName: text('decided_by_name'),
    decidedVia: text('decided_via', { enum: DecisionChannel.values }),
    decidedAt: timestamptz('decided_at'),
    decisionNote: text('decision_note'),
    createdBy: bigintRef('created_by').references(() => users.id, { onDelete: 'set null' }),
    ...timestamps(),
    ...softDeletes(),
  },
  (t) => [
    index('content_ideas_client_id_month_position_index').on(t.clientId, t.month, t.position),
    index('content_ideas_status_due_at_index').on(t.status, t.dueAt),
    index('content_ideas_campaign_id_index').on(t.campaignId),
    index('content_ideas_brief_id_index').on(t.briefId),
    index('content_ideas_sent_by_index').on(t.sentBy),
    index('content_ideas_decided_by_index').on(t.decidedBy),
    index('content_ideas_created_by_index').on(t.createdBy),
    enumCheck('content_ideas', t.format, PostType.values),
    enumCheck('content_ideas', t.status, ContentIdeaStatus.values),
    enumCheck('content_ideas', t.decidedVia, DecisionChannel.values),
    check('content_ideas_month_format_check', sql`${t.month} ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'`),
    // O nome da ESPEC (`content_ideas_planned_date_check`) é o reservado ao CHECK de enum da coluna
    // (`<tabela>_<coluna>_check`): aqui vai com `_format`, como `content_ideas_month_format_check`.
    check(
      'content_ideas_planned_date_format_check',
      sql`${t.plannedDate} is null or (${t.plannedDate} ~ '^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$' and left(${t.plannedDate}, 7) = ${t.month})`,
    ),
    check(
      'content_ideas_decision_coherence_check',
      sql`(${t.status} in (${sql.raw(ContentIdeaStatus.decided.map((value) => `'${value}'`).join(', '))})) = (${t.decidedAt} is not null and ${t.decidedVersion} is not null)`,
    ),
    check(
      'content_ideas_sent_check',
      sql`${t.status} <> 'awaiting_client' or (${t.sentAt} is not null and ${t.dueAt} is not null)`,
    ),
  ],
);
