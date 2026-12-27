import { defineEnum } from './define';

/**
 * Área do cliente para a publicidade médica (`client_compliance_profiles.area`, ESPEC-FASE-5,
 * CFM-D2; migration 0020). Linha ausente = `unset` (clientes de antes ficam assim até alguém
 * definir). Clínica odontológica marca "fora da área médica" (CFM-D3). Só do webapp.
 */
export const ComplianceArea = defineEnum(
  'ComplianceArea',
  {
    Unset: 'unset',
    Medical: 'medical',
    NonMedical: 'non_medical',
  },
  {
    unset: 'Área não definida',
    medical: 'Área médica (clínica ou médico)',
    non_medical: 'Fora da área médica',
  },
);
export type ComplianceArea = (typeof ComplianceArea.values)[number];
