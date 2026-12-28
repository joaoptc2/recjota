import { defineEnum } from './define';

/**
 * Onde a imagem autorizada pode ser usada (`image_consents.channels`, lista em JSON; ESPEC-FASE-5,
 * CFM-D11). O banco só confere que a lista existe e não está vazia
 * (`image_consents_channels_array_check`); os valores são conferidos no Zod. Só do webapp.
 */
export const ConsentChannel = defineEnum(
  'ConsentChannel',
  {
    Instagram: 'instagram',
    Facebook: 'facebook',
    Site: 'site',
    PaidAds: 'paid_ads',
    Print: 'print',
    Other: 'other',
  },
  {
    instagram: 'Instagram',
    facebook: 'Facebook',
    site: 'Site',
    paid_ads: 'Anúncios pagos',
    print: 'Material impresso',
    other: 'Outro',
  },
);
export type ConsentChannel = (typeof ConsentChannel.values)[number];
