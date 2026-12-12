import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { getDb } from '@/server/db/client';
import { activityLog, clients, mediaAssets, publishLogs, users } from '@/server/db/schema';
import { getQueue, JobName, QUEUE_NAMES, QueueName } from '@/server/jobs/queues';
import { type CliIo, EXIT, runCli } from '@/server/modules/cli/commands';
import { retryFailedJob } from '@/server/modules/system/actions/retry-failed-job';
import { readQueueHealth } from '@/server/modules/system/failed-jobs';
import { RoleName } from '@/shared/enums';
import { LGPD_MESSAGES } from '@/shared/rules/lgpd';
import { contextFor } from '../../helpers/auth';
import { resetDb, resetRedis } from '../../helpers/db';
import {
  createClient,
  createMediaAsset,
  createPost,
  createSocialAccount,
  createUser,
} from '../../helpers/factories';
import { createFailedJobs, obliterateQueues } from '../../helpers/failed-jobs';
import { captureLogger } from '../../helpers/log-capture';
import { setupTemporaryStorage } from '../../helpers/media';

/**
 * CLI de manutenção (ARQUITETURA §31): cada comando chamado como função com o argv, contra o
 * Postgres e o Redis reais. Argumentos inválidos voltam com o código 2 **antes** de enfileirar
 * qualquer coisa.
 */

setupTemporaryStorage('rj-cli-');
const NOW = new Date('2026-12-05T10:00:00Z');

beforeEach(async () => {
  await resetDb();
  await resetRedis();
  await obliterateQueues(QUEUE_NAMES);
});

function cli(ask: CliIo['ask'] = null) {
  const out: string[] = [];
  const err: string[] = [];
  const log = captureLogger();
  return {
    out,
    err,
    log,
    run: (...argv: string[]) =>
      runCli(
        argv,
        { out: (t) => out.push(t), err: (t) => err.push(t), ask },
        { now: () => NOW, logger: log.logger },
      ),
  };
}

async function jobs(queue: QueueName) {
  return getQueue(queue).getJobs(['waiting', 'delayed', 'prioritized']);
}

