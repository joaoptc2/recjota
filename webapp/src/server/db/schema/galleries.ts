import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  smallint,
  text,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import { GalleryClosedReason } from '../../../shared/enums/gallery-closed-reason';
import { GalleryCommentShortcut } from '../../../shared/enums/gallery-comment-shortcut';
import { GalleryDeadlineRule } from '../../../shared/enums/gallery-deadline-rule';
import { GalleryDownloadStatus } from '../../../shared/enums/gallery-download-status';
import { GalleryEventKind } from '../../../shared/enums/gallery-event-kind';
import { GalleryItemKind } from '../../../shared/enums/gallery-item-kind';
import { GalleryMode } from '../../../shared/enums/gallery-mode';
import { GalleryPackageSource } from '../../../shared/enums/gallery-package-source';
import { GalleryProofStatus } from '../../../shared/enums/gallery-proof-status';
import { GalleryReviewerRole } from '../../../shared/enums/gallery-reviewer-role';
import { GalleryStatus } from '../../../shared/enums/gallery-status';
import { GallerySubmissionChannel } from '../../../shared/enums/gallery-submission-channel';
import type { GallerySubmissionEntry, WatermarkConfig } from '../../../shared/rules/galleries';
import {
  bigintRef,
  createdAtOnly,
  enumCheck,
  primaryId,
  timestamps,
  timestamptz,
  ulidColumn,
} from './_helpers';
import { clients } from './clients';
import { contracts, serviceCatalogItems } from './commercial';
import { mediaAssets, mediaFolders } from './media';
import { users } from './users';

/**
 * Galerias de prova e entrega (ESPEC-FASES-2-4, Parte F, F.3). Tabelas só do webapp (o Laravel
 * não tem): nove, todas com `client_id` → `clients` em cascata e índice próprio, entrando na
 * exportação e na exclusão LGPD (A.14).
 *
 * Regras que valem aqui (A.3): dinheiro em centavos `bigint` (`extra_price_cents`,
 * `extra_unit_price_cents`, `extra_total_cents`); data de calendário como texto `AAAA-MM-DD`
 * (`session_date`); só CHECK de enum (as regras "paciente exige validade", "preço exigido com
 * extras" e "atalho ou texto" ficam no Zod e no caso de uso). O comprovante
 * (`gallery_submissions`) é protegido pelo trigger `gallery_submissions_immutable`, escrito à mão
 * no fim de `drizzle/0008_galerias.sql` (o snapshot do drizzle não registra trigger).
 *
 * A foto da galeria é uma mídia da biblioteca (`media_assets`); a galeria acrescenta a prova
 * (1600 px com marca d'água) e a grade (480 px), em
 * `clients/<id>/galerias/<ulid da galeria>/{prova,grade}/<ulid do item>-<hash8>.webp`.
 */
