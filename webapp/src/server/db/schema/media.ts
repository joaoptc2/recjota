import {
  type AnyPgColumn,
  bigint,
  index,
  integer,
  jsonb,
  pgTable,
  text,
} from 'drizzle-orm/pg-core';
import { CloudProvider } from '../../../shared/enums/cloud-provider';
import { ConnectionStatus } from '../../../shared/enums/connection-status';
import { MediaProcessingStatus } from '../../../shared/enums/media-processing-status';
import { MediaSource } from '../../../shared/enums/media-source';
import { PatientPresence } from '../../../shared/enums/patient-presence';
import {
  bigintRef,
  enumCheck,
  primaryId,
  softDeletes,
  timestamps,
  timestamptz,
  ulidColumn,
} from './_helpers';
import { clients } from './clients';
import { materialRequestItems } from './material-requests';
import { users } from './users';

/**
 * Biblioteca de mídia e conexões com Google Drive/OneDrive.
 * Fonte: 2026_09_14_190300_create_media_tables.php,
 * 2026_09_22_100000_add_identity_and_consent_to_cloud_connections_table.php e
 * 2026_09_22_120000_add_phase7_indexes.php.
 */
export const cloudConnections = pgTable(
  'cloud_connections',
  {
    id: primaryId(),
    ulid: ulidColumn(),
    /** Nulo = conexão da agência; preenchido = conexão de um cliente. */
    clientId: bigintRef('client_id').references(() => clients.id, { onDelete: 'cascade' }),
    userId: bigintRef('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    provider: text('provider', { enum: CloudProvider.values }).notNull(),
    accountId: text('account_id'),
    accountEmail: text('account_email'),
    accountName: text('account_name'),
    /** Cifrado (encryptSecret). */
    accessToken: text('access_token'),
    /** Cifrado (encryptSecret). */
    refreshToken: text('refresh_token'),
    tokenExpiresAt: timestamptz('token_expires_at'),
    tokenRefreshedAt: timestamptz('token_refreshed_at'),
    rootFolderId: text('root_folder_id'),
    scopes: jsonb('scopes').$type<string[]>(),
    status: text('status', { enum: ConnectionStatus.values })
      .notNull()
      .default(ConnectionStatus.Connected),
    lastError: text('last_error'),
    consentGivenAt: timestamptz('consent_given_at'),
    consentGivenBy: bigintRef('consent_given_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    ...timestamps(),
  },
  (t) => [
    index('cloud_connections_client_id_provider_index').on(t.clientId, t.provider),
    index('cloud_connections_provider_account_id_index').on(t.provider, t.accountId),
    index('cloud_connections_status_idx').on(t.status, t.provider),
    enumCheck('cloud_connections', t.provider, CloudProvider.values),
    enumCheck('cloud_connections', t.status, ConnectionStatus.values),
    // Índices das chaves estrangeiras (o InnoDB os criava sozinho; ARQUITETURA §3.1).
    index('cloud_connections_consent_given_by_index').on(t.consentGivenBy),
    index('cloud_connections_user_id_index').on(t.userId),
  ],
);

export const mediaFolders = pgTable(
  'media_folders',
  {
    id: primaryId(),
    ulid: ulidColumn(),
    clientId: bigintRef('client_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    parentId: bigintRef('parent_id').references((): AnyPgColumn => mediaFolders.id, {
      onDelete: 'cascade',
    }),
    name: text('name').notNull(),
    path: text('path').notNull(),
    ...timestamps(),
  },
  (t) => [
    index('media_folders_client_id_parent_id_index').on(t.clientId, t.parentId),
    // Índices das chaves estrangeiras (o InnoDB os criava sozinho; ARQUITETURA §3.1).
    index('media_folders_parent_id_index').on(t.parentId),
  ],
);

export const mediaAssets = pgTable(
  'media_assets',
  {
    id: primaryId(),
    ulid: ulidColumn(),
    clientId: bigintRef('client_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    uploadedBy: bigintRef('uploaded_by').references(() => users.id, { onDelete: 'set null' }),
    folderId: bigintRef('folder_id').references(() => mediaFolders.id, { onDelete: 'set null' }),
    source: text('source', { enum: MediaSource.values }).notNull().default(MediaSource.Upload),
    /** Arquivo que continua no Drive/OneDrive do cliente (R8). */
    externalFileId: text('external_file_id'),
    externalAccountId: bigintRef('external_account_id').references(() => cloudConnections.id, {
      onDelete: 'set null',
    }),
    filename: text('filename').notNull(),
    mimeType: text('mime_type'),
    sizeBytes: bigint('size_bytes', { mode: 'number' }),
    width: integer('width'),
    height: integer('height'),
    durationMs: integer('duration_ms'),
    /** SHA-256 em hex, para achar duplicatas. */
    checksum: text('checksum'),
    /** Caminhos relativos a STORAGE_PATH. */
    localPath: text('local_path'),
    localThumbPath: text('local_thumb_path'),
    localPreviewPath: text('local_preview_path'),
    /**
     * Ponte de mídia por cópia do Laravel. Sem uso no webapp (a Meta baixa por
     * URL assinada `/m/<token>`); mantido para a importação ser coluna a coluna.
     */
    publicTempPath: text('public_temp_path'),
    publicTempExpiresAt: timestamptz('public_temp_expires_at'),
    tags: jsonb('tags').$type<string[]>(),
    /**
     * Só no webapp: situação dos derivados (miniatura, preview e, em vídeo,
     * o quadro de capa), gerados pelo worker. O envio grava `pending`; as
     * linhas importadas do Laravel ficam com o padrão `ready`.
     */
    processingStatus: text('processing_status', { enum: MediaProcessingStatus.values })
      .notNull()
      .default(MediaProcessingStatus.Ready),
    /**
     * Só do webapp (ESPEC-FASE-5, A-D22; migration 0018): item do pedido de material que trouxe o
     * arquivo. `set null`: o arquivo fica na biblioteca mesmo se o pedido sumir.
     */
    materialRequestItemId: bigintRef('material_request_item_id').references(
      (): AnyPgColumn => materialRequestItems.id,
      { onDelete: 'set null' },
    ),
    /**
     * Só do webapp (ESPEC-FASE-5, CFM-D9; migration 0020): paciente na mídia. Toda mídia nasce
     * `unknown` (inclusive as importadas). Subir a marcação é de quem envia arquivos na agência;
     * baixar exige quem cuida das autorizações (`mediaAssetPolicy.classifyPatient` e
     * `lowerPatientFlag`).
     */
    patientPresence: text('patient_presence', { enum: PatientPresence.values })
      .notNull()
      .default(PatientPresence.Unknown),
    patientPresenceSetBy: bigintRef('patient_presence_set_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    patientPresenceSetAt: timestamptz('patient_presence_set_at'),
    ...timestamps(),
    ...softDeletes(),
  },
  (t) => [
    index('media_assets_public_temp_expires_at_index').on(t.publicTempExpiresAt),
    index('media_assets_client_id_created_at_index').on(t.clientId, t.createdAt),
    index('media_assets_client_id_checksum_index').on(t.clientId, t.checksum),
    index('media_assets_external_idx').on(t.externalAccountId, t.externalFileId),
    enumCheck('media_assets', t.source, MediaSource.values),
    enumCheck('media_assets', t.processingStatus, MediaProcessingStatus.values),
    // Mídias à espera do worker (a limpeza horária reenfileira as esquecidas).
    index('media_assets_processing_status_idx').on(t.processingStatus, t.createdAt),
    // Índices das chaves estrangeiras (o InnoDB os criava sozinho; ARQUITETURA §3.1).
    index('media_assets_folder_id_index').on(t.folderId),
    index('media_assets_uploaded_by_index').on(t.uploadedBy),
    index('media_assets_material_request_item_id_index').on(t.materialRequestItemId),
    enumCheck('media_assets', t.patientPresence, PatientPresence.values),
    index('media_assets_patient_presence_set_by_index').on(t.patientPresenceSetBy),
    index('media_assets_client_patient_idx').on(t.clientId, t.patientPresence),
  ],
);