describe('ajuda, comando desconhecido e comandos do Laravel sem equivalente', () => {
  it('ajuda em pt-BR com todos os comandos e as descrições do Laravel; sem comando, a ajuda com o código 2; desconhecido, código 2', async () => {
    const help = cli();
    expect(await help.run('ajuda')).toBe(EXIT.ok);
    const text = help.out.join('\n');
    for (const name of [
      'system:healthcheck',
      'reports:monthly [--mes=AAAA-MM] [--sem-envio]',
      'metrics:sync-accounts [--dia=AAAA-MM-DD]',
      'metrics:sync-posts',
      'logs:cleanup',
      'queue:failed',
      'queue:retry',
      'clients:erase',
      'media:derivatives',
      'Códigos de saída',
      // As descrições dos comandos do Laravel (METRICAS-096).
      'Enfileira a coleta das métricas diárias de cada conta do Instagram conectada',
      'Enfileira a coleta das métricas dos posts publicados recentemente',
      'Gera e envia o relatório mensal em PDF de cada cliente',
    ]) {
      expect(text).toContain(name);
    }
    expect(await cli().run()).toBe(EXIT.usage);
    const unknown = cli();
    expect(await unknown.run('apagar-tudo')).toBe(EXIT.usage);
    expect(unknown.err.join('')).toContain('Comando desconhecido');
  });

  it('queue-drain, cache-clear, cache-build, schedule-run, backup, migrate e as rotinas do agendador explicam o equivalente (código 3)', async () => {
    const expected: Record<string, RegExp> = {
      'queue-drain': /worker é permanente/,
      'queue:work': /worker é permanente/,
      'cache-clear': /não guarda configuração/,
      'optimize:clear': /não guarda configuração/,
      'cache-build': /build do Next/,
      'schedule-run': /rodam dentro do worker/,
      'schedule:run': /rodam dentro do worker/,
      backup: /docker compose exec backup backup\.sh once/,
      'backup:database': /docker compose exec backup backup\.sh once/,
      migrate: /aplica as migrations ao subir/,
      'sync-roles': /vivem no código/,
      'tokens:refresh': /rodam sozinhas no worker/,
    };
    for (const [name, message] of Object.entries(expected)) {
      const run = cli();
      expect(await run.run(name), name).toBe(EXIT.noEquivalent);
      expect(run.out.join(''), name).toMatch(message);
    }
  });

  it('os comandos sem equivalente chamados com as opções de sempre do Laravel (--reter, --dias, --limite, --horas) explicam com o código 3, nunca "opção inválida"', async () => {
    for (const argv of [
      ['backup:database', '--reter=14'],
      ['tokens:refresh', '--dias=10', '--idade-minima=24'],
      ['posts:dispatch-due', '--limite=20'],
      ['approvals:remind', '--horas=24'],
      ['instagram:check-containers', '--limite=20'],
      ['queue:work', '--stop-when-empty', 'database'],
    ]) {
      const run = cli();
      expect(await run.run(...argv), argv.join(' ')).toBe(EXIT.noEquivalent);
      expect(run.err, argv.join(' ')).toEqual([]);
      expect(run.out.join(''), argv.join(' ')).toMatch(/Sem equivalente/);
    }
  });

  it('opção inválida cita o nome digitado (o apelido do Laravel) e o comando daqui; --help de um comando mostra o uso (código 0)', async () => {
    const alias = cli();
    expect(await alias.run('activitylog:clean', '--dias=5')).toBe(EXIT.usage);
    expect(alias.err.join('')).toBe(
      'Opção inválida para activitylog:clean. Uso: logs:cleanup (activitylog:clean é o logs:cleanup daqui)',
    );
    for (const flag of ['--help', '-h', '--ajuda']) {
      const help = cli();
      expect(await help.run('reports:monthly', flag), flag).toBe(EXIT.ok);
      expect(help.out.join('\n')).toContain('Uso: reports:monthly [--mes=AAAA-MM] [--sem-envio]');
    }
    expect(await jobs(QueueName.Reports)).toEqual([]);
  });
});

describe('reports:monthly', () => {
  it('enfileira o PDF do mês pedido de cada cliente ativo com conta, sem envio com --sem-envio', async () => {
    const active = await createClient({ name: 'Ativo' });
    await createSocialAccount({ clientId: active.id });
    await createClient({ name: 'Sem conta' });
    const run = cli();
    expect(await run.run('reports:monthly', '--mes=2026-10', '--sem-envio')).toBe(EXIT.ok);
    const queued = await jobs(QueueName.Reports);
    expect(
      queued.map((job) => [job.name, job.data.clientId, job.data.month, job.data.send]),
    ).toEqual([[JobName.GenerateMonthlyReport, active.id, '2026-10', false]]);
    expect(run.out.at(-1)).toMatch(/1/);
  });

  it('--mes fora de AAAA-MM: código 2 com a mensagem, e nada enfileirado', async () => {
    const active = await createClient();
    await createSocialAccount({ clientId: active.id });
    for (const value of ['2026-13', '26-10', '2026-1', 'outubro']) {
      const run = cli();
      expect(await run.run('reports:monthly', `--mes=${value}`), value).toBe(EXIT.usage);
      expect(run.err.join('')).toContain('--mes precisa estar no formato AAAA-MM');
    }
    const extra = cli();
    expect(await extra.run('reports:monthly', '--mes')).toBe(EXIT.usage);
    // Ano fora de 2000–2100: recusado antes do banco (o Postgres recusaria o ano 0000).
    for (const value of ['0000-01', '1999-12', '2101-01']) {
      const run = cli();
      expect(await run.run('reports:monthly', `--mes=${value}`, '--sem-envio'), value).toBe(
        EXIT.usage,
      );
      expect(run.err.join('')).toContain('--mes precisa ter o ano entre 2000 e 2100');
    }
    expect(await jobs(QueueName.Reports)).toEqual([]);
  });

  it('nome de cliente com controles de terminal (gravado antes da limpeza, ou importado): a saída os mostra escapados, sem executar', async () => {
    const active = await createClient({
      name: 'Padaria \u001b[2J\u001b]0;HACK\u0007 \u202eSul\r',
    });
    await createSocialAccount({ clientId: active.id });
    const run = cli();
    expect(await run.run('reports:monthly', '--mes=2026-10', '--sem-envio')).toBe(EXIT.ok);
    const text = run.out.join('\n');
    expect(text).toContain('Padaria \\x1B[2J\\x1B]0;HACK\\x07 \\u202ESul\\x0D: relatório de');
    // biome-ignore lint/suspicious/noControlCharactersInRegex: confere que nenhum controle saiu cru
    expect(text).not.toMatch(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202e]/);
  });
});

