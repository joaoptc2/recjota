import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createSession, validateSessionToken } from '@/server/auth/session';
import { getDb } from '@/server/db/client';
import {
  activityLog,
  clients,
  mediaAssets,
  posts,
  publishLogs,
  sessions,
  users,
} from '@/server/db/schema';
import { getQueue, JobName, QUEUE_NAMES, QueueName } from '@/server/jobs/queues';
import { parseEnv, resetEnvCache } from '@/server/lib/env';
import { INSTAGRAM_ROUTINE_DISABLED_LOG } from '@/server/lib/features';
import { CLI_TEXT, type CliIo, EXIT, runCli } from '@/server/modules/cli/commands';
import { dispatchDuePosts } from '@/server/modules/publishing/dispatcher';
import { restoreInvalidMessage } from '@/server/modules/publishing/restore-list';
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
      migrate: /serviço migrate aplica as migrations.*docker compose run --rm --no-deps migrate/s,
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

describe('opções do Laravel e do Artisan nos comandos que existem aqui', () => {
  it('os apelidos do Laravel aceitam as opções reais (model:prune --model, activitylog:clean --days e --force) e as globais do Artisan (-q, -v, -n, --ansi…): ignoradas, com o aviso de que não mudam nada', async () => {
    const cases: string[][] = [
      ['model:prune', '--model=App\\Models\\PublishLog'],
      ['model:prune', '--model', 'App\\Models\\PublishLog', '--force'],
      ['activitylog:clean', '--days=365'],
      ['activitylog:clean', '--days=365', '--force', '--no-interaction'],
      ['logs:cleanup', '-q', '-v', '--ansi'],
      ['activitylog:clean', '-n', '--quiet', '-vvv', '--no-ansi', '--verbose'],
    ];
    for (const argv of cases) {
      const run = cli();
      expect(await run.run(...argv), argv.join(' ')).toBe(EXIT.ok);
      expect(run.err, argv.join(' ')).toEqual([]);
      const text = run.out.join('\n');
      expect(text, argv.join(' ')).toContain('Limpeza feita');
      if (argv.some((arg) => /^--(model|days|force)/.test(arg))) {
        expect(text, argv.join(' ')).toContain(
          '--model, --days e --force (do Laravel) não mudam nada aqui',
        );
      }
      if (
        argv.some((arg) =>
          /^-(q|v|vvv|n)$|^--(quiet|ansi|no-ansi|no-interaction|verbose)$/.test(arg),
        )
      ) {
        expect(text, argv.join(' ')).toContain('opções do Artisan que não mudam nada aqui');
      }
    }
    // As globais valem em qualquer comando; o comando faz o mesmo de sempre.
    const health = cli();
    expect(await health.run('system:healthcheck', '-n', '-q')).toBe(EXIT.ok);
    expect(health.out[0]).toBe(CLI_TEXT.artisanOptions(['-n', '-q']));
    expect((await jobs(QueueName.System)).map((job) => job.name)).toEqual([JobName.Heartbeat]);
    // Opção que não é do Laravel continua sendo uso errado (código 2), com o nome digitado.
    const wrong = cli();
    expect(await wrong.run('model:prune', '--modelo=PublishLog')).toBe(EXIT.usage);
    expect(wrong.err.join('')).toContain('Opção inválida para model:prune');
  });
});

