import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { tentarDeNovo } from '@/app/_actions/system';
import SettingsPage from '@/app/painel/configuracoes/page';
import { createSession, SESSION_COOKIE } from '@/server/auth/session';
import { getDb } from '@/server/db/client';
import { systemHeartbeats } from '@/server/db/schema';
import { getQueue, JobName, QUEUE_NAMES, QueueName } from '@/server/jobs/queues';
import { resetEnvCache } from '@/server/lib/env';
import { getSystemHealthPanel } from '@/server/modules/system/queries';
import { RoleName } from '@/shared/enums';
import { HEARTBEAT_NAME } from '@/shared/rules/system-health';
import { contextFor } from '../../helpers/auth';
import { resetDb, resetRedis } from '../../helpers/db';
import { createClient, createSocialAccount, createUser } from '../../helpers/factories';
import { createFailedJobs, obliterateQueues, setFailedAt } from '../../helpers/failed-jobs';
import { fakeRequest, resetFakeRequest } from '../../helpers/next';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);
vi.mock('next/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/navigation')>()),
  useRouter: () => ({ refresh: () => undefined }),
}));
const refresh = vi.hoisted(() => vi.fn());
vi.mock('next/cache', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/cache')>()),
  refresh,
}));

/**
 * A seção "Saúde do sistema" de Configurações (o Blade do `AgencySettings` e o
 * `AgencySettingsPageTest` do Laravel; ARQUITETURA §29): batimento, jobs falhados com
 * "Tentar de novo", tokens, fila e backups. As datas formatadas usam `now` injetado em
 * `getSystemHealthPanel`; a página inteira só com dados relativos ao relógio.
 */

const NOW = new Date('2026-12-11T15:00:00.000Z');
let root: string;
let backupDir: string;

beforeAll(() => {
  process.env.__NEXT_EXPERIMENTAL_AUTH_INTERRUPTS = 'true';
});

afterAll(() => {
  delete process.env.__NEXT_EXPERIMENTAL_AUTH_INTERRUPTS;
});

beforeEach(async () => {
  await resetDb();
  await resetRedis();
  await obliterateQueues(QUEUE_NAMES);
  refresh.mockClear();
  root = await mkdtemp(path.join(tmpdir(), 'recjota-saude-'));
  backupDir = path.join(root, 'backups');
  await mkdir(backupDir);
  vi.stubEnv('BACKUP_PATH', backupDir);
  resetEnvCache();
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  resetEnvCache();
  await rm(root, { recursive: true, force: true });
});

async function signIn(userId: number) {
  resetFakeRequest();
  const { token } = await createSession(userId, {});
  fakeRequest.cookies.set(SESSION_COOKIE, { name: SESSION_COOKIE, value: token, options: {} });
}

async function page(): Promise<string> {
  return renderToStaticMarkup(
    (await SettingsPage()) as Parameters<typeof renderToStaticMarkup>[0],
  ).replaceAll('<!-- -->', '');
}

function section(html: string): string {
  const start = html.indexOf('data-testid="system-health"');
  const end = html.indexOf('Dados e branding da agência');
  expect(start).toBeGreaterThanOrEqual(0);
  return html.slice(start, end);
}

async function beat(at: Date) {
  await getDb()
    .insert(systemHeartbeats)
    .values({ name: HEARTBEAT_NAME, lastRunAt: at })
    .onConflictDoUpdate({ target: systemHeartbeats.name, set: { lastRunAt: at } });
}

async function writeBackup(name: string, modifiedAt: Date, bytes = 2048) {
  const file = path.join(backupDir, name);
  await writeFile(file, Buffer.alloc(bytes));
  await utimes(file, modifiedAt, modifiedAt);
}

