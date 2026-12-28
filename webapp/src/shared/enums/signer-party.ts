import { defineEnum } from './define';

/**
 * Parte do signatário (ESPEC-FASES-2-4, G.3.1). A RecJota (contratada) assina primeiro
 * (`sign_order` 1) e o contratante fecha (`sign_order` 2): decisão C-D7.
 */
const base = defineEnum(
  'SignerParty',
  { Contratada: 'contratada', Contratante: 'contratante' },
  { contratada: 'Contratada', contratante: 'Contratante' },
);
export type SignerParty = (typeof base.values)[number];

/** Ordem de assinatura de cada parte (contratada 1, contratante 2). */
const ORDER: Readonly<Record<SignerParty, number>> = Object.freeze({
  contratada: 1,
  contratante: 2,
});

export const SignerParty = Object.freeze({
  ...base,

  signOrder(party: SignerParty): number {
    return ORDER[party];
  },
});
