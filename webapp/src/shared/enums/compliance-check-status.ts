import { defineEnum } from './define';

/**
 * Situação da conferência CFM do post (`post_compliance_checks.status`, ESPEC-FASE-5, CFM-D6;
 * migration 0020). A confirmada é imutável (gatilho `post_compliance_checks_frozen`) e nunca volta a
 * rascunho. Só do webapp.
 */
export const ComplianceCheckStatus = defineEnum(
  'ComplianceCheckStatus',
  {
    Draft: 'draft',
    Confirmed: 'confirmed',
  },
  {
    draft: 'Rascunho',
    confirmed: 'Confirmada',
  },
);
export type ComplianceCheckStatus = (typeof ComplianceCheckStatus.values)[number];
