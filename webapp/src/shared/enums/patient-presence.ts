import { defineEnum } from './define';

/**
 * Marcação de paciente na mídia (`media_assets.patient_presence`, ESPEC-FASE-5, CFM-D9; migration
 * 0020). Toda mídia nasce `unknown`. Subir a marcação (para `anonymized` ou `recognizable`) é de
 * quem envia arquivos na agência; baixar (inclusive `unknown` → `none`) exige quem cuida das
 * autorizações de imagem. Só do webapp.
 */
export const PatientPresence = defineEnum(
  'PatientPresence',
  {
    Unknown: 'unknown',
    None: 'none',
    Anonymized: 'anonymized',
    Recognizable: 'recognizable',
  },
  {
    unknown: 'Sem classificação',
    none: 'Sem paciente',
    anonymized: 'Anonimizado',
    recognizable: 'Reconhecível',
  },
);
export type PatientPresence = (typeof PatientPresence.values)[number];
