import { getTableName, is } from 'drizzle-orm';
import { PgTable } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import {
  POLICIES_BY_TABLE,
  TABLES_WITHOUT_POLICY,
  WEBAPP_POLICIES_BY_TABLE,
  WEBAPP_TABLES_WITHOUT_POLICY,
} from '@/server/authz/policies';
import { BASIC_POLICY_ACTIONS } from '@/server/authz/policy';
import * as schema from '@/server/db/schema';

/**
 * Equivalente ao tests/Feature/PolicyCoverageTest.php do Laravel (AUTH-252, AUTH-253), com o
 * registro separado das entidades que só o webapp tem (ESPEC-FASES-2-4, A.2).
 */

const tables = (Object.values(schema) as unknown[])
  .filter((value): value is PgTable => is(value, PgTable))
  .map((table) => getTableName(table))
  .sort();

/** Os 26 models de ../app/Models. */
const LARAVEL_MODELS = [
  'Approval',
  'ApprovalLink',
  'Brief',
  'CalendarEvent',
  'Campaign',
  'Client',
  'ClientSetting',
  'CloudConnection',
  'Comment',
  'HashtagSet',
  'Invitation',
  'MediaAsset',
  'MediaFolder',
  'MetricAccountDaily',
  'MetricPost',
  'Post',
  'PostMedia',
  'PostVersion',
  'PublishLog',
  'PublishingQuota',
  'Report',
  'Setting',
  'SocialAccount',
  'SystemHeartbeat',
  'Task',
  'User',
];

/**
 * As 33 tabelas de antes das Fases 2 a 4 (o espelho do Laravel e as de infraestrutura do
 * webapp). Cada fase soma as suas pelos dois registros do webapp: a contagem deixa de ser fixa,
 * mas uma tabela a mais sem registro continua quebrando o teste.
 */
const TABLES_BEFORE_PHASE_2 = 33;