describe('ambiente inválido', () => {
  it('a mensagem da validação (qual variável corrigir) e o container do worker, não "o Redis não respondeu" nem "erro inesperado"; nada enfileirado', async () => {
    for (const name of ['queue:failed', 'system:healthcheck', 'logs:cleanup', 'queue:retry']) {
      const out: string[] = [];
      const err: string[] = [];
      const log = captureLogger();
      const argv = name === 'queue:retry' ? [name, 'default:1'] : [name];
      const code = await runCli(
        argv,
        { out: (t) => out.push(t), err: (t) => err.push(t), ask: null },
        {
          now: () => NOW,
          logger: log.logger,
          env: () => parseEnv({ NODE_ENV: 'production', APP_KEY: 'curta' }),
        },
      );
      expect(code, name).toBe(EXIT.failed);
      const text = err.join('\n');
      expect(text, name).toContain('Configuração de ambiente inválida');
      expect(text, name).toContain('APP_KEY');
      expect(text, name).toContain('docker compose exec worker node /app/worker/dist/cli.js');
      expect(text, name).not.toContain('Redis não respondeu');
      expect(text, name).not.toContain('erro inesperado');
      expect(out, name).toEqual([]);
    }
    expect(await jobs(QueueName.System)).toEqual([]);
    // A ajuda e os comandos sem equivalente não precisam do ambiente.
    const help = await runCli(
      ['ajuda'],
      { out: () => undefined, err: () => undefined },
      {
        now: () => NOW,
        logger: captureLogger().logger,
        env: () => parseEnv({ NODE_ENV: 'production', APP_KEY: 'curta' }),
      },
    );
    expect(help).toBe(EXIT.ok);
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

  it('publicação automática desligada (Fase 1, ARQUITETURA §34): as duas coletas recusam com o código 1, dizem por quê e não enfileiram nada', async () => {
    vi.stubEnv('INSTAGRAM_ENABLED', 'false');
    resetEnvCache();
    try {
      const account = await createSocialAccount();
      await createPost({
        clientId: account.clientId,
        socialAccountId: account.id,
        state: 'published',
        externalPostId: '18000000000009',
        publishedAt: new Date(NOW.getTime() - 86_400_000),
      });
      for (const command of ['metrics:sync-accounts', 'metrics:sync-posts']) {
        const run = cli();
        expect(await run.run(command), command).toBe(EXIT.failed);
        expect(run.err.join('\n'), command).toBe(INSTAGRAM_ROUTINE_DISABLED_LOG);
        expect(run.out, command).toEqual([]);
      }
      expect(await jobs(QueueName.Metrics)).toEqual([]);
    } finally {
      vi.unstubAllEnvs();
      resetEnvCache();
    }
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
    // Os textos da tela ("desta lista", "Recarregue a página") viram a lista da CLI.
    expect(retry.out.join('')).toContain('veja com cli queue:failed');
    expect(retry.out.join('')).not.toContain('esta lista');
    const again = cli();
    expect(await again.run('queue:retry', ref)).toBe(EXIT.failed);
    expect(again.err.join('')).toBe(`${ref}: ${CLI_TEXT.retryGone}`);
    expect(again.err.join('')).toContain('já saiu da lista');
    const invalid = cli();
    expect(await invalid.run('queue:retry', 'fila-que-nao-existe:1')).toBe(EXIT.failed);
    expect(invalid.err.join('')).toBe(`fila-que-nao-existe:1: ${CLI_TEXT.retryInvalid}`);
    for (const text of [...again.err, ...invalid.err, ...retry.out]) {
      expect(text).not.toMatch(/Recarregue|desta lista/);
    }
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

describe('posts:due e posts:cancel (antes de ligar o worker depois de restaurar um backup)', () => {
  const past = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000);

  async function scenario() {
    const client = await createClient({ name: 'Padaria \u001b[2JPão' });
    const account = await createSocialAccount({ clientId: client.id, username: 'padaria' });
    const base = { clientId: client.id, socialAccountId: account.id };
    // Publicado no Instagram depois da hora do backup: voltou "Agendado" com a data vencida.
    const restored = await createPost({
      ...base,
      state: 'scheduled',
      scheduledAt: past(90),
      caption: 'Pão de queijo quentinho',
    });
    const retry = await createPost({
      ...base,
      state: 'failed',
      approvalStatus: 'approved',
      approvedVersion: 1,
      scheduledAt: past(120),
      lastErrorIsPermanent: false,
      publishAttempts: 1,
      nextAttemptAt: past(5),
    });
    const stuck = await createPost({
      ...base,
      status: 'publishing',
      approvalStatus: 'approved',
      approvedVersion: 1,
      scheduledAt: past(30),
    });
    // Um Story vencido: a linha diz o formato (um Story some do perfil em 24 h).
    const story = await createPost({
      ...base,
      type: 'story',
      state: 'scheduled',
      scheduledAt: past(60),
      caption: null,
    });
    // Fora da lista: futuro, aprovação de outra versão, publicando com container, publicado,
    // excluído e de cliente arquivado.
    const future = await createPost({
      ...base,
      state: 'scheduled',
      scheduledAt: new Date(NOW.getTime() + 3_600_000),
    });
    const otherVersion = await createPost({
      ...base,
      state: 'scheduled',
      scheduledAt: past(10),
      currentVersion: 2,
    });
    await createPost({
      ...base,
      status: 'publishing',
      approvalStatus: 'approved',
      approvedVersion: 1,
      externalContainerId: '1789',
      scheduledAt: past(10),
    });
    await createPost({ ...base, state: 'published', scheduledAt: past(200) });
    await createPost({ ...base, state: 'scheduled', scheduledAt: past(15), deletedAt: past(1) });
    const archived = await createClient({ deletedAt: past(60) });
    await createPost({ clientId: archived.id, state: 'scheduled', scheduledAt: past(15) });
    return { client, restored, retry, stuck, story, future, otherVersion };
  }

  it('posts:due lista exatamente o que o despachante pegaria (vencido, retry vencido, preso em Publicando), com cliente e conta escapados; sem nada, diz que pode ligar', async () => {
    const empty = cli();
    expect(await empty.run('posts:due')).toBe(EXIT.ok);
    expect(empty.out).toEqual(['Nenhum post seria publicado agora: o worker pode ser ligado.']);

    const { restored, retry, stuck, story } = await scenario();
    const due = cli();
    expect(await due.run('posts:due')).toBe(EXIT.ok);
    const lines = due.out.slice(0, -1);
    expect(lines.map((line) => line.slice(0, 26))).toEqual([
      retry.ulid,
      restored.ulid,
      story.ulid,
      stuck.ulid,
    ]);
    expect(lines[1]).toContain(
      'Padaria \\x1B[2JPão  @padaria  Imagem no feed  Agendado  2026-12-05 08:30 UTC  "Pão de queijo quentinho"',
    );
    expect(lines[2]).toContain('@padaria  Story  Agendado  2026-12-05 09:00 UTC  ""');
    expect(lines[0]).toContain('Falhou');
    expect(lines[3]).toContain('Publicando');
    expect(due.out.join('\n')).not.toContain('\u001b');
    expect(due.out.at(-1)).toBe(CLI_TEXT.duePostsFooter(4));
    expect(due.out.at(-1)).toContain('Um Story some do perfil depois de 24 h');

    const limited = cli();
    expect(await limited.run('posts:due', '--limite=1')).toBe(EXIT.ok);
    expect(limited.out.at(-1)).toContain('Há mais de 1');
    expect(await cli().run('posts:due', '--limite=zero')).toBe(EXIT.usage);
  });

  it('posts:due --sem-lista (o banco antigo se perdeu, sem a lista do posts:before-restore) mostra também o que sairia depois ou por uma aprovação — agendado para depois, outra versão, aguardando o cliente com e sem data, rascunho —, e não o publicado, o cancelado, o excluído nem o de cliente arquivado', async () => {
    const empty = cli();
    expect(await empty.run('posts:due', '--sem-lista')).toBe(EXIT.ok);
    expect(empty.out).toEqual([
      'Nenhum post pode sair: nada está agendado, aguardando aprovação, em revisão nem como rascunho. O worker pode ser ligado.',
    ]);
    const { client, restored, retry, stuck, story, future, otherVersion } = await scenario();
    const awaitingNoDate = await createPost({
      clientId: client.id,
      status: 'awaiting_client',
      approvalStatus: 'pending',
      scheduledAt: null,
      caption: 'Sai assim que aprovado',
    });
    const draft = await createPost({ clientId: client.id, state: 'draft' });
    await createPost({ clientId: client.id, status: 'canceled' });
    const all = cli();
    expect(await all.run('posts:due', '--sem-lista')).toBe(EXIT.ok);
    const listed = all.out.slice(0, -1).map((line) => line.slice(0, 26));
    for (const post of [
      restored,
      retry,
      stuck,
      story,
      future,
      otherVersion,
      awaitingNoDate,
      draft,
    ]) {
      expect(listed, post.ulid).toContain(post.ulid);
    }
    // 8 acima, e o publicando com container (o worker o reconsulta e pode publicá-lo).
    expect(listed).toHaveLength(9);
    expect(all.out.find((line) => line.startsWith(awaitingNoDate.ulid))).toContain(
      'Aguardando cliente  sem data  "Sai assim que aprovado"',
    );
    expect(all.out.at(-1)).toBe(CLI_TEXT.mayStillGoOutFooter(9));
    expect(all.out.at(-1)).toContain('cli posts:cancel --ja-publicado <ULID>');
    expect(all.out.join('\n')).not.toContain('\u001b');
  });

  it('posts:cancel tira da fila o agendado (vencido ou ainda por vir), o retry e o preso (este por Falhou → Cancelado), audita, e o despachante não os pega mais; recusa o que não sairia, ULID inválido e o inexistente', async () => {
    const { restored, retry, stuck, story, future, otherVersion } = await scenario();
    // O futuro: publicado antes da hora depois do backup, voltou agendado para uma data que ainda
    // não chegou — sairia de novo nela.
    for (const post of [restored, retry, stuck, story, future]) {
      const run = cli();
      expect(await run.run('posts:cancel', post.ulid.toLowerCase()), run.err.join()).toBe(EXIT.ok);
      expect(run.out[0]).toContain(`Post ${post.ulid} (Padaria \\x1B[2JPão) cancelado`);
    }
    const rows = await getDb().select().from(posts);
    const status = (id: number) => rows.find((row) => row.id === id)?.status;
    expect(
      [restored, retry, stuck, story, future].map((post) => [post.ulid, status(post.id)]),
    ).toEqual([restored, retry, stuck, story, future].map((post) => [post.ulid, 'canceled']));
    expect(rows.find((row) => row.id === retry.id)?.nextAttemptAt).toBeNull();
    const audits = await getDb()
      .select()
      .from(activityLog)
      .where(eq(activityLog.subjectId, restored.id));
    expect(audits.some((row) => row.event === 'updated')).toBe(true);

    const afterwards = cli();
    expect(await afterwards.run('posts:due')).toBe(EXIT.ok);
    expect(afterwards.out).toEqual([
      'Nenhum post seria publicado agora: o worker pode ser ligado.',
    ]);
    const dispatched = await dispatchDuePosts({
      now: NOW,
      logger: captureLogger().logger,
      enqueue: async () => undefined,
    });
    expect(dispatched.dispatched).toBe(0);
    // Nem mais tarde: o futuro cancelado não sai quando a data chega.
    const later = await dispatchDuePosts({
      now: new Date(NOW.getTime() + 2 * 3_600_000),
      logger: captureLogger().logger,
      enqueue: async () => undefined,
    });
    expect(later.dispatched).toBe(0);

    // A aprovação de outra versão o despachante pula: não sairia, nada a cancelar.
    const refused = cli();
    expect(await refused.run('posts:cancel', otherVersion.ulid)).toBe(EXIT.failed);
    expect(refused.err[0]).toContain(
      'Este post não seria publicado pelo worker, nem agora nem na data marcada (situação: Agendado)',
    );
    // Rascunho: também não.
    const draft = await createPost({ clientId: restored.clientId, state: 'draft' });
    const refusedDraft = cli();
    expect(await refusedDraft.run('posts:cancel', draft.ulid)).toBe(EXIT.failed);
    expect(refusedDraft.err[0]).toContain('(situação: Rascunho)');
    const again = cli();
    expect(await again.run('posts:cancel', restored.ulid)).toBe(EXIT.failed);
    expect(again.err[0]).toContain('(situação: Cancelado)');
    const missing = cli();
    expect(await missing.run('posts:cancel', '01K00000000000000000000000')).toBe(EXIT.failed);
    expect(missing.err).toEqual([CLI_TEXT.postNotFound]);
    expect(await cli().run('posts:cancel', 'nao-e-ulid')).toBe(EXIT.usage);
    expect(await cli().run('posts:cancel', restored.ulid, otherVersion.ulid)).toBe(EXIT.usage);
  });

  it('posts:cancel recusa o post que o worker está publicando agora (lock de 15 min)', async () => {
    const { restored } = await scenario();
    await getDb()
      .update(posts)
      .set({ lockedAt: past(2) })
      .where(eq(posts.id, restored.id));
    const locked = cli();
    expect(await locked.run('posts:cancel', restored.ulid)).toBe(EXIT.failed);
    expect(locked.err[0]).toContain('O worker está publicando este post agora');
    const [row] = await getDb().select().from(posts).where(eq(posts.id, restored.id));
    expect(row?.status).toBe('scheduled');
  });
});

describe('sessions:end-all (banco restaurado sem a lista do posts:before-restore)', () => {
  it('sessions:end-all encerra todas as sessões — equipe e clientes, com as inscrições de avisos delas —, a senha continua a mesma e rodar de novo encerra só as abertas desde então; a ajuda e o caminho sem a lista o citam (E1, §32)', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const client = await createClient();
    const viewer = await createUser({ role: RoleName.ClientViewer, clients: [client] });
    const sessionsBefore = [
      await createSession(owner.id, {}, { now: NOW }),
      await createSession(owner.id, {}, { now: NOW }),
      await createSession(viewer.id, {}, { now: NOW }),
    ];
    const passwordBefore = (
      await getDb().select({ hash: users.password }).from(users).where(eq(users.id, viewer.id))
    )[0]?.hash;

    const first = cli();
    expect(await first.run('sessions:end-all')).toBe(EXIT.ok);
    expect(first.out).toEqual([
      '3 sessão(ões) encerrada(s): todos (equipe e clientes) entram de novo, com a mesma senha. Os avisos neste aparelho de cada um voltam a ser ligados depois de entrar.',
    ]);
    for (const { token } of sessionsBefore) {
      expect(await validateSessionToken(token, { now: NOW })).toEqual({ status: 'none' });
    }
    expect(await getDb().select().from(sessions)).toEqual([]);
    expect(
      (await getDb().select({ hash: users.password }).from(users).where(eq(users.id, viewer.id)))[0]
        ?.hash,
    ).toBe(passwordBefore);
    expect(first.log.text()).not.toContain(sessionsBefore[0]?.token ?? '-');

    // Rodar de novo: só a sessão aberta depois do primeiro.
    const reopened = await createSession(owner.id, {}, { now: NOW });
    const again = cli();
    expect(await again.run('sessions:end-all')).toBe(EXIT.ok);
    expect(again.out[0]).toMatch(/^1 sessão\(ões\) encerrada\(s\)/);
    expect(await validateSessionToken(reopened.token, { now: NOW })).toEqual({ status: 'none' });
    const none = cli();
    expect(await none.run('sessions:end-all')).toBe(EXIT.ok);
    expect(none.out[0]).toMatch(/^0 sessão\(ões\) encerrada\(s\)/);

    const help = cli();
    expect(await help.run('ajuda')).toBe(EXIT.ok);
    expect(help.out.join('\n')).toContain('sessions:end-all');
    expect(restoreInvalidMessage()).toContain('sessions:end-all');
    expect(restoreInvalidMessage()).toContain('"Convites pendentes"');
    expect(restoreInvalidMessage()).toContain('papéis rebaixados');
  });
});
