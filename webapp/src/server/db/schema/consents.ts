import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  date,
  index,
  jsonb,
  pgTable,
  text,
  unique,
} from 'drizzle-orm/pg-core';
import { ImageSubjectKind } from '../../../shared/enums/image-subject-kind';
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
import { mediaAssets } from './media';
import { posts } from './posts';
import { users } from './users';

/**
 * Termos de autorização de uso de imagem (ESPEC-FASE-5, frente C, CFM-D9 a CFM-D15 e CFM-D19;
 * migration 0020). Valem para **todo** cliente (LGPD e direito de imagem não dependem do CFM). Só do
 * webapp. Os casos de uso são da trilha C1.
 *
 * Nome de paciente nunca em log, auditoria, notificação, e-mail ou dado de job (CFM-D11): os nomes
 * ficam cifrados (AES-256-GCM, `encryptSecret`) e as chaves `subject_name`, `guardian_name`,
 * `purpose`, `revocation_note` e `justification` estão em `SENSITIVE_KEYS` do logger.
 *
 * Ordem das travas (A.8): `posts → post_compliance_checks → media_assets → image_consents →
 * image_consent_media`; `image_consent_post_takedowns` nunca é travada (só inclusão: o papel de
 * runtime não tem UPDATE e `FOR UPDATE` daria "permission denied").
 */
export const imageConsents = pgTable(
  'image_consents',
  {
    id: primaryId(),
    ulid: ulidColumn(),
    clientId: bigintRef('client_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    subjectKind: text('subject_kind', { enum: ImageSubjectKind.values }).notNull(),
    /** Nome de quem aparece, cifrado. Nunca sai em log, auditoria ou notificação. */
    subjectNameEncrypted: text('subject_name_encrypted').notNull(),
    subjectIsMinor: boolean('subject_is_minor').notNull().default(false),
    /** Nome do responsável legal (menor de idade), cifrado. */
    guardianNameEncrypted: text('guardian_name_encrypted'),
    /** Finalidade autorizada, 5 a 500 caracteres (Zod). */
    purpose: text('purpose').notNull(),
    /** Canais autorizados (`ConsentChannel`, validados no Zod); nunca vazio. */
    channels: jsonb('channels').$type<string[]>().notNull(),
    signedOn: date('signed_on', { mode: 'string' }).notNull(),
    /** Nulo = sem prazo de validade no termo. */
    validUntil: date('valid_until', { mode: 'string' }),
    /** Arquivo do termo assinado (fora da biblioteca; `clients/<id>/autorizacoes/`). */
    filePath: text('file_path'),
    fileMime: text('file_mime'),
    fileSize: bigint('file_size', { mode: 'number' }),
    fileSha256: text('file_sha256'),
    revokedAt: timestamptz('revoked_at'),
    revokedBy: bigintRef('revoked_by').references(() => users.id, { onDelete: 'set null' }),
    /** Até 500 caracteres (Zod). */
    revocationNote: text('revocation_note'),
    /** Internas da rotina de vencimento (C1). */
    expiryWarnedAt: timestamptz('expiry_warned_at'),
    expiredProcessedAt: timestamptz('expired_processed_at'),
    createdBy: bigintRef('created_by').references(() => users.id, { onDelete: 'set null' }),
    ...timestamps(),
  },
  (t) => [
    enumCheck('image_consents', t.subjectKind, ImageSubjectKind.values),
    check(
      'image_consents_minor_guardian_check',
      sql`not ${t.subjectIsMinor} or ${t.guardianNameEncrypted} is not null`,
    ),
    check(
      'image_consents_channels_array_check',
      sql`jsonb_typeof(${t.channels}) = 'array' and jsonb_array_length(${t.channels}) > 0`,
    ),
    check(
      'image_consents_valid_range_check',
      sql`${t.validUntil} is null or ${t.validUntil} >= ${t.signedOn}`,
    ),
    check(
      'image_consents_file_set_check',
      sql`(${t.filePath} is null and ${t.fileMime} is null and ${t.fileSize} is null and ${t.fileSha256} is null) or (${t.filePath} is not null and ${t.fileMime} is not null and ${t.fileSize} is not null and ${t.fileSha256} is not null)`,
    ),
    index('image_consents_client_id_created_at_index').on(t.clientId, t.createdAt),
    index('image_consents_client_id_revoked_at_index').on(t.clientId, t.revokedAt),
    index('image_consents_revoked_by_index').on(t.revokedBy),
    index('image_consents_created_by_index').on(t.createdBy),
  ],
);

/**
 * Termo ↔ mídia. Termo, mídia e linha do mesmo cliente (gatilho `image_consent_media_same_client`,
 * SQL à mão no fim da 0020). Sem policy própria: `imageConsentPolicy.link` e `mediaAssetPolicy.view`.
 */
export const imageConsentMedia = pgTable(
  'image_consent_media',
  {
    id: primaryId(),
    clientId: bigintRef('client_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    imageConsentId: bigintRef('image_consent_id')
      .notNull()
      .references(() => imageConsents.id, { onDelete: 'cascade' }),
    mediaAssetId: bigintRef('media_asset_id')
      .notNull()
      .references(() => mediaAssets.id, { onDelete: 'cascade' }),
    createdBy: bigintRef('created_by').references(() => users.id, { onDelete: 'set null' }),
    ...createdAtOnly(),
  },
  (t) => [
    unique('image_consent_media_consent_media_unique').on(t.imageConsentId, t.mediaAssetId),
    index('image_consent_media_client_id_index').on(t.clientId),
    index('image_consent_media_media_asset_id_index').on(t.mediaAssetId),
    index('image_consent_media_created_by_index').on(t.createdBy),
  ],
);

/**
 * Post publicado retirado à mão depois da revogação ou do vencimento do termo (CFM-D13). Registro: o
 * papel de runtime só insere (`APPEND_ONLY_TABLES`: `update, delete`). Sem policy própria:
 * `imageConsentPolicy.acknowledgeTakedown`.
 */
export const imageConsentPostTakedowns = pgTable(
  'image_consent_post_takedowns',
  {
    id: primaryId(),
    clientId: bigintRef('client_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    imageConsentId: bigintRef('image_consent_id')
      .notNull()
      .references(() => imageConsents.id, { onDelete: 'cascade' }),
    postId: bigintRef('post_id')
      .notNull()
      .references(() => posts.id, { onDelete: 'cascade' }),
    acknowledgedBy: bigintRef('acknowledged_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    acknowledgedByName: text('acknowledged_by_name').notNull(),
    acknowledgedAt: timestamptz('acknowledged_at').notNull(),
    /** Até 500 caracteres (Zod). */
    note: text('note'),
  },
  (t) => [
    unique('image_consent_post_takedowns_consent_post_unique').on(t.imageConsentId, t.postId),
    index('image_consent_post_takedowns_client_id_index').on(t.clientId),
    index('image_consent_post_takedowns_post_id_index').on(t.postId),
    index('image_consent_post_takedowns_acknowledged_by_index').on(t.acknowledgedBy),
  ],
);
