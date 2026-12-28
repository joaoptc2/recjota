import 'server-only';
import { and, count, desc, eq, inArray, isNull, like, type SQL, sql } from 'drizzle-orm';
import { clampPage, totalPagesFor } from '@/components/ui/pagination-logic';
import { getCurrentUser } from '@/server/auth/current-user';
import { buildRequestContext, type RequestContext } from '@/server/authz/context';
import { clientPolicy, mediaAssetPolicy } from '@/server/authz/policies';
import { assertCan, isAgency } from '@/server/authz/policy';
import { tenantScope } from '@/server/authz/tenancy';
import { getDb } from '@/server/db/client';
import { mediaAssets } from '@/server/db/schema';
import { type ActionResult, actionFailure } from '@/server/lib/action-result';
import { ForbiddenError } from '@/server/lib/errors';
import { isUlid } from '@/server/lib/ulid';
import { findClientByUlid } from '@/server/modules/clients/queries';
import { toComposerMedia } from '@/server/modules/posts/queries';
import type { MediaPickerPage } from '@/shared/posts-view';
import { MEDIA_PAGE_SIZE, parseMediaSearch, parseMediaTypeFilter } from '@/shared/rules/media';
import { ACCENTED, escapeLike, foldForSearch, MEDIA_MESSAGES, UNACCENTED } from './rules';

/**
 * Biblioteca em modo seleção, dentro do composer (MIDIA-033, MIDIA-038,
 * TELAS-143): as mídias do cliente do post, mais recentes primeiro, 24 por
 * página, com a mesma busca (sem diferenciar maiúsculas nem acentos) e o
 * mesmo filtro de tipo da biblioteca. Exige `view` no cliente e
 * `media.view` nele (cliente alheio → 403). Com `ids`, devolve só aquelas
 * mídias, na ordem pedida (a mídia recém-enviada, para entrar já escolhida).
 */
export async function getMediaPickerPage(
  ctx: RequestContext,
  params: URLSearchParams,
): Promise<MediaPickerPage> {
  if (!isAgency(ctx)) {
    throw new ForbiddenError();
  }
  // O seletor do composer exige Calendário e posts (ESPEC-FASE-5, P-D6), não a Biblioteca.
  assertCan(ctx, mediaAssetPolicy, 'pick');
  const client = await findClientByUlid(params.get('cliente') ?? '');
  assertCan(ctx, clientPolicy, 'view', client);
  assertCan(ctx, mediaAssetPolicy, 'view', { clientId: client.id });
  const db = getDb();
  const base: SQL[] = [
    tenantScope(ctx, mediaAssets.clientId),
    eq(mediaAssets.clientId, client.id),
    isNull(mediaAssets.deletedAt),
  ];

  const ids = params
    .getAll('ids')
    .flatMap((value) => value.split(','))
    .filter((value) => isUlid(value))
    .slice(0, 50);
  if (ids.length > 0) {
    const rows = await db
      .select()
      .from(mediaAssets)
      .where(and(...base, inArray(mediaAssets.ulid, ids)));
    const byUlid = new Map(rows.map((row) => [row.ulid, row]));
    const items = ids
      .map((ulid) => byUlid.get(ulid))
      .filter((row) => row !== undefined)
      .map(toComposerMedia);
    return { items, page: 1, totalPages: 1, totalItems: items.length };
  }

  const search = parseMediaSearch(params.get('busca'));
  const type = parseMediaTypeFilter(params.get('tipo'));
  const conditions = [...base];
  if (search !== '') {
    const pattern = `%${escapeLike(foldForSearch(search))}%`;
    conditions.push(
      sql`translate(lower(${mediaAssets.filename} collate "und-x-icu"), ${ACCENTED}, ${UNACCENTED}) like ${pattern}`,
    );
  }
  if (type === 'imagem') {
    conditions.push(like(mediaAssets.mimeType, 'image/%'));
  } else if (type === 'video') {
    conditions.push(like(mediaAssets.mimeType, 'video/%'));
  }
  const where = and(...conditions);
  const [{ total } = { total: 0 }] = await db
    .select({ total: count() })
    .from(mediaAssets)
    .where(where);
  const totalPages = totalPagesFor(total, MEDIA_PAGE_SIZE);
  const page = clampPage(params.get('pagina') ?? undefined, totalPages);
  const rows = await db
    .select()
    .from(mediaAssets)
    .where(where)
    .orderBy(desc(mediaAssets.createdAt), desc(mediaAssets.id))
    .limit(MEDIA_PAGE_SIZE)
    .offset((page - 1) * MEDIA_PAGE_SIZE);
  return { items: rows.map(toComposerMedia), page, totalPages, totalItems: total };
}

/**
 * `GET /api/midia/selecao?cliente=<ulid>&busca=&tipo=&pagina=&ids=`: sem
 * sessão → 401 com a mensagem (é JSON, não a tela de login); o resto pelo
 * `ActionResult`.
 */
export async function mediaPickerRequest(request: Request): Promise<ActionResult<MediaPickerPage>> {
  try {
    const user = await getCurrentUser();
    if (user === null) {
      return { ok: false, message: MEDIA_MESSAGES.sessionExpired, errors: {}, status: 401 };
    }
    const ctx = await buildRequestContext(user);
    return { ok: true, data: await getMediaPickerPage(ctx, new URL(request.url).searchParams) };
  } catch (error) {
    return actionFailure(error);
  }
}
