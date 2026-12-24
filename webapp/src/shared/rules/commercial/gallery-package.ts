/**
 * O combinado do contrato na "Nova galeria" (ESPEC-FASES-2-4, passo C12 e B26): com contrato
 * assinado que traz `photosIncluded`, o formulário oferece "Usar o combinado do contrato: 25 fotos,
 * R$ 40,00 a extra". É só um atalho: os campos continuam editáveis e nada trava. Puro, para o teste
 * fixar o texto e os valores que vão para o formulário.
 */
import { GALLERY_LIMITS } from '@/shared/rules/galleries';
import { centsToInput, formatBrl } from '@/shared/rules/money';
import type { CommercialEntitlements } from './contract-flow';

/** `?pacote=contrato` na "Nova galeria": sem JavaScript, o link abre o formulário já preenchido. */
export const CONTRACT_PACKAGE_PARAM = 'pacote';
export const CONTRACT_PACKAGE_VALUE = 'contrato';

export interface ContractGalleryPackage {
  /** Fotos incluídas (dentro do que a galeria aceita: 1 a `GALLERY_LIMITS.includedMax`). */
  includedCount: number;
  /** Preço da extra; `null` quando o contrato não diz (ou passa do teto da galeria). */
  extraPhotoCents: number | null;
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
}

/**
 * O pacote que a galeria pode usar, ou `null` (sem `photosIncluded`, ou fora do que a galeria
 * aceita: 0 fotos ou mais que o teto não viram atalho, porque o formulário recusaria).
 */
export function contractGalleryPackage(
  entitlements: Pick<CommercialEntitlements, 'photosIncluded' | 'extraPhotoCents'>,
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
  const extra = entitlements.extraPhotoCents;
  return {
    includedCount: count,
    extraPhotoCents:
      extra !== null &&
      Number.isSafeInteger(extra) &&
      extra >= 0 &&
      extra <= GALLERY_LIMITS.extraPriceMaxCents
        ? extra
        : null,
  };
}

function photos(count: number): string {
  const text = new Intl.NumberFormat('pt-BR').format(count);
  return count === 1 ? `${text} foto` : `${text} fotos`;
}

/** "Usar o combinado do contrato: 25 fotos, R$ 40,00 a extra" (sem o preço quando não há). */
export function contractPackageLabel(pkg: ContractGalleryPackage): string {
  const extra = pkg.extraPhotoCents === null ? '' : `, ${formatBrl(pkg.extraPhotoCents)} a extra`;
  return `Usar o combinado do contrato: ${photos(pkg.includedCount)}${extra}`;
}

/** Os valores do formulário: fotos incluídas e, havendo preço, extras permitidas com ele. */
export function contractPackageFormValues(pkg: ContractGalleryPackage): ContractGalleryFormValues {
  return {
    includedCount: String(pkg.includedCount),
    allowExtras: pkg.extraPhotoCents === null ? null : true,
    extraPrice: pkg.extraPhotoCents === null ? null : centsToInput(pkg.extraPhotoCents),
  };
}

/** Texto e valores juntos (o que a página manda para o formulário). */
export function contractGalleryOffer(pkg: ContractGalleryPackage): ContractGalleryOffer {
  return { label: contractPackageLabel(pkg), values: contractPackageFormValues(pkg) };
}
