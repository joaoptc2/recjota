/**
 * O pacote da "Nova galeria" (ESPEC-FASES-2-4, passo C12 e B26; ESPEC-FASE-5, G5-D1 a G5-D6): o
 * campo "Pacote" oferece o **combinado do contrato** (pré-selecionado quando o cliente tem contrato
 * assinado com fotos incluídas), os **pacotes de fotos do catálogo** (unidade "Pacote de fotos") e
 * **Personalizado**. Escolher preenche as fotos incluídas e o preço da extra; nada trava, os campos
 * continuam editáveis. A galeria guarda uma cópia congelada da origem, do nome e do valor do pacote
 * (G5-D3); o valor total nunca aparece para o cliente (G5-D4). Puro, para o teste fixar os textos,
 * os valores do formulário e o formato da escolha que vai no `FormData`.
 */
import { GalleryPackageSource } from '@/shared/enums/gallery-package-source';
import { GALLERY_LIMITS } from '@/shared/rules/galleries';
import { centsToInput, formatBrl } from '@/shared/rules/money';
import type { CommercialEntitlements } from './contract-flow';

/**
 * `?pacote=contrato` (ou `?pacote=<ULID do pacote do catálogo>`) na "Nova galeria": sem
 * JavaScript, o link abre o formulário já preenchido com o pacote escolhido.
 */
export const CONTRACT_PACKAGE_PARAM = 'pacote';
export const CONTRACT_PACKAGE_VALUE = 'contrato';

export interface ContractGalleryPackage {
  /** Fotos incluídas (dentro do que a galeria aceita: 1 a `GALLERY_LIMITS.includedMax`). */
  includedCount: number;
  /** Preço da extra; `null` quando o contrato não diz (ou passa do teto da galeria). */
  extraPhotoCents: number | null;
  /** Nome do pacote do contrato (`terms.photoPackage.name`); nulo nos contratos de antes. */
  name: string | null;
}

/** O que o atalho escreve no formulário (`allowExtras`/`extraPrice` nulos ficam como estão). */
export interface ContractGalleryFormValues {
  includedCount: string;
  allowExtras: boolean | null;
  extraPrice: string | null;
}

export interface ContractGalleryOffer {
  label: string;
  values: ContractGalleryFormValues;
  /**
   * O valor da opção no campo "Pacote" (`contrato:<ULID>`, `catalogo:<ULID>`); ausente nos
   * atalhos de antes da Fase 5 (o formulário trata como "Personalizado").
   */
  choice?: string;
}

/**
 * O pacote que a galeria pode usar, ou `null` (sem `photosIncluded`, ou fora do que a galeria
 * aceita: 0 fotos ou mais que o teto não viram atalho, porque o formulário recusaria).
 */
export function contractGalleryPackage(
  entitlements: Pick<CommercialEntitlements, 'photosIncluded' | 'extraPhotoCents'> &
    Partial<Pick<CommercialEntitlements, 'photoPackageName'>>,
): ContractGalleryPackage | null {
  const count = entitlements.photosIncluded;
  if (
    count === null ||
    !Number.isInteger(count) ||
    count < 1 ||
    count > GALLERY_LIMITS.includedMax
  ) {
    return null;
  }
  return {
    includedCount: count,
    extraPhotoCents: extraWithinGalleryLimit(entitlements.extraPhotoCents),
    name: entitlements.photoPackageName ?? null,
  };
}

function extraWithinGalleryLimit(extra: number | null): number | null {
  return extra !== null &&
    Number.isSafeInteger(extra) &&
    extra >= 0 &&
    extra <= GALLERY_LIMITS.extraPriceMaxCents
    ? extra
    : null;
}

function photos(count: number): string {
  const text = new Intl.NumberFormat('pt-BR').format(count);
  return count === 1 ? `${text} foto` : `${text} fotos`;
}

/** "Combinado do contrato: 25 fotos, R$ 40,00 a extra" (sem o preço quando não há; G.5). */
export function contractPackageLabel(pkg: ContractGalleryPackage): string {
  const extra = pkg.extraPhotoCents === null ? '' : `, ${formatBrl(pkg.extraPhotoCents)} a extra`;
  return `Combinado do contrato: ${photos(pkg.includedCount)}${extra}`;
}

/** Os valores do formulário: fotos incluídas e, havendo preço, extras permitidas com ele. */
export function contractPackageFormValues(pkg: ContractGalleryPackage): ContractGalleryFormValues {
  return {
    includedCount: String(pkg.includedCount),
    allowExtras: pkg.extraPhotoCents === null ? null : true,
    extraPrice: pkg.extraPhotoCents === null ? null : centsToInput(pkg.extraPhotoCents),
  };
}

/**
 * Texto e valores juntos (o que a página manda para o formulário); com o ULID do contrato, também
 * o valor da opção "Combinado do contrato" no campo "Pacote".
 */
