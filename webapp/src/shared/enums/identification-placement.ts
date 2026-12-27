import { defineEnum } from './define';

/**
 * Onde vai a identificação do médico (decisão 2 do dono, "Deixe a escolha de crm para cada
 * cliente"; ESPEC-FASE-5, CFM-D4; migration 0020): em cada peça (o padrão, o mais seguro) ou basta
 * na bio do perfil. Mora em `client_compliance_profiles` e é copiada na conferência. Só do webapp.
 */
export const IdentificationPlacement = defineEnum(
  'IdentificationPlacement',
  {
    EachPiece: 'each_piece',
    ProfileBio: 'profile_bio',
  },
  {
    each_piece: 'Em cada peça',
    profile_bio: 'Basta na bio do perfil',
  },
);
export type IdentificationPlacement = (typeof IdentificationPlacement.values)[number];
