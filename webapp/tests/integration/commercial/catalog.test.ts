import { eq, isNull } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { getDb } from '@/server/db/client';
import { activityLog, MorphType, serviceCatalogItems } from '@/server/db/schema';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '@/server/lib/errors';
import {
  archiveCatalogItem,
  createCatalogItem,
  seedSuggestedCatalog,
  updateCatalogItem,
} from '@/server/modules/commercial/actions/catalog';
import { catalogItemForm, listCatalog } from '@/server/modules/commercial/queries/catalog';
import { BillingKind, RoleName, ServiceUnit } from '@/shared/enums';
import { suggestedCatalog } from '@/shared/rules/commercial/catalog';
import { defaultLicenseTerms } from '@/shared/rules/commercial/license';
import { COMMERCIAL_MESSAGES } from '@/shared/rules/commercial/messages';
import { COMMERCIAL_SCREEN_MESSAGES } from '@/shared/rules/commercial/screens';
import { formatBrl } from '@/shared/rules/money';
import { contextFor } from '../../helpers/auth';
import { createCatalogItem as createCatalogRow } from '../../helpers/commercial';
import { resetDb } from '../../helpers/db';
import { createUser } from '../../helpers/factories';

/**
 * Catálogo de serviços (ESPEC-FASES-2-4, G.2.1, item 3, e G.5.2; passo C4): só owner/admin
 * cadastra, o nome é único entre os ativos (422 com o texto da tela), a trava otimista responde
 * 409, arquivar tira da lista ativa e o catálogo sugerido é idempotente.
 */

beforeEach(async () => {
  await resetDb();
});

function serviceInput(overrides: Record<string, unknown> = {}) {
  return {
    name: 'Diária de foto',
    description: 'Até 8 horas de captação, fotógrafo e assistente.',
    unit: ServiceUnit.Diaria,
    unitLabel: 'não usado',
    defaultPrice: '2.500,00',
    billing: BillingKind.Once,
    includedRevisionRounds: '2',
    deliveryBusinessDays: '10',
    ...overrides,
  };
}

async function expectRejects<T extends Error>(
  promise: Promise<unknown>,
  kind: new (...args: never[]) => T,
): Promise<T> {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(kind);
  return error as T;
}

