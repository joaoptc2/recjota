import 'server-only';

/**
 * Identidade da agência para e-mails (e telas públicas): o que foi salvo em
 * Configurações (`settings` com `client_id` nulo, mesmas chaves do
 * `App\Support\Settings` do Laravel) e, na falta, o `.env`. No Laravel o
 * e-mail enfileirado usava só o `.env` (CLIENTES-202); aqui o worker lê o
 * branding salvo na hora do envio, pelo mesmo cache do web
 * (src/server/modules/settings/agency.ts).
 */
export {
  AGENCY_SETTING_KEYS,
  type AgencyBranding,
  defaultBranding,
  getAgencyBranding,
} from '@/server/modules/settings/agency';