describe('cobertura das policies', () => {
  it('toda tabela de negócio tem policy (as demais são infraestrutura, com motivo)', () => {
    expect(tables.length).toBe(
      TABLES_BEFORE_PHASE_2 +
        Object.keys(WEBAPP_POLICIES_BY_TABLE).length +
        Object.keys(WEBAPP_TABLES_WITHOUT_POLICY).length,
    );
    const missing = tables.filter(
      (table) =>
        !Object.hasOwn(POLICIES_BY_TABLE, table) &&
        !Object.hasOwn(WEBAPP_POLICIES_BY_TABLE, table) &&
        !Object.hasOwn(TABLES_WITHOUT_POLICY, table),
    );
    expect(missing, `tabelas sem policy: ${missing.join(', ')}`).toEqual([]);
    // Nada de entrada sobrando para tabela que não existe.
    for (const table of [
      ...Object.keys(POLICIES_BY_TABLE),
      ...Object.keys(WEBAPP_POLICIES_BY_TABLE),
      ...Object.keys(TABLES_WITHOUT_POLICY),
    ]) {
      expect(tables, `tabela inexistente no registro: ${table}`).toContain(table);
    }
  });

  it('todo model do Laravel tem a sua policy', () => {
    const models = Object.values(POLICIES_BY_TABLE)
      .map((entry) => entry.model)
      .sort();
    expect(models).toEqual([...LARAVEL_MODELS].sort());
  });

  it('os registros não se sobrepõem e as tabelas do webapp sem policy estão no mapa único', () => {
    const laravel = Object.keys(POLICIES_BY_TABLE);
    const webapp = Object.keys(WEBAPP_POLICIES_BY_TABLE);
    const without = Object.keys(TABLES_WITHOUT_POLICY);
    for (const table of webapp) {
      expect(laravel, table).not.toContain(table);
      expect(without, table).not.toContain(table);
    }
    for (const table of laravel) {
      expect(without, table).not.toContain(table);
    }
    for (const [table, reason] of Object.entries(WEBAPP_TABLES_WITHOUT_POLICY)) {
      expect(TABLES_WITHOUT_POLICY[table as keyof typeof TABLES_WITHOUT_POLICY]).toBe(reason);
    }
  });

  it('Fase 2: as 6 policies das galerias e as 3 tabelas de galeria sem policy', () => {
    expect(Object.keys(WEBAPP_POLICIES_BY_TABLE)).toEqual(
      expect.arrayContaining([
        'galleries',
        'gallery_comments',
        'gallery_downloads',
        'gallery_items',
        'gallery_reviewers',
        'gallery_submissions',
      ]),
    );
    expect(Object.keys(WEBAPP_TABLES_WITHOUT_POLICY)).toEqual(
      expect.arrayContaining(['gallery_events', 'gallery_selection_items', 'gallery_suggestions']),
    );
  });

  it('Fase 3: as 9 policies do comercial e as 6 tabelas do comercial sem policy (57 tabelas)', () => {
    const commercialWithPolicy = [
      'commercial_settings',
      'service_catalog_items',
      'commercial_leads',
      'quotes',
      'quote_versions',
      'contracts',
      'contract_versions',
      'contract_signers',
      'commercial_links',
    ];
    const commercialWithout = [
      'document_sequences',
      'quote_items',
      'quote_installments',
      'commercial_otp_challenges',
      'quote_acceptances',
      'commercial_events',
    ];
    expect(Object.keys(WEBAPP_POLICIES_BY_TABLE)).toEqual(
      expect.arrayContaining(commercialWithPolicy),
    );
    expect(Object.keys(WEBAPP_TABLES_WITHOUT_POLICY)).toEqual(
      expect.arrayContaining(commercialWithout),
    );
    // A contagem total (57 depois da Fase 3) é conferida no caso da Fase 4, que soma a dela.
  });

  it('Fase 4: as 10 policies do financeiro e as 2 tabelas do financeiro sem policy', () => {
    const financeWithPolicy = [
      'finance_accounts',
      'finance_categories',
      'finance_client_profiles',
      'finance_recurrences',
      'finance_entries',
      'finance_payments',
      'finance_invoices',
      'finance_files',
      'finance_charge_links',
      'finance_collection_events',
    ];
    const financeWithout = ['finance_recurrence_amounts', 'finance_events'];
    expect(Object.keys(WEBAPP_POLICIES_BY_TABLE)).toEqual(
      expect.arrayContaining(financeWithPolicy),
    );
    expect(Object.keys(WEBAPP_TABLES_WITHOUT_POLICY)).toEqual(
      expect.arrayContaining(financeWithout),
    );
    // A contagem total (69 depois da Fase 4) é conferida no caso da Fase 5, que soma a dela.
  });

  it('Fase 5: as 7 policies novas e as 2 tabelas sem policy (78 tabelas)', () => {
    const phase5WithPolicy = [
      'approval_guests',
      'content_ideas',
      'material_requests',
      'material_request_items',
      'client_compliance_profiles',
      'post_compliance_checks',
      'image_consents',
    ];
    const phase5Without = ['image_consent_media', 'image_consent_post_takedowns'];
    expect(Object.keys(WEBAPP_POLICIES_BY_TABLE)).toEqual(expect.arrayContaining(phase5WithPolicy));
    expect(Object.keys(WEBAPP_TABLES_WITHOUT_POLICY)).toEqual(
      expect.arrayContaining(phase5Without),
    );
    for (const table of phase5Without) {
      // O motivo diz por onde a autorização passa (o termo, o post): nunca vazio.
      const reason = (WEBAPP_TABLES_WITHOUT_POLICY as Readonly<Record<string, string>>)[table];
      expect(reason?.length ?? 0, table).toBeGreaterThan(20);
    }
    // Fase 2 (6 + 3), Fase 3 (9 + 6), Fase 4 (10 + 2) e Fase 5 (7 + 2) sobre as 33 de antes: 78
    // (ESPEC-FASES-2-4 A.2/A.16; ESPEC-FASE-5 A.7).
    expect(Object.keys(WEBAPP_POLICIES_BY_TABLE)).toHaveLength(6 + 9 + 10 + 7);
    expect(Object.keys(WEBAPP_TABLES_WITHOUT_POLICY)).toHaveLength(3 + 6 + 2 + 2);
    expect(tables).toHaveLength(78);
  });

  it('toda policy cobre viewAny, view, create, update e delete', () => {
    // Os dois registros: o espelho do Laravel e o das entidades só do webapp.
    for (const [table, { policy }] of [
      ...Object.entries(POLICIES_BY_TABLE),
      ...Object.entries(WEBAPP_POLICIES_BY_TABLE),
    ]) {
      for (const action of BASIC_POLICY_ACTIONS) {
        expect(typeof policy[action], `${table}.${action}`).toBe('function');
      }
    }
  });
});
