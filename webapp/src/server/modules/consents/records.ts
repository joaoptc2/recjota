import 'server-only';
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { type DbOrTx, getDb } from '@/server/db/client';
import {
  clientComplianceProfiles,
  clients,
  imageConsentMedia,
  imageConsents,
  mediaAssets,
  postMedia,
  posts,
} from '@/server/db/schema';
import { decryptSecret } from '@/server/lib/crypto';
import { NotFoundError } from '@/server/lib/errors';
import { isUlid } from '@/server/lib/ulid';
import { displayTimezone } from '@/server/modules/clients/queries';
import { ComplianceArea, type PatientPresence } from '@/shared/enums';
import { localDateIn } from '@/shared/rules/agency-time';
import {
  CONSENT_MESSAGES,
  type ConsentFacts,
  type ConsentStatus,
  consentStatus,
  type MediaCoverage,
  mediaConsentCoverage,
} from '@/shared/rules/consents';

/**
 * Leituras e travas dos termos de imagem (ESPEC-FASE-5, CFM-D9 a CFM-D15; trilha C1). Termo por
 * ULID sem escopo de tenant (a policy responde 403 para o termo de outro cliente); listas sempre
 * pelo `tenantScope` de quem chama. Os nomes ficam cifrados e só são decifrados para quem tem
 * `consents.view` (a decisão é de quem chama: `decryptConsentNames`).
 *
 * Ordem das travas (A.8): `posts → media_assets → image_consents → image_consent_media`;
 * `image_consent_post_takedowns` nunca é travada (o papel de runtime não tem UPDATE nela).
 */

export type ImageConsentRow = typeof imageConsents.$inferSelect;

/** Termo por ULID, sem escopo de tenant. ULID malformado ou inexistente → 404. */
export async function findConsentByUlid(
  ulid: string,
  db: DbOrTx = getDb(),
): Promise<ImageConsentRow> {
  if (!isUlid(ulid)) {
    throw new NotFoundError(CONSENT_MESSAGES.notFound);
  }
  const [consent] = await db
    .select()
    .from(imageConsents)
    .where(eq(imageConsents.ulid, ulid))
    .limit(1);
  if (consent === undefined) {
    throw new NotFoundError(CONSENT_MESSAGES.notFound);
  }
  return consent;
}

/** Termo travado (`FOR UPDATE`) por id; sumiu no meio (cliente excluído, termo excluído) → 404. */
export async function lockConsentById(tx: DbOrTx, id: number): Promise<ImageConsentRow> {
  const [consent] = await tx
    .select()
    .from(imageConsents)
    .where(eq(imageConsents.id, id))
    .limit(1)
    .for('update');
  if (consent === undefined) {
    throw new NotFoundError(CONSENT_MESSAGES.notFound);
  }
  return consent;
}

/** O que a situação precisa (sem nome). */
export function consentFactsOf(
  row: Pick<ImageConsentRow, 'revokedAt' | 'filePath' | 'validUntil'>,
): ConsentFacts {
  return { revokedAt: row.revokedAt, hasFile: row.filePath !== null, validUntil: row.validUntil };
}

/** Situação do termo hoje, no fuso do cliente. */
export function statusOf(
  row: Pick<ImageConsentRow, 'revokedAt' | 'filePath' | 'validUntil'>,
  today: string,
): ConsentStatus {
  return consentStatus(consentFactsOf(row), today);
}

/** O que a auditoria leva do termo: nunca nome nem finalidade (C.7). */
export function consentAuditRow(row: ImageConsentRow): Record<string, unknown> {
  return {
    subjectKind: row.subjectKind,
    subjectIsMinor: row.subjectIsMinor,
    channels: row.channels,
    signedOn: row.signedOn,
    validUntil: row.validUntil,
    revokedAt: row.revokedAt,
    hasFile: row.filePath !== null,
  };
}