describe('seção Saúde do sistema', () => {
  it('instalação nova: batimento "nunca" com o aviso próprio de que o worker ainda não bateu (sem o "há mais de 20 minutos"), zeros reais e os estados vazios dizem o próximo passo (CLIENTES-152, CLIENTES-155)', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    expect((await getSystemHealthPanel(await contextFor(owner), NOW))?.heartbeat).toEqual({
      value: 'nunca',
      hint: 'o agendador nunca rodou',
      state: 'never',
    });
    await signIn(owner.id);
    const html = section(await page());
    expect(html).toContain('Saúde do sistema');
    expect(html).toContain('O que o worker, a fila e as integrações estão fazendo agora.');
    expect(html).toContain('Último batimento do worker');
    expect(html).toContain('>nunca</p>');
    expect(html).toContain('o agendador nunca rodou');
    // Nunca bateu não é "parado há mais de 20 min" (o worker pode ter subido agora): aviso âmbar.
    expect(html).toContain('data-testid="worker-never"');
    expect(html).toContain('O worker ainda não registrou nenhum batimento.');
    expect(html).toContain('Ele bate assim que sobe e depois a cada 5 minutos.');
    expect(html).not.toContain('data-testid="worker-stopped"');
    expect(html).not.toContain('O worker não bate há mais de 20 minutos.');
    expect(html).toContain('docker compose ps worker');
    expect(html).not.toContain('O cron não bate');
    expect(html).toContain('Nenhum job falhado. Quando um falhar, o erro aparece aqui');
    expect(html).toContain('data-testid="backups-empty"');
    expect(html).toContain('Nenhum backup ainda: o primeiro sai às 02:30 UTC');
    expect(html).toContain('docker compose exec backup backup.sh once');
    // Sem token vencendo, o bloco de tokens nem aparece (como no Blade).
    expect(html).not.toContain('Tokens que vencem em 7 dias');
    // Zero de verdade é zero; nada de "indisponível" com a fila respondendo.
    expect(html).not.toContain('indisponível');
    expect(html.match(/text-2xl font-semibold[^"]*">0</g)?.length).toBe(3);
  });

  it('datas da Saúde do sistema no fuso de quem abriu, e no padrão da agência quando ele não tem fuso válido (AUTH-058)', async () => {
    vi.stubEnv('AGENCY_DEFAULT_TIMEZONE', 'Europe/Lisbon');
    resetEnvCache();
    await beat(new Date('2026-12-11T14:55:00Z'));
    // Fuso do usuário (Tóquio, UTC+9), nem o padrão da agência nem o de São Paulo.
    const tokyo = await createUser({ role: RoleName.Owner, timezone: 'Asia/Tokyo' });
    expect((await getSystemHealthPanel(await contextFor(tokyo), NOW))?.heartbeat).toEqual({
      value: '23:55',
      hint: '11/12/2026 23:55',
      state: 'ok',
    });
    // Sem fuso (vazio) ou com fuso inválido: o AGENCY_DEFAULT_TIMEZONE (Lisboa, UTC+0 em dezembro).
    for (const timezone of ['', 'Marte/Base']) {
      const user = await createUser({ role: RoleName.Owner, timezone });
      expect(
        (await getSystemHealthPanel(await contextFor(user), NOW))?.heartbeat,
        timezone,
      ).toEqual({ value: '14:55', hint: '11/12/2026 14:55', state: 'ok' });
    }
  });

  it('batimento recente no fuso de quem abriu; job falhado com erro limpo, sem payload, e o botão "Tentar de novo"; tokens dos próximos 7 dias sem o token (CLIENTES-153, CLIENTES-154, CLIENTES-226)', async () => {
    const owner = await createUser({ role: RoleName.Owner, timezone: 'America/Sao_Paulo' });
    const ctx = await contextFor(owner);
    await beat(new Date('2026-12-11T14:55:00Z'));
    const [job] = await createFailedJobs([
      {
        name: JobName.SendMail,
        payload: {
          template: 'system-alert',
          to: ['privado@cliente.com.br'],
          data: { title: 'T', message: 'payload-secreto', action: 'A', url: 'http://x.test/' },
        },
        message:
          'SMTP recusou: token=IGAAsegredoMuitoLongoParaMascarar1234567890 para dono@agencia.com',
      },
    ]);
    await setFailedAt(QueueName.Mail, String(job?.id), new Date('2026-12-11T13:30:00Z'));
    const client = await createClient({ name: 'Padaria Central' });
    const expiring = await createSocialAccount({
      clientId: client.id,
      username: 'padaria.central',
      tokenExpiresAt: new Date('2026-12-13T15:00:00Z'),
    });
    await createSocialAccount({
      clientId: client.id,
      username: 'longe.de.vencer',
      // Longe dos dois relógios do teste (o NOW do painel e o de verdade da página): uma data fixa
      // (2026-12-30) virou "vence em 7 dias" quando o calendário passou de 23/12/2026.
      tokenExpiresAt: new Date(Math.max(NOW.getTime(), Date.now()) + 60 * 24 * 60 * 60 * 1000),
    });

    const panel = await getSystemHealthPanel(ctx, NOW);
    expect(panel?.heartbeat).toEqual({ value: '11:55', hint: '11/12/2026 11:55', state: 'ok' });
    expect(panel?.queue.failed).toEqual([
      {
        ref: `mail:${job?.id}`,
        name: 'send-mail',
        meta: '11/12/2026 10:30 · fila mail',
        error: expect.stringContaining('Error: SMTP recusou'),
      },
    ]);
    expect(panel?.queue).toMatchObject({ available: true, failedTotal: 1, waiting: 0 });
    expect(panel?.tokens.count).toBe(1);
    expect(panel?.tokens.accounts[0]).toMatchObject({ clientName: 'Padaria Central' });
    expect(panel?.canRetry).toBe(true);

    // A página usa o relógio de verdade: batimento de agora.
    await beat(new Date());
    await signIn(owner.id);
    const html = section(await page());
    expect(html).not.toContain('data-testid="worker-stopped"');
    expect(html).not.toContain('data-testid="worker-never"');
    expect(html).toContain('data-testid="failed-job"');
    expect(html).toContain('send-mail');
    expect(html).toContain('SMTP recusou');
    expect(html).toContain('Tentar de novo');
    expect(html).toContain('padaria.central');
    // Títulos em caixa alta só pelo CSS; as linhas de token não são link, só o link geral.
    for (const title of [
      'Tokens que vencem em 7 dias',
      'Últimos jobs falhados',
      'Backups do banco',
    ]) {
      expect(html).toMatch(new RegExp(`<h3 class="[^"]*\\buppercase\\b[^"]*">${title}</h3>`));
    }
    expect(html).toContain('href="/painel/integracoes"');
    expect(html).toContain('Abrir saúde das integrações');
    expect(html.match(/data-testid="expiring-token"[^>]*>(?:(?!<\/li>).)*<a /s)).toBeNull();
    expect(html).not.toContain('longe.de.vencer');
    for (const secret of [
      'IGAAsegredoMuitoLongoParaMascarar1234567890',
      'dono@agencia.com',
      'privado@cliente.com.br',
      'payload-secreto',
      expiring.plainAccessToken ?? 'sem-token',
    ]) {
      expect(html).not.toContain(secret);
    }
  });

  it('o "Tentar de novo" pela Server Action: mensagem de sucesso e tela atualizada; o segundo clique recebe a mensagem do Laravel e também atualiza', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    await signIn(owner.id);
    const [job] = await createFailedJobs([{ name: JobName.CleanupTempMedia, payload: {} }]);
    const ref = `default:${job?.id}`;
    const before = section(await page());
    expect(before).toContain('data-testid="failed-job"');
    expect(before).not.toContain('Nenhum job falhado.');
    const first = await tentarDeNovo(ref);
    expect(first).toMatchObject({ ok: true });
    expect(first.ok && first.message).toContain(
      `Job cleanup-temp-media (${job?.id}) devolvido à fila default.`,
    );
    expect(refresh).toHaveBeenCalledTimes(1);
    // A seção relida (o `refresh()` da Server Action): o job saiu da lista e o vazio aparece.
    const after = section(await page());
    expect(after).not.toContain('data-testid="failed-job"');
    expect(after).toContain(
      'Nenhum job falhado. Quando um falhar, o erro aparece aqui com o botão para reenfileirar.',
    );
    const second = await tentarDeNovo(ref);
    expect(second).toMatchObject({
      ok: false,
      status: 409,
      message: 'Este job já saiu da lista de falhados — talvez outra pessoa o tenha reenfileirado.',
    });
    expect(refresh).toHaveBeenCalledTimes(2);
    expect(await getQueue(QueueName.Default).getWaitingCount()).toBe(1);

    const gestor = await createUser({ role: RoleName.Gestor });
    await signIn(gestor.id);
    const denied = await tentarDeNovo(ref);
    expect(denied).toMatchObject({ ok: false, status: 403 });
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it('worker parado há mais de 20 min: o aviso vermelho com o que conferir (CLIENTES-101, CLIENTES-214)', async () => {
    const admin = await createUser({ role: RoleName.Admin });
    await beat(new Date(Date.now() - 45 * 60_000));
    await signIn(admin.id);
    const html = section(await page());
    expect(html).toContain('data-testid="worker-stopped"');
    expect(html).toContain('docker compose logs worker');
  });

  it('publicação suspensa pela lista do posts:before-restore: o aviso vermelho vem primeiro, com o ponto e o comando do after-restore (pendente) ou o do posts:due (ilegível); sem lista ou aplicada, nada (ARQUITETURA §32)', async () => {
    const storage = path.join(root, 'storage');
    vi.stubEnv('STORAGE_PATH', storage);
    resetEnvCache();
    const owner = await createUser({ role: RoleName.Owner });
    await beat(new Date());
    await signIn(owner.id);
    expect(section(await page())).not.toContain('data-testid="publishing-suspended"');
    const ctx = await contextFor(owner);
    expect((await getSystemHealthPanel(ctx, NOW))?.publishing).toEqual({ state: 'ok' });

    const file = path.join(storage, 'manutencao', 'lista-restauracao.json');
    await mkdir(path.dirname(file), { recursive: true });
    const list = {
      format: 1,
      point: '2026-12-05T08:30:00.000Z',
      pointLabel: '2026-12-05 08:30 UTC',
      desde: 'recjota-20261205-083000.sql.gz',
      createdAt: '2026-12-05T10:00:00.000Z',
      published: [],
      changed: [],
      appliedAt: null,
    };
    await writeFile(file, JSON.stringify(list));
    const pending = section(await page());
    expect(pending.indexOf('data-testid="publishing-suspended"')).toBeLessThan(
      pending.indexOf('data-testid="heartbeat-stat"'),
    );
    expect(pending).toContain('A publicação está suspensa: nenhum post sai pelo worker.');
    expect(pending).toContain('posts:before-restore (2026-12-05 08:30 UTC) ainda não foi aplicada');
    expect(pending).toContain(
      'docker compose run --rm --no-deps worker node /app/worker/dist/cli.js posts:after-restore --desde=recjota-20261205-083000.sql.gz',
    );

    await writeFile(file, '{"format": 1, "danificada": ');
    const invalid = section(await page());
    expect(invalid).toContain('está ilegível');
    expect(invalid).toContain(
      'docker compose run --rm --no-deps worker node /app/worker/dist/cli.js posts:due',
    );

    await writeFile(file, JSON.stringify({ ...list, appliedAt: '2026-12-05T11:00:00.000Z' }));
    expect(section(await page())).not.toContain('data-testid="publishing-suspended"');
  });

  it('sem settings.manage a seção nem é montada: getSystemHealthPanel devolve null para gestor e criador (AUTH-161, CLIENTES-120)', async () => {
    const client = await createClient();
    for (const role of [RoleName.Gestor, RoleName.Criador]) {
      const ctx = await contextFor(await createUser({ role, clients: [client] }));
      expect(await getSystemHealthPanel(ctx, NOW)).toBeNull();
    }
    const admin = await contextFor(await createUser({ role: RoleName.Admin }));
    expect(await getSystemHealthPanel(admin, NOW)).toMatchObject({ canRetry: true });
  });

  it('Redis fora: fila e jobs falhados "indisponível" com o que fazer, e a página abre (nunca zero)', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    await signIn(owner.id);
    vi.spyOn(getQueue(QueueName.Publishing), 'getFailedCount').mockRejectedValue(new Error('fora'));
    const html = section(await page());
    expect(html).toContain('data-testid="queue-unavailable"');
    expect(html).toContain('Não foi possível ler a fila agora (o Redis não respondeu).');
    expect(html.match(/indisponível/g)?.length).toBe(2);
    expect(html).toContain('a fila não respondeu agora');
  });

  it('backups: do mais novo ao mais velho com tamanho em KB, link de download e a contagem; último com mais de 36 h fica em vermelho (CLIENTES-066, CLIENTES-156)', async () => {
    const owner = await createUser({ role: RoleName.Owner, timezone: 'UTC' });
    const ctx = await contextFor(owner);
    await writeBackup('recjota-20261210-023000.sql.gz', new Date('2026-12-10T02:30:00Z'), 2048);
    await writeBackup('recjota-20261211-023000.sql.gz', new Date('2026-12-11T02:30:00Z'), 512_000);

    const panel = await getSystemHealthPanel(ctx, NOW);
    expect(panel?.backups).toEqual({
      status: 'ok',
      last: { text: 'Último backup 11/12/2026 02:30.', stale: false },
      count: '2 backup(s) guardado(s) no servidor.',
      files: [
        {
          name: 'recjota-20261211-023000.sql.gz',
          size: '500 KB',
          href: '/painel/configuracoes/backups/recjota-20261211-023000.sql.gz',
        },
        {
          name: 'recjota-20261210-023000.sql.gz',
          size: '2 KB',
          href: '/painel/configuracoes/backups/recjota-20261210-023000.sql.gz',
        },
      ],
    });
    // 36 h depois do último ainda não avisa; um minuto além, avisa.
    const edge = await getSystemHealthPanel(ctx, new Date('2026-12-12T14:30:00Z'));
    expect(edge?.backups?.status === 'ok' && edge.backups.last?.stale).toBe(false);
    const later = await getSystemHealthPanel(ctx, new Date('2026-12-12T14:31:00Z'));
    expect(later?.backups?.status === 'ok' && later.backups.last?.stale).toBe(true);
    expect(later?.backups?.status === 'ok' && later.backups.last?.text).toContain(
      'docker compose ps backup',
    );

    await signIn(owner.id);
    const html = section(await page());
    expect(html.match(/data-testid="backup-file"/g)?.length).toBe(2);
    expect(html).toContain('aria-label="Baixar recjota-20261211-023000.sql.gz"');
    expect(html).toContain('Baixe uma cópia por semana para fora do servidor');
  });

  it('pasta dos backups ausente ou ilegível: a tela explica o que conferir, sem 500', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    await signIn(owner.id);
    vi.stubEnv('BACKUP_PATH', path.join(root, 'nao-existe'));
    resetEnvCache();
    let html = section(await page());
    expect(html).toContain('data-testid="backups-unavailable"');
    expect(html).toContain('A pasta dos backups (BACKUP_PATH) não existe neste servidor.');

    const file = path.join(root, 'arquivo');
    await writeFile(file, 'x');
    vi.stubEnv('BACKUP_PATH', file);
    resetEnvCache();
    html = section(await page());
    expect(html).toContain('Não foi possível ler a pasta dos backups agora (ENOTDIR).');
    expect(html).not.toContain(root);
  });
});
