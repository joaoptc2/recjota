import { describe, expect, it } from 'vitest';
import { PostStatus, RoleName } from '@/shared/enums';
import {
  guardPlan,
  isMembershipKey,
  isRoleChangeKey,
  isRoleDemotion,
  laravelRevokedCounts,
  laravelRollbackSql,
  membershipKey,
  mergeRevokedAccess,
  NO_REVOKED_ACCESS,
  parseMembershipKey,
  parseRestorePoint,
  parseRoleChangeKey,
  RESTORE_POINT_FUTURE,
  RESTORE_POINT_HELP,
  readRestorePoint,
  revokedAccessCount,
  revokedAccessCounts,
  revokedAccessSummary,
  roleChangeCounts,
  roleChangeKey,
} from '@/shared/rules/restore-guard';

/**
 * Regras da proteção contra publicar em dobro quando o banco volta para trás (DEPLOY.md 6.9, 6.14,
 * 8.4; ARQUITETURA §32): o ponto do `--desde`, o que fazer com cada post e o SQL do plano de volta.
 */

const NOW = new Date('2026-12-12T15:00:00Z');
const A = '01K0000000000000000000PP01';
const B = '01K0000000000000000000PP02';
const C = '01K0000000000000000000CA01';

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

  it('o nome da cópia cifrada de fora (.gpg) é o mesmo ponto; o ponto no futuro tem motivo próprio, com o rótulo para a mensagem', () => {
    const backup = parseRestorePoint('recjota-20261212-023000.sql.gz', NOW);
    expect(parseRestorePoint('recjota-20261212-023000.sql.gz.gpg', NOW)?.key).toBe(backup?.key);
    expect(parseRestorePoint('/backups/recjota-20261212-023000.sql.gz.gpg', NOW)?.key).toBe(
      backup?.key,
    );
    expect(readRestorePoint('2027-01-01 10:00', NOW)).toEqual({
      ok: false,
      reason: 'future',
      label: '2027-01-01 10:00 UTC',
    });
    expect(readRestorePoint('recjota-20261213-023000.sql.gz', NOW)).toMatchObject({
      reason: 'future',
      label: '2026-12-13 02:30 UTC',
    });
    expect(readRestorePoint('ontem', NOW)).toEqual({ ok: false, reason: 'format' });
    expect(RESTORE_POINT_FUTURE('2027-01-01 10:00 UTC', '2026-12-12 15:00 UTC')).toContain(
      'está no futuro (agora são 2026-12-12 15:00 UTC)',
    );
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
  it('cancela o publicado de qualquer situação menos publicado e cancelado, devolve o alterado a rascunho, sobe a versão (o pedido antigo não decide), revoga os links e não lembra o pedido; a conferência cobre os dois grupos e o pedido pendente da versão atual', () => {
    const result = laravelRollbackSql([A], [B]);
    const targets = `ulid IN ('${A}', '${B}')`;
    expect(result?.statements).toEqual([
      `UPDATE posts SET status = 'canceled', next_attempt_at = NULL, locked_at = NULL WHERE ulid IN ('${A}') AND status NOT IN ('published', 'canceled');`,
      `UPDATE posts SET status = 'draft', next_attempt_at = NULL, locked_at = NULL WHERE ulid IN ('${B}') AND status NOT IN ('published', 'canceled', 'draft');`,
      `UPDATE posts SET current_version = current_version + 1 WHERE (${targets}) AND status <> 'published';`,
      `UPDATE approval_links SET revoked_at = UTC_TIMESTAMP() WHERE revoked_at IS NULL AND post_id IN (SELECT id FROM posts WHERE ${targets});`,
      `UPDATE approvals SET reminded_at = UTC_TIMESTAMP() WHERE status = 'pending' AND reminded_at IS NULL AND post_id IN (SELECT id FROM posts WHERE ${targets});`,
    ]);
    expect(result?.check).toBe(
      `SELECT ulid, status FROM posts WHERE (ulid IN ('${A}') AND status NOT IN ('published', 'canceled')) OR (ulid IN ('${B}') AND status NOT IN ('published', 'canceled', 'draft')) OR ((${targets}) AND status <> 'published' AND EXISTS (SELECT 1 FROM approvals WHERE approvals.post_id = posts.id AND approvals.status = 'pending' AND approvals.post_version = posts.current_version));`,
    );
    expect(laravelRollbackSql([], [])).toBeNull();
    // Só ULIDs válidos vão para o texto colado no phpMyAdmin.
    expect(laravelRollbackSql(["x') OR 1=1 -- "], [])).toBeNull();
    expect(laravelRollbackSql([], [], ["x') OR 1=1 -- "])).toBeNull();
    // Um post nos dois grupos fica só no dos publicados.
    expect(laravelRollbackSql([A], [A])?.statements).toHaveLength(4);
  });

  it('cliente excluído (LGPD) no sistema novo: os posts dele vão a "Cancelado" pelo client_id, sobem de versão, perdem os links e o lembrete; a conferência os cobre; só ele já basta para haver SQL', () => {
    const ofErased = `client_id IN (SELECT id FROM clients WHERE ulid IN ('${C}'))`;
    const only = laravelRollbackSql([], [], [C, C]);
    expect(only?.statements).toEqual([
      `UPDATE posts SET status = 'canceled', next_attempt_at = NULL, locked_at = NULL WHERE ${ofErased} AND status NOT IN ('published', 'canceled');`,
      `UPDATE posts SET current_version = current_version + 1 WHERE (${ofErased}) AND status <> 'published';`,
      `UPDATE approval_links SET revoked_at = UTC_TIMESTAMP() WHERE revoked_at IS NULL AND post_id IN (SELECT id FROM posts WHERE ${ofErased});`,
      `UPDATE approvals SET reminded_at = UTC_TIMESTAMP() WHERE status = 'pending' AND reminded_at IS NULL AND post_id IN (SELECT id FROM posts WHERE ${ofErased});`,
    ]);
    expect(only?.check).toContain(`(${ofErased} AND status NOT IN ('published', 'canceled'))`);
    const both = laravelRollbackSql([A], [], [C]);
    expect(both?.statements.at(-1)).toContain(
      `post_id IN (SELECT id FROM posts WHERE ulid IN ('${A}') OR ${ofErased})`,
    );
  });

  it('acessos retirados pelo sistema novo: revoga links e convites (também os aceitos depois da importação), desconecta contas (sem token) e nuvens, desativa pessoas (nunca o último proprietário ativo do Laravel) e remove o acesso a cliente (o único DELETE); a conferência os cobre num SELECT só (UNION ALL); sozinhos já bastam para haver SQL, e só ULIDs válidos entram', () => {
    const L = '01K0000000000000000000AK01';
    const N = '01K0000000000000000000NV01';
    const S = '01K0000000000000000000SA01';
    const G = '01K0000000000000000000NC01';
    const U = '01K0000000000000000000AA01';
    const NA = '01K0000000000000000000NV02';
    const result = laravelRollbackSql([], [], [], {
      approvalLinks: [L, L, "x') OR 1=1 -- "],
      invitations: [N],
      acceptedInvitations: [NA, N],
      instagramAccounts: [S],
      cloudConnections: [G],
      people: [U],
      memberships: [membershipKey(U, C), "x') OR 1=1 --:y"],
      roleChanges: [],
      galleryLinks: [],
      closedGalleries: [],
    });
    // O proprietário só sai se outro, fora da lista, continua ativo no Laravel (a contagem numa
    // tabela derivada com agregação: o MySQL recusa ler no UPDATE a tabela atualizada).
    const owners =
      "SELECT mhr.model_id FROM model_has_roles mhr JOIN roles r ON r.id = mhr.role_id WHERE r.name = 'owner' AND mhr.model_type = 'App\\\\Models\\\\User'";
    expect(result?.statements).toEqual([
      `UPDATE approval_links SET revoked_at = UTC_TIMESTAMP() WHERE revoked_at IS NULL AND ulid IN ('${L}');`,
      `UPDATE invitations SET revoked_at = UTC_TIMESTAMP() WHERE revoked_at IS NULL AND ulid IN ('${N}', '${NA}');`,
      `UPDATE social_accounts SET deleted_at = COALESCE(deleted_at, UTC_TIMESTAMP()), access_token = NULL, refresh_token = NULL WHERE ulid IN ('${S}');`,
      `UPDATE cloud_connections SET access_token = NULL, refresh_token = NULL, token_expires_at = NULL, status = 'revoked' WHERE ulid IN ('${G}');`,
      `UPDATE users SET is_active = 0 WHERE ulid IN ('${U}') AND (id NOT IN (${owners}) OR (SELECT n FROM (SELECT COUNT(*) AS n FROM users u WHERE u.is_active = 1 AND u.deleted_at IS NULL AND u.ulid NOT IN ('${U}') AND u.id IN (${owners})) AS outros_donos) > 0);`,
      `DELETE FROM client_user WHERE (user_id, client_id) IN (SELECT u.id, c.id FROM users u, clients c WHERE (u.ulid, c.ulid) IN (('${U}', '${C}')));`,
    ]);
    expect(result?.check.split(' UNION ALL ')).toHaveLength(6);
    expect(result?.check).toContain(
      `SELECT ulid, 'pessoa ativa' FROM users WHERE is_active <> 0 AND ulid IN ('${U}') AND (id NOT IN (${owners}) OR (SELECT COUNT(*) AS n FROM users u2 WHERE u2.is_active = 1 AND u2.deleted_at IS NULL AND u2.ulid NOT IN ('${U}') AND u2.id IN (${owners})) > 0)`,
    );
    // O convite aceito depois da importação, sozinho, já basta para haver SQL (no Laravel, ele
    // está pendente).
    expect(
      laravelRollbackSql([], [], [], { ...NO_REVOKED_ACCESS, acceptedInvitations: [NA] })
        ?.statements,
    ).toEqual([
      `UPDATE invitations SET revoked_at = UTC_TIMESTAMP() WHERE revoked_at IS NULL AND ulid IN ('${NA}');`,
    ]);
    expect(result?.check.endsWith(';')).toBe(true);
    // Com posts, a conferência dos posts vem primeiro e as dos acessos se somam a ela.
    const both = laravelRollbackSql([A], [], [], { ...NO_REVOKED_ACCESS, people: [U] });
    expect(both?.check).toMatch(
      /^SELECT ulid, status FROM posts WHERE .* UNION ALL SELECT ulid, 'pessoa ativa' FROM users/,
    );
    expect(
      laravelRollbackSql([], [], [], { ...NO_REVOKED_ACCESS, memberships: ['nada'] }),
    ).toBeNull();
  });
});

