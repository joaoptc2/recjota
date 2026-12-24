import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getDb } from '@/server/db/client';
import { clients, contracts } from '@/server/db/schema';
import { QueueName } from '@/server/jobs/queues';
import { CLI_TEXT, EXIT, runCli } from '@/server/modules/cli/commands';
import { contractWorld, signedContract } from '../../helpers/contract-flow';
import { resetDb, resetRedis } from '../../helpers/db';
import { obliterateQueues } from '../../helpers/failed-jobs';
import { captureLogger } from '../../helpers/log-capture';
import { useInlineMail } from '../../helpers/mail';
import { setupTemporaryStorage } from '../../helpers/media';
import { resetFakeRequest } from '../../helpers/next';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);

/**
 * `cli clients:erase` com contrato assinado (achados AUD-07 e OPS-01): a tela exige a caixa "Já
 * baixei os PDFs assinados"; a CLI tem o equivalente, `--contratos-baixados`. Sem ele, a CLI diz o
 * que fazer (com o nome da opção, não o texto da caixa da tela) e nada sai do banco.
 */

setupTemporaryStorage('rj-cli-erase-');

function cli() {
  const out: string[] = [];
  const err: string[] = [];
  const log = captureLogger();
  return {
    out,
    err,
    run: (...argv: string[]) =>
      runCli(
        argv,
        { out: (text) => out.push(text), err: (text) => err.push(text), ask: null },
        { now: () => new Date('2026-12-24T10:00:00Z'), logger: log.logger },
      ),
  };
}

describe('clients:erase com contrato assinado', () => {
  useInlineMail();

  beforeEach(async () => {
    await resetDb();
    await resetRedis();
    await obliterateQueues([QueueName.Mail, QueueName.Reports]);
    resetFakeRequest();
  });

  it('sem --contratos-baixados recusa com a mensagem da CLI e não apaga; com a opção, exclui o cliente e os contratos', async () => {
    const world = await contractWorld();
    const signed = await signedContract(world);
    const [contract] = await getDb()
      .select({ clientId: contracts.clientId })
      .from(contracts)
      .where(eq(contracts.ulid, signed.contractUlid));
    const [client] = await getDb()
      .select({ ulid: clients.ulid, name: clients.name })
      .from(clients)
      .where(eq(clients.id, contract?.clientId ?? 0));
    if (client === undefined) {
      throw new Error('sem cliente');
    }

    const refused = cli();
    expect(await refused.run('clients:erase', client.ulid, `--confirmar=${client.name}`)).toBe(
      EXIT.failed,
    );
    expect(refused.err.join('\n')).toBe(CLI_TEXT.eraseSignedContracts);
    expect(refused.err.join('\n')).toContain('--contratos-baixados');
    expect(refused.err.join('\n')).not.toContain('Marque a caixa');
    expect(await getDb().select().from(clients).where(eq(clients.ulid, client.ulid))).toHaveLength(
      1,
    );

    const help = cli();
    expect(await help.run('ajuda')).toBe(EXIT.ok);
    expect(help.out.join('\n')).toContain('--contratos-baixados');

    const erased = cli();
    expect(
      await erased.run(
        'clients:erase',
        client.ulid,
        `--confirmar=${client.name}`,
        '--contratos-baixados',
      ),
    ).toBe(EXIT.ok);
    expect(erased.out.join('\n')).toContain('excluído definitivamente');
    expect(await getDb().select().from(clients).where(eq(clients.ulid, client.ulid))).toHaveLength(
      0,
    );
    expect(
      await getDb().select().from(contracts).where(eq(contracts.ulid, signed.contractUlid)),
    ).toHaveLength(0);
  });
});