describe('coletas de métricas', () => {
  it('metrics:sync-accounts --dia: um job por conta conectada com o dia pedido; dia inválido ou que não terminou → código 2 sem enfileirar', async () => {
    const account = await createSocialAccount();
    await createSocialAccount({ state: 'expired' });
    for (const value of ['2026-02-30', '2026-12-05', '2026-12-06', '05/12/2026', '0000-01-01']) {
      const run = cli();
      expect(await run.run('metrics:sync-accounts', `--dia=${value}`), value).toBe(EXIT.usage);
    }
    expect(await jobs(QueueName.Metrics)).toEqual([]);
    const run = cli();
    expect(await run.run('metrics:sync-accounts', '--dia=2026-11-30')).toBe(EXIT.ok);
    const queued = await jobs(QueueName.Metrics);
    expect(queued.map((job) => job.data)).toEqual([
      { socialAccountId: account.id, date: '2026-11-30' },
    ]);
    // Sem --dia: ontem (UTC).
    await obliterateQueues([QueueName.Metrics]);
    expect(await cli().run('metrics:sync-accounts')).toBe(EXIT.ok);
    expect((await jobs(QueueName.Metrics)).map((job) => job.data.date)).toEqual(['2026-12-04']);
  });

  it('metrics:sync-posts --limite e --dias; valores inválidos → código 2', async () => {
    const account = await createSocialAccount();
    for (const days of [1, 2, 3]) {
      await createPost({
        clientId: account.clientId,
        socialAccountId: account.id,
        state: 'published',
        externalPostId: `1800000000000${days}`,
        publishedAt: new Date(NOW.getTime() - days * 86_400_000 + 60_000),
      });
    }
    expect(await cli().run('metrics:sync-posts', '--limite=0')).toBe(EXIT.usage);
    expect(await cli().run('metrics:sync-posts', '--dias=abc')).toBe(EXIT.usage);
    expect(await jobs(QueueName.Metrics)).toEqual([]);
    const run = cli();
    expect(await run.run('metrics:sync-posts', '--dias=30', '--limite=2')).toBe(EXIT.ok);
    expect(await jobs(QueueName.Metrics)).toHaveLength(2);
    expect(run.out.join('')).toContain('2 post(s) enfileirado(s)');
  });
});

describe('logs:cleanup e system:healthcheck', () => {
  it('logs:cleanup (e o apelido activitylog:clean) apaga o log de publicação com mais de 90 dias e diz quanto', async () => {
    const post = await createPost();
    await getDb()
      .insert(publishLogs)
      .values([
        {
          postId: post.id,
          attempt: 1,
          stage: 'container',
          succeeded: true,
          createdAt: new Date(NOW.getTime() - 100 * 86_400_000),
        },
        {
          postId: post.id,
          attempt: 1,
          stage: 'container',
          succeeded: true,
          createdAt: new Date(NOW.getTime() - 10 * 86_400_000),
        },
      ]);
    const run = cli();
    expect(await run.run('activitylog:clean')).toBe(EXIT.ok);
    expect(run.out.join('')).toContain('1 linha(s) do log de publicação');
    expect(await getDb().select({ id: publishLogs.id }).from(publishLogs)).toHaveLength(1);
  });

  it('system:healthcheck enfileira o batimento na fila system (o worker grava)', async () => {
    const run = cli();
    expect(await run.run('system:healthcheck')).toBe(EXIT.ok);
    expect((await jobs(QueueName.System)).map((job) => job.name)).toEqual([JobName.Heartbeat]);
    expect(run.out.join('')).toContain('Configurações → Saúde do sistema');
  });
});