describe('catálogo de serviços', () => {
  it('owner cadastra: preço em centavos, posição, auditoria e a mensagem da tela', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const ctx = await contextFor(owner);
    const { item, message } = await createCatalogItem(ctx, serviceInput());
    expect(message).toBe(COMMERCIAL_MESSAGES.catalog.saved);
    expect(item.defaultPriceCents).toBe(250_000);
    expect(item.unitLabel).toBeNull();
    expect(item.licenseDefaults).toBeNull();
    expect(item.createdBy).toBe(owner.id);
    expect(item.position).toBe(1);
    const second = await createCatalogItem(ctx, serviceInput({ name: 'Meia-diária' }));
    expect(second.item.position).toBe(2);
    const audits = await getDb()
      .select()
      .from(activityLog)
      .where(eq(activityLog.subjectType, MorphType.ServiceCatalogItem));
    expect(audits.filter((entry) => entry.event === 'created')).toHaveLength(2);

    const list = await listCatalog(ctx);
    expect(list.canManage).toBe(true);
    expect(list.activeTotal).toBe(2);
    expect(list.rows.map((row) => row.name)).toEqual(['Diária de foto', 'Meia-diária']);
    expect(list.rows[0]?.priceLabel).toBe(`${formatBrl(250_000)} por diária`);
  });

  it('nome repetido entre os ativos (sem diferença de maiúsculas) → 422 no campo nome', async () => {
    const admin = await createUser({ role: RoleName.Admin });
    const ctx = await contextFor(admin);
    await createCatalogItem(ctx, serviceInput());
    const error = await expectRejects(
      createCatalogItem(ctx, serviceInput({ name: '  diária DE foto ' })),
      ValidationError,
    );
    expect(error.fieldErrors.name).toEqual([COMMERCIAL_MESSAGES.catalog.duplicateName]);
  });

  it('unidade "Outro" guarda o rótulo livre; "Licença de uso" ganha a licença recomendada', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const ctx = await contextFor(owner);
    const custom = await createCatalogItem(
      ctx,
      serviceInput({ name: 'Drone', unit: ServiceUnit.Outro, unitLabel: 'voo' }),
    );
    expect(custom.item.unitLabel).toBe('voo');
    const license = await createCatalogItem(
      ctx,
      serviceInput({ name: 'Licença', unit: ServiceUnit.LicencaUso, defaultPrice: '0' }),
    );
    expect(license.item.licenseDefaults).toEqual(defaultLicenseTerms());
    const form = await catalogItemForm(ctx, custom.item.ulid);
    expect(form.fields.unitLabel).toBe('voo');
    expect(form.fields.defaultPrice).toBe('2500,00');
  });

  it('gestor vê o catálogo, mas não cadastra, edita, arquiva nem usa o sugerido; criador não vê', async () => {
    const gestor = await createUser({ role: RoleName.Gestor });
    const criador = await createUser({ role: RoleName.Criador });
    const item = await createCatalogRow();
    const ctx = await contextFor(gestor);
    const list = await listCatalog(ctx);
    expect(list.canManage).toBe(false);
    expect((await catalogItemForm(ctx, item.ulid)).canManage).toBe(false);
    await expectRejects(createCatalogItem(ctx, serviceInput()), ForbiddenError);
    await expectRejects(
      updateCatalogItem(ctx, { ...serviceInput(), itemUlid: item.ulid, lockVersion: 0 }),
      ForbiddenError,
    );
    await expectRejects(
      archiveCatalogItem(ctx, { itemUlid: item.ulid, lockVersion: 0 }),
      ForbiddenError,
    );
    await expectRejects(seedSuggestedCatalog(ctx), ForbiddenError);
    await expectRejects(listCatalog(await contextFor(criador)), ForbiddenError);
  });

  it('editar confere a versão lida (409) e o nome repetido com outro serviço (422)', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const ctx = await contextFor(owner);
    const { item } = await createCatalogItem(ctx, serviceInput());
    await createCatalogItem(ctx, serviceInput({ name: 'Reels editado' }));
    const updated = await updateCatalogItem(ctx, {
      ...serviceInput({ defaultPrice: '2.800,00' }),
      itemUlid: item.ulid,
      lockVersion: item.lockVersion,
    });
    expect(updated.item.defaultPriceCents).toBe(280_000);
    expect(updated.item.lockVersion).toBe(item.lockVersion + 1);
    const stale = await expectRejects(
      updateCatalogItem(ctx, {
        ...serviceInput(),
        itemUlid: item.ulid,
        lockVersion: item.lockVersion,
      }),
      ConflictError,
    );
    expect(stale.message).toBe(COMMERCIAL_MESSAGES.catalog.conflict);
    const duplicate = await expectRejects(
      updateCatalogItem(ctx, {
        ...serviceInput({ name: 'reels editado' }),
        itemUlid: item.ulid,
        lockVersion: updated.item.lockVersion,
      }),
      ValidationError,
    );
    expect(duplicate.fieldErrors.name).toEqual([COMMERCIAL_MESSAGES.catalog.duplicateName]);
    // Manter o próprio nome não é repetido.
    await updateCatalogItem(ctx, {
      ...serviceInput({ description: 'Nova descrição.' }),
      itemUlid: item.ulid,
      lockVersion: updated.item.lockVersion,
    });
  });

  it('arquivar tira da lista ativa, libera o nome e é idempotente; ULID torto → 404', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const ctx = await contextFor(owner);
    const { item } = await createCatalogItem(ctx, serviceInput());
    const result = await archiveCatalogItem(ctx, { itemUlid: item.ulid, lockVersion: 0 });
    expect(result.message).toBe(COMMERCIAL_MESSAGES.catalog.archived);
    await archiveCatalogItem(ctx, { itemUlid: item.ulid, lockVersion: 0 });
    expect((await listCatalog(ctx)).rows).toHaveLength(0);
    const archived = await listCatalog(ctx, { filter: { kind: 'archived' } });
    expect(archived.rows.map((row) => row.name)).toEqual(['Diária de foto']);
    expect(archived.rows[0]?.archived).toBe(true);
    expect((await catalogItemForm(ctx, item.ulid)).canManage).toBe(false);
    await createCatalogItem(ctx, serviceInput());
    await expectRejects(catalogItemForm(ctx, 'nao-e-ulid'), NotFoundError);
  });

  it('o catálogo sugerido entra uma vez só, com preço zero, e respeita o que já existe', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const ctx = await contextFor(owner);
    await createCatalogItem(ctx, serviceInput({ name: 'DIÁRIA DE FOTO' }));
    const first = await seedSuggestedCatalog(ctx);
    expect(first.created).toBe(suggestedCatalog().length - 1);
    expect(first.message).toBe(COMMERCIAL_SCREEN_MESSAGES.catalog.seeded(first.created));
    const again = await seedSuggestedCatalog(ctx);
    expect(again.created).toBe(0);
    expect(again.message).toBe(COMMERCIAL_SCREEN_MESSAGES.catalog.seedNothing);
    const active = await getDb()
      .select()
      .from(serviceCatalogItems)
      .where(isNull(serviceCatalogItems.archivedAt));
    expect(active).toHaveLength(suggestedCatalog().length);
    const monthly = active.find((row) => row.name === 'Pacote mensal de social');
    expect(monthly?.billing).toBe(BillingKind.Monthly);
    expect(monthly?.defaultPriceCents).toBe(0);
    const license = active.find((row) => row.unit === ServiceUnit.LicencaUso);
    expect(license?.licenseDefaults).toEqual(defaultLicenseTerms());
  });

  it('dois "Usar catálogo sugerido" ao mesmo tempo não duplicam', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const ctx = await contextFor(owner);
    const results = await Promise.allSettled([
      seedSuggestedCatalog(ctx),
      seedSuggestedCatalog(ctx),
    ]);
    const created = results
      .filter((result) => result.status === 'fulfilled')
      .reduce((sum, result) => sum + (result.status === 'fulfilled' ? result.value.created : 0), 0);
    expect(created).toBe(suggestedCatalog().length);
    const rows = await getDb().select().from(serviceCatalogItems);
    expect(rows).toHaveLength(suggestedCatalog().length);
  });
});