describe('acessos retirados', () => {
  it('a chave do acesso a cliente é pessoa:cliente em maiúsculas; soma sem repetir; o resumo diz só os tipos que há', () => {
    const U = '01k0000000000000000000aa01';
    expect(membershipKey(U, C)).toBe(`${U.toUpperCase()}:${C}`);
    expect(isMembershipKey(membershipKey(U, C))).toBe(true);
    expect(parseMembershipKey(membershipKey(U, C))).toEqual({ user: U.toUpperCase(), client: C });
    expect(parseMembershipKey(`${A}`)).toBeNull();
    const merged = mergeRevokedAccess(
      { ...NO_REVOKED_ACCESS, approvalLinks: [A], people: [B] },
      { ...NO_REVOKED_ACCESS, approvalLinks: [A, B] },
    );
    expect(merged.approvalLinks).toEqual([A, B]);
    expect(revokedAccessCount(merged)).toBe(3);
    expect(revokedAccessSummary(revokedAccessCounts(merged))).toBe(
      '2 link(s) de aprovação revogado(s) e 1 pessoa(s) desativada(s)',
    );
    expect(revokedAccessSummary(revokedAccessCounts(NO_REVOKED_ACCESS))).toBe(
      'nenhum acesso retirado',
    );
  });
});

describe('galerias na guarda (Fase 2, ESPEC A.15)', () => {
  const R = '01K0000000000000000000GR01';
  const G = '01K0000000000000000000GA01';

  it('links de galeria e galerias encerradas somam, contam e aparecem no resumo do before/after-restore', () => {
    const merged = mergeRevokedAccess(
      { ...NO_REVOKED_ACCESS, galleryLinks: [R], closedGalleries: [G] },
      { ...NO_REVOKED_ACCESS, galleryLinks: [R], approvalLinks: [A] },
    );
    expect(merged.galleryLinks).toEqual([R]);
    expect(merged.closedGalleries).toEqual([G]);
    expect(revokedAccessCount(merged)).toBe(3);
    expect(revokedAccessSummary(revokedAccessCounts(merged))).toBe(
      '1 link(s) de aprovação revogado(s), 1 link(s) de galeria desativado(s) e 1 galeria(s) encerrada(s)',
    );
  });

  it('o SQL do Laravel ignora as galerias (as tabelas não existem lá): sozinhas não geram SQL, e a contagem do rollback as zera', () => {
    const onlyGalleries = { ...NO_REVOKED_ACCESS, galleryLinks: [R], closedGalleries: [G] };
    expect(laravelRollbackSql([], [], [], onlyGalleries)).toBeNull();
    const counts = laravelRevokedCounts({ ...onlyGalleries, approvalLinks: [A] });
    expect(counts.galleryLinks).toBe(0);
    expect(counts.closedGalleries).toBe(0);
    expect(revokedAccessSummary(counts)).toBe('1 link(s) de aprovação revogado(s)');
    const sql = laravelRollbackSql([], [], [], { ...onlyGalleries, approvalLinks: [A] });
    expect(sql?.statements.join('\n')).not.toContain('galler');
    expect(sql?.statements.join('\n')).not.toContain(R);
  });
});

