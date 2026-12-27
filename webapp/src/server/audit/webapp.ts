import 'server-only';
import type { RequestContext } from '@/server/authz/context';
import type { DbOrTx } from '@/server/db/client';
import { MorphType } from '@/server/db/schema';
import {
  type AuditEvent,
  type AuditRow,
  auditPropertiesForColumns,
  causerIdOf,
  recordActivity,
} from './index';

/**
 * Auditoria das entidades que só o webapp tem (ESPEC-FASES-2-4, A.6): o mesmo formato de
 * `auditModelChange` (spatie/activitylog — `created`/`updated`/`deleted` com `attributes` e `old`,
 * só as colunas auditáveis que mudaram, sem chave sensível), numa lista própria.
 * `AUDITABLE_ATTRIBUTES` continua igual ao `$auditable` do Laravel (o `audit.test.ts` compara).
 *
 * Toda linha leva `properties.client_id` quando a entidade é de um cliente: é por ele que a
 * exclusão LGPD apaga a auditoria do cliente e a exportação a inclui (`clientAuditCondition`).
 * A Fase 3 acrescentou `Quote`, `Contract`, `CommercialLead`, `ServiceCatalogItem` e
 * `CommercialSettings` (G.3.4); a Fase 4 não usa `activity_log`. O catálogo e as configurações
 * são da agência (sem `client_id`); o orçamento e o contato de quem ainda não é cliente também
 * gravam sem `client_id` (o `eraseLead` apaga pelo ULID do contato).
 *
 * Fase 5 (ESPEC-FASE-5, A.7; trilha F0): a galeria ganha as colunas do pacote e da guarda (os ids e
 * o estágio dos avisos ficam fora); perfil CFM com todas as colunas de negócio; conferência só
 * `status`, `post_version` e `confirmed_at`; termo de imagem **nunca** com nome nem finalidade (só
 * tipo, menor, canais, datas, revogação e `has_file`, que o caso de uso deriva de `file_path`);
 * pessoa da aprovação sem conta, tema da pauta e pedido de material. Todas com `client_id`.
 */
export const WEBAPP_AUDITABLE_ATTRIBUTES = Object.freeze({
  Gallery: [
    'title',
    'status',
    'mode',
    'included_count',
    'extra_price_cents',
    'selection_due_at',
    'expires_at',
    'contains_patients',
    'package_source',
    'package_name',
    'package_price_cents',
    'retention_hold',
    'raw_purge_after',
    'delivered_purge_after',
    'raw_purged_at',
    'delivered_purged_at',
  ],
  Quote: ['title', 'status', 'owner_user_id', 'number_seq'],
  Contract: ['title', 'status', 'number_seq'],
  CommercialLead: ['contact_name', 'organization_name', 'status', 'email'],
  ServiceCatalogItem: ['name', 'unit', 'default_price_cents', 'archived_at'],
  CommercialSettings: [
    'contractor_legal_name',
    'contractor_document',
    'signer_user_id',
    'quote_validity_days',
  ],
  ApprovalGuest: ['name', 'email', 'role', 'receives_email', 'removed_at'],
  ContentIdea: ['title', 'month', 'planned_date', 'status', 'version', 'decided_version'],
  MaterialRequest: ['title', 'status', 'due_on'],
  ClientComplianceProfile: [
    'area',
    'identity_kind',
    'responsible_name',
    'crm_number',
    'crm_state',
    'specialty',
    'rqe_number',
    'establishment_crm_number',
    'identification_placement',
    'bio_checked_at',
  ],
  PostComplianceCheck: ['status', 'post_version', 'confirmed_at'],
  ImageConsent: [
    'subject_kind',
    'subject_is_minor',
    'channels',
    'signed_on',
    'valid_until',
    'revoked_at',
    'has_file',
  ],
} as const);

export type WebappAuditableModel = keyof typeof WEBAPP_AUDITABLE_ATTRIBUTES;

/** Apelido gravado em `subject_type` (fora de `LARAVEL_MORPH_CLASSES`: o Laravel não tem). */
export const WEBAPP_AUDITABLE_MORPH: Readonly<Record<WebappAuditableModel, MorphType>> =
  Object.freeze({
    Gallery: MorphType.Gallery,
    Quote: MorphType.Quote,
    Contract: MorphType.Contract,
    CommercialLead: MorphType.CommercialLead,
    ServiceCatalogItem: MorphType.ServiceCatalogItem,
    CommercialSettings: MorphType.CommercialSettings,
    ApprovalGuest: MorphType.ApprovalGuest,
    ContentIdea: MorphType.ContentIdea,
    MaterialRequest: MorphType.MaterialRequest,
    ClientComplianceProfile: MorphType.ClientComplianceProfile,
    PostComplianceCheck: MorphType.PostComplianceCheck,
    ImageConsent: MorphType.ImageConsent,
  });

export interface WebappModelChange {
  model: WebappAuditableModel;
  event: AuditEvent;
  subjectId: number;
  /**
   * Cliente dono do registro (`properties.client_id`). Nulo só para entidade sem cliente: o
   * contato e o orçamento de contato antes da conversão, o catálogo e as configurações da agência
   * (Fase 3).
   */
  clientId: number | null;
  before?: AuditRow | null;
  after?: AuditRow | null;
  /** Quem agiu: contexto (usa o usuário dele) ou id; nulo/sistema = sem causador. */
  causer?: RequestContext | number | null;
}

/**
 * `properties` da linha de auditoria (com `client_id`), ou `null` quando nenhuma coluna
 * auditável mudou (`dontSubmitEmptyLogs`).
 */
export function webappAuditProperties(
  model: WebappAuditableModel,
  event: AuditEvent,
  before: AuditRow | null,
  after: AuditRow | null,
  clientId: number | null,
): Record<string, unknown> | null {
  const properties = auditPropertiesForColumns(
    WEBAPP_AUDITABLE_ATTRIBUTES[model],
    event,
    before,
    after,
  );
  if (properties === null) {
    return null;
  }
  return clientId === null ? properties : { ...properties, client_id: clientId };
}

/**
 * Audita a mudança de uma entidade do webapp na transação do caso de uso. Devolve `false`
 * quando nada foi gravado (nenhuma coluna auditável mudou).
 */
export async function auditWebappChange(tx: DbOrTx, change: WebappModelChange): Promise<boolean> {
  const properties = webappAuditProperties(
    change.model,
    change.event,
    change.before ?? null,
    change.after ?? null,
    change.clientId,
  );
  if (properties === null) {
    return false;
  }
  await recordActivity(
    {
      logName: change.model,
      description: change.event,
      event: change.event,
      subject: { type: WEBAPP_AUDITABLE_MORPH[change.model], id: change.subjectId },
      causerId: causerIdOf(change.causer),
      properties,
    },
    tx,
  );
  return true;
}