export function contractGalleryOffer(
  pkg: ContractGalleryPackage,
  contractUlid?: string,
): ContractGalleryOffer {
  return {
    label: contractPackageLabel(pkg),
    values: contractPackageFormValues(pkg),
    ...(contractUlid === undefined ? {} : { choice: contractPackageChoice(contractUlid) }),
  };
}

// ---------------------------------------------------------------------------
// Pacotes do catálogo (G5-D1, G5-D2, G5-D4)

/** Um pacote de fotos ativo do catálogo, como a "Nova galeria" lê (`listGalleryPackages`). */
export interface CatalogPhotoPackage {
  ulid: string;
  name: string;
  /** Valor do pacote (`default_price_cents`): congelado na galeria, nunca mostrado ao cliente. */
  priceCents: number;
  photosIncluded: number;
  /** Vazio = este pacote não vende foto extra. */
  extraPhotoCents: number | null;
}

/** "Pacote Essencial — 25 fotos · extra R$ 60,00" (ou "· sem extras"; G.5). */
export function catalogPackageLabel(
  pkg: Pick<CatalogPhotoPackage, 'name' | 'photosIncluded' | 'extraPhotoCents'>,
): string {
  const extra =
    pkg.extraPhotoCents === null ? 'sem extras' : `extra ${formatBrl(pkg.extraPhotoCents)}`;
  return `${pkg.name} — ${photos(pkg.photosIncluded)} · ${extra}`;
}

/**
 * Os valores do formulário: as fotos incluídas e, com preço de extra, "Permitir fotos extras" com o
 * preço; sem preço, extras desmarcadas (o pacote não vende extra).
 */
export function catalogPackageFormValues(
  pkg: Pick<CatalogPhotoPackage, 'photosIncluded' | 'extraPhotoCents'>,
): ContractGalleryFormValues {
  const extra = extraWithinGalleryLimit(pkg.extraPhotoCents);
  return {
    includedCount: String(Math.min(Math.max(1, pkg.photosIncluded), GALLERY_LIMITS.includedMax)),
    allowExtras: extra !== null,
    extraPrice: extra === null ? '' : centsToInput(extra),
  };
}

/** Texto, valores e opção do pacote do catálogo (a mesma forma do combinado do contrato). */
export function catalogPackageOffer(pkg: CatalogPhotoPackage): ContractGalleryOffer {
  return {
    label: catalogPackageLabel(pkg),
    values: catalogPackageFormValues(pkg),
    choice: catalogPackageChoice(pkg.ulid),
  };
}

// ---------------------------------------------------------------------------
// A escolha no formulário (`package` no FormData)

const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/;

/** Valor da opção "Personalizado" no campo "Pacote". */
export const CUSTOM_PACKAGE_CHOICE = 'personalizado';

/** Valor da opção de um pacote do catálogo (`catalogo:<ULID>`). */
export function catalogPackageChoice(ulid: string): string {
  return `catalogo:${ulid}`;
}

/** Valor da opção "Combinado do contrato" (`contrato:<ULID do contrato>`). */
export function contractPackageChoice(contractUlid: string): string {
  return `contrato:${contractUlid}`;
}

export interface GalleryPackageChoice {
  source: GalleryPackageSource;
  /** ULID do pacote do catálogo ou do contrato; nulo em "Personalizado". */
  ulid: string | null;
}

/** Lê o valor do campo "Pacote"; vazio = "Personalizado"; formato estranho = `null` (422). */
export function parseGalleryPackageChoice(
  value: string | null | undefined,
): GalleryPackageChoice | null {
  const text = (value ?? '').trim();
  if (text === '' || text === CUSTOM_PACKAGE_CHOICE) {
    return { source: GalleryPackageSource.Custom, ulid: null };
  }
  const [kind, ulid = '', ...rest] = text.split(':');
  if (rest.length > 0 || !ULID.test(ulid)) {
    return null;
  }
  if (kind === 'catalogo') {
    return { source: GalleryPackageSource.Catalog, ulid };
  }
  if (kind === 'contrato') {
    return { source: GalleryPackageSource.Contract, ulid };
  }
  return null;
}

/** O valor do campo "Pacote" para uma escolha gravada (a aba Configurações volta ao que está). */
export function galleryPackageChoiceValue(choice: GalleryPackageChoice): string {
  if (choice.ulid === null || choice.source === GalleryPackageSource.Custom) {
    return CUSTOM_PACKAGE_CHOICE;
  }
  return choice.source === GalleryPackageSource.Catalog
    ? catalogPackageChoice(choice.ulid)
    : contractPackageChoice(choice.ulid);
}

/**
 * "Pacote Essencial (R$ 1.500,00)" — o pacote congelado na aba Configurações (G.5): nome e valor
 * da cópia da galeria; sem nome, o rótulo da origem; "Personalizado" sem cópia.
 */
export function frozenPackageLabel(input: {
  source: GalleryPackageSource;
  name: string | null;
  priceCents: number | null;
}): string {
  const name = input.name ?? GalleryPackageSource.label(input.source);
  return input.priceCents === null ? name : `${name} (${formatBrl(input.priceCents)})`;
}
