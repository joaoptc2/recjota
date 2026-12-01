import { and, count, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { type RequestContext, systemContext, withActiveClient } from '@/server/authz/context';
import { canAccessClient, clientIdsFor, tenantScope } from '@/server/authz/tenancy';
import { getDb } from '@/server/db/client';
import { clients, posts, tasks } from '@/server/db/schema';
import { ForbiddenError } from '@/server/lib/errors';
import { RoleName, UserType } from '@/shared/enums';
import { contextFor } from '../../helpers/auth';
import { resetDb } from '../../helpers/db';
import { createClient, createPost, createTask, createUser } from '../../helpers/factories';

async function countPosts(ctx: RequestContext): Promise<number> {
  const [row] = await getDb()
    .select({ n: count() })
    .from(posts)
    .where(tenantScope(ctx, posts.clientId));
  return row?.n ?? 0;
}

async function countTasks(ctx: RequestContext): Promise<number> {
  const [row] = await getDb()
    .select({ n: count() })
    .from(tasks)
    .where(tenantScope(ctx, tasks.clientId));
  return row?.n ?? 0;
}

async function visibleClients(ctx: RequestContext): Promise<number[]> {
  const rows = await getDb()
    .select({ id: clients.id })
    .from(clients)
    .where(tenantScope(ctx, clients.id))
    .orderBy(clients.id);
  return rows.map((row) => row.id);
}

describe('multi-tenancy (escopo explícito)', () => {
  beforeEach(async () => {
    await resetDb();
  });

  it('o escopo esconde registros de outro cliente (3 posts em A, 5 em B, 2 tarefas em B)', async () => {
    const a = await createClient();
    const b = await createClient();
    for (let i = 0; i < 3; i++) await createPost({ clientId: a.id });
    for (let i = 0; i < 5; i++) await createPost({ clientId: b.id });
    for (let i = 0; i < 2; i++) await createTask({ clientId: b.id });

    const criador = await createUser({ role: RoleName.Criador, clients: [a] });
    const ctx = await contextFor(criador);
    expect(await countPosts(ctx)).toBe(3);
    expect(await countTasks(ctx)).toBe(0);
    expect(await visibleClients(ctx)).toEqual([a.id]);

    // Combina com outras condições.
    const [row] = await getDb()
      .select({ n: count() })
      .from(posts)
      .where(and(tenantScope(ctx, posts.clientId), eq(posts.clientId, b.id)));
    expect(row?.n).toBe(0);
  });

  it('usuário sem vínculo não enxerga nada', async () => {
    const a = await createClient();
    await createPost({ clientId: a.id });
    const criador = await createUser({ role: RoleName.Criador });
    const ctx = await contextFor(criador);
    expect(ctx.accessibleClientIds).toEqual([]);
    expect(await countPosts(ctx)).toBe(0);
    expect(await visibleClients(ctx)).toEqual([]);
  });

  it('owner e admin da agência alcançam todos os clientes sem vínculo', async () => {
    const a = await createClient();
    const b = await createClient();
    await createPost({ clientId: a.id });
    await createPost({ clientId: b.id });
    for (const role of [RoleName.Owner, RoleName.Admin]) {
      const ctx = await contextFor(await createUser({ role }));
      expect(ctx.accessibleClientIds).toBe('all');
      expect(await countPosts(ctx)).toBe(2);
      expect(canAccessClient(ctx, b.id)).toBe(true);
    }
  });

  it('usuário do tipo cliente com papel owner não enxerga todos (exige agência)', async () => {
    const a = await createClient();
    await createClient();
    const weird = await createUser({ role: RoleName.Owner, type: UserType.Client, clients: [a] });
    expect(await clientIdsFor(weird)).toEqual([a.id]);
  });

  it('cliente arquivado sai do alcance', async () => {
    const a = await createClient();
    const archived = await createClient({ deletedAt: new Date() });
    const gestor = await createUser({ role: RoleName.Gestor, clients: [a, archived] });
    expect(await clientIdsFor(gestor)).toEqual([a.id]);
  });

  it('usuário do cliente com 1 cliente fica travado nele; com 2 vê a união sem cliente ativo', async () => {
    const a = await createClient();
    const b = await createClient();
    const one = await contextFor(await createUser({ role: RoleName.ClientAdmin, clients: [a] }));
    expect(one.activeClientId).toBe(a.id);
    const two = await contextFor(await createUser({ role: RoleName.ClientAdmin, clients: [a, b] }));
    expect(two.activeClientId).toBeNull();
    expect(two.accessibleClientIds).toEqual([a.id, b.id]);
    // Gestor (agência) com 1 cliente não é travado.
    const gestor = await contextFor(await createUser({ role: RoleName.Gestor, clients: [a] }));
    expect(gestor.activeClientId).toBeNull();
  });

  it('cliente ativo filtra a lista, mas só dentro do alcance', async () => {
    const a = await createClient();
    const b = await createClient();
    const c = await createClient();
    await createPost({ clientId: a.id });
    await createPost({ clientId: b.id });
    const owner = await contextFor(await createUser({ role: RoleName.Owner }));
    expect(await countPosts(withActiveClient(owner, b.id))).toBe(1);
    const gestor = await contextFor(await createUser({ role: RoleName.Gestor, clients: [a] }));
    expect(() => withActiveClient(gestor, c.id)).toThrow(ForbiddenError);
  });

  it('jobs usam systemContext(): o escopo é suspenso só explicitamente', async () => {
    const a = await createClient();
    const b = await createClient();
    await createPost({ clientId: b.id });
    await createPost({ clientId: b.id });
    const criador = await contextFor(await createUser({ role: RoleName.Criador, clients: [a] }));
    expect(await countPosts(criador)).toBe(0);
    expect(await countPosts(systemContext())).toBe(2);
    expect(systemContext().system).toBe(true);
  });
});
