import { describe, expect, it } from 'vitest';
import {
  COMMERCIAL_DASHBOARD_GROUPS,
  COMMERCIAL_DASHBOARD_TEXT,
  dashboardGroupHeading,
} from '@/shared/rules/commercial/dashboard';
import {
  contractGalleryOffer,
  contractGalleryPackage,
  contractPackageFormValues,
  contractPackageLabel,
} from '@/shared/rules/commercial/gallery-package';
import { GALLERY_LIMITS } from '@/shared/rules/galleries';
import { BRL_SPACE } from '@/shared/rules/money';

/** Passo C12: bloco "Comercial" do painel (A.18) e o combinado do contrato na "Nova galeria". */

const plain = (text: string) => text.replaceAll(BRL_SPACE, ' ');

describe('bloco Comercial do painel', () => {
  it('os grupos na ordem da ESPEC (A.18), com os títulos visíveis', () => {
    expect(COMMERCIAL_DASHBOARD_GROUPS.map((key) => COMMERCIAL_DASHBOARD_TEXT.groups[key])).toEqual(
      [
        'Aguardando aceite',
        'Vencem em 3 dias',
        'Aguardando assinatura',
        'Falta a sua assinatura',
        'Aceitos sem contrato',
      ],
    );
  });

  it('título do grupo leva a contagem; "Ver todos" também', () => {
    expect(dashboardGroupHeading('mineToSign', 2)).toBe('Falta a sua assinatura · 2');
    expect(COMMERCIAL_DASHBOARD_TEXT.seeAll(12)).toBe('Ver todos (12)');
    expect(COMMERCIAL_DASHBOARD_TEXT.expiresOn('24/12')).toBe('Vence em 24/12');
  });
});

describe('combinado do contrato na Nova galeria', () => {
  it('"Combinado do contrato: 25 fotos, R$ 40,00 a extra" (o texto da ESPEC-FASE-5, G.5)', () => {
    const pkg = contractGalleryPackage({ photosIncluded: 25, extraPhotoCents: 4_000 });
    expect(pkg).toEqual({ includedCount: 25, extraPhotoCents: 4_000, name: null });
    expect(pkg && plain(contractPackageLabel(pkg))).toBe(
      'Combinado do contrato: 25 fotos, R$ 40,00 a extra',
    );
    expect(pkg && contractPackageFormValues(pkg)).toEqual({
      includedCount: '25',
      allowExtras: true,
      extraPrice: '40,00',
    });
  });

  it('sem preço da extra no contrato: só as fotos, e as extras ficam como estão', () => {
    const pkg = contractGalleryPackage({ photosIncluded: 1, extraPhotoCents: null });
    expect(pkg && contractGalleryOffer(pkg)).toEqual({
      label: 'Combinado do contrato: 1 foto',
      values: { includedCount: '1', allowExtras: null, extraPrice: null },
    });
    // Com o ULID do contrato, a opção do campo "Pacote" (G5-D4).
    expect(pkg && contractGalleryOffer(pkg, '01JD0000000000000000000CT1').choice).toBe(
      'contrato:01JD0000000000000000000CT1',
    );
  });

  it('sem fotos no contrato, 0 fotos ou acima do teto da galeria: sem atalho', () => {
    expect(contractGalleryPackage({ photosIncluded: null, extraPhotoCents: 4_000 })).toBeNull();
    expect(contractGalleryPackage({ photosIncluded: 0, extraPhotoCents: 4_000 })).toBeNull();
    expect(
      contractGalleryPackage({
        photosIncluded: GALLERY_LIMITS.includedMax + 1,
        extraPhotoCents: 4_000,
      }),
    ).toBeNull();
  });

  it('preço acima do teto da galeria não vai para o formulário (o formulário recusaria)', () => {
    const pkg = contractGalleryPackage({
      photosIncluded: GALLERY_LIMITS.includedMax,
      extraPhotoCents: GALLERY_LIMITS.extraPriceMaxCents + 1,
    });
    expect(pkg).toEqual({
      includedCount: GALLERY_LIMITS.includedMax,
      extraPhotoCents: null,
      name: null,
    });
    expect(pkg && contractPackageLabel(pkg)).toBe(
      `Combinado do contrato: ${new Intl.NumberFormat('pt-BR').format(GALLERY_LIMITS.includedMax)} fotos`,
    );
  });
});
