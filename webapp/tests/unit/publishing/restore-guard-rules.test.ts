import { describe, expect, it } from 'vitest';
import { PostStatus } from '@/shared/enums';
import {
  guardPlan,
  laravelRollbackSql,
  parseRestorePoint,
  RESTORE_POINT_HELP,
} from '@/shared/rules/restore-guard';

/**
 * Regras da proteção contra publicar em dobro quando o banco volta para trás (DEPLOY.md 6.9, 6.14,
 * 8.4; ARQUITETURA §32): o ponto do `--desde`, o que fazer com cada post e o SQL do plano de volta.
 */

const NOW = new Date('2026-12-12T15:00:00Z');
const A = '01K0000000000000000000PP01';
const B = '01K0000000000000000000PP02';

describe('parseRestorePoint', () => {
  it('aceita o nome do backup (com ou sem /backups/), a data e hora UTC e importacao; recusa o resto, data que não existe e ponto no futuro', () => {
    const backup = parseRestorePoint('recjota-20261212-023000.sql.gz', NOW);
    expect(backup).toMatchObject({ kind: 'instant', label: '2026-12-12 02:30 UTC' });
    expect(backup?.kind === 'instant' && backup.at.toISOString()).toBe('2026-12-12T02:30:00.000Z');
    expect(parseRestorePoint('/backups/recjota-20261212-023000.sql.gz', NOW)?.key).toBe(
      backup?.key,
    );
    // O mesmo instante digitado à mão é o mesmo ponto (a lista guardada casa com ele).
    expect(parseRestorePoint('2026-12-12 02:30', NOW)?.key).toBe(backup?.key);
    expect(parseRestorePoint('2026-12-12T02:30', NOW)?.key).toBe(backup?.key);
    expect(parseRestorePoint('importacao', NOW)).toMatchObject({ kind: 'import' });
    expect(parseRestorePoint('Importação', NOW)).toMatchObject({ kind: 'import' });
    for (const bad of [
      '',
      'ontem',
      '2026-02-30 10:00',
      '2026-12-12 25:00',
      '12/12/2026 02:30',
      'recjota-20261312-023000.sql.gz',
      '2026-12-13 10:00', // depois de agora
      'recjota-20261213-023000.sql.gz',
      `2026-12-12 02:30${'x'.repeat(200)}`,
    ]) {
      expect(parseRestorePoint(bad, NOW), bad).toBeNull();
    }
    expect(parseRestorePoint(undefined, NOW)).toBeNull();
    expect(RESTORE_POINT_HELP).toContain('recjota-AAAAMMDD-HHMMSS.sql.gz');
  });
});

describe('guardPlan', () => {
  const statuses = PostStatus.values;

  it('publicado depois do ponto: Cancelado de qualquer situação menos Publicado e Cancelado (Aguardando cliente, Em revisão interna, Ajustes solicitados e rascunho também), Publicando por Falhou', () => {
    for (const status of statuses) {
      const plan = guardPlan('published', { status, deleted: false });
      if (status === PostStatus.Published || status === PostStatus.Canceled) {
        expect(plan.kind, status).toBe('none');
        continue;
      }
      expect(plan, status).toEqual({
        kind: 'transition',
        steps:
          status === PostStatus.Publishing
            ? [PostStatus.Failed, PostStatus.Canceled]
            : [PostStatus.Canceled],
        target: PostStatus.Canceled,
      });
    }
  });

  it('alterado depois do ponto: Rascunho (o rascunho e o reprovado ficam); excluído não muda', () => {
    for (const status of statuses) {
      const plan = guardPlan('changed', { status, deleted: false });
      const kept: readonly PostStatus[] = [
        PostStatus.Published,
        PostStatus.Canceled,
        PostStatus.Draft,
        PostStatus.Rejected,
      ];
      if (kept.includes(status)) {
        expect(plan.kind, status).toBe('none');
        continue;
      }
      expect(plan, status).toMatchObject({ kind: 'transition', target: PostStatus.Draft });
    }
    expect(guardPlan('published', { status: PostStatus.Scheduled, deleted: true })).toEqual({
      kind: 'none',
      reason: 'deleted',
    });
  });
});

describe('laravelRollbackSql', () => {
  it('cancela o publicado de qualquer situação menos publicado e cancelado, devolve o alterado a rascunho, revoga os links e não lembra o pedido; a conferência cobre os dois grupos', () => {
    const result = laravelRollbackSql([A], [B]);
    expect(result?.statements).toEqual([
      `UPDATE posts SET status = 'canceled', next_attempt_at = NULL, locked_at = NULL WHERE ulid IN ('${A}') AND status NOT IN ('published', 'canceled');`,
      `UPDATE posts SET status = 'draft', next_attempt_at = NULL, locked_at = NULL WHERE ulid IN ('${B}') AND status NOT IN ('published', 'canceled', 'draft');`,
      `UPDATE approval_links SET revoked_at = UTC_TIMESTAMP() WHERE revoked_at IS NULL AND post_id IN (SELECT id FROM posts WHERE ulid IN ('${A}', '${B}'));`,
      `UPDATE approvals SET reminded_at = UTC_TIMESTAMP() WHERE status = 'pending' AND reminded_at IS NULL AND post_id IN (SELECT id FROM posts WHERE ulid IN ('${A}', '${B}'));`,
    ]);
    expect(result?.check).toBe(
      `SELECT ulid, status FROM posts WHERE (ulid IN ('${A}') AND status NOT IN ('published', 'canceled')) OR (ulid IN ('${B}') AND status NOT IN ('published', 'canceled', 'draft'));`,
    );
    expect(laravelRollbackSql([], [])).toBeNull();
    // Só ULIDs válidos vão para o texto colado no phpMyAdmin.
    expect(laravelRollbackSql(["x') OR 1=1 -- "], [])).toBeNull();
    // Um post nos dois grupos fica só no dos publicados.
    expect(laravelRollbackSql([A], [A])?.statements).toHaveLength(3);
  });
});
