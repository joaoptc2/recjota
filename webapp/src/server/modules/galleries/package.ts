import 'server-only';
import { and, eq } from 'drizzle-orm';
import type { RequestContext } from '@/server/authz/context';
import { tenantScope } from '@/server/authz/tenancy';
import type { Transaction } from '@/server/db/client';
import { contracts, contractVersions, serviceCatalogItems } from '@/server/db/schema';
import { ConflictError, ValidationError } from '@/server/lib/errors';
import {
  ContractStatus,
  ContractVersionStatus,
  GalleryPackageSource,
  ServiceUnit,
} from '@/shared/enums';
import { entitlementsFromTerms } from '@/shared/rules/commercial/contract-flow';
import {
  contractGalleryPackage,
  type GalleryPackageChoice,
} from '@/shared/rules/commercial/gallery-package';
import { GALLERY_LIMITS, GALLERY_MESSAGES } from '@/shared/rules/galleries';
import { GALLERY_FORM_FIELDS } from '@/shared/schemas/galleries';

/**
 * Pacote congelado da galeria (ESPEC-FASE-5, G5-D3): a cópia da origem, do nome e do valor que a
 * galeria guarda. Os números da galeria (`included_count`, `allow_extras`, `extra_price_cents`)
 * continuam vindo do formulário: escolher um pacote só preenche os campos (G5-D4).
 */
export interface FrozenGalleryPackage {
  packageSource: GalleryPackageSource;
  packageCatalogItemId: number | null;
  packageContractId: number | null;
  packageName: string | null;
  packagePriceCents: number | null;
}

export const CUSTOM_FROZEN_PACKAGE: FrozenGalleryPackage = Object.freeze({
  packageSource: GalleryPackageSource.Custom,
  packageCatalogItemId: null,
  packageContractId: null,
  packageName: null,
  packagePriceCents: null,
});

function trimName(name: string | null): string | null {
  if (name === null) {
    return null;
  }
  const clean = Array.from(name.trim()).slice(0, GALLERY_LIMITS.packageNameMax).join('');
  return clean === '' ? null : clean;
}

/**
 * Relê no servidor o pacote escolhido e devolve a cópia para gravar na galeria, dentro da
 * transação de quem chama (depois da trava da galeria, na ordem A.8):
 *
 * - **Personalizado:** nada a copiar.
 * - **Catálogo:** o item `FOR SHARE` (arquivar no meio espera esta transação). O catálogo é da
 *   agência, sem `client_id`. Inexistente ou de outra unidade → 422 no campo "Pacote"; arquivado
 *   (antes ou no meio) → 409 "Este pacote foi arquivado agora há pouco…".
 * - **Contrato:** o contrato assinado do **mesmo cliente** (`tenantScope` + `client_id`), `FOR
 *   SHARE`, com o combinado de fotos dos termos congelados (`photoPackage` primeiro, `monthly`
 *   depois). Sem combinado (ou cancelado no meio) → 409. O contrato não tem valor de pacote: o
 *   valor fica nulo e o nome é o de `terms.photoPackage` (nulo nos contratos de antes).
 */
export async function freezeGalleryPackage(
  tx: Transaction,
  ctx: RequestContext,
  clientId: number,
  choice: GalleryPackageChoice,
  /** A cópia já gravada (aba Configurações): a mesma origem fica como está, sem reler. */
  current?: FrozenGalleryPackage,
): Promise<FrozenGalleryPackage> {
  if (choice.source === GalleryPackageSource.Custom || choice.ulid === null) {
    return CUSTOM_FROZEN_PACKAGE;
  }
  if (choice.source === GalleryPackageSource.Catalog) {
    const [item] = await tx
      .select({
        id: serviceCatalogItems.id,
        name: serviceCatalogItems.name,
        unit: serviceCatalogItems.unit,
        defaultPriceCents: serviceCatalogItems.defaultPriceCents,
        archivedAt: serviceCatalogItems.archivedAt,
      })
      .from(serviceCatalogItems)
      .where(eq(serviceCatalogItems.ulid, choice.ulid))
      .for('share')
      .limit(1);
    // G5-D3: arquivar ou mudar o pacote não mexe na galeria que já o usa.
    if (
      item !== undefined &&
      current?.packageSource === GalleryPackageSource.Catalog &&
      current.packageCatalogItemId === item.id
    ) {
      return current;
    }
    if (item === undefined || item.unit !== ServiceUnit.PacoteFotos) {
      throw ValidationError.field(GALLERY_FORM_FIELDS.package, GALLERY_MESSAGES.packageNotFound);
    }
    if (item.archivedAt !== null) {
      throw new ConflictError(GALLERY_MESSAGES.packageArchived);
    }
    return {
      packageSource: GalleryPackageSource.Catalog,
      packageCatalogItemId: item.id,
      packageContractId: null,
      packageName: trimName(item.name),
      packagePriceCents: item.defaultPriceCents,
    };
  }
  if (
    current?.packageSource === GalleryPackageSource.Contract &&
    current.packageContractId !== null
  ) {
    const [same] = await tx
      .select({ id: contracts.id })
      .from(contracts)
      .where(
        and(
          eq(contracts.ulid, choice.ulid),
          eq(contracts.clientId, clientId),
          tenantScope(ctx, contracts.clientId),
        ),
      )
      .limit(1);
    if (same !== undefined && same.id === current.packageContractId) {
      return current;
    }
  }
  const [row] = await tx
    .select({ id: contracts.id, terms: contractVersions.terms })
    .from(contracts)
    .innerJoin(
      contractVersions,
      and(
        eq(contractVersions.contractId, contracts.id),
        eq(contractVersions.status, ContractVersionStatus.Signed),
      ),
    )
    .where(
      and(
        eq(contracts.ulid, choice.ulid),
        eq(contracts.clientId, clientId),
        eq(contracts.status, ContractStatus.Signed),
        tenantScope(ctx, contracts.clientId),
      ),
    )
    .for('share', { of: contracts })
    .limit(1);
  const pkg = row === undefined ? null : contractGalleryPackage(entitlementsFromTerms(row.terms));
  if (row === undefined || pkg === null) {
    throw new ConflictError(GALLERY_MESSAGES.packageContractGone);
  }
  return {
    packageSource: GalleryPackageSource.Contract,
    packageCatalogItemId: null,
    packageContractId: row.id,
    packageName: trimName(pkg.name),
    packagePriceCents: null,
  };
}

/** A escolha nova é a mesma origem já gravada (a aba Configurações não relê sem mudança)? */
export function samePackageOrigin(
  before: {
    packageSource: GalleryPackageSource;
    packageCatalogItemId: number | null;
    packageContractId: number | null;
  },
  frozen: FrozenGalleryPackage,
): boolean {
  return (
    before.packageSource === frozen.packageSource &&
    before.packageCatalogItemId === frozen.packageCatalogItemId &&
    before.packageContractId === frozen.packageContractId
  );
}
