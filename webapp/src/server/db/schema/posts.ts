import {
  type AnyPgColumn,
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  smallint,
  text,
  unique,
} from 'drizzle-orm/pg-core';
import { ApprovalStatus } from '../../../shared/enums/approval-status';
import { PostStatus } from '../../../shared/enums/post-status';
import { PostType } from '../../../shared/enums/post-type';
import {
  bigintRef,
  createdAtOnly,
  enumCheck,
  primaryId,
  softDeletes,
  timestamps,
  timestamptz,
  ulidColumn,
} from './_helpers';
import { campaigns } from './campaigns';
import { clients } from './clients';
import { contentIdeas } from './content-plan';
import { mediaAssets } from './media';
import { socialAccounts } from './social';
import { users } from './users';

/**
 * Posts, mídia do post, versões e conjuntos de hashtags.
 * Fonte: 2026_09_14_190400_create_posts_table.php,
 * 2026_09_21_130000_create_publish_logs_and_container_tracking.php,
 * 2026_09_22_120000_add_phase7_indexes.php,
 * 2026_09_18_120000_create_hashtag_sets_table.php e ../app/Models/Post.php.
 *
 * `status` só muda por `transitionPost()` (máquina de estados de PostStatus).
 * `current_version`/`approved_version`/`lock_version` são internas: nunca vêm de formulário.
 */
export const posts = pgTable(
  'posts',
  {
    id: primaryId(),
    ulid: ulidColumn(),
    clientId: bigintRef('client_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    socialAccountId: bigintRef('social_account_id').references(() => socialAccounts.id, {
      onDelete: 'set null',
    }),
    campaignId: bigintRef('campaign_id').references(() => campaigns.id, { onDelete: 'set null' }),
    createdBy: bigintRef('created_by').references(() => users.id, { onDelete: 'set null' }),
    /** Post composto para várias contas: os irmãos apontam para o primeiro gerado. */
    siblingGroupId: bigintRef('sibling_group_id').references((): AnyPgColumn => posts.id, {
      onDelete: 'set null',
    }),
    type: text('type', { enum: PostType.values }).notNull(),
    caption: text('caption'),
    firstComment: text('first_comment'),
    /** Sempre UTC; o fuso do cliente é só de exibição. */
    scheduledAt: timestamptz('scheduled_at'),
    publishedAt: timestamptz('published_at'),
    status: text('status', { enum: PostStatus.values }).notNull().default(PostStatus.Draft),
    approvalStatus: text('approval_status', { enum: ApprovalStatus.values })
      .notNull()
      .default(ApprovalStatus.Pending),
    externalPostId: text('external_post_id'),
    externalPermalink: text('external_permalink'),
    externalContainerId: text('external_container_id'),
    /** Quando o container foi criado: o polling desiste após 5 min. */
    containerCreatedAt: timestamptz('container_created_at'),
    /** Próxima checagem prevista do container (rede de segurança do agendador). */
    containerNextCheckAt: timestamptz('container_next_check_at'),
    /** Dados da publicação em andamento (filhos do carrossel, id do 1º comentário). */
    publishMeta: jsonb('publish_meta').$type<Record<string, unknown>>(),
    publishAttempts: smallint('publish_attempts').notNull().default(0),
    nextAttemptAt: timestamptz('next_attempt_at'),
    lastError: text('last_error'),
    lastErrorIsPermanent: boolean('last_error_is_permanent').notNull().default(false),
    /** Lock pessimista contra publicação dupla (UPDATE condicional). */
    lockedAt: timestamptz('locked_at'),
    lockedBy: bigintRef('locked_by').references(() => users.id, { onDelete: 'set null' }),
    currentVersion: integer('current_version').notNull().default(1),
    approvedVersion: integer('approved_version'),
    /**
     * Token de concorrência (não existe no Laravel): o trigger
     * `posts_bump_lock_version` (migração `0006_posts_lock_version_trigger`)
     * soma 1 em **todo** UPDATE da linha — salvar, enviar, decidir, reagendar,
     * transições do motor. O composer manda o valor que recebeu
     * (`expectedLockVersion`) e o salvamento recusa com 409 quando ele
     * mudou (ARQUITETURA §18). Interna: nunca vem de formulário como valor
     * gravado, só como expectativa; o importador deixa o padrão 0.
     */
    lockVersion: integer('lock_version').notNull().default(0),
    /**
     * Só do webapp (ESPEC-FASE-5, A-D17; migration 0018): tema da pauta de onde o post saiu (um tema
     * gera vários posts). O caso de uso resolve o ULID e filtra pelo `client_id` do post.
     */
    contentIdeaId: bigintRef('content_idea_id').references((): AnyPgColumn => contentIdeas.id, {
      onDelete: 'set null',
    }),
    ...timestamps(),
    ...softDeletes(),
  },
  (t) => [
    index('posts_client_id_scheduled_at_index').on(t.clientId, t.scheduledAt),
    index('posts_status_scheduled_at_index').on(t.status, t.scheduledAt),
    index('posts_social_account_id_published_at_index').on(t.socialAccountId, t.publishedAt),
    index('posts_client_id_approval_status_index').on(t.clientId, t.approvalStatus),
    // O Laravel cria (status, next_attempt_at) e (status, container_next_check_at)
    // duas vezes (2026_09_21 e Fase 7); aqui cada uma existe uma vez só.
    index('posts_retry_due_idx').on(t.status, t.nextAttemptAt),
    index('posts_container_check_idx').on(t.status, t.containerNextCheckAt),
    index('posts_client_published_idx').on(t.clientId, t.status, t.publishedAt),
    index('posts_status_published_idx').on(t.status, t.publishedAt),
    enumCheck('posts', t.type, PostType.values),
    enumCheck('posts', t.status, PostStatus.values),
    enumCheck('posts', t.approvalStatus, ApprovalStatus.values),
    // Índices das chaves estrangeiras (o InnoDB os criava sozinho; ARQUITETURA §3.1).
    index('posts_campaign_id_index').on(t.campaignId),
    index('posts_created_by_index').on(t.createdBy),
    index('posts_locked_by_index').on(t.lockedBy),
    index('posts_sibling_group_id_index').on(t.siblingGroupId),
    index('posts_content_idea_id_index').on(t.contentIdeaId),
  ],
);