describe('papéis mudados depois do ponto (E1, §32)', () => {
  it('a chave é pessoa:de:para em maiúsculas, só com papéis que existem; rebaixar é ir para um papel menor do mesmo tipo (promoção e troca de tipo não são)', () => {
    const U = '01k0000000000000000000aa01';
    const key = roleChangeKey(U, RoleName.Gestor, RoleName.Criador);
    expect(key).toBe(`${U.toUpperCase()}:gestor:criador`);
    expect(isRoleChangeKey(key)).toBe(true);
    expect(parseRoleChangeKey(key)).toEqual({
      user: U.toUpperCase(),
      from: RoleName.Gestor,
      to: RoleName.Criador,
    });
    expect(isRoleChangeKey(`${A}:gestor:rei`)).toBe(false);
    expect(isRoleChangeKey(`${A}:gestor`)).toBe(false);
    expect(parseRoleChangeKey(`${A}:dono:criador`)).toBeNull();

    expect(isRoleDemotion(RoleName.Owner, RoleName.Admin)).toBe(true);
    expect(isRoleDemotion(RoleName.Admin, RoleName.Gestor)).toBe(true);
    expect(isRoleDemotion(RoleName.Gestor, RoleName.Criador)).toBe(true);
    expect(isRoleDemotion(RoleName.ClientAdmin, RoleName.ClientViewer)).toBe(true);
    expect(isRoleDemotion(RoleName.Criador, RoleName.Gestor)).toBe(false);
    expect(isRoleDemotion(RoleName.ClientViewer, RoleName.ClientAdmin)).toBe(false);
    expect(isRoleDemotion(RoleName.Gestor, RoleName.Gestor)).toBe(false);
    // De um tipo para outro não é rebaixar (a tela não faz; a lista não reaplica).
    expect(isRoleDemotion(RoleName.Gestor, RoleName.ClientViewer)).toBe(false);
  });

  it('somar listas guarda uma mudança por pessoa — o papel do ponto da mais antiga e o atual da mais nova —, tira a ida e volta ao mesmo papel e conta no resumo', () => {
    const older = {
      ...NO_REVOKED_ACCESS,
      roleChanges: [
        roleChangeKey(A, RoleName.Gestor, RoleName.Criador),
        roleChangeKey(B, RoleName.Admin, RoleName.Gestor),
      ],
    };
    const newer = {
      ...NO_REVOKED_ACCESS,
      roleChanges: [
        roleChangeKey(A, RoleName.Criador, RoleName.Admin),
        roleChangeKey(B, RoleName.Gestor, RoleName.Admin),
      ],
    };
    const merged = mergeRevokedAccess(older, newer);
    expect(merged.roleChanges).toEqual([roleChangeKey(A, RoleName.Gestor, RoleName.Admin)]);
    // A promoção não é acesso retirado (o banco a desfaz; o after-restore só a lista).
    expect(roleChangeCounts(merged)).toEqual({ demotions: 0, promotions: 1 });
    expect(revokedAccessCount(merged)).toBe(0);
    expect(revokedAccessSummary(revokedAccessCounts(merged))).toBe('nenhum acesso retirado');
    const withDemotion = mergeRevokedAccess(merged, {
      ...NO_REVOKED_ACCESS,
      roleChanges: [roleChangeKey(B, RoleName.Admin, RoleName.Criador)],
    });
    expect(roleChangeCounts(withDemotion)).toEqual({ demotions: 1, promotions: 1 });
    expect(revokedAccessCount(withDemotion)).toBe(1);
    expect(revokedAccessSummary(revokedAccessCounts(withDemotion))).toBe(
      '1 papel(is) rebaixado(s)',
    );
    // Somar a mesma lista de novo não muda nada.
    expect(mergeRevokedAccess(merged, merged).roleChanges).toEqual(merged.roleChanges);
  });
});

describe('links de cobrança na guarda (Fase 4, ESPEC A.15)', () => {
  const L = '01K0000000000000000000FC01';

  it('somam, contam e aparecem no resumo; a lista antiga sem o campo vale como nenhum', () => {
    const { financeChargeLinks: _omitted, ...legacy } = NO_REVOKED_ACCESS;
    const merged = mergeRevokedAccess(legacy, {
      ...NO_REVOKED_ACCESS,
      financeChargeLinks: [L],
    });
    expect(merged.financeChargeLinks).toEqual([L]);
    expect(mergeRevokedAccess(legacy, legacy).financeChargeLinks).toEqual([]);
    expect(revokedAccessCount(legacy)).toBe(0);
    expect(revokedAccessSummary(revokedAccessCounts(merged))).toBe(
      '1 link(s) de cobrança desativado(s)',
    );
  });

  it('o SQL do Laravel ignora os links de cobrança (a tabela não existe lá) e a contagem do rollback os zera', () => {
    const only = { ...NO_REVOKED_ACCESS, financeChargeLinks: [L] };
    expect(laravelRollbackSql([], [], [], only)).toBeNull();
    expect(laravelRevokedCounts(only).financeChargeLinks).toBe(0);
  });
});
