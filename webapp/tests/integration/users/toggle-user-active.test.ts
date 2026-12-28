import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { createSession, validateSessionToken } from '@/server/auth/session';
import { getDb } from '@/server/db/client';
import { activityLog, approvalLinks, users } from '@/server/db/schema';
import { DomainError, ForbiddenError, NotFoundError, ValidationError } from '@/server/lib/errors';
import { toggleUserActive } from '@/server/modules/users/actions/toggle-user-active';
import { RoleName } from '@/shared/enums';
import { contextFor } from '../../helpers/auth';
import { resetDb } from '../../helpers/db';
import {
  createApprovalLink,
  createClient,
  createPost,
  createUser,
  type UserRow,
} from '../../helpers/factories';

async function isActive(user: UserRow): Promise<boolean | undefined> {
  const [row] = await getDb()
    .select({ isActive: users.isActive })
    .from(users)
    .where(eq(users.id, user.id));
  return row?.isActive;
}

async function auditCount(user: UserRow): Promise<number> {
  const rows = await getDb()
    .select({ id: activityLog.id })
    .from(activityLog)
    .where(and(eq(activityLog.subjectType, 'user'), eq(activityLog.subjectId, user.id)));
  return rows.length;
}

async function domainError(promise: Promise<unknown>): Promise<DomainError> {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(DomainError);
  return error as DomainError;
}

