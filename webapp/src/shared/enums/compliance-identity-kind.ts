import { defineEnum } from './define';

/**
 * Quem divulga (`client_compliance_profiles.identity_kind`, ESPEC-FASE-5, CFM-D4; migration 0020): o
 * médico que divulga a si mesmo ou o estabelecimento (clínica, com o diretor técnico-médico). Só do
 * webapp.
 */
export const ComplianceIdentityKind = defineEnum(
  'ComplianceIdentityKind',
  {
    Physician: 'physician',
    Establishment: 'establishment',
  },
  {
    physician: 'Médico',
    establishment: 'Clínica',
  },
);
export type ComplianceIdentityKind = (typeof ComplianceIdentityKind.values)[number];