describe('queue:failed e queue:retry', () => {
  it('lista os falhados e devolve um à fila em nome do primeiro owner ativo; repetir diz que já saiu da lista', async () => {
    await createUser({ role: RoleName.Owner });
    const [job] = await createFailedJobs([
      { name: JobName.CleanupLogs, payload: {}, message: 'falhou de propósito' },
    ]);
    const list = cli();
    expect(await list.run('queue:failed')).toBe(EXIT.ok);
    const ref = `${QueueName.Default}:${job?.id}`;
    expect(list.out.join('\n')).toContain(ref);
    expect(list.out.join('\n')).toContain('falhou de propósito');

    const retry = cli();
    expect(await retry.run('queue:retry', ref)).toBe(EXIT.ok);
    expect(retry.out.join('')).toContain(String(job?.id));
    const again = cli();
    expect(await again.run('queue:retry', ref)).toBe(EXIT.failed);
    expect(again.err.join('')).toContain('já saiu da lista');
    const health = await readQueueHealth();
    expect(health.status === 'ok' && health.failedTotal).toBe(0);
  });

  it('sem argumento: código 2; sem owner ativo: código 1 com o que fazer', async () => {
    expect(await cli().run('queue:retry')).toBe(EXIT.usage);
    const run = cli();
    expect(await run.run('queue:retry', 'default:1')).toBe(EXIT.failed);
    expect(run.err.join('')).toContain('Não há proprietário ativo');
  });

  it('a CLI e a tela tentam de novo o mesmo job ao mesmo tempo: ele volta à fila uma vez só', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const [job] = await createFailedJobs([{ name: JobName.CleanupLogs, payload: {} }]);
    const ref = `${QueueName.Default}:${job?.id}`;
    const run = cli();
    const [fromCli, fromScreen] = await Promise.allSettled([
      run.run('queue:retry', ref),
      retryFailedJob(await contextFor(owner), { ref }),
    ]);
    const successes = [
      fromCli.status === 'fulfilled' && fromCli.value === EXIT.ok,
      fromScreen.status === 'fulfilled',
    ].filter(Boolean);
    expect(successes).toHaveLength(1);
    const waiting = await getQueue(QueueName.Default).getJobs(['waiting']);
    expect(waiting.filter((entry) => entry.id === job?.id)).toHaveLength(1);
  });
});

