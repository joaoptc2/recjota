import 'server-only';
import { and, asc, count, desc, eq, isNotNull, isNull, type SQL, sql } from 'drizzle-orm';
import { clampPage, totalPagesFor } from '@/components/ui/pagination-logic';
import type { RequestContext } from '@/server/authz/context';
import { serviceCatalogItemPolicy } from '@/server/authz/policies';
import { assertCan, can } from '@/server/authz/policy';
import { getDb } from '@/server/db/client';
import { serviceCatalogItems } from '@/server/db/schema';
import { type BillingKind, ServiceUnit } from '@/shared/enums';
import {
  catalogDetailsLabel,
  catalogPhotoPackageLabel,
  catalogPriceLabel,
  catalogUnitLabel,
} from '@/shared/rules/commercial/catalog';
import { type CatalogHubFilter, HUB_PAGE_SIZE, likePattern } from '@/shared/rules/commercial/hub';
import type { LicenseTerms } from '@/shared/rules/commercial/license';
import { centsToInput } from '@/shared/rules/money';
import { type CatalogItemRow, findCatalogItemByUlid } from '../lead-records';

/**
 * Catálogo de serviços (ESPEC-FASES-2-4, G.2.1, item 3; G.6): a aba "Catálogo" do hub e o
 * formulário do serviço. Quem tem `commercial.view` vê; só owner e admin (`commercial.configure`)
 * cadastram, editam e arquivam (`canManage`). Dado da agência, sem cliente: sem `tenantScope`.
 */

export interface CatalogListRow {
  ulid: string;
  name: string;
  description: string | null;
  unitLabel: string;
  priceLabel: string;
  /** Preço zero: a tela mostra "Preço a definir" junto. */
  priceIsZero: boolean;
  billing: BillingKind;
  details: string | null;
  archived: boolean;
}

export interface CatalogListResult {
  rows: CatalogListRow[];
  page: number;
  totalPages: number;
  total: number;
  /** Quantos serviços ativos existem (o vazio da aba e o "Usar catálogo sugerido"). */
  activeTotal: number;
  canManage: boolean;
}

export interface CatalogItemForm {
  ulid: string;
  lockVersion: number;
  archived: boolean;
  canManage: boolean;
  fields: {
    name: string;
    description: string;
    unit: ServiceUnit;
    unitLabel: string;
    defaultPrice: string;
    billing: BillingKind;
    includedRevisionRounds: string;
    deliveryBusinessDays: string;
    /** Pacote de fotos (G5-D1): fotos incluídas e preço da extra (vazio = sem extras). */
    photosIncluded: string;
    extraPhotoPrice: string;
  };
  licenseDefaults: LicenseTerms | null;
}

function toListRow(item: CatalogItemRow): CatalogListRow {
  return {
    ulid: item.ulid,
    name: item.name,
    description: item.description,
    unitLabel: catalogUnitLabel(item.unit, item.unitLabel),
    priceLabel: catalogPriceLabel(item),
    priceIsZero: item.defaultPriceCents === 0,
    billing: item.billing,
    // "Pacote de fotos · 25 fotos · extra R$ 60,00" (G.5) antes das rodadas e do prazo.
    details:
      [catalogPhotoPackageLabel(item), catalogDetailsLabel(item)]
        .filter((part): part is string => part !== null)
        .join(' · ') || null,
    archived: item.archivedAt !== null,
  };
}

export async function listCatalog(
  ctx: RequestContext,
  options: { filter?: CatalogHubFilter; q?: string | null; page?: unknown } = {},
): Promise<CatalogListResult> {
  assertCan(ctx, serviceCatalogItemPolicy, 'viewAny');
  const db = getDb();
  const filter = options.filter ?? { kind: 'active' };
  const conditions: SQL[] = [
    filter.kind === 'archived'
      ? isNotNull(serviceCatalogItems.archivedAt)
      : isNull(serviceCatalogItems.archivedAt),
  ];
  if (filter.kind === 'photo-packages') {
    conditions.push(eq(serviceCatalogItems.unit, ServiceUnit.PacoteFotos));
  }
  if (options.q) {
    conditions.push(sql`${serviceCatalogItems.name} ilike ${likePattern(options.q)}`);
  }
  const where = and(...conditions);
  const [{ total } = { total: 0 }] = await db
    .select({ total: count() })
    .from(serviceCatalogItems)
    .where(where);
  const [{ active } = { active: 0 }] = await db
    .select({ active: count() })
    .from(serviceCatalogItems)
    .where(isNull(serviceCatalogItems.archivedAt));
  const totalPages = totalPagesFor(total, HUB_PAGE_SIZE);
  const page = clampPage(options.page, totalPages);
  const rows = await db
    .select()
    .from(serviceCatalogItems)
    .where(where)
    .orderBy(
      filter.kind === 'archived'
        ? desc(serviceCatalogItems.archivedAt)
        : asc(serviceCatalogItems.position),
      asc(serviceCatalogItems.id),
    )
    .limit(HUB_PAGE_SIZE)
    .offset((page - 1) * HUB_PAGE_SIZE);
  return {
    rows: rows.map(toListRow),
    page,
    totalPages,
    total,
    activeTotal: active,
    canManage: can(ctx, serviceCatalogItemPolicy, 'create'),
  };
}

/** O formulário de um serviço (editar ou só ver, para quem não configura). */
export async function catalogItemForm(
  ctx: RequestContext,
  itemUlid: string,
): Promise<CatalogItemForm> {
  const item = await findCatalogItemByUlid(itemUlid);
  assertCan(ctx, serviceCatalogItemPolicy, 'view', item);
  return {
    ulid: item.ulid,
    lockVersion: item.lockVersion,
    archived: item.archivedAt !== null,
    canManage: item.archivedAt === null && can(ctx, serviceCatalogItemPolicy, 'update', item),
    fields: {
      name: item.name,
      description: item.description ?? '',
      unit: item.unit,
      unitLabel: item.unitLabel ?? '',
      defaultPrice: centsToInput(item.defaultPriceCents),
      billing: item.billing,
      includedRevisionRounds:
        item.includedRevisionRounds === null ? '' : String(item.includedRevisionRounds),
      deliveryBusinessDays:
        item.deliveryBusinessDays === null ? '' : String(item.deliveryBusinessDays),
      photosIncluded: item.photosIncluded === null ? '' : String(item.photosIncluded),
      extraPhotoPrice: item.extraPhotoCents === null ? '' : centsToInput(item.extraPhotoCents),
    },
    licenseDefaults: item.licenseDefaults ?? null,
  };
}

/** Título da aba do serviço (o nome), para `generateMetadata`. */
export async function catalogItemTitle(ctx: RequestContext, itemUlid: string): Promise<string> {
  const item = await findCatalogItemByUlid(itemUlid);
  assertCan(ctx, serviceCatalogItemPolicy, 'view', item);
  return item.name;
}