export const galleries = pgTable(
  'galleries',
  {
    id: primaryId(),
    ulid: ulidColumn(),
    clientId: bigintRef('client_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    /** 1 a 120 caracteres (Zod). */
    title: text('title').notNull(),
    /** Recado para o cliente (até 1000 caracteres, Zod). */
    message: text('message'),
    /** Data da sessão (`AAAA-MM-DD`). */
    sessionDate: date('session_date', { mode: 'string' }),
    mode: text('mode', { enum: GalleryMode.values }).notNull().default(GalleryMode.Selection),
    status: text('status', { enum: GalleryStatus.values }).notNull().default(GalleryStatus.Draft),
    /** Para onde "Reativar" volta (preenchido ao encerrar). */
    statusBeforeClose: text('status_before_close', { enum: GalleryStatus.values }),
    /** Pasta "Galerias › {título}" da biblioteca do cliente. */
    mediaFolderId: bigintRef('media_folder_id').references(() => mediaFolders.id, {
      onDelete: 'set null',
    }),
    /** Fotos incluídas no pacote; nulo = sem limite. */
    includedCount: integer('included_count'),
    allowExtras: boolean('allow_extras').notNull().default(true),
    /** Preço da foto extra, em centavos (obrigatório no Zod com extras e pacote). */
    extraPriceCents: bigint('extra_price_cents', { mode: 'number' }),
    selectionDueAt: timestamptz('selection_due_at'),
    /** "Disponível até". */
    expiresAt: timestamptz('expires_at'),
    deadlineRule: text('deadline_rule', { enum: GalleryDeadlineRule.values })
      .notNull()
      .default(GalleryDeadlineRule.KeepOpen),
    containsPatients: boolean('contains_patients').notNull().default(false),
    /** PIN de 6 dígitos cifrado (`encryptSecret`); nunca sai em tela de cliente, log ou exportação. */
    pinEncrypted: text('pin_encrypted'),
    /** Sobe a cada troca de PIN: derruba as sessões de quem entrou com o anterior. */
    pinVersion: integer('pin_version').notNull().default(0),
    pinChangedAt: timestamptz('pin_changed_at'),
    /** Cópia da marca d'água padrão da agência, editável por galeria. */
    watermark: jsonb('watermark').$type<WatermarkConfig>().notNull(),
    /** `watermarkHash(watermark)`: a prova com outro hash é refeita. */
    watermarkHash: text('watermark_hash').notNull(),
    watermarkOnGrid: boolean('watermark_on_grid').notNull().default(false),
    /** Rodada da escolha (reabrir soma 1). */
    round: integer('round').notNull().default(1),
    /** Sobe a cada mudança na escolha (o envio confere a versão revisada). */
    selectionVersion: integer('selection_version').notNull().default(0),
    /** Sobe a cada liberação (o .zip é de uma versão). */
    releaseVersion: integer('release_version').notNull().default(0),
    /** Lembretes do prazo: 1 antes, 2 no dia, 3 depois; volta a 0 quando o prazo muda. */
    deadlineReminderStage: smallint('deadline_reminder_stage').notNull().default(0),
    /** Avisos de expiração: 1 = 7 dias antes, 2 = 1 dia antes. */
    expiryNoticeStage: smallint('expiry_notice_stage').notNull().default(0),
    deadlineHandledAt: timestamptz('deadline_handled_at'),
    publishedAt: timestamptz('published_at'),
    submittedAt: timestamptz('submitted_at'),
    deliveredAt: timestamptz('delivered_at'),
    closedAt: timestamptz('closed_at'),
    lastActivityAt: timestamptz('last_activity_at'),
    closedReason: text('closed_reason', { enum: GalleryClosedReason.values }),
    /**
     * Concorrência dos formulários da agência: a soma é **explícita** no `UPDATE` de quem edita
     * (o coração do cliente não pode dar 409 a quem está editando), sem trigger (A.3, item 8).
     */
    lockVersion: integer('lock_version').notNull().default(0),
    createdBy: bigintRef('created_by').references(() => users.id, { onDelete: 'set null' }),
    /**
     * Pacote da galeria (ESPEC-FASE-5, G.3; migration 0021): de onde vieram as fotos incluídas e o
     * preço da extra. Galerias de antes ficam `custom`, sem nome nem preço.
     */
    packageSource: text('package_source', { enum: GalleryPackageSource.values })
      .notNull()
      .default(GalleryPackageSource.Custom),
    packageCatalogItemId: bigintRef('package_catalog_item_id').references(
      () => serviceCatalogItems.id,
      { onDelete: 'set null' },
    ),
    packageContractId: bigintRef('package_contract_id').references(() => contracts.id, {
      onDelete: 'set null',
    }),
    /** Até 120 caracteres (Zod). */
    packageName: text('package_name'),
    /** Preço do pacote, em centavos (≥ 0 no Zod). */
    packagePriceCents: bigint('package_price_cents', { mode: 'number' }),
    /** "Guardar até eu excluir": a rotina de guarda não apaga nada desta galeria. */
    retentionHold: boolean('retention_hold').notNull().default(false),
    /** Quando apagar os originais e as entregas (nulo = nunca). */
    rawPurgeAfter: timestamptz('raw_purge_after'),
    deliveredPurgeAfter: timestamptz('delivered_purge_after'),
    /** Avisos da guarda: 1 = 15 dias antes, 2 = 1 dia antes. */
    purgeNoticeStage: smallint('purge_notice_stage').notNull().default(0),
    rawPurgedAt: timestamptz('raw_purged_at'),
    deliveredPurgedAt: timestamptz('delivered_purged_at'),
    ...timestamps(),
  },
  (t) => [
    index('galleries_client_id_status_index').on(t.clientId, t.status),
    index('galleries_status_selection_due_at_index').on(t.status, t.selectionDueAt),
    index('galleries_status_expires_at_index').on(t.status, t.expiresAt),
    index('galleries_status_closed_at_index').on(t.status, t.closedAt),
    index('galleries_media_folder_id_index').on(t.mediaFolderId),
    index('galleries_created_by_index').on(t.createdBy),
    enumCheck('galleries', t.mode, GalleryMode.values),
    enumCheck('galleries', t.status, GalleryStatus.values),
    enumCheck('galleries', t.statusBeforeClose, GalleryStatus.values),
    enumCheck('galleries', t.deadlineRule, GalleryDeadlineRule.values),
    enumCheck('galleries', t.closedReason, GalleryClosedReason.values),
    enumCheck('galleries', t.packageSource, GalleryPackageSource.values),
    index('galleries_package_catalog_item_id_index').on(t.packageCatalogItemId),
    index('galleries_package_contract_id_index').on(t.packageContractId),
    // A rotina de guarda (G2) acha o que vence sem varrer as galerias inteiras.
    index('galleries_raw_purge_due_index')
      .on(t.rawPurgeAfter)
      .where(sql`${t.rawPurgedAt} is null and ${t.rawPurgeAfter} is not null`),
    index('galleries_delivered_purge_due_index')
      .on(t.deliveredPurgeAfter)
      .where(sql`${t.deliveredPurgedAt} is null and ${t.deliveredPurgeAfter} is not null`),
  ],
);

/**
 * Foto ou vídeo da galeria. O cliente só vê o ULID do item, nunca o da mídia. `client_id` é
 * copiado da galeria travada. A mídia é `no action`: a exclusão do cliente apaga as duas em
 * cascata na mesma instrução; a mídia avulsa é excluída por soft delete, e o `deleteMediaAsset`
 * recusa a que está numa galeria (G4).
 */
export const galleryItems = pgTable(
  'gallery_items',
  {
    id: primaryId(),
    ulid: ulidColumn(),
    clientId: bigintRef('client_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    galleryId: bigintRef('gallery_id')
      .notNull()
      .references(() => galleries.id, { onDelete: 'cascade' }),
    mediaAssetId: bigintRef('media_asset_id')
      .notNull()
      .references(() => mediaAssets.id, { onDelete: 'no action' }),
    /** A editada (entrega); sem ela, o download entrega o original. */
    finalMediaAssetId: bigintRef('final_media_asset_id').references(() => mediaAssets.id, {
      onDelete: 'set null',
    }),
    /** Só vídeo: o master por link `https://` (Zod). */
    externalFinalUrl: text('external_final_url'),
    kind: text('kind', { enum: GalleryItemKind.values }).notNull().default(GalleryItemKind.Photo),
    originalFilename: text('original_filename').notNull(),
    /** Nome sem extensão, em minúsculas (pareamento das editadas, lista do Lightroom). */
    filenameStem: text('filename_stem').notNull(),
    position: integer('position').notNull(),
    highlighted: boolean('highlighted').notNull().default(false),
    proofStatus: text('proof_status', { enum: GalleryProofStatus.values })
      .notNull()
      .default(GalleryProofStatus.Pending),
    /** Hash da marca com que a prova atual foi feita. */
    proofWatermarkHash: text('proof_watermark_hash'),
    proofPath: text('proof_path'),
    gridPath: text('grid_path'),
    proofWidth: integer('proof_width'),
    proofHeight: integer('proof_height'),
    releasedAt: timestamptz('released_at'),
    releasedBy: bigintRef('released_by').references(() => users.id, { onDelete: 'set null' }),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('gallery_items_gallery_id_media_asset_id_unique').on(t.galleryId, t.mediaAssetId),
    index('gallery_items_gallery_id_position_index').on(t.galleryId, t.position),
    index('gallery_items_gallery_id_filename_stem_index').on(t.galleryId, t.filenameStem),
    index('gallery_items_client_id_index').on(t.clientId),
    index('gallery_items_media_asset_id_index').on(t.mediaAssetId),
    index('gallery_items_final_media_asset_id_index').on(t.finalMediaAssetId),
    index('gallery_items_released_by_index').on(t.releasedBy),
    enumCheck('gallery_items', t.kind, GalleryItemKind.values),
    enumCheck('gallery_items', t.proofStatus, GalleryProofStatus.values),
  ],
);

/**
 * Pessoa da galeria: link pessoal (`token_hash`) ou usuário do portal (`user_id`, sem link).
 * O token tem o hash (busca) e uma cópia cifrada (reenviar e lembrar sem derrubar quem está
 * escolhendo; a exceção registrada em A.4). Reemitir troca os dois e soma `link_version`.
 */
export const galleryReviewers = pgTable(
  'gallery_reviewers',
  {
    id: primaryId(),
    ulid: ulidColumn(),
    clientId: bigintRef('client_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    galleryId: bigintRef('gallery_id')
      .notNull()
      .references(() => galleries.id, { onDelete: 'cascade' }),
    /** Preenchido = pessoa do portal (entra pela sessão, sem link). */
    userId: bigintRef('user_id').references(() => users.id, { onDelete: 'set null' }),
    /** 1 a 80 caracteres (Zod). */
    name: text('name').notNull(),
    /** Em minúsculas. */
    email: text('email'),
    /** Só dígitos. */
    phone: text('phone'),
    role: text('role', { enum: GalleryReviewerRole.values }).notNull(),
    /** SHA-256 do token (busca); o nome é de propósito: sai sozinho da exportação LGPD. */
    tokenHash: text('token_hash').unique(),
    /** Cópia cifrada do token (`encryptSecret`); nunca em tela de cliente, log, CSV ou exportação. */
    tokenEncrypted: text('token_encrypted'),
    /** Sobe a cada reemissão: derruba a sessão de quem entrou com o link anterior. */
    linkVersion: integer('link_version').notNull().default(0),
    tokenIssuedAt: timestamptz('token_issued_at'),
    linkRevokedAt: timestamptz('link_revoked_at'),
    linkRevokedBy: bigintRef('link_revoked_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    /** PINs errados seguidos; 10 travam o link (`locked_at`). */
    pinFailures: integer('pin_failures').notNull().default(0),
    lockedAt: timestamptz('locked_at'),
    firstOpenedAt: timestamptz('first_opened_at'),
    lastOpenedAt: timestamptz('last_opened_at'),
    createdBy: bigintRef('created_by').references(() => users.id, { onDelete: 'set null' }),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('gallery_reviewers_gallery_id_user_id_unique')
      .on(t.galleryId, t.userId)
      .where(sql`user_id is not null`),
    uniqueIndex('gallery_reviewers_gallery_id_email_active_unique')
      .on(t.galleryId, sql`lower(${t.email})`)
      .where(sql`email is not null and link_revoked_at is null`),
    index('gallery_reviewers_gallery_id_role_index').on(t.galleryId, t.role),
    index('gallery_reviewers_email_lower_index').on(sql`lower(${t.email})`),
    index('gallery_reviewers_client_id_index').on(t.clientId),
    index('gallery_reviewers_user_id_index').on(t.userId),
    index('gallery_reviewers_link_revoked_by_index').on(t.linkRevokedBy),
    index('gallery_reviewers_created_by_index').on(t.createdBy),
    enumCheck('gallery_reviewers', t.role, GalleryReviewerRole.values),
  ],
);

/** A escolha (compartilhada entre quem decide): um ♥ por item; incluir de novo não duplica. */
export const gallerySelectionItems = pgTable(
  'gallery_selection_items',
  {
    id: primaryId(),
    clientId: bigintRef('client_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    galleryId: bigintRef('gallery_id')
      .notNull()
      .references(() => galleries.id, { onDelete: 'cascade' }),
    itemId: bigintRef('item_id')
      .notNull()
      .references(() => galleryItems.id, { onDelete: 'cascade' }),
    addedByReviewerId: bigintRef('added_by_reviewer_id').references(() => galleryReviewers.id, {
      onDelete: 'set null',
    }),
    addedByUserId: bigintRef('added_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    ...createdAtOnly(),
  },
  (t) => [
    uniqueIndex('gallery_selection_items_gallery_id_item_id_unique').on(t.galleryId, t.itemId),
    index('gallery_selection_items_client_id_index').on(t.clientId),
    index('gallery_selection_items_item_id_index').on(t.itemId),
    index('gallery_selection_items_added_by_reviewer_id_index').on(t.addedByReviewerId),
    index('gallery_selection_items_added_by_user_id_index').on(t.addedByUserId),
  ],
);

/** Sugestão de quem só sugere (uma por pessoa e item). */
export const gallerySuggestions = pgTable(
  'gallery_suggestions',
  {
    id: primaryId(),
    clientId: bigintRef('client_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    galleryId: bigintRef('gallery_id')
      .notNull()
      .references(() => galleries.id, { onDelete: 'cascade' }),
    itemId: bigintRef('item_id')
      .notNull()
      .references(() => galleryItems.id, { onDelete: 'cascade' }),
    reviewerId: bigintRef('reviewer_id')
      .notNull()
      .references(() => galleryReviewers.id, { onDelete: 'cascade' }),
    ...createdAtOnly(),
  },
  (t) => [
    uniqueIndex('gallery_suggestions_reviewer_id_item_id_unique').on(t.reviewerId, t.itemId),
    index('gallery_suggestions_gallery_id_item_id_index').on(t.galleryId, t.itemId),
    index('gallery_suggestions_client_id_index').on(t.clientId),
    index('gallery_suggestions_item_id_index').on(t.itemId),
  ],
);

/**
 * Pedido de ajuste numa foto (um atalho ou texto, até 500 caracteres; a regra fica no Zod). Não
 * reaproveita `comments` (o check de lá só aceita `post` e `brief`). O nome de quem escreveu é
 * copiado: a pessoa removida não apaga o pedido.
 */
export const galleryComments = pgTable(
  'gallery_comments',
  {
    id: primaryId(),
    ulid: ulidColumn(),
    clientId: bigintRef('client_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    galleryId: bigintRef('gallery_id')
      .notNull()
      .references(() => galleries.id, { onDelete: 'cascade' }),
    itemId: bigintRef('item_id')
      .notNull()
      .references(() => galleryItems.id, { onDelete: 'cascade' }),
    reviewerId: bigintRef('reviewer_id').references(() => galleryReviewers.id, {
      onDelete: 'set null',
    }),
    userId: bigintRef('user_id').references(() => users.id, { onDelete: 'set null' }),
    authorName: text('author_name').notNull(),
    shortcut: text('shortcut', { enum: GalleryCommentShortcut.values }),
    body: text('body'),
    round: integer('round').notNull().default(1),
    resolvedAt: timestamptz('resolved_at'),
    resolvedBy: bigintRef('resolved_by').references(() => users.id, { onDelete: 'set null' }),
    ...timestamps(),
  },
  (t) => [
    index('gallery_comments_item_id_created_at_index').on(t.itemId, t.createdAt),
    index('gallery_comments_gallery_id_resolved_at_index').on(t.galleryId, t.resolvedAt),
    index('gallery_comments_client_id_index').on(t.clientId),
    index('gallery_comments_reviewer_id_index').on(t.reviewerId),
    index('gallery_comments_user_id_index').on(t.userId),
    index('gallery_comments_resolved_by_index').on(t.resolvedBy),
    enumCheck('gallery_comments', t.shortcut, GalleryCommentShortcut.values),
  ],
);

/**
 * Comprovante da escolha (imutável): uma linha por rodada, com o retrato do que foi enviado
 * (`items`, ordenado), o SHA-256 do JSON canônico (`snapshot_sha256`), IP e navegador. O trigger
 * `gallery_submissions_immutable` recusa qualquer mudança fora de `reopened_*`, `extras_paid_*`,
 * `updated_at` e das chaves estrangeiras que viram nulas por `set null`.
 */
export const gallerySubmissions = pgTable(
  'gallery_submissions',
  {
    id: primaryId(),
    ulid: ulidColumn(),
    clientId: bigintRef('client_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    galleryId: bigintRef('gallery_id')
      .notNull()
      .references(() => galleries.id, { onDelete: 'cascade' }),
    round: integer('round').notNull(),
    channel: text('channel', { enum: GallerySubmissionChannel.values }).notNull(),
    reviewerId: bigintRef('reviewer_id').references(() => galleryReviewers.id, {
      onDelete: 'set null',
    }),
    userId: bigintRef('user_id').references(() => users.id, { onDelete: 'set null' }),
    submittedByName: text('submitted_by_name').notNull(),
    submittedByEmail: text('submitted_by_email'),
    /** Motivo de quem registrou pela agência (obrigatório no Zod com o canal `agency`). */
    reason: text('reason'),
    ip: text('ip'),
    /** Até 500 caracteres. */
    userAgent: text('user_agent'),
    itemCount: integer('item_count').notNull(),
    extraCount: integer('extra_count').notNull().default(0),
    includedCountSnapshot: integer('included_count_snapshot'),
    extraUnitPriceCents: bigint('extra_unit_price_cents', { mode: 'number' }),
    extraTotalCents: bigint('extra_total_cents', { mode: 'number' }).notNull().default(0),
    extrasAcknowledgedAt: timestamptz('extras_acknowledged_at'),
    /** `[{ u: ulid do item, f: arquivo, p: posição }]`, ordenado. */
    items: jsonb('items').$type<GallerySubmissionEntry[]>().notNull(),
    snapshotSha256: text('snapshot_sha256').notNull(),
    submittedAt: timestamptz('submitted_at').notNull(),
    reopenedAt: timestamptz('reopened_at'),
    reopenedBy: bigintRef('reopened_by').references(() => users.id, { onDelete: 'set null' }),
    reopenReason: text('reopen_reason'),
    extrasPaidAt: timestamptz('extras_paid_at'),
    extrasPaidBy: bigintRef('extras_paid_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    extrasPaidNote: text('extras_paid_note'),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('gallery_submissions_gallery_id_round_unique').on(t.galleryId, t.round),
    index('gallery_submissions_client_id_index').on(t.clientId),
    index('gallery_submissions_reviewer_id_index').on(t.reviewerId),
    index('gallery_submissions_user_id_index').on(t.userId),
    index('gallery_submissions_reopened_by_index').on(t.reopenedBy),
    index('gallery_submissions_extras_paid_by_index').on(t.extrasPaidBy),
    enumCheck('gallery_submissions', t.channel, GallerySubmissionChannel.values),
  ],
);

/**
 * Trilha da galeria (atividade e acesso). IP e navegador (até 300 caracteres) só nos eventos de
 * acesso e de prova (`GalleryEventKind.keepsRequestMeta`); `details` com contagens e motivo, nunca
 * token, PIN ou URL. Retenção: 365 dias (os de segurança, 90).
 */
export const galleryEvents = pgTable(
  'gallery_events',
  {
    id: primaryId(),
    clientId: bigintRef('client_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    galleryId: bigintRef('gallery_id')
      .notNull()
      .references(() => galleries.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: GalleryEventKind.values }).notNull(),
    reviewerId: bigintRef('reviewer_id').references(() => galleryReviewers.id, {
      onDelete: 'set null',
    }),
    userId: bigintRef('user_id').references(() => users.id, { onDelete: 'set null' }),
    itemId: bigintRef('item_id').references(() => galleryItems.id, { onDelete: 'set null' }),
    ip: text('ip'),
    userAgent: text('user_agent'),
    details: jsonb('details').$type<Record<string, unknown>>(),
    ...createdAtOnly(),
  },
  (t) => [
    index('gallery_events_gallery_id_created_at_index').on(t.galleryId, t.createdAt),
    index('gallery_events_created_at_index').on(t.createdAt),
    index('gallery_events_client_id_index').on(t.clientId),
    index('gallery_events_reviewer_id_index').on(t.reviewerId),
    index('gallery_events_user_id_index').on(t.userId),
    index('gallery_events_item_id_index').on(t.itemId),
    enumCheck('gallery_events', t.kind, GalleryEventKind.values),
  ],
);

/**
 * Arquivo .zip de uma liberação (`release_version`): um pendente ou pronto por versão (índice
 * único parcial), guardado 7 dias em `clients/<id>/galerias/<ulid da galeria>/zip/<ulid>.zip`.
 */
export const galleryDownloads = pgTable(
  'gallery_downloads',
  {
    id: primaryId(),
    ulid: ulidColumn(),
    clientId: bigintRef('client_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    galleryId: bigintRef('gallery_id')
      .notNull()
      .references(() => galleries.id, { onDelete: 'cascade' }),
    releaseVersion: integer('release_version').notNull(),
    status: text('status', { enum: GalleryDownloadStatus.values })
      .notNull()
      .default(GalleryDownloadStatus.Pending),
    itemCount: integer('item_count').notNull(),
    estimatedBytes: bigint('estimated_bytes', { mode: 'number' }).notNull(),
    sizeBytes: bigint('size_bytes', { mode: 'number' }),
    path: text('path'),
    /** Mensagem acionável da falha (nunca técnica). */
    errorMessage: text('error_message'),
    requestedByReviewerId: bigintRef('requested_by_reviewer_id').references(
      () => galleryReviewers.id,
      { onDelete: 'set null' },
    ),
    requestedByUserId: bigintRef('requested_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    startedAt: timestamptz('started_at'),
    finishedAt: timestamptz('finished_at'),
    expiresAt: timestamptz('expires_at'),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('gallery_downloads_gallery_id_release_version_active_unique')
      .on(t.galleryId, t.releaseVersion)
      .where(sql`status in ('pending', 'ready')`),
    index('gallery_downloads_gallery_id_index').on(t.galleryId),
    index('gallery_downloads_status_expires_at_index').on(t.status, t.expiresAt),
    index('gallery_downloads_client_id_index').on(t.clientId),
    index('gallery_downloads_requested_by_reviewer_id_index').on(t.requestedByReviewerId),
    index('gallery_downloads_requested_by_user_id_index').on(t.requestedByUserId),
    enumCheck('gallery_downloads', t.status, GalleryDownloadStatus.values),
  ],
);