/** Nomes decifrados (só para quem tem `consents.view`). Payload ilegível → "indisponível". */
export function decryptConsentNames(row: ImageConsentRow): {
  subjectName: string;
  guardianName: string | null;
} {
  const safe = (payload: string | null): string | null => {
    if (payload === null) {
      return null;
    }
    try {
      return decryptSecret(payload);
    } catch {
      return 'indisponível';
    }
  };
  return {
    subjectName: safe(row.subjectNameEncrypted) ?? 'indisponível',
    guardianName: safe(row.guardianNameEncrypted),
  };
}

export interface ClientBasics {
  id: number;
  ulid: string;
  name: string;
  timezone: string;
  archived: boolean;
  medical: boolean;
}

/** Cliente do termo (também o arquivado), com o fuso de exibição e se é da área médica. */
export async function clientBasicsOf(db: DbOrTx, clientId: number): Promise<ClientBasics | null> {
  const [row] = await db
    .select({
      id: clients.id,
      ulid: clients.ulid,
      name: clients.name,
      timezone: clients.timezone,
      deletedAt: clients.deletedAt,
      area: clientComplianceProfiles.area,
    })
    .from(clients)
    .leftJoin(clientComplianceProfiles, eq(clientComplianceProfiles.clientId, clients.id))
    .where(eq(clients.id, clientId))
    .limit(1);
  if (row === undefined) {
    return null;
  }
  return {
    id: row.id,
    ulid: row.ulid,
    name: row.name,
    timezone: displayTimezone(row.timezone),
    archived: row.deletedAt !== null,
    medical: row.area === ComplianceArea.Medical,
  };
}

/** "Hoje" (`AAAA-MM-DD`) no fuso do cliente. */
export function clientToday(client: Pick<ClientBasics, 'timezone'>, now: Date): string {
  return localDateIn(now, client.timezone);
}

export interface PostUsingMedia {
  id: number;
  ulid: string;
  status: PostRow['status'];
}

type PostRow = typeof posts.$inferSelect;

/** Posts (não excluídos) que usam alguma das mídias, por id, sem trava. */
export async function postIdsUsingMedia(
  db: DbOrTx,
  mediaIds: readonly number[],
): Promise<number[]> {
  if (mediaIds.length === 0) {
    return [];
  }
  const rows = await db
    .selectDistinct({ id: posts.id })
    .from(postMedia)
    .innerJoin(posts, and(eq(posts.id, postMedia.postId), isNull(posts.deletedAt)))
    .where(inArray(postMedia.mediaAssetId, [...mediaIds]))
    .orderBy(asc(posts.id));
  return rows.map((row) => row.id);
}

/** Mídias (não excluídas) ligadas ao termo, por id crescente. */
export async function mediaIdsOfConsent(db: DbOrTx, consentId: number): Promise<number[]> {
  const rows = await db
    .select({ id: imageConsentMedia.mediaAssetId })
    .from(imageConsentMedia)
    .where(eq(imageConsentMedia.imageConsentId, consentId))
    .orderBy(asc(imageConsentMedia.mediaAssetId));
  return rows.map((row) => row.id);
}

/** Trava posts por id crescente (`FOR UPDATE`) e devolve as linhas (as excluídas no meio saem). */
export async function lockPosts(tx: DbOrTx, ids: readonly number[]): Promise<PostRow[]> {
  if (ids.length === 0) {
    return [];
  }
  return tx
    .select()
    .from(posts)
    .where(and(inArray(posts.id, [...ids]), isNull(posts.deletedAt)))
    .orderBy(asc(posts.id))
    .for('update');
}

export type MediaRow = typeof mediaAssets.$inferSelect;

/** Trava mídias por id crescente (`FOR UPDATE`); as excluídas também (o termo continua como prova). */
export async function lockMedia(tx: DbOrTx, ids: readonly number[]): Promise<MediaRow[]> {
  if (ids.length === 0) {
    return [];
  }
  return tx
    .select()
    .from(mediaAssets)
    .where(inArray(mediaAssets.id, [...ids]))
    .orderBy(asc(mediaAssets.id))
    .for('update');
}

export interface LinkedConsentFacts extends ConsentFacts {
  consentId: number;
  mediaAssetId: number;
}

