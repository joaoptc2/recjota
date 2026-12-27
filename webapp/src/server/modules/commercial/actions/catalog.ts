import 'server-only';
import { and, eq, isNull, ne, sql } from 'drizzle-orm';
import { auditWebappChange } from '@/server/audit/webapp';
import { type RequestContext, requireContextUser } from '@/server/authz/context';
import { serviceCatalogItemPolicy } from '@/server/authz/policies';
import { assertCan } from '@/server/authz/policy';
import { type DbOrTx, withTransaction } from '@/server/db/client';
import { serviceCatalogItems } from '@/server/db/schema';
import { ConflictError, ValidationError } from '@/server/lib/errors';
import { parseInput } from '@/server/lib/validation';
import { ServiceUnit } from '@/shared/enums';
import { missingSuggestedItems } from '@/shared/rules/commercial/catalog';
import { defaultLicenseTerms } from '@/shared/rules/commercial/license';
import { COMMERCIAL_MESSAGES } from '@/shared/rules/commercial/messages';
import { COMMERCIAL_SCREEN_MESSAGES } from '@/shared/rules/commercial/screens';
import {
  type CatalogItemCreateData,
  catalogItemArchiveSchema,
  catalogItemCreateSchema,
  catalogItemUpdateSchema,
} from '@/shared/schemas/commercial';
import { type CatalogItemRow, findCatalogItemByUlid } from '../lead-records';

/**
 * Catálogo de serviços (ESPEC-FASES-2-4, G.2.1, item 3, e G.5.2): "Salvar serviço", "Arquivar" e
 * "Usar catálogo sugerido". Autoriza `serviceCatalogItemPolicy` (`commercial.configure`: owner e
 * admin). O serviço nunca se apaga: os orçamentos guardam a cópia do item, e o arquivado some de
 * "Adicionar do catálogo". Nome repetido entre os ativos → 422 no campo (índice único
 * `lower(name) where archived_at is null`, conferido antes e também pela violação do índice).
 * A licença padrão só vale na unidade "Licença de uso" (sem os campos, a licença recomendada).
 */

function isUniqueViolation(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current; depth++) {
    if ((current as { code?: unknown }).code === '23505') {
      return true;
    }
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

function duplicateName(): ValidationError {
  return ValidationError.field('name', COMMERCIAL_MESSAGES.catalog.duplicateName);
}

/** Corre o trabalho e traduz a violação do índice único do nome (corrida) em 422. */
async function withNameGuard<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw duplicateName();
    }
    throw error;
  }
}

async function assertNameFree(db: DbOrTx, name: string, exceptId?: number): Promise<void> {
  const [taken] = await db
    .select({ id: serviceCatalogItems.id })
    .from(serviceCatalogItems)
    .where(
      and(
        sql`lower(${serviceCatalogItems.name}) = lower(${name})`,
        isNull(serviceCatalogItems.archivedAt),
        exceptId === undefined ? undefined : ne(serviceCatalogItems.id, exceptId),
      ),
    )
    .limit(1);
  if (taken !== undefined) {
    throw duplicateName();
  }
}

function columnsOf(data: CatalogItemCreateData) {
  return {
    name: data.name,
    description: data.description,
    unit: data.unit,
    unitLabel: data.unit === ServiceUnit.Outro ? data.unitLabel : null,
    defaultPriceCents: data.defaultPrice,
    billing: data.billing,
    includedRevisionRounds: data.includedRevisionRounds,
    deliveryBusinessDays: data.deliveryBusinessDays,
    licenseDefaults:
      data.unit === ServiceUnit.LicencaUso ? (data.licenseDefaults ?? defaultLicenseTerms()) : null,
    // G5-D1/D2: só o "Pacote de fotos" leva fotos incluídas e preço da extra (o Zod já zera nas
    // outras unidades; o CHECK `service_catalog_items_photo_package_check` confere de novo).
    photosIncluded: data.unit === ServiceUnit.PacoteFotos ? data.photosIncluded : null,
    extraPhotoCents: data.unit === ServiceUnit.PacoteFotos ? data.extraPhotoCents : null,
  };
}

async function nextPosition(db: DbOrTx): Promise<number> {
  const result = await db.execute<{ next: number | string }>(
    sql`select coalesce(max(position), 0) + 1 as next from service_catalog_items`,
  );
  return Number(result.rows[0]?.next ?? 1);
}

/** "Cadastrar serviço" → "Salvar serviço". */
export async function createCatalogItem(
  ctx: RequestContext,
  input: unknown,
): Promise<{ item: CatalogItemRow; message: string }> {
  assertCan(ctx, serviceCatalogItemPolicy, 'create');
  const actor = requireContextUser(ctx);
  const data = parseInput(catalogItemCreateSchema, input);
  const item = await withNameGuard(() =>
    withTransaction(async (tx) => {
      await assertNameFree(tx, data.name);
      const [created] = await tx
        .insert(serviceCatalogItems)
        .values({ ...columnsOf(data), position: await nextPosition(tx), createdBy: actor.id })
        .returning();
      if (created === undefined) {
        throw new Error('Não foi possível gravar o serviço.');
      }
      await auditWebappChange(tx, {
        model: 'ServiceCatalogItem',
        event: 'created',
        subjectId: created.id,
        clientId: null,
        after: created,
        causer: ctx,
      });
      return created;
    }),
  );
  return { item, message: COMMERCIAL_MESSAGES.catalog.saved };
}

