import { describe, expect, it } from 'vitest';
import {
  catalogPhotoPackageLabel,
  PHOTO_PACKAGE_LIMITS,
  PHOTO_PACKAGE_MESSAGES,
} from '@/shared/rules/commercial/catalog';
import {
  CUSTOM_PACKAGE_CHOICE,
  catalogPackageChoice,
  catalogPackageFormValues,
  catalogPackageLabel,
  catalogPackageOffer,
  contractPackageChoice,
  frozenPackageLabel,
  galleryPackageChoiceValue,
  parseGalleryPackageChoice,
} from '@/shared/rules/commercial/gallery-package';
import { parseCatalogFilter } from '@/shared/rules/commercial/hub';
import { GALLERY_LIMITS, GALLERY_MESSAGES } from '@/shared/rules/galleries';
import { BRL_SPACE } from '@/shared/rules/money';
import { catalogItemCreateSchema, contractTermsSchema } from '@/shared/schemas/commercial';

/** Trilha G1 (ESPEC-FASE-5, G5-D1 a G5-D6): regras puras do pacote de fotos. */

const plain = (text: string) => text.replaceAll(BRL_SPACE, ' ');
const ULID = '01JD0000000000000000000PK1';

describe('pacote de fotos do catálogo', () => {
  it('rótulos da ESPEC (G.5): na lista e no campo "Pacote" da galeria', () => {
    expect(
      plain(
        catalogPhotoPackageLabel({
          unit: 'pacote_fotos',
          photosIncluded: 25,
          extraPhotoCents: 6_000,
        }) ?? '',
      ),
    ).toBe('Pacote de fotos · 25 fotos · extra R$ 60,00');
    expect(
      catalogPhotoPackageLabel({ unit: 'pacote_fotos', photosIncluded: 1, extraPhotoCents: null }),
    ).toBe('Pacote de fotos · 1 foto · sem extras');
    expect(
      catalogPhotoPackageLabel({ unit: 'diaria', photosIncluded: null, extraPhotoCents: null }),
    ).toBeNull();
    expect(
      plain(
        catalogPackageLabel({
          name: 'Pacote Essencial',
          photosIncluded: 25,
          extraPhotoCents: 6_000,
        }),
      ),
    ).toBe('Pacote Essencial — 25 fotos · extra R$ 60,00');
  });

  it('escolher o pacote preenche fotos e extra; sem extra, desmarca "Permitir fotos extras"; respeita o teto da galeria', () => {
    expect(catalogPackageFormValues({ photosIncluded: 25, extraPhotoCents: 6_000 })).toEqual({
      includedCount: '25',
      allowExtras: true,
      extraPrice: '60,00',
    });
    expect(catalogPackageFormValues({ photosIncluded: 10, extraPhotoCents: null })).toEqual({
      includedCount: '10',
      allowExtras: false,
      extraPrice: '',
    });
    expect(
      catalogPackageFormValues({
        photosIncluded: 10,
        extraPhotoCents: GALLERY_LIMITS.extraPriceMaxCents + 1,
      }).allowExtras,
    ).toBe(false);
    expect(
      catalogPackageOffer({
        ulid: ULID,
        name: 'Pacote Essencial',
        priceCents: 150_000,
        photosIncluded: 25,
        extraPhotoCents: null,
      }).choice,
    ).toBe(`catalogo:${ULID}`);
  });

  it('o filtro "Pacotes de fotos" do catálogo', () => {
    expect(parseCatalogFilter('pacotes')).toEqual({ kind: 'photo-packages' });
    expect(parseCatalogFilter('arquivados')).toEqual({ kind: 'archived' });
    expect(parseCatalogFilter('')).toEqual({ kind: 'active' });
  });

  it('catalogItemCreateSchema: só o "Pacote de fotos" lê fotos (1 a 1.000) e extra (até R$ 10.000,00)', () => {
    const base = {
      name: 'Pacote Essencial',
      unit: 'pacote_fotos',
      defaultPrice: '1.500,00',
      billing: 'once',
    };
    expect(PHOTO_PACKAGE_LIMITS).toEqual({
      photosMin: 1,
      photosMax: 1000,
      extraPhotoMaxCents: 1_000_000,
    });
    expect(
      catalogItemCreateSchema.parse({ ...base, photosIncluded: '25', extraPhotoPrice: '60,00' }),
    ).toMatchObject({ photosIncluded: 25, extraPhotoCents: 6_000 });
    expect(
      catalogItemCreateSchema.parse({
        ...base,
        photosIncluded: '1000',
        extraPhotoPrice: '10.000,00',
      }),
    ).toMatchObject({ photosIncluded: 1000, extraPhotoCents: 1_000_000 });
    const issues = (input: Record<string, unknown>) =>
      (catalogItemCreateSchema.safeParse({ ...base, ...input }).error?.issues ?? []).map(
        (issue) => `${issue.path.join('.')}: ${issue.message}`,
      );
    expect(issues({})).toContain(`photosIncluded: ${PHOTO_PACKAGE_MESSAGES.photosRequired}`);
    expect(issues({ photosIncluded: '0' })).toContain(
      `photosIncluded: ${PHOTO_PACKAGE_MESSAGES.photosRequired}`,
    );
    expect(issues({ photosIncluded: '2,5' })).toContain(
      `photosIncluded: ${PHOTO_PACKAGE_MESSAGES.photosRequired}`,
    );
    expect(issues({ photosIncluded: '25', extraPhotoPrice: '10.000,01' })).toContain(
      `extraPhotoPrice: ${PHOTO_PACKAGE_MESSAGES.extraTooHigh}`,
    );
    // Outra unidade: os campos do pacote saem nulos, mesmo com lixo.
    expect(
      catalogItemCreateSchema.parse({
        ...base,
        unit: 'diaria',
        photosIncluded: 'x',
        extraPhotoPrice: 'y',
      }),
    ).toMatchObject({ photosIncluded: null, extraPhotoCents: null });
  });
});