export const postMedia = pgTable(
  'post_media',
  {
    id: primaryId(),
    postId: bigintRef('post_id')
      .notNull()
      .references(() => posts.id, { onDelete: 'cascade' }),
    mediaAssetId: bigintRef('media_asset_id')
      .notNull()
      .references(() => mediaAssets.id, { onDelete: 'cascade' }),
    position: smallint('position').notNull().default(0),
    altText: text('alt_text'),
    thumbnailOffsetMs: integer('thumbnail_offset_ms'),
    coverPath: text('cover_path'),
    ...timestamps(),
  },
  (t) => [
    unique('post_media_post_id_position_unique').on(t.postId, t.position),
    // Índices das chaves estrangeiras (o InnoDB os criava sozinho; ARQUITETURA §3.1).
    index('post_media_media_asset_id_index').on(t.mediaAssetId),
  ],
);

/**
 * Histórico imutável do post: nunca se atualiza nem se apaga uma versão — é a
 * prova de qual conteúdo o cliente aprovou (Seção 6.6).
 */
export const postVersions = pgTable(
  'post_versions',
  {
    id: primaryId(),
    postId: bigintRef('post_id')
      .notNull()
      .references(() => posts.id, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    snapshot: jsonb('snapshot').$type<Record<string, unknown>>().notNull(),
    changeSummary: text('change_summary'),
    createdBy: bigintRef('created_by').references(() => users.id, { onDelete: 'set null' }),
    ...createdAtOnly(),
  },
  (t) => [
    unique('post_versions_post_id_version_unique').on(t.postId, t.version),
    // Índices das chaves estrangeiras (o InnoDB os criava sozinho; ARQUITETURA §3.1).
    index('post_versions_created_by_index').on(t.createdBy),
  ],
);

/** Banco de hashtags reutilizáveis por cliente (Seção 6.5). */
export const hashtagSets = pgTable(
  'hashtag_sets',
  {
    id: primaryId(),
    ulid: ulidColumn(),
    clientId: bigintRef('client_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    hashtags: jsonb('hashtags').$type<string[]>().notNull(),
    createdBy: bigintRef('created_by').references(() => users.id, { onDelete: 'set null' }),
    ...timestamps(),
  },
  (t) => [
    index('hashtag_sets_client_id_name_index').on(t.clientId, t.name),
    // Índices das chaves estrangeiras (o InnoDB os criava sozinho; ARQUITETURA §3.1).
    index('hashtag_sets_created_by_index').on(t.createdBy),
  ],
);