/** Edição do serviço, com a versão lida (trava otimista). */
export async function updateCatalogItem(
  ctx: RequestContext,
  input: unknown,
): Promise<{ item: CatalogItemRow; message: string }> {
  const data = parseInput(catalogItemUpdateSchema, input);
  const found = await findCatalogItemByUlid(data.itemUlid);
  assertCan(ctx, serviceCatalogItemPolicy, 'update', found);
  const item = await withNameGuard(() =>
    withTransaction(async (tx) => {
      const before = await findCatalogItemByUlid(data.itemUlid, tx, { forUpdate: true });
      if (before.lockVersion !== data.lockVersion) {
        throw new ConflictError(COMMERCIAL_MESSAGES.catalog.conflict);
      }
      if (before.archivedAt === null) {
        await assertNameFree(tx, data.name, before.id);
      }
      const [after] = await tx
        .update(serviceCatalogItems)
        .set(columnsOf(data))
        .where(eq(serviceCatalogItems.id, before.id))
        .returning();
      if (after === undefined) {
        throw new Error('Não foi possível gravar o serviço.');
      }
      await auditWebappChange(tx, {
        model: 'ServiceCatalogItem',
        event: 'updated',
        subjectId: after.id,
        clientId: null,
        before,
        after,
        causer: ctx,
      });
      return after;
    }),
  );
  return { item, message: COMMERCIAL_MESSAGES.catalog.saved };
}

/** "Arquivar": some de "Adicionar do catálogo"; os orçamentos que já o usam não mudam. */
export async function archiveCatalogItem(
  ctx: RequestContext,
  input: unknown,
): Promise<{ message: string }> {
  const data = parseInput(catalogItemArchiveSchema, input);
  const found = await findCatalogItemByUlid(data.itemUlid);
  assertCan(ctx, serviceCatalogItemPolicy, 'delete', found);
  await withTransaction(async (tx) => {
    const before = await findCatalogItemByUlid(data.itemUlid, tx, { forUpdate: true });
    if (before.archivedAt !== null) {
      return;
    }
    if (before.lockVersion !== data.lockVersion) {
      throw new ConflictError(COMMERCIAL_MESSAGES.catalog.conflict);
    }
    const [after] = await tx
      .update(serviceCatalogItems)
      .set({ archivedAt: sql`now()` })
      .where(eq(serviceCatalogItems.id, before.id))
      .returning();
    await auditWebappChange(tx, {
      model: 'ServiceCatalogItem',
      event: 'updated',
      subjectId: before.id,
      clientId: null,
      before,
      after: after ?? null,
      causer: ctx,
    });
  });
  return { message: COMMERCIAL_MESSAGES.catalog.archived };
}

/**
 * "Usar catálogo sugerido": os sete serviços de G.2.1 que ainda não estão entre os ativos (pelo
 * nome, sem diferença de maiúsculas), com preço R$ 0,00 para a agência pôr o seu. Idempotente:
 * duas chamadas seguidas (ou simultâneas: `ON CONFLICT DO NOTHING` no índice do nome) não
 * duplicam nada.
 */
export async function seedSuggestedCatalog(
  ctx: RequestContext,
): Promise<{ created: number; message: string }> {
  assertCan(ctx, serviceCatalogItemPolicy, 'create');
  const actor = requireContextUser(ctx);
  const created = await withTransaction(async (tx) => {
    const existing = await tx
      .select({ name: serviceCatalogItems.name })
      .from(serviceCatalogItems)
      .where(isNull(serviceCatalogItems.archivedAt));
    const missing = missingSuggestedItems(existing.map((row) => row.name));
    if (missing.length === 0) {
      return [];
    }
    let position = await nextPosition(tx);
    const rows = await tx
      .insert(serviceCatalogItems)
      .values(
        missing.map((candidate) => ({
          ...candidate,
          position: position++,
          createdBy: actor.id,
        })),
      )
      .onConflictDoNothing()
      .returning();
    for (const row of rows) {
      await auditWebappChange(tx, {
        model: 'ServiceCatalogItem',
        event: 'created',
        subjectId: row.id,
        clientId: null,
        after: row,
        causer: ctx,
      });
    }
    return rows;
  });
  return {
    created: created.length,
    message:
      created.length === 0
        ? COMMERCIAL_SCREEN_MESSAGES.catalog.seedNothing
        : COMMERCIAL_SCREEN_MESSAGES.catalog.seeded(created.length),
  };
}
