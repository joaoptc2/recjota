import { getTableName, is } from 'drizzle-orm';
import { PgTable } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import { POLICIES_BY_TABLE, TABLES_WITHOUT_POLICY } from '@/server/authz/policies';
import { BASIC_POLICY_ACTIONS } from '@/server/authz/policy';
import * as schema from '@/server/db/schema';

/** Equivalente ao tests/Feature/PolicyCoverageTest.php do Laravel (AUTH-252, AUTH-253). */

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

describe('cobertura das policies', () => {
  it('toda tabela de negócio tem policy (as demais são infraestrutura, com motivo)', () => {
    expect(tables.length).toBe(33);
    const missing = tables.filter(
      (table) =>
        !Object.hasOwn(POLICIES_BY_TABLE, table) && !Object.hasOwn(TABLES_WITHOUT_POLICY, table),
    );
    expect(missing, `tabelas sem policy: ${missing.join(', ')}`).toEqual([]);
    // Nada de entrada sobrando para tabela que não existe.
    for (const table of [
      ...Object.keys(POLICIES_BY_TABLE),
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

  it('toda policy cobre viewAny, view, create, update e delete', () => {
    for (const [table, { policy }] of Object.entries(POLICIES_BY_TABLE)) {
      for (const action of BASIC_POLICY_ACTIONS) {
        expect(typeof policy[action], `${table}.${action}`).toBe('function');
      }
    }
  });
});
