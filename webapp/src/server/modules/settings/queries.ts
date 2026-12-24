import 'server-only';
import type { RequestContext } from '@/server/authz/context';
import { settingPolicy } from '@/server/authz/policies';
import { assertCan } from '@/server/authz/policy';
import { getAgencyBranding } from './agency';

/** Valores iniciais do formulário de branding: o efetivo (salvo ou `.env`), CLIENTES-046. */
export interface AgencyBrandingForm {
  agencyName: string;
  supportEmail: string;
  primaryColor: string;
}

export async function getAgencyBrandingForm(ctx: RequestContext): Promise<AgencyBrandingForm> {
  assertCan(ctx, settingPolicy, 'viewAny');
  const branding = await getAgencyBranding();
  return {
    agencyName: branding.name,
    supportEmail: branding.supportEmail ?? '',
    primaryColor: branding.primaryColor,
  };
}