describe('o campo "Pacote" da galeria e a cópia congelada', () => {
  it('valores da escolha: personalizado, catalogo:<ULID>, contrato:<ULID>; o resto é recusado', () => {
    expect(parseGalleryPackageChoice(undefined)).toEqual({ source: 'custom', ulid: null });
    expect(parseGalleryPackageChoice(CUSTOM_PACKAGE_CHOICE)).toEqual({
      source: 'custom',
      ulid: null,
    });
    expect(parseGalleryPackageChoice(catalogPackageChoice(ULID))).toEqual({
      source: 'catalog',
      ulid: ULID,
    });
    expect(parseGalleryPackageChoice(contractPackageChoice(ULID))).toEqual({
      source: 'contract',
      ulid: ULID,
    });
    for (const bad of ['catalogo', 'catalogo:abc', `foo:${ULID}`, `catalogo:${ULID}:x`]) {
      expect(parseGalleryPackageChoice(bad), bad).toBeNull();
    }
    expect(galleryPackageChoiceValue({ source: 'catalog', ulid: ULID })).toBe(`catalogo:${ULID}`);
    expect(galleryPackageChoiceValue({ source: 'contract', ulid: null })).toBe(
      CUSTOM_PACKAGE_CHOICE,
    );
  });

  it('"Pacote Essencial (R$ 1.500,00)" na aba Configurações; sem nome, a origem', () => {
    expect(
      plain(
        frozenPackageLabel({ source: 'catalog', name: 'Pacote Essencial', priceCents: 150_000 }),
      ),
    ).toBe('Pacote Essencial (R$ 1.500,00)');
    expect(frozenPackageLabel({ source: 'contract', name: null, priceCents: null })).toBe(
      'Combinado do contrato',
    );
  });

  it('a faixa do visitante: "Seu pacote Essencial inclui 25 fotos. Cada foto extra custa R$ 60,00." (nunca o valor total)', () => {
    expect(plain(GALLERY_MESSAGES.packageBanner('Pacote Essencial', 25, 6_000))).toBe(
      'Seu pacote Essencial inclui 25 fotos. Cada foto extra custa R$ 60,00.',
    );
    expect(GALLERY_MESSAGES.packageBanner(null, 1, null)).toBe('Seu pacote inclui 1 foto.');
    expect(GALLERY_MESSAGES.packageBanner('Ouro', 10, null)).toBe(
      'Seu pacote Ouro inclui 10 fotos.',
    );
  });
});

describe('photoPackage no formulário do contrato', () => {
  it('passa como veio (inteiros e centavos) e pode faltar nos contratos de antes', () => {
    const shape = contractTermsSchema.shape.photoPackage;
    expect(shape.parse(undefined)).toBeUndefined();
    expect(shape.parse(null)).toBeNull();
    expect(
      shape.parse({ name: 'Pacote Essencial', photosIncluded: 25, extraPhotoCents: 6_000 }),
    ).toEqual({
      name: 'Pacote Essencial',
      photosIncluded: 25,
      extraPhotoCents: 6_000,
    });
    expect(shape.safeParse({ name: 'X', photosIncluded: 0, extraPhotoCents: null }).success).toBe(
      false,
    );
    expect(
      shape.safeParse({ name: 'X', photosIncluded: 25, extraPhotoCents: 1_000_001 }).success,
    ).toBe(false);
  });
});