describe('ativar/desativar usuário', () => {
  beforeEach(async () => {
    await resetDb();
  });

  it('owner desativa e reativa um gestor; nada é apagado; auditoria com antes/depois', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const gestor = await createUser({ role: RoleName.Gestor, name: 'Gil' });
    const ctx = await contextFor(owner);

    const off = await toggleUserActive(ctx, gestor.ulid, { active: false });
    expect(off.message).toBe(
      'Gil desativado(a). Ele(a) não consegue mais entrar; nada foi apagado.',
    );
    expect(off.user.isActive).toBe(false);
    expect(await isActive(gestor)).toBe(false);

    const on = await toggleUserActive(ctx, gestor.ulid, { active: true });
    expect(on.message).toBe('Gil reativado(a).');
    expect(await isActive(gestor)).toBe(true);

    const logs = await getDb()
      .select()
      .from(activityLog)
      .where(and(eq(activityLog.subjectType, 'user'), eq(activityLog.subjectId, gestor.id)))
      .orderBy(activityLog.id);
    expect(logs).toHaveLength(2);
    expect(logs[0]).toMatchObject({
      logName: 'User',
      description: 'updated',
      event: 'updated',
      causerType: 'user',
      causerId: owner.id,
      properties: { attributes: { is_active: false }, old: { is_active: true } },
    });
    expect(logs[1]?.properties).toEqual({
      attributes: { is_active: true },
      old: { is_active: false },
    });
  });

  it('a sessão aberta do desativado cai na próxima validação', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const gestor = await createUser({ role: RoleName.Gestor });
    const { token } = await createSession(gestor.id);
    await toggleUserActive(await contextFor(owner), gestor.ulid, { active: false });
    expect((await validateSessionToken(token)).status).toBe('deactivated');
  });

  it('ninguém desativa a si mesmo', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    await createUser({ role: RoleName.Owner });
    const error = await domainError(
      toggleUserActive(await contextFor(owner), owner.ulid, { active: false }),
    );
    expect(error.message).toBe(
      'Você não pode desativar a própria conta. Peça a outro administrador.',
    );
    expect(await isActive(owner)).toBe(true);
  });

  it('admin não desativa owner; owner desativa outro owner; o último owner ativo nunca cai', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const secondOwner = await createUser({ role: RoleName.Owner });
    const admin = await createUser({ role: RoleName.Admin });

    const byAdmin = await domainError(
      toggleUserActive(await contextFor(admin), owner.ulid, { active: false }),
    );
    expect(byAdmin.message).toBe('Só o proprietário da agência pode desativar outro proprietário.');
    expect(await isActive(owner)).toBe(true);

    await toggleUserActive(await contextFor(owner), secondOwner.ulid, { active: false });
    expect(await isActive(secondOwner)).toBe(false);

    // Outro owner (inativo) tentando derrubar o único ativo recebe a mesma recusa.
    const last = await domainError(
      toggleUserActive(await contextFor(secondOwner), owner.ulid, { active: false }),
    );
    expect(last.message).toBe(
      'Este é o único proprietário ativo. Promova outro usuário a proprietário antes de desativá-lo.',
    );
    expect(await isActive(owner)).toBe(true);
  });

  it('dois owners que se desativam ao mesmo tempo: sobra exatamente um ativo (trava de transação, AUTH-329)', async () => {
    for (let round = 0; round < 5; round += 1) {
      await resetDb();
      const ownerA = await createUser({ role: RoleName.Owner, name: 'Ana' });
      const ownerB = await createUser({ role: RoleName.Owner, name: 'Bia' });
      const [ctxA, ctxB] = await Promise.all([contextFor(ownerA), contextFor(ownerB)]);
      // Os dois contextos foram montados com os dois ativos: só a trava no
      // banco impede que cada um conte o outro como "outro owner ativo".
      const results = await Promise.allSettled([
        toggleUserActive(ctxA, ownerB.ulid, { active: false }),
        toggleUserActive(ctxB, ownerA.ulid, { active: false }),
      ]);
      const active = await getDb()
        .select({ id: users.id })
        .from(users)
        .where(and(eq(users.role, RoleName.Owner), eq(users.isActive, true)));
      expect(active).toHaveLength(1);
      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
      const failed = results.find((result) => result.status === 'rejected');
      expect(failed?.status === 'rejected' && (failed.reason as DomainError).code).toBe(
        'last_active_owner',
      );
    }
  });

  it('owner excluído não conta como "outro owner ativo"', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const ghost = await createUser({ role: RoleName.Owner, deletedAt: new Date() });
    // Contexto montado enquanto o ator ainda estava ativo (ex.: desativado
    // por outra pessoa no meio da requisição): só sobra a regra do último owner.
    const actor = await createUser({ role: RoleName.Owner });
    const ctx = await contextFor(actor);
    await getDb().update(users).set({ isActive: false }).where(eq(users.id, actor.id));
    expect(ghost.deletedAt).not.toBeNull();
    const error = await domainError(toggleUserActive(ctx, owner.ulid, { active: false }));
    expect(error.code).toBe('last_active_owner');
  });

  it('reativar owner inativo não tem restrição de papel', async () => {
    await createUser({ role: RoleName.Owner });
    const inactiveOwner = await createUser({ role: RoleName.Owner, isActive: false });
    const admin = await createUser({ role: RoleName.Admin });
    await toggleUserActive(await contextFor(admin), inactiveOwner.ulid, { active: true });
    expect(await isActive(inactiveOwner)).toBe(true);
  });

  it('autoriza update no alvo: gestor (sem users.manage) recebe 403', async () => {
    const client = await createClient();
    const gestor = await createUser({ role: RoleName.Gestor, clients: [client] });
    const criador = await createUser({ role: RoleName.Criador, clients: [client] });
    await expect(
      toggleUserActive(await contextFor(gestor), criador.ulid, { active: false }),
    ).rejects.toBeInstanceOf(ForbiddenError);
    expect(await isActive(criador)).toBe(true);
  });

  it('só alcança usuários da agência (não excluídos): cliente e ULID desconhecido → não encontrado', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const client = await createClient();
    const viewer = await createUser({ role: RoleName.ClientViewer, clients: [client] });
    const deleted = await createUser({ role: RoleName.Gestor, deletedAt: new Date() });
    const ctx = await contextFor(owner);
    for (const ulid of [viewer.ulid, deleted.ulid, '01JZZZZZZZZZZZZZZZZZZZZZZZ', 'x']) {
      await expect(toggleUserActive(ctx, ulid, { active: false })).rejects.toBeInstanceOf(
        NotFoundError,
      );
    }
  });

  it('página desatualizada: "Desativar" num usuário que outra pessoa já desativou não o reativa; responde o estado atual, sem auditoria nova e sem revogar nada de novo (revisão E4)', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const admin = await createUser({ role: RoleName.Admin });
    const gestor = await createUser({ role: RoleName.Gestor, name: 'Gil' });
    // As duas telas foram abertas com o Gil ativo; a dona desativa primeiro.
    const first = await toggleUserActive(await contextFor(owner), gestor.ulid, { active: false });
    expect(first.changed).toBe(true);
    expect(await auditCount(gestor)).toBe(1);
    // Um link enviado ao e-mail dele depois da desativação (dado importado): não é tocado.
    const client = await createClient();
    const post = await createPost({ clientId: client.id, state: 'awaitingClient' });
    const { link } = await createApprovalLink({ post, recipientEmail: gestor.email });

    // O admin, com a página velha, toca em "Desativar" e confirma.
    const stale = await toggleUserActive(await contextFor(admin), gestor.ulid, { active: false });
    expect(stale).toMatchObject({
      changed: false,
      message: 'Gil já estava desativado(a). Nada mudou.',
    });
    expect(stale.user.isActive).toBe(false);
    expect(await isActive(gestor)).toBe(false);
    expect(await auditCount(gestor)).toBe(1);
    const [kept] = await getDb()
      .select({ revokedAt: approvalLinks.revokedAt })
      .from(approvalLinks)
      .where(eq(approvalLinks.id, link.id));
    expect(kept?.revokedAt).toBeNull();
  });

  it('"Ativar" num usuário já ativo não muda nada nem audita; as recusas da mudança (a si mesmo, owner, último owner) só valem quando há mudança; busca (404) e policy (403) valem sempre (revisão E4)', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const admin = await createUser({ role: RoleName.Admin });
    const criador = await createUser({ role: RoleName.Criador, name: 'Carla' });
    const ownerCtx = await contextFor(owner);

    const again = await toggleUserActive(ownerCtx, criador.ulid, { active: true });
    expect(again).toMatchObject({
      changed: false,
      message: 'Carla já estava ativo(a). Nada mudou.',
    });
    expect(await isActive(criador)).toBe(true);
    expect(await auditCount(criador)).toBe(0);

    // "Ativar" a si mesmo (já ativo) e o admin "ativando" o único owner (já ativo): nada a mudar.
    expect(await toggleUserActive(ownerCtx, owner.ulid, { active: true })).toMatchObject({
      changed: false,
    });
    expect(
      await toggleUserActive(await contextFor(admin), owner.ulid, { active: true }),
    ).toMatchObject({ changed: false });
    expect(await auditCount(owner)).toBe(0);

    // A policy e a busca vêm antes do "nada mudou": sem permissão → 403; usuário do cliente → 404.
    const client = await createClient();
    const gestor = await createUser({ role: RoleName.Gestor, clients: [client] });
    const linkedCriador = await createUser({ role: RoleName.Criador, clients: [client] });
    await expect(
      toggleUserActive(await contextFor(gestor), linkedCriador.ulid, { active: true }),
    ).rejects.toBeInstanceOf(ForbiddenError);
    const viewer = await createUser({ role: RoleName.ClientViewer, clients: [client] });
    await expect(toggleUserActive(ownerCtx, viewer.ulid, { active: true })).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });

  it('estado pretendido ausente ou inválido: recusa com o que fazer, sem mudar nada (revisão E4)', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const criador = await createUser({ role: RoleName.Criador });
    const ctx = await contextFor(owner);
    for (const input of [undefined, {}, { active: 'false' }, { active: 0 }, null]) {
      const error = await toggleUserActive(ctx, criador.ulid, input).then(
        () => null,
        (e: unknown) => e,
      );
      expect(error).toBeInstanceOf(ValidationError);
      expect((error as ValidationError).message).toBe(
        'Não deu para saber se era para ativar ou desativar. Atualize a página e tente de novo.',
      );
    }
    expect(await isActive(criador)).toBe(true);
    expect(await auditCount(criador)).toBe(0);
  });
});