describe('clients:erase (exclusão LGPD pela CLI)', () => {
  it('nome errado não apaga nada; o nome exato apaga, com a mensagem do Laravel e o erase sem causador', async () => {
    const client = await createClient({ name: 'Padaria da Esquina' });
    const wrong = cli();
    expect(await wrong.run('clients:erase', client.ulid, '--confirmar=Padaria')).toBe(EXIT.failed);
    expect(wrong.err.join('')).toContain(LGPD_MESSAGES.confirmMismatch);
    expect(await getDb().select().from(clients).where(eq(clients.id, client.id))).toHaveLength(1);

    const right = cli();
    expect(await right.run('clients:erase', client.ulid, '--confirmar=Padaria da Esquina')).toBe(
      EXIT.ok,
    );
    expect(right.out.join('')).toBe(
      'Cliente "Padaria da Esquina" excluído definitivamente: 0 arquivo(s) e 0 usuário(s) do portal removidos. Isto não pode ser desfeito.',
    );
    expect(await getDb().select().from(clients).where(eq(clients.id, client.id))).toHaveLength(0);
    const [erase] = await getDb().select().from(activityLog).where(eq(activityLog.event, 'erase'));
    expect(erase?.causerId).toBeNull();

    const again = cli();
    expect(await again.run('clients:erase', client.ulid, '--confirmar=Padaria da Esquina')).toBe(
      EXIT.failed,
    );
    expect(again.err.join('')).toContain('já tinha sido excluído');
  });

  it('cliente arquivado também sai; sem --confirmar fora de um terminal: código 2; no terminal, pergunta o nome', async () => {
    const archived = await createClient({
      name: 'Loja Arquivada',
      deletedAt: new Date('2026-11-01T00:00:00Z'),
    });
    expect(await cli().run('clients:erase', archived.ulid)).toBe(EXIT.usage);
    const questions: string[] = [];
    const run = cli(async (question) => {
      questions.push(question);
      return 'Loja Arquivada';
    });
    expect(await run.run('clients:erase', archived.ulid)).toBe(EXIT.ok);
    expect(questions[0]).toContain('Digite o nome do cliente');
    expect(await getDb().select().from(clients).where(eq(clients.id, archived.id))).toHaveLength(0);
  });

  it('ULID malformado → código 2; ULID que nunca existiu → "não encontrado"; NUL no nome não dá erro inesperado', async () => {
    expect(await cli().run('clients:erase', '../../etc')).toBe(EXIT.usage);
    const missing = cli();
    expect(await missing.run('clients:erase', '01KAAAAAAAAAAAAAAAAAAAAAAA', '--confirmar=X')).toBe(
      EXIT.failed,
    );
    expect(missing.err.join('')).toContain('Cliente não encontrado');
    const client = await createClient({ name: 'Nome' });
    const nul = cli();
    expect(await nul.run('clients:erase', client.ulid, '--confirmar=Outro\u0000')).toBe(
      EXIT.failed,
    );
    expect(nul.err.join('')).toContain(LGPD_MESSAGES.confirmMismatch);
    expect(await getDb().select().from(clients).where(eq(clients.id, client.id))).toHaveLength(1);
    expect(await getDb().select().from(users)).toHaveLength(0);
  });
});

describe('mídia', () => {
  it('media:derivatives enfileira as miniaturas de toda mídia pendente (e só delas); sem pendentes, diz que não há nada', async () => {
    const empty = cli();
    expect(await empty.run('media:derivatives')).toBe(EXIT.ok);
    expect(empty.out.join('')).toContain('Nada a fazer');
    const client = await createClient();
    const pending = [
      await createMediaAsset({ clientId: client.id, processingStatus: 'pending' }),
      await createMediaAsset({ clientId: client.id, processingStatus: 'pending' }),
    ];
    await createMediaAsset({ clientId: client.id });
    const run = cli();
    expect(await run.run('media:derivatives')).toBe(EXIT.ok);
    const queued = await jobs(QueueName.Default);
    expect(queued.map((job) => job.data.assetId).sort()).toEqual(
      pending.map((asset) => asset.id).sort(),
    );
    expect(run.out.join('')).toContain('2 mídia(s) enfileirada(s)');
    const limited = cli();
    await obliterateQueues([QueueName.Default]);
    expect(await limited.run('media:derivatives', '--limite=1')).toBe(EXIT.ok);
    expect(await jobs(QueueName.Default)).toHaveLength(1);
    expect(await getDb().select().from(mediaAssets)).toHaveLength(3);
  });

  it('media:cleanup-temp roda a limpeza de hora em hora e diz o que fez; --orfaos (do Laravel) é aceito e não muda nada', async () => {
    const run = cli();
    expect(await run.run('media:cleanup-temp')).toBe(EXIT.ok);
    expect(run.out.join('')).toMatch(/temporário\(s\) removido\(s\)/);
    const orphans = cli();
    expect(await orphans.run('media:cleanup-temp', '--orfaos')).toBe(EXIT.ok);
    expect(orphans.out.join('\n')).toContain(
      '--orfaos não muda nada aqui: as pastas órfãs (de cliente excluído) sempre são recolhidas.',
    );
    expect(orphans.out.join('\n')).toMatch(/temporário\(s\) removido\(s\)/);
  });
});
