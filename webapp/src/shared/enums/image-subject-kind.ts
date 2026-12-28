import { defineEnum } from './define';

/**
 * Quem aparece na imagem autorizada (`image_consents.subject_kind`, ESPEC-FASE-5, CFM-D11; migration
 * 0020): paciente, equipe ou outra pessoa. Só do webapp.
 */
export const ImageSubjectKind = defineEnum(
  'ImageSubjectKind',
  {
    Patient: 'patient',
    Staff: 'staff',
    Other: 'other',
  },
  {
    patient: 'Paciente',
    staff: 'Equipe',
    other: 'Outra pessoa',
  },
);
export type ImageSubjectKind = (typeof ImageSubjectKind.values)[number];
