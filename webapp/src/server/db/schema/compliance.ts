import { sql } from 'drizzle-orm';
import { check, index, integer, jsonb, pgTable, text, uniqueIndex } from 'drizzle-orm/pg-core';
import { ComplianceArea } from '../../../shared/enums/compliance-area';
import { ComplianceCheckStatus } from '../../../shared/enums/compliance-check-status';
import { ComplianceIdentityKind } from '../../../shared/enums/compliance-identity-kind';
import { IdentificationPlacement } from '../../../shared/enums/identification-placement';
import { bigintRef, enumCheck, primaryId, timestamps, timestamptz, ulidColumn } from './_helpers';
import { clients } from './clients';
import { posts } from './posts';
import { users } from './users';

/**
 * Conferência de publicidade médica (ESPEC-FASE-5, frente C, CFM-D1 a CFM-D8 e CFM-D16 a CFM-D18;
 * migration 0020). Só do webapp. Os casos de uso são da trilha C2.
 */

/**
 * Perfil CFM do cliente: um por cliente; linha ausente = `unset` (CFM-D1, CFM-D2). Nada aqui é dado
 * de paciente.
 */
export const clientComplianceProfiles = pgTable(
  'client_compliance_profiles',
  {
    id: primaryId(),
    clientId: bigintRef('client_id')
      .notNull()
      .unique()
      .references(() => clients.id, { onDelete: 'cascade' }),
    area: text('area', { enum: ComplianceArea.values }).notNull().default(ComplianceArea.Unset),
    identityKind: text('identity_kind', { enum: ComplianceIdentityKind.values }),
    /** Até 120 caracteres (Zod). */
    responsibleName: text('responsible_name'),
    /** Até 12 caracteres, letras e dígitos (Zod). */
    crmNumber: text('crm_number'),
    crmState: text('crm_state'),
    /** Até 120 caracteres (Zod). */
    specialty: text('specialty'),
    /** Até 12 caracteres (Zod). */
    rqeNumber: text('rqe_number'),
    /** Até 20 caracteres (Zod). */
    establishmentCrmNumber: text('establishment_crm_number'),
    identificationPlacement: text('identification_placement', {
      enum: IdentificationPlacement.values,
    })
      .notNull()
      .default(IdentificationPlacement.EachPiece),
    /** "Basta na bio": quando a agência conferiu a bio pela última vez (CFM-D4). */
    bioCheckedAt: timestamptz('bio_checked_at'),
    bioCheckedBy: bigintRef('bio_checked_by').references(() => users.id, { onDelete: 'set null' }),
    createdBy: bigintRef('created_by').references(() => users.id, { onDelete: 'set null' }),
    ...timestamps(),
  },
  (t) => [
    enumCheck('client_compliance_profiles', t.area, ComplianceArea.values),
    enumCheck('client_compliance_profiles', t.identityKind, ComplianceIdentityKind.values),
    enumCheck(
      'client_compliance_profiles',
      t.identificationPlacement,
      IdentificationPlacement.values,
    ),
    check(
      'client_compliance_profiles_uf_format_check',
      sql`${t.crmState} is null or ${t.crmState} ~ '^[A-Z]{2}$'`,
    ),
    index('client_compliance_profiles_bio_checked_by_index').on(t.bioCheckedBy),
    index('client_compliance_profiles_created_by_index').on(t.createdBy),
  ],
);

/**
 * Conferência do post (CFM-D5 a CFM-D8): vale para um conteúdo (`content_sha256`), não para um número
 * de versão. Um rascunho por post; a confirmada é imutável (gatilho `post_compliance_checks_frozen`,
 * SQL à mão no fim da 0020) e o papel de runtime não a apaga (`APPEND_ONLY_TABLES`: `delete`). Some só
 * com o post ou o cliente (cascata, como dono da tabela).
 *
 * `media_snapshot` guarda `[{ mediaUlid, patientPresence, consentUlids }]`, **sem nomes** (CFM-D11).
 */
export const postComplianceChecks = pgTable(
  'post_compliance_checks',
  {
    id: primaryId(),
    ulid: ulidColumn(),
    clientId: bigintRef('client_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    postId: bigintRef('post_id')
      .notNull()
      .references(() => posts.id, { onDelete: 'cascade' }),
    postVersion: integer('post_version').notNull(),
    status: text('status', { enum: ComplianceCheckStatus.values })
      .notNull()
      .default(ComplianceCheckStatus.Draft),
    /** SHA-256 do conteúdo conferido (CFM-D7). */
    contentSha256: text('content_sha256').notNull(),
    /** Foto da regra de identificação do cliente no momento. */
    identificationPlacement: text('identification_placement', {
      enum: IdentificationPlacement.values,
    }).notNull(),
    /** Respostas (schema v1, `src/shared/schemas/compliance.ts`, trilha C2). */
    answers: jsonb('answers').$type<Record<string, unknown>>().notNull(),
    /** Termos de atenção achados na confirmação. */
    detectedTerms: jsonb('detected_terms').$type<unknown[]>().notNull().default(sql`'[]'::jsonb`),
    mediaSnapshot: jsonb('media_snapshot').$type<unknown[]>().notNull().default(sql`'[]'::jsonb`),
    confirmedBy: bigintRef('confirmed_by').references(() => users.id, { onDelete: 'set null' }),
    /** Foto do nome de quem confirmou (a conta pode sumir). */
    confirmedByName: text('confirmed_by_name'),
    confirmedAt: timestamptz('confirmed_at'),
    createdBy: bigintRef('created_by').references(() => users.id, { onDelete: 'set null' }),
    ...timestamps(),
  },
  (t) => [
    enumCheck('post_compliance_checks', t.status, ComplianceCheckStatus.values),
    enumCheck('post_compliance_checks', t.identificationPlacement, IdentificationPlacement.values),
    check('post_compliance_checks_version_check', sql`${t.postVersion} >= 1`),
    check(
      'post_compliance_checks_confirmed_pair_check',
      sql`(${t.status} = 'confirmed') = (${t.confirmedAt} is not null and ${t.confirmedByName} is not null)`,
    ),
    // Um rascunho por post: duas abas salvando ao mesmo tempo não abrem dois.
    uniqueIndex('post_compliance_checks_one_draft_unique')
      .on(t.postId)
      .where(sql`${t.status} = 'draft'`),
    index('post_compliance_checks_post_id_created_at_index').on(t.postId, t.createdAt),
    index('post_compliance_checks_client_id_index').on(t.clientId),
    index('post_compliance_checks_confirmed_by_index').on(t.confirmedBy),
    index('post_compliance_checks_created_by_index').on(t.createdBy),
  ],
);