/** Os termos ligados a cada mídia (fatos da situação, sem nome). */
export async function linkedConsentsOfMedia(
  db: DbOrTx,
  mediaIds: readonly number[],
  options: { forShare?: boolean } = {},
): Promise<Map<number, LinkedConsentFacts[]>> {
  const byMedia = new Map<number, LinkedConsentFacts[]>();
  if (mediaIds.length === 0) {
    return byMedia;
  }
  const query = db
    .select({
      consentId: imageConsents.id,
      mediaAssetId: imageConsentMedia.mediaAssetId,
      revokedAt: imageConsents.revokedAt,
      filePath: imageConsents.filePath,
      validUntil: imageConsents.validUntil,
    })
    .from(imageConsentMedia)
    .innerJoin(imageConsents, eq(imageConsents.id, imageConsentMedia.imageConsentId))
    .where(inArray(imageConsentMedia.mediaAssetId, [...mediaIds]))
    .orderBy(asc(imageConsents.id));
  // `FOR SHARE OF image_consents`: a revogação (FOR UPDATE do termo) espera esta leitura.
  const rows = options.forShare ? await query.for('share', { of: imageConsents }) : await query;
  for (const row of rows) {
    const list = byMedia.get(row.mediaAssetId) ?? [];
    list.push({
      consentId: row.consentId,
      mediaAssetId: row.mediaAssetId,
      revokedAt: row.revokedAt,
      hasFile: row.filePath !== null,
      validUntil: row.validUntil,
    });
    byMedia.set(row.mediaAssetId, list);
  }
  return byMedia;
}

/** Cobertura de cada mídia no dia (CFM-D10). */
export function coverageOf(
  presence: PatientPresence,
  consents: readonly ConsentFacts[] | undefined,
  onDate: string,
): MediaCoverage {
  return mediaConsentCoverage(presence, consents ?? [], onDate);
}

/** Quantos posts publicados (não excluídos) usam as mídias do termo e ainda não foram retirados. */
export async function pendingTakedownPostIds(db: DbOrTx, consentId: number): Promise<number[]> {
  const rows = await db.execute<{ id: number }>(sql`
    select distinct p.id
      from image_consent_media icm
      join post_media pm on pm.media_asset_id = icm.media_asset_id
      join posts p on p.id = pm.post_id and p.deleted_at is null and p.status = 'published'
     where icm.image_consent_id = ${consentId}
       and not exists (
         select 1 from image_consent_post_takedowns t
          where t.image_consent_id = icm.image_consent_id and t.post_id = p.id
       )
     order by p.id
  `);
  return rows.rows.map((row) => Number(row.id));
}

export interface PostMediaCoverage {
  mediaId: number;
  ulid: string;
  filename: string;
  presence: PatientPresence;
  coverage: MediaCoverage;
}

/**
 * Cobertura de cada mídia do post no dia `today` (fuso do cliente), na ordem do post. Com
 * `lock`, trava as mídias em `FOR SHARE` e os termos ligados em `FOR SHARE` (o post já travado
 * por quem chama: posts → mídias → termos, A.8); a revogação e o desligamento esperam.
 */
export async function postMediaCoverage(
  tx: DbOrTx,
  postId: number,
  today: string,
  options: { lock?: boolean } = {},
): Promise<PostMediaCoverage[]> {
  const query = tx
    .select({
      mediaId: mediaAssets.id,
      ulid: mediaAssets.ulid,
      filename: mediaAssets.filename,
      presence: mediaAssets.patientPresence,
    })
    .from(postMedia)
    .innerJoin(mediaAssets, eq(mediaAssets.id, postMedia.mediaAssetId))
    .where(eq(postMedia.postId, postId))
    .orderBy(asc(postMedia.position), asc(postMedia.id));
  const rows = options.lock ? await query.for('share', { of: mediaAssets }) : await query;
  if (rows.length === 0) {
    return [];
  }
  const linked = await linkedConsentsOfMedia(
    tx,
    rows.map((row) => row.mediaId),
    { forShare: options.lock === true },
  );
  return rows.map((row) => ({
    ...row,
    coverage: coverageOf(row.presence, linked.get(row.mediaId), today),
  }));
}
