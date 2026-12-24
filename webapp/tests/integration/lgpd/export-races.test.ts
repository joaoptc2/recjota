import { and, eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { buildRequestContext } from '@/server/authz/context';
import { getDb, getPool } from '@/server/db/client';
import { activityLog, clients, users } from '@/server/db/schema';
import { MorphType } from '@/server/db/schema/morph';
import { NotFoundError } from '@/server/lib/errors';
import { CLIENT_MESSAGES } from '@/server/modules/clients/rules';
import { activeExportCount } from '@/server/modules/lgpd/export';
import { resetDb, resetRedis } from '../../helpers/db';
import { seedClientWithEverything } from '../../helpers/lgpd';
import { setupTemporaryStorage } from '../../helpers/media';
import { readZip, type ZipContents } from '../../helpers/zip';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);

/**
 * Exportação LGPD x exclusão definitiva que comita no meio do começo da exportação (pendência 1
 * do D3b, ARQUITETURA §30). O gancho é encadeado (sem relógio): o limite por pessoa
 * (`consumeRateLimit`) roda entre "achou o cliente" e "gravou a auditoria export", e o
 * `recordActivity` roda dentro da transação curta que trava o cliente (`FOR KEY SHARE`).
 */

const hooks: {
  beforeRateLimit: null | (() => Promise<void>);
  insideAudit: null | (() => Promise<void>);
} = { beforeRateLimit: null, insideAudit: null };

vi.mock('@/server/auth/rate-limit', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/server/auth/rate-limit')>();
  return {
    ...original,
    consumeRateLimit: async (...args: Parameters<typeof original.consumeRateLimit>) => {
      const run = hooks.beforeRateLimit;
      hooks.beforeRateLimit = null;
      if (run !== null) await run();
      return original.consumeRateLimit(...args);
    },
  };
});

vi.mock('@/server/audit', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/server/audit')>();
  return {
    ...original,
    recordActivity: async (...args: Parameters<typeof original.recordActivity>) => {
      const result = await original.recordActivity(...args);
      const run = args[0].event === 'export' ? hooks.insideAudit : null;
      if (run !== null) {
        hooks.insideAudit = null;
        await run();
      }
      return result;
    },
  };
});

const storage = setupTemporaryStorage('rj-lgpd-export-races-');

async function ownerContext(ownerId: number) {
  const [row] = await getDb().select().from(users).where(eq(users.id, ownerId));
  if (row === undefined) throw new Error('dono não encontrado');
  return buildRequestContext(row);
}

/** Espera uma sessão do banco ficar parada esperando trava (`wait_event_type = 'Lock'`). */
async function waitForLockWaiter(match: string) {
  await vi.waitFor(
    async () => {
      const { rows } = await getPool().query<{ n: string }>(
        `select count(*)::text as n from pg_stat_activity
          where wait_event_type = 'Lock' and query ilike $1`,
        [`%${match}%`],
      );
      expect(Number(rows[0]?.n ?? 0)).toBeGreaterThan(0);
    },
    { timeout: 10_000, interval: 20 },
  );
}

describe('exportação LGPD x exclusão definitiva (corridas do começo da exportação)', () => {
  beforeEach(async () => {
    await resetDb();
    await resetRedis();
    hooks.beforeRateLimit = null;
    hooks.insideAudit = null;
  });

  it('exclusão que comita entre "achou o cliente" e a auditoria: a exportação responde 404 (cliente não encontrado), nenhum zip sai e nenhuma auditoria "export" sobra do cliente apagado', async () => {
    const seeded = await seedClientWithEverything(storage.root(), { name: 'Padaria Corrida' });
    const { startClientExport } = await import('@/server/modules/lgpd/export');
    const { eraseClient } = await import('@/server/modules/lgpd/erase');
    const ctx = await ownerContext(seeded.owner.id);
    let erased = false;
    hooks.beforeRateLimit = async () => {
      await eraseClient(seeded.client.id, { causerId: seeded.owner.id });
      erased = true;
    };

    const outcome = await startClientExport(ctx, seeded.client.ulid).then(
      () => 'zip',
      (error: unknown) => error,
    );

    expect(erased).toBe(true);
    expect(outcome).toBeInstanceOf(NotFoundError);
    expect((outcome as NotFoundError).message).toBe(CLIENT_MESSAGES.clientNotFound);
    expect(await getDb().select().from(clients).where(eq(clients.id, seeded.client.id))).toEqual(
      [],
    );
    expect(
      await getDb()
        .select()
        .from(activityLog)
        .where(
          and(
            eq(activityLog.subjectType, MorphType.Client),
            eq(activityLog.subjectId, seeded.client.id),
          ),
        ),
    ).toEqual([]);
    expect(await getDb().select().from(activityLog).where(eq(activityLog.event, 'export'))).toEqual(
      [],
    );
    // A vaga do processo voltou: a recusa não deixa exportação "em andamento" presa.
    expect(activeExportCount()).toBe(0);
  });

  it('exclusão que chega durante a auditoria espera o commit dela (FOR KEY SHARE x FOR UPDATE) e leva a auditoria junto; a exportação sai inteira da fotografia de antes ou responde 404, nunca um zip pela metade nem auditoria órfã', async () => {
    const seeded = await seedClientWithEverything(storage.root(), { name: 'Padaria Espera' });
    const { startClientExport } = await import('@/server/modules/lgpd/export');
    const { eraseClient } = await import('@/server/modules/lgpd/erase');
    const ctx = await ownerContext(seeded.owner.id);
    let erasing: Promise<unknown> = Promise.resolve();
    hooks.insideAudit = async () => {
      // A auditoria já foi gravada (sem commit) e o cliente está travado em FOR KEY SHARE: a
      // exclusão começa e fica parada no FOR UPDATE do cliente até a transação curta comitar.
      erasing = eraseClient(seeded.client.id, { causerId: seeded.owner.id });
      await waitForLockWaiter('for update');
    };

    const outcome: ZipContents | Error = await startClientExport(ctx, seeded.client.ulid).then(
      async ({ stream }) => readZip(Buffer.from(await new Response(stream).arrayBuffer())),
      (error: unknown) => (error instanceof Error ? error : new Error(String(error))),
    );
    await erasing;

    if (outcome instanceof Error) {
      // A fotografia abriu depois do commit da exclusão.
      expect(outcome).toBeInstanceOf(NotFoundError);
    } else {
      // A fotografia abriu antes: o zip sai completo, com o cliente como estava.
      expect(outcome.has('LEIA-ME.txt')).toBe(true);
      // 29 do Laravel e da Fase 2 + 11 do comercial (passo C9) + 8 do financeiro (passo F4-9).
      expect(outcome.names.filter((name) => name.endsWith('.json'))).toHaveLength(48);
      expect(outcome.json<{ name: string }>('cliente.json').name).toBe('Padaria Espera');
    }
    // Em qualquer ordem, a exclusão levou o cliente e a auditoria "export" junto.
    expect(await getDb().select().from(clients).where(eq(clients.id, seeded.client.id))).toEqual(
      [],
    );
    expect(await getDb().select().from(activityLog).where(eq(activityLog.event, 'export'))).toEqual(
      [],
    );
    const { rows } = await getDb().execute<{ n: string }>(
      sql`select count(*)::text as n from activity_log where event = 'erase'`,
    );
    expect(rows[0]?.n).toBe('1');
    await vi.waitFor(() => expect(activeExportCount()).toBe(0));
  });
});
