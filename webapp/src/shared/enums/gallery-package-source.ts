import { defineEnum } from './define';

/**
 * De onde veio o pacote da galeria (`galleries.package_source`, ESPEC-FASE-5, G5-D3; migration
 * 0021). A galeria guarda uma cópia congelada do nome e do valor; mudar ou arquivar o pacote no
 * catálogo não mexe nela. Galerias de antes ficam `custom`. Só do webapp.
 */
export const GalleryPackageSource = defineEnum(
  'GalleryPackageSource',
  {
    Custom: 'custom',
    Catalog: 'catalog',
    Contract: 'contract',
  },
  {
    custom: 'Personalizado',
    catalog: 'Pacote do catálogo',
    contract: 'Combinado do contrato',
  },
);
export type GalleryPackageSource = (typeof GalleryPackageSource.values)[number];
