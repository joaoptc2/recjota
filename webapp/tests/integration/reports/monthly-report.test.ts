import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { eq, sql } from 'drizzle-orm';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RATE_LIMITS } from '@/server/auth/rate-limit';
import { getDb } from '@/server/db/client';
import {
  activityLog,
  clients,
  mediaAssets,
  notifications,
  postMedia,
  ReportRequestStatus,
  reportRequests,
  reports,
  settings,
  users,
} from '@/server/db/schema';
import { getQueue, type JobData, type JobName, QueueName } from '@/server/jobs/queues';
import { schedulers } from '@/server/jobs/schedulers';
import { RateLimitedError, ValidationError } from '@/server/lib/errors';
import { sentMail } from '@/server/mail/transport';
import { requestMonthlyReport } from '@/server/modules/reports/actions/request-monthly-report';
import { runGenerateMonthlyReport } from '@/server/modules/reports/generation';
import { dispatchMonthlyReports } from '@/server/modules/reports/monthly';
import {
  ChromiumPdfRenderer,
  PdfRenderError,
  type PdfRenderer,
  resolveChromiumExecutable,
} from '@/server/modules/reports/pdf';
import { listClientReports } from '@/server/modules/reports/queries';
import {
  AGENCY_SETTING_KEYS,
  invalidateAgencySettingsCache,
} from '@/server/modules/settings/agency';
import { getStorage, resolveStoragePath } from '@/server/storage';
import { ClientStatus, RoleName } from '@/shared/enums';
import { REPORT_MESSAGES } from '@/shared/rules/reports';
import { QUEUE_CONCURRENCY } from '@/worker/main';
import { processors } from '@/worker/processors';
import { contextFor } from '../../helpers/auth';
import { resetDb, resetRedis } from '../../helpers/db';
import {
  createAccountMetricDaily,
  createClient,
  createMediaAsset,
  createPost,
  createPostMetric,
  createSocialAccount,
  createUser,
} from '../../helpers/factories';
import { isCi } from '../../helpers/ffmpeg';
import { captureLogger } from '../../helpers/log-capture';
import { mailsTo, useInlineMail } from '../../helpers/mail';

/**
 * Relatório mensal em PDF (ReportsTest::test_gerar_pdf_sob_demanda_grava_o_relatorio_white_label_e_o_download_respeita_a_policy,
 * ReportsTest::test_reports_monthly_enfileira_um_job_por_cliente_ativo_com_conta_e_o_job_envia_o_pdf;
 * METRICAS-051 a METRICAS-056, METRICAS-072 a METRICAS-079, METRICAS-155, METRICAS-163 a
 * METRICAS-166, METRICAS-209 a METRICAS-213, METRICAS-269, METRICAS-280, METRICAS-284,
 * METRICAS-296; ARQUITETURA §28) com Postgres e Redis reais, o relógio injetado e, num teste, o
 * PDF de verdade pelo Chromium.
 */

const NOW = new Date('2026-10-01T09:00:00.000Z');
const SEPTEMBER = '2026-09';
let log: ReturnType<typeof captureLogger>;

beforeEach(async () => {
  await resetDb();
  await resetRedis();
  log = captureLogger();
  await getQueue(QueueName.Reports).obliterate({ force: true });
});

afterEach(() => {
  vi.restoreAllMocks();
});

/** Renderizador falso (sem Chromium): devolve um PDF mínimo, ou o que o teste mandar. */
function fakeRenderer(
  impl: (html: string) => Promise<Buffer> = async () =>
    Buffer.from(`%PDF-1.4\n${'x'.repeat(2000)}\n%%EOF`),
): PdfRenderer & { pages: string[] } {
  const pages: string[] = [];
  return {
    pages,
    async render(input) {
      // O rodapé vai à parte (rodapé de impressão do Chromium): junto, para conferir o texto.
      pages.push(`${input.html}\n${input.footerHtml}`);
      return { pdf: await impl(input.html), blockedRequests: [] };
    },
  };
}

async function scenario(attrs: { name?: string; status?: ClientStatus } = {}) {
  const client = await createClient({
    name: attrs.name ?? 'Padaria Central',
    timezone: 'America/Sao_Paulo',
    brandColors: { primary: '#B45309' },
    ...(attrs.status === undefined ? {} : { status: attrs.status }),
  });
  const account = await createSocialAccount({ clientId: client.id, username: 'padaria_central' });
  const gestor = await createUser({ role: RoleName.Gestor, clients: [client] });
  return { client, account, gestor };
}

type Scenario = Awaited<ReturnType<typeof scenario>>;

async function seedSeptember(s: Scenario, caption = 'Post campeão do mês') {
  for (let day = 1; day <= 30; day += 1) {
    await createAccountMetricDaily(s.account, {
      date: `2026-09-${String(day).padStart(2, '0')}`,
      followers: 4000 + day * 10,
      reach: day === 4 ? null : 100 + day,
      impressions: null,
      profileViews: 5,
      websiteClicks: null,
    });
  }
  const post = await createPost({
    clientId: s.client.id,
    socialAccountId: s.account.id,
    state: 'published',
    caption,
    publishedAt: new Date('2026-09-17T15:00:00Z'),
  });
  await createPostMetric(post, {
    collectedAt: new Date('2026-09-30T00:00:00Z'),
    reach: 1500,
    likes: 150,
    comments: 15,
    saves: 15,
    shares: 0,
    engagementRate: 12,
  });
  return post;
}

function job(
  data: Partial<JobData<typeof JobName.GenerateMonthlyReport>> & { clientId: number },
): JobData<typeof JobName.GenerateMonthlyReport> {
  return { month: SEPTEMBER, send: false, requestId: null, generatedBy: null, ...data };
}

async function reportRows(clientId: number) {
  return getDb().select().from(reports).where(eq(reports.clientId, clientId));
}

async function requestRows(clientId: number) {
  return getDb().select().from(reportRequests).where(eq(reportRequests.clientId, clientId));
}

async function queuedReportJobs() {
  return getQueue(QueueName.Reports).getJobs(['waiting', 'prioritized', 'delayed']);
}

/** Arquivos de uma pasta de `STORAGE_PATH` (pasta ausente = nenhum). */
function filesIn(relative: string): string[] {
  try {
    return readdirSync(resolveStoragePath(relative));
  } catch {
    return [];
  }
}

function pdftotext(pdf: Buffer): string | null {
  if (spawnSync('pdftotext', ['-v']).error !== undefined) {
    return null;
  }
  const dir = mkdtempSync(path.join(tmpdir(), 'rjt-pdf-'));
  try {
    const file = path.join(dir, 'r.pdf');
    writeFileSync(file, pdf);
    const result = spawnSync('pdftotext', ['-layout', file, '-'], { encoding: 'utf8' });
    return result.status === 0 ? result.stdout : null;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const chromium = await resolveChromiumExecutable();

/** Processos do Chromium filhos diretos deste processo de teste (deve ficar vazio). */
function chromiumChildren(): string[] {
  const result = spawnSync('ps', ['-eo', 'pid=,ppid=,args='], { encoding: 'utf8' });
  return (result.stdout ?? '')
    .split('\n')
    .map((line) => line.trim().split(/\s+/))
    .filter(([, ppid, ...args]) => Number(ppid) === process.pid && /chrom/i.test(args.join(' ')))
    .map((parts) => parts.join(' '));
}

/** Perfis temporários que o Playwright cria para cada navegador aberto. */
function chromiumProfiles(): string[] {
  return readdirSync(tmpdir()).filter((name) => name.startsWith('playwright_chromiumdev_profile-'));
}

describe('PDF de verdade pelo Chromium', () => {
  it.skipIf(chromium === null && !isCi())(
    'gera um PDF A4 que começa com %PDF, com os textos do mês, logo e miniatura embutidos, a legenda hostil como texto e nenhuma requisição de rede (METRICAS-053, METRICAS-142 a METRICAS-150, METRICAS-183)',
    async () => {
      expect(chromium, 'Chromium ausente: defina PLAYWRIGHT_CHROMIUM_PATH').not.toBeNull();
      const s = await scenario();
      // (O NUL não chega ao banco — o Postgres recusa; o escape dele está no teste de unidade do HTML.)
      const hostile =
        'Promo <script>fetch("http://exemplo.test/x")</script><img src="http://exemplo.test/x.png"> fim';
      const post = await seedSeptember(s, hostile);
      const logo = await sharp({
        create: { width: 120, height: 40, channels: 3, background: '#B45309' },
      })
        .png()
        .toBuffer();
      await getStorage().write(`clients/${s.client.id}/logo.png`, logo);
      await getDb()
        .update(clients)
        .set({ logoPath: `clients/${s.client.id}/logo.png` })
        .where(eq(clients.id, s.client.id));
      const thumb = await sharp({
        create: { width: 32, height: 32, channels: 3, background: '#059669' },
      })
        .webp()
        .toBuffer();
      const asset = await createMediaAsset({ clientId: s.client.id });
      await getStorage().write(`clients/${s.client.id}/derivados/t-thumb.webp`, thumb);
      await getDb()
        .update(mediaAssets)
        .set({ localThumbPath: `clients/${s.client.id}/derivados/t-thumb.webp` })
        .where(eq(mediaAssets.id, asset.id));
      await getDb()
        .insert(postMedia)
        .values({ postId: post.id, mediaAssetId: asset.id, position: 0 });

      const real = new ChromiumPdfRenderer();
      const seen: { blocked: string[]; html: string } = { blocked: [], html: '' };
      const renderer: PdfRenderer = {
        async render(input) {
          seen.html = input.html;
          const output = await real.render(input);
          seen.blocked = output.blockedRequests;
          return output;
        },
      };
      expect(
        await runGenerateMonthlyReport(job({ clientId: s.client.id, generatedBy: s.gestor.id }), {
          logger: log.logger,
          now: () => NOW,
          renderer,
        }),
      ).toBe('generated');

      const [report] = await reportRows(s.client.id);
      expect(report?.periodStart).toBe('2026-09-01');
      expect(report?.periodEnd).toBe('2026-09-30');
      expect(report?.generatedBy).toBe(s.gestor.id);
      expect(report?.path).toMatch(
        new RegExp(`^clients/${s.client.id}/relatorios/2026-09-[a-z0-9]{12}\\.pdf$`),
      );
      const file = await getStorage().stat(report?.path ?? '');
      expect(file?.size).toBe(report?.sizeBytes);
      expect(report?.sizeBytes ?? 0).toBeGreaterThan(1000);
      const chunks: Buffer[] = [];
      for await (const chunk of getStorage().createReadStream(report?.path ?? '')) {
        chunks.push(chunk as Buffer);
      }
      const pdf = Buffer.concat(chunks);
      expect(pdf.subarray(0, 4).toString('latin1')).toBe('%PDF');
      // Nenhuma requisição de rede: o logo e a miniatura foram embutidos como data:.
      expect(seen.blocked).toEqual([]);
      expect(seen.html).toContain('data:image/png;base64,');
      expect(seen.html).toContain('data:image/webp;base64,');
      expect(seen.html).not.toContain('<script>');

      const text = pdftotext(pdf);
      if (text === null) {
        expect(isCi(), 'pdftotext ausente no CI: instale poppler-utils').toBe(false);
        return;
      }
      for (const expected of [
        'Padaria Central',
        'Resultados no Instagram · Setembro de 2026',
        'Visão geral do mês',
        'Comparativo com o mês anterior',
        'Melhores posts do mês',
        'Alcance semana a semana',
        'indisponível',
        '<script>fetch',
        'Relatório gerado por',
        'Dados fornecidos pela API do Instagram',
      ]) {
        expect(text, expected).toContain(expected);
      }
    },
    60_000,
  );

  it.skipIf(chromium === null && !isCi())(
    'prazo estourado (mesmo com o navegador ainda abrindo): o Chromium é fechado, sem processo nem perfil temporário para trás, e a falha diz que passou do prazo; o seguinte gera normalmente',
    async () => {
      const profilesBefore = chromiumProfiles();
      for (let attempt = 0; attempt < 3; attempt += 1) {
        // 30 ms: o prazo total estoura antes de o Chromium terminar de abrir.
        const slow = new ChromiumPdfRenderer({ timeouts: { totalMs: 30 } });
        const failure = await slow
          .render({ html: '<p>x</p>', footerHtml: '<span></span>' })
          .catch((error) => error);
        expect(failure).toBeInstanceOf(PdfRenderError);
        expect((failure as PdfRenderError).kind).toBe('timeout');
      }
      expect(chromiumChildren()).toEqual([]);
      expect(chromiumProfiles().filter((name) => !profilesBefore.includes(name))).toEqual([]);
      const ok = await new ChromiumPdfRenderer().render({
        html: '<!doctype html><html lang="pt-BR"><body><p>ok</p></body></html>',
        footerHtml: '<span></span>',
      });
      expect(ok.pdf.subarray(0, 4).toString('latin1')).toBe('%PDF');
      expect(chromiumChildren()).toEqual([]);
    },
    60_000,
  );

  it.skipIf(chromium === null && !isCi())(
    'o Chromium não instala tratadores de SIGTERM, SIGINT nem SIGHUP no worker: o sinal do docker stop durante a impressão não derruba o PDF (o encerramento gracioso espera o job)',
    async () => {
      const signals = ['SIGTERM', 'SIGINT', 'SIGHUP'] as const;
      const countsBefore = signals.map((signal) => process.listenerCount(signal));
      const added: string[] = [];
      // Se alguém acrescentar um tratador de sinal durante a impressão, ele recebe o sinal na hora
      // (o que o tini repassa no docker stop).
      const onNewListener = (event: string | symbol, listener: (...args: unknown[]) => void) => {
        if (typeof event === 'string' && (signals as readonly string[]).includes(event)) {
          added.push(event);
          setImmediate(() => listener(event));
        }
      };
      process.on('newListener', onNewListener);
      let output: Awaited<ReturnType<ChromiumPdfRenderer['render']>>;
      try {
        output = await new ChromiumPdfRenderer().render({
          html: `<!doctype html><html lang="pt-BR"><body><table>${'<tr><td>linha do relatório</td></tr>'.repeat(3000)}</table></body></html>`,
          footerHtml: '<span></span>',
        });
      } finally {
        process.off('newListener', onNewListener);
      }
      expect(added).toEqual([]);
      expect(output.pdf.subarray(0, 4).toString('latin1')).toBe('%PDF');
      expect(signals.map((signal) => process.listenerCount(signal))).toEqual(countsBefore);
      expect(chromiumChildren()).toEqual([]);
    },
    60_000,
  );
});

describe('job generate-monthly-report', () => {
  it('regera no lugar: mesmo registro, arquivo novo antes de apagar o antigo, sent_at mantido, generated_by de quem gerou por último; logo sumido do disco cai no nome da agência; nada vai para a auditoria (METRICAS-054, METRICAS-209, METRICAS-269, METRICAS-231, METRICAS-273)', async () => {
    const s = await scenario();
    await seedSeptember(s);
    await getDb()
      .update(clients)
      .set({ logoPath: `clients/${s.client.id}/logo-sumido.png` })
      .where(eq(clients.id, s.client.id));
    const renderer = fakeRenderer();
    await runGenerateMonthlyReport(job({ clientId: s.client.id, generatedBy: s.gestor.id }), {
      logger: log.logger,
      now: () => NOW,
      renderer,
    });
    expect(renderer.pages[0]).toContain('<div class="agency">');
    expect(renderer.pages[0]).not.toContain('data:image');
    const [first] = await reportRows(s.client.id);
    const sentAt = new Date('2026-10-01T09:05:00Z');
    await getDb()
      .update(reports)
      .set({ sentAt })
      .where(eq(reports.id, first?.id ?? 0));
    const later = new Date('2026-10-05T12:00:00Z');
    await runGenerateMonthlyReport(job({ clientId: s.client.id }), {
      logger: log.logger,
      now: () => later,
      renderer,
    });
    const rows = await reportRows(s.client.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.id).toBe(first?.id);
    expect(rows[0]?.ulid).toBe(first?.ulid);
    expect(rows[0]?.path).not.toBe(first?.path);
    expect(rows[0]?.sentAt).toEqual(sentAt);
    expect(rows[0]?.generatedBy).toBeNull();
    expect(rows[0]?.generatedAt).toEqual(later);
    expect(await getStorage().stat(first?.path ?? '')).toBeNull();
    expect(await getStorage().stat(rows[0]?.path ?? '')).not.toBeNull();
    expect(log.withMessage('Relatório mensal gerado').at(-1)).toMatchObject({
      client_id: s.client.id,
      mes: SEPTEMBER,
      bytes: rows[0]?.sizeBytes,
    });
    expect(await requestRows(s.client.id)).toEqual([]);
    expect(await getDb().select().from(activityLog)).toEqual([]);
  });

  it('o mês do PDF é o do calendário do cliente: o post das 22:00 do dia 30 em São Paulo (01:00 UTC do dia 1) entra; o das 23:00 do dia 31 do mês anterior (02:00 UTC do dia 1) não; a marca salva da agência vale no worker (METRICAS-051, METRICAS-191, METRICAS-052, METRICAS-221)', async () => {
    const s = await scenario();
    await seedSeptember(s);
    for (const [caption, at] of [
      ['Post da noite do dia 30', '2026-10-01T01:00:00Z'],
      ['Post da noite de 31 de agosto', '2026-09-01T02:00:00Z'],
      ['Post da madrugada do dia 1', '2026-09-01T03:30:00Z'],
    ] as const) {
      const post = await createPost({
        clientId: s.client.id,
        socialAccountId: s.account.id,
        state: 'published',
        caption,
        publishedAt: new Date(at),
      });
      await createPostMetric(post, { collectedAt: new Date('2026-10-01T00:00:00Z'), reach: 900 });
    }
    await getDb()
      .insert(settings)
      .values([
        { key: AGENCY_SETTING_KEYS.name, value: 'Agência Sol', clientId: null },
        { key: AGENCY_SETTING_KEYS.primaryColor, value: '#0E7490', clientId: null },
      ]);
    await invalidateAgencySettingsCache();
    await getDb().update(clients).set({ brandColors: null }).where(eq(clients.id, s.client.id));
    const renderer = fakeRenderer();
    await runGenerateMonthlyReport(job({ clientId: s.client.id }), {
      logger: log.logger,
      now: () => NOW,
      renderer,
    });
    const page = renderer.pages[0] ?? '';
    expect(page).toContain('Post da noite do dia 30');
    expect(page).toContain('30/09/2026');
    expect(page).toContain('Post da madrugada do dia 1');
    expect(page).not.toContain('Post da noite de 31 de agosto');
    // Os 3 posts do mês local: o campeão do dia 17, o da noite do dia 30 e o da madrugada do dia 1.
    expect(page).toContain('3 de 3 posts medidos');
    expect(page).toContain('Relatório gerado por Agência Sol');
    expect(page).toContain('#0E7490');
    await invalidateAgencySettingsCache();
  });

  it('agendador relatorios-mensais no dia 1 às 09:00 UTC, depois das coletas das 04:10 e 04:40, com os processadores registrados e a fila reports com um PDF por vez (METRICAS-155, METRICAS-240, METRICAS-278)', () => {
    expect(schedulers.find((entry) => entry.id === 'relatorios-mensais')).toMatchObject({
      job: 'send-monthly-reports',
      pattern: '0 9 1 * *',
      payload: {},
    });
    const minutes = ['coletar-metricas-contas', 'coletar-metricas-posts', 'relatorios-mensais'].map(
      (id) => {
        const pattern = schedulers.find((entry) => entry.id === id)?.pattern ?? '';
        const [minute, hour] = pattern.split(' ');
        return Number(hour) * 60 + Number(minute);
      },
    );
    expect(minutes).toEqual([...minutes].sort((a, b) => a - b));
    expect(processors['send-monthly-reports']).toBeTypeOf('function');
    expect(processors['generate-monthly-report']).toBeTypeOf('function');
    expect(QUEUE_CONCURRENCY.reports).toBe(1);
  });

  it('falha do Chromium marca o pedido como falho com a mensagem acionável, guarda o PDF anterior e relança; disco que recusa a gravação também (METRICAS-078, METRICAS-213, METRICAS-296)', async () => {
    const s = await scenario();
    await seedSeptember(s);
    await runGenerateMonthlyReport(job({ clientId: s.client.id }), {
      logger: log.logger,
      now: () => NOW,
      renderer: fakeRenderer(),
    });
    const [before] = await reportRows(s.client.id);

    const broken = fakeRenderer(async () => {
      throw new PdfRenderError('launch', 'Não foi possível abrir o Chromium.');
    });
    await expect(
      runGenerateMonthlyReport(job({ clientId: s.client.id }), {
        logger: log.logger,
        now: () => NOW,
        renderer: broken,
      }),
    ).rejects.toBeInstanceOf(PdfRenderError);
    const [failed] = await requestRows(s.client.id);
    expect(failed).toMatchObject({
      status: ReportRequestStatus.Failed,
      errorMessage: REPORT_MESSAGES.generateFailed,
    });
    const [still] = await reportRows(s.client.id);
    expect(still?.path).toBe(before?.path);
    expect(await getStorage().stat(before?.path ?? '')).not.toBeNull();
    expect(log.withMessage('Relatório mensal: não foi possível gerar o PDF')[0]).toMatchObject({
      motivo: 'launch',
    });

    // Algo que não é PDF também é falha de geração.
    await expect(
      runGenerateMonthlyReport(job({ clientId: s.client.id }), {
        logger: log.logger,
        now: () => NOW,
        renderer: fakeRenderer(async () => Buffer.from('<html>erro</html>')),
      }),
    ).rejects.toBeInstanceOf(PdfRenderError);

    // Disco cheio na gravação.
    vi.spyOn(getStorage(), 'write').mockRejectedValueOnce(new Error('ENOSPC: disco cheio'));
    await expect(
      runGenerateMonthlyReport(job({ clientId: s.client.id }), {
        logger: log.logger,
        now: () => NOW,
        renderer: fakeRenderer(),
      }),
    ).rejects.toThrow('ENOSPC');
    expect((await requestRows(s.client.id))[0]?.status).toBe(ReportRequestStatus.Failed);
    expect((await reportRows(s.client.id))[0]?.path).toBe(before?.path);
  });

  it('o banco recusa a gravação depois do PDF pronto: o arquivo novo é apagado, o pedido falha com a mensagem acionável (sem ficar "Gerando…") e o erro sobe; o relatório anterior fica', async () => {
    const s = await scenario();
    await seedSeptember(s);
    await runGenerateMonthlyReport(job({ clientId: s.client.id }), {
      logger: log.logger,
      now: () => NOW,
      renderer: fakeRenderer(),
    });
    const [before] = await reportRows(s.client.id);
    const files = filesIn(`clients/${s.client.id}/relatorios`);
    // A recusa entra durante a impressão (encadeada no renderizador) e vale para a gravação.
    const rejecting = fakeRenderer(async () => {
      await getDb().execute(
        sql`create or replace function test_reports_reject() returns trigger language plpgsql as $$ begin raise exception 'gravação recusada'; end $$`,
      );
      await getDb().execute(
        sql`create trigger test_reports_reject before insert or update on reports for each row execute function test_reports_reject()`,
      );
      return Buffer.from(`%PDF-1.4\n${'x'.repeat(2000)}`);
    });
    try {
      await expect(
        runGenerateMonthlyReport(job({ clientId: s.client.id, generatedBy: s.gestor.id }), {
          logger: log.logger,
          now: () => NOW,
          renderer: rejecting,
        }),
      ).rejects.toThrow();
    } finally {
      await getDb().execute(sql`drop trigger if exists test_reports_reject on reports`);
      await getDb().execute(sql`drop function if exists test_reports_reject()`);
    }
    expect(filesIn(`clients/${s.client.id}/relatorios`)).toEqual(files);
    const [failed] = await requestRows(s.client.id);
    expect(failed).toMatchObject({
      status: ReportRequestStatus.Failed,
      errorMessage: REPORT_MESSAGES.generateFailed,
    });
    expect(await reportRows(s.client.id)).toEqual([before]);
    expect(log.withMessage('Relatório mensal: o PDF não foi gravado no banco')[0]).toMatchObject({
      client_id: s.client.id,
      mes: SEPTEMBER,
    });
    const list = await listClientReports(await contextFor(s.gestor), s.client, {
      includeRequests: true,
      now: NOW,
    });
    expect(list.pending).toBe(false);
  });

  it('quem pediu é apagado de vez durante a geração: o PDF sai com generated_by nulo (lido do pedido, não do payload)', async () => {
    const s = await scenario();
    await seedSeptember(s);
    const asker = await createUser({ role: RoleName.Gestor, clients: [s.client] });
    await requestMonthlyReport(
      await contextFor(asker),
      { clientUlid: s.client.ulid, month: SEPTEMBER },
      { now: NOW },
    );
    const [queued] = await queuedReportJobs();
    expect(queued?.data.generatedBy).toBe(asker.id);
    const deleting = fakeRenderer(async () => {
      await getDb().delete(users).where(eq(users.id, asker.id));
      return Buffer.from(`%PDF-1.4\n${'x'.repeat(2000)}`);
    });
    expect(
      await runGenerateMonthlyReport(
        queued?.data as JobData<typeof JobName.GenerateMonthlyReport>,
        {
          logger: log.logger,
          now: () => NOW,
          renderer: deleting,
        },
      ),
    ).toBe('generated');
    const [report] = await reportRows(s.client.id);
    expect(report?.generatedBy).toBeNull();
    expect(await requestRows(s.client.id)).toEqual([]);
  });

  it('cliente arquivado no meio da geração: o PDF é descartado, nada é gravado e o pedido diz o que aconteceu; cliente já arquivado não gera (METRICAS-165)', async () => {
    const s = await scenario();
    await seedSeptember(s);
    // O disco não é zerado entre testes (os ids recomeçam): compare com o que já havia.
    const before = filesIn(`clients/${s.client.id}/relatorios`);
    const archiving = fakeRenderer(async () => {
      await getDb().update(clients).set({ deletedAt: NOW }).where(eq(clients.id, s.client.id));
      return Buffer.from(`%PDF-1.4\n${'x'.repeat(2000)}`);
    });
    expect(
      await runGenerateMonthlyReport(job({ clientId: s.client.id }), {
        logger: log.logger,
        now: () => NOW,
        renderer: archiving,
      }),
    ).toBe('client_unavailable');
    expect(await reportRows(s.client.id)).toEqual([]);
    expect((await requestRows(s.client.id))[0]).toMatchObject({
      status: ReportRequestStatus.Failed,
      errorMessage: REPORT_MESSAGES.clientArchived,
    });
    expect(filesIn(`clients/${s.client.id}/relatorios`)).toEqual(before);

    const renderer = fakeRenderer();
    expect(
      await runGenerateMonthlyReport(job({ clientId: s.client.id }), {
        logger: log.logger,
        now: () => NOW,
        renderer,
      }),
    ).toBe('client_unavailable');
    expect(renderer.pages).toEqual([]);
  });
});

describe('Gerar PDF (requestMonthlyReport)', () => {
  it('valida, autoriza, grava o pedido e enfileira o job depois do commit com quem pediu; pedido repetido não duplica (METRICAS-056, METRICAS-072, METRICAS-106)', async () => {
    const s = await scenario();
    const ctx = await contextFor(s.gestor);
    const result = await requestMonthlyReport(
      ctx,
      { clientUlid: s.client.ulid, month: SEPTEMBER },
      { now: NOW },
    );
    expect(result.status).toBe('queued');
    expect(result.message).toBe(REPORT_MESSAGES.queued('Setembro/2026'));
    expect(result.list.pending).toBe(true);
    expect(result.list.items[0]).toMatchObject({
      month: SEPTEMBER,
      state: 'generating',
      detail: 'Gerando…',
    });
    const [pending] = await requestRows(s.client.id);
    expect(pending).toMatchObject({ status: 'pending', requestedBy: s.gestor.id, send: false });
    const jobs = await queuedReportJobs();
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.data).toEqual({
      clientId: s.client.id,
      month: SEPTEMBER,
      send: false,
      requestId: pending?.id,
      generatedBy: s.gestor.id,
    });
    expect(JSON.stringify(jobs[0]?.data)).not.toMatch(/token|path|clients\//);

    const again = await requestMonthlyReport(
      ctx,
      { clientUlid: s.client.ulid, month: SEPTEMBER },
      { now: NOW },
    );
    expect(again.status).toBe('already_pending');
    expect(again.message).toBe(REPORT_MESSAGES.alreadyPending('Setembro/2026'));
    expect(await requestRows(s.client.id)).toHaveLength(1);
    expect(await queuedReportJobs()).toHaveLength(1);

    // O worker atende o pedido: a lista passa a mostrar o PDF pronto (METRICAS-138).
    await seedSeptember(s);
    await runGenerateMonthlyReport(jobs[0]?.data as JobData<typeof JobName.GenerateMonthlyReport>, {
      logger: log.logger,
      now: () => NOW,
      renderer: fakeRenderer(),
    });
    const list = await listClientReports(ctx, s.client, { includeRequests: true, now: NOW });
    expect(list.pending).toBe(false);
    const [ready] = await reportRows(s.client.id);
    expect(list.items).toEqual([
      {
        month: SEPTEMBER,
        label: 'Setembro/2026',
        state: 'ready',
        detail: 'gerado 01/10/2026 06:00',
        downloadHref: `/relatorios/${ready?.ulid}/baixar`,
        sizeLabel: '2 KB',
      },
    ]);
    expect(ready?.generatedBy).toBe(s.gestor.id);
  });

  it('dois "Gerar PDF" ao mesmo tempo: um pedido e um job só (METRICAS-280)', async () => {
    const s = await scenario();
    const ctx = await contextFor(s.gestor);
    const results = await Promise.all(
      [0, 1, 2].map(() =>
        requestMonthlyReport(ctx, { clientUlid: s.client.ulid, month: SEPTEMBER }, { now: NOW }),
      ),
    );
    expect(results.map((result) => result.status).sort()).toEqual([
      'already_pending',
      'already_pending',
      'queued',
    ]);
    expect(await requestRows(s.client.id)).toHaveLength(1);
    expect(await queuedReportJobs()).toHaveLength(1);
  });

  it('mês futuro no calendário do cliente, formato inválido, outro cliente, usuário do portal e excesso de pedidos são recusados sem gravar nada; cliente pausado gera (METRICAS-076, METRICAS-077, METRICAS-106, METRICAS-266)', async () => {
    const s = await scenario();
    const ctx = await contextFor(s.gestor);
    // 30/09 22:00 em São Paulo: outubro ainda não começou para o cliente.
    const lastEvening = new Date('2026-10-01T01:00:00Z');
    const future = await requestMonthlyReport(
      ctx,
      { clientUlid: s.client.ulid, month: '2026-10' },
      { now: lastEvening },
    ).catch((error) => error);
    expect(future).toBeInstanceOf(ValidationError);
    expect((future as ValidationError).fieldErrors.month).toEqual([REPORT_MESSAGES.futureMonth]);
    const malformed = await requestMonthlyReport(ctx, {
      clientUlid: s.client.ulid,
      month: '2026-13',
    }).catch((error) => error);
    expect((malformed as ValidationError).fieldErrors.month).toEqual([
      REPORT_MESSAGES.monthInvalid,
    ]);

    const other = await createClient({ name: 'Outro Cliente' });
    await expect(
      requestMonthlyReport(ctx, { clientUlid: other.ulid, month: SEPTEMBER }, { now: NOW }),
    ).rejects.toMatchObject({ status: 403 });
    const admin = await createUser({
      role: RoleName.ClientAdmin,
      type: 'client',
      clients: [s.client],
    });
    await expect(
      requestMonthlyReport(
        await contextFor(admin),
        { clientUlid: s.client.ulid, month: SEPTEMBER },
        { now: NOW },
      ),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      requestMonthlyReport(ctx, { clientUlid: '01J0000000000000000000000Z', month: SEPTEMBER }),
    ).rejects.toMatchObject({ status: 404 });
    expect(await requestRows(s.client.id)).toEqual([]);

    // Cliente pausado também gera sob demanda (só o envio do dia 1 filtra `active`, METRICAS-266).
    const paused = await createClient({ name: 'Pausado', status: ClientStatus.Paused });
    const pausedManager = await createUser({ role: RoleName.Gestor, clients: [paused] });
    const pausedResult = await requestMonthlyReport(
      await contextFor(pausedManager),
      { clientUlid: paused.ulid, month: SEPTEMBER },
      { now: NOW },
    );
    expect(pausedResult.status).toBe('queued');

    for (let index = 0; index < RATE_LIMITS.reportGenerate.max; index += 1) {
      await requestMonthlyReport(
        ctx,
        { clientUlid: s.client.ulid, month: `2025-${String(index + 1).padStart(2, '0')}` },
        { now: NOW },
      );
    }
    await expect(
      requestMonthlyReport(ctx, { clientUlid: s.client.ulid, month: '2025-12' }, { now: NOW }),
    ).rejects.toBeInstanceOf(RateLimitedError);
  });

  it('pedido pendente velho (worker morto no meio): a lista mostra "interrompida" e para de conferir; um novo pedido abre outro', async () => {
    const s = await scenario();
    const ctx = await contextFor(s.gestor);
    const [old] = await getDb()
      .insert(reportRequests)
      .values({
        clientId: s.client.id,
        periodStart: '2026-09-01',
        requestedBy: s.gestor.id,
        createdAt: new Date(NOW.getTime() - 20 * 60_000),
        startedAt: new Date(NOW.getTime() - 10 * 60_000),
      })
      .returning();
    const list = await listClientReports(ctx, s.client, { includeRequests: true, now: NOW });
    expect(list.pending).toBe(false);
    expect(list.items[0]).toMatchObject({ state: 'failed', detail: REPORT_MESSAGES.interrupted });

    const result = await requestMonthlyReport(
      ctx,
      { clientUlid: s.client.ulid, month: SEPTEMBER },
      { now: NOW },
    );
    expect(result.status).toBe('queued');
    const rows = await requestRows(s.client.id);
    expect(rows).toHaveLength(2);
    expect(rows.find((row) => row.id === old?.id)).toMatchObject({
      status: 'failed',
      errorMessage: REPORT_MESSAGES.interrupted,
    });
    // O job do pedido velho, se ainda rodar, não faz nada.
    expect(
      await runGenerateMonthlyReport(job({ clientId: s.client.id, requestId: old?.id ?? 0 }), {
        logger: log.logger,
        now: () => NOW,
        renderer: fakeRenderer(),
      }),
    ).toBe('skipped');
  });
});

describe('envio do dia 1 (send-monthly-reports)', () => {
  useInlineMail();

  it('um job por cliente ativo com conta (pausado, sem conta e arquivado de fora), com envio, para o mês anterior; linhas e resumo do comando (ReportsTest::test_reports_monthly_enfileira_um_job_por_cliente_ativo_com_conta_e_o_job_envia_o_pdf)', async () => {
    const s = await scenario();
    await createClient({ name: 'Sem conta' });
    const paused = await createClient({ name: 'Pausado', status: ClientStatus.Paused });
    await createSocialAccount({ clientId: paused.id });
    const archived = await createClient({ name: 'Arquivado' });
    await createSocialAccount({ clientId: archived.id });
    await getDb().update(clients).set({ deletedAt: NOW }).where(eq(clients.id, archived.id));
    const expiredOnly = await createClient({ name: 'Só conta expirada' });
    await createSocialAccount({ clientId: expiredOnly.id, state: 'expired' });

    const result = await dispatchMonthlyReports({ now: NOW, logger: log.logger });
    expect(result.summary).toBe('2 relatório(s) enfileirado(s) para 09/2026.');
    expect(result.lines).toEqual([
      'Padaria Central: relatório de 09/2026 enfileirado com envio.',
      'Só conta expirada: relatório de 09/2026 enfileirado com envio.',
    ]);
    const jobs = await queuedReportJobs();
    expect(jobs.map((queued) => queued.data.clientId).sort()).toEqual(
      [s.client.id, expiredOnly.id].sort(),
    );
    expect(
      jobs.every((queued) => queued.data.send === true && queued.data.month === SEPTEMBER),
    ).toBe(true);
    expect(jobs.every((queued) => queued.data.generatedBy === null)).toBe(true);

    // Reexecução (ou duas ao mesmo tempo): o mesmo pedido e o mesmo job, nada a mais.
    await Promise.all([
      dispatchMonthlyReports({ now: NOW, logger: log.logger }),
      dispatchMonthlyReports({ now: NOW, logger: log.logger }),
    ]);
    expect(await queuedReportJobs()).toHaveLength(2);
    expect(await requestRows(s.client.id)).toHaveLength(1);

    // `--mes` e `--sem-envio` do comando (a CLI do D4): outro mês, sem e-mail.
    const quiet = await dispatchMonthlyReports({
      now: NOW,
      logger: log.logger,
      month: '2026-07',
      send: false,
    });
    expect(quiet.lines).toEqual([
      'Padaria Central: relatório de 07/2026 enfileirado.',
      'Só conta expirada: relatório de 07/2026 enfileirado.',
    ]);
    const july = (await queuedReportJobs()).filter((queued) => queued.data.month === '2026-07');
    expect(july.map((queued) => queued.data.send)).toEqual([false, false]);
  });

  it('um cliente cuja transação falha no meio do laço não deixa os seguintes sem relatório: os outros entram na fila, o log diz client_id e mes do que ficou de fora e o job termina falho com a contagem (para o alerta de jobs falhados)', async () => {
    const first = await scenario({ name: 'Cliente A' });
    const middle = await scenario({ name: 'Cliente B' });
    const last = await scenario({ name: 'Cliente C' });
    // O INSERT em report_requests do cliente do meio é recusado (erro de banco). O cliente
    // excluído de vez no meio do laço (LGPD) não cai aqui: é só pulado
    // (tests/integration/lgpd/erase.test.ts, "corrida com o envio do dia 1…").
    await getDb().execute(
      sql.raw(`
        create or replace function zz_recusa_pedido() returns trigger as $$
        begin
          if new.client_id = ${middle.client.id} then
            raise exception 'pedido recusado no teste';
          end if;
          return new;
        end $$ language plpgsql;
        create trigger zz_recusa_pedido before insert on report_requests
          for each row execute function zz_recusa_pedido();
      `),
    );
    try {
      const failure = await dispatchMonthlyReports({ now: NOW, logger: log.logger }).then(
        () => null,
        (error: unknown) => error,
      );
      expect(failure).toBeInstanceOf(Error);
      expect((failure as Error).message).toBe(
        'Relatório mensal: 1 cliente(s) ficaram de fora do envio de 09/2026 (2 enfileirado(s)); confira o log do job (client_id e mes) e rode o envio de novo.',
      );
    } finally {
      await getDb().execute(
        sql.raw(
          'drop trigger if exists zz_recusa_pedido on report_requests; drop function if exists zz_recusa_pedido();',
        ),
      );
    }
    const jobs = await queuedReportJobs();
    expect(jobs.map((queued) => queued.data.clientId).sort()).toEqual(
      [first.client.id, last.client.id].sort(),
    );
    expect(await requestRows(middle.client.id)).toEqual([]);
    expect(log.withMessage('Relatório mensal: cliente ficou de fora do envio')).toEqual([
      expect.objectContaining({ client_id: middle.client.id, mes: SEPTEMBER }),
    ]);
    // Nada do valor recusado no log (o erro do banco passa pela limpeza do logger).
    expect(JSON.stringify(log.lines)).not.toContain('params:');

    // Rodar de novo (com o banco de volta) completa o que faltou, sem duplicar o resto.
    const rerun = await dispatchMonthlyReports({ now: NOW, logger: log.logger });
    expect(rerun.queued).toBe(3);
    expect(await queuedReportJobs()).toHaveLength(3);
  });

  it('um cliente cujo job não entra na fila (o Redis falha no addBulk só dele) também conta como de fora: os outros entram, o pedido dele fica pendente, o job do dia 1 termina falho com a contagem (alerta e "Tentar de novo") e rodar de novo completa sem duplicar pedido nem job', async () => {
    const first = await scenario({ name: 'Cliente A' });
    const middle = await scenario({ name: 'Cliente B' });
    const last = await scenario({ name: 'Cliente C' });
    const queue = getQueue(QueueName.Reports);
    const original = queue.addBulk.bind(queue);
    // Falha só na chamada do cliente do meio (a ordem do laço é a do id do cliente).
    let calls = 0;
    const spy = vi.spyOn(queue, 'addBulk').mockImplementation(async (list) => {
      calls += 1;
      if (calls === 2) {
        throw new Error('Redis caiu no meio do laço');
      }
      return original(list);
    });
    const failure = await dispatchMonthlyReports({ now: NOW, logger: log.logger }).then(
      () => null,
      (error: unknown) => error,
    );
    spy.mockRestore();
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).name).toBe('MonthlyDispatchError');
    expect((failure as Error).message).toBe(
      'Relatório mensal: 1 cliente(s) ficaram de fora do envio de 09/2026 (2 enfileirado(s)); confira o log do job (client_id e mes) e rode o envio de novo.',
    );
    expect((await queuedReportJobs()).map((queued) => queued.data.clientId).sort()).toEqual(
      [first.client.id, last.client.id].sort(),
    );
    const pending = await requestRows(middle.client.id);
    expect(pending).toHaveLength(1);
    expect(pending[0]?.status).toBe('pending');
    expect(
      log.withMessage(
        'Relatório mensal: job não enfileirado (o pedido fica pendente; o envio termina falho para rodar de novo)',
      ),
    ).toEqual([expect.objectContaining({ client_id: middle.client.id, mes: SEPTEMBER })]);

    // Rodar de novo (o "Tentar de novo" do job falho): o pedido pendente é reaproveitado e o job
    // dele entra; os dos outros já estavam na fila (mesmo id de job, sem duplicar).
    const rerun = await dispatchMonthlyReports({ now: NOW, logger: log.logger });
    expect(rerun.queued).toBe(3);
    const jobs = await queuedReportJobs();
    expect(jobs).toHaveLength(3);
    expect(jobs.map((queued) => queued.data.clientId).sort()).toEqual(
      [first.client.id, middle.client.id, last.client.id].sort(),
    );
    const again = await requestRows(middle.client.id);
    expect(again.map((row) => row.id)).toEqual(pending.map((row) => row.id));
  });

  it('o job com envio gera, manda "Relatório de Setembro/2026 — Padaria Central" com o PDF anexo ao client_admin e ao gestor (não ao visualizador nem ao criador), cada um com o seu link, e grava sent_at, mesmo com o cliente pausado depois de enfileirado; reexecução no mês não duplica (METRICAS-166, METRICAS-210, METRICAS-270, APROVACAO-177 a APROVACAO-179)', async () => {
    const s = await scenario();
    await seedSeptember(s);
    const admin = await createUser({
      role: RoleName.ClientAdmin,
      type: 'client',
      clients: [s.client],
    });
    const viewer = await createUser({
      role: RoleName.ClientViewer,
      type: 'client',
      clients: [s.client],
    });
    const criador = await createUser({ role: RoleName.Criador, clients: [s.client] });
    await dispatchMonthlyReports({ now: NOW, logger: log.logger });
    const [queued] = await queuedReportJobs();
    // Pausado depois de enfileirado: o job não confere o status de novo (METRICAS-270).
    await getDb()
      .update(clients)
      .set({ status: ClientStatus.Paused })
      .where(eq(clients.id, s.client.id));
    expect(
      await runGenerateMonthlyReport(
        queued?.data as JobData<typeof JobName.GenerateMonthlyReport>,
        {
          logger: log.logger,
          now: () => NOW,
          renderer: fakeRenderer(),
        },
      ),
    ).toBe('sent');
    const [report] = await reportRows(s.client.id);
    expect(report?.sentAt).toEqual(NOW);
    const toAdmin = mailsTo(admin.email);
    const toGestor = mailsTo(s.gestor.email);
    expect(toAdmin).toHaveLength(1);
    expect(toGestor).toHaveLength(1);
    expect(mailsTo(viewer.email)).toEqual([]);
    expect(mailsTo(criador.email)).toEqual([]);
    expect(toAdmin[0]?.subject).toBe('Relatório de Setembro/2026 — Padaria Central');
    expect(toAdmin[0]?.attachments?.map((item) => item.filename)).toEqual([
      'relatorio-2026-09-padaria-central.pdf',
    ]);
    expect(toAdmin[0]?.text).toContain('/portal/relatorios');
    expect(toGestor[0]?.text).toContain(`/painel/relatorios?cliente=${s.client.ulid}`);
    const rows = await getDb().select().from(notifications);
    expect(rows).toHaveLength(2);

    // Reexecução do envio no mesmo mês: nenhum pedido, nenhum job, nenhum e-mail a mais.
    const before = sentMail().length;
    await getDb()
      .update(clients)
      .set({ status: ClientStatus.Active })
      .where(eq(clients.id, s.client.id));
    const rerun = await dispatchMonthlyReports({ now: NOW, logger: log.logger });
    expect(rerun.summary).toBe('0 relatório(s) enfileirado(s) para 09/2026.');
    expect(rerun.lines).toEqual(['Padaria Central: relatório de 09/2026 já enviado.']);
    expect(
      await runGenerateMonthlyReport(job({ clientId: s.client.id, send: true }), {
        logger: log.logger,
        now: () => NOW,
        renderer: fakeRenderer(),
      }),
    ).toBe('already_sent');
    expect(sentMail()).toHaveLength(before);
    expect((await reportRows(s.client.id))[0]?.path).toBe(report?.path);
  });

  it('sem destinatário: o PDF fica no painel, ninguém recebe, sent_at fica nulo e o log "Relatório mensal sem destinatário" leva client_id e mes; o mês sem métrica sai com a frase do Blade e, com destinatário, vai por e-mail mesmo assim (METRICAS-091, METRICAS-212, METRICAS-284)', async () => {
    const lonely = await createClient({ name: 'Sem Equipe', timezone: 'America/Sao_Paulo' });
    await createSocialAccount({ clientId: lonely.id });
    await dispatchMonthlyReports({ now: NOW, logger: log.logger });
    const [queued] = await queuedReportJobs();
    const renderer = fakeRenderer();
    expect(
      await runGenerateMonthlyReport(
        queued?.data as JobData<typeof JobName.GenerateMonthlyReport>,
        {
          logger: log.logger,
          now: () => NOW,
          renderer,
        },
      ),
    ).toBe('no_recipients');
    const [report] = await reportRows(lonely.id);
    expect(report?.sentAt).toBeNull();
    expect(sentMail()).toEqual([]);
    // As chaves do Laravel: `client_id` e `mes` (METRICAS-091).
    expect(log.withMessage('Relatório mensal sem destinatário')).toEqual([
      expect.objectContaining({ client_id: lonely.id, mes: SEPTEMBER }),
    ]);
    expect(renderer.pages[0]).toContain('Não há métricas coletadas para este mês.');

    // Com destinatário, o mês sem nenhuma métrica também vai por e-mail, com o PDF do parágrafo.
    const quiet = await createClient({ name: 'Sem Métrica', timezone: 'America/Sao_Paulo' });
    await createSocialAccount({ clientId: quiet.id, state: 'expired' });
    const admin = await createUser({
      role: RoleName.ClientAdmin,
      type: 'client',
      clients: [quiet],
    });
    await dispatchMonthlyReports({ now: NOW, logger: log.logger });
    const second = (await queuedReportJobs()).find((item) => item.data.clientId === quiet.id);
    expect(
      await runGenerateMonthlyReport(
        second?.data as JobData<typeof JobName.GenerateMonthlyReport>,
        { logger: log.logger, now: () => NOW, renderer },
      ),
    ).toBe('sent');
    expect(renderer.pages[1]).toContain('Não há métricas coletadas para este mês.');
    expect(mailsTo(admin.email)[0]?.attachments).toHaveLength(1);
  });

  it('envio do dia 1 durante a geração do "Gerar PDF" do mesmo mês: o job em curso lê o envio na gravação e manda o e-mail uma vez, com sent_at (METRICAS-166, METRICAS-280, APROVACAO-177)', async () => {
    const s = await scenario();
    await seedSeptember(s);
    const admin = await createUser({
      role: RoleName.ClientAdmin,
      type: 'client',
      clients: [s.client],
    });
    const clicked = new Date('2026-10-01T08:59:50Z');
    await requestMonthlyReport(
      await contextFor(s.gestor),
      { clientUlid: s.client.ulid, month: SEPTEMBER },
      { now: clicked },
    );
    const [buttonJob] = await queuedReportJobs();
    expect(buttonJob?.data.send).toBe(false);
    // O agendador do dia 1 roda enquanto o Chromium imprime o PDF do botão (encadeado dentro da
    // impressão: sem depender de ordem entre promessas).
    let dispatched: Awaited<ReturnType<typeof dispatchMonthlyReports>> | null = null;
    const renderer = fakeRenderer(async () => {
      dispatched = await dispatchMonthlyReports({ now: NOW, logger: log.logger });
      return Buffer.from(`%PDF-1.4\n${'x'.repeat(2000)}\n%%EOF`);
    });
    expect(
      await runGenerateMonthlyReport(
        buttonJob?.data as JobData<typeof JobName.GenerateMonthlyReport>,
        { logger: log.logger, now: () => NOW, renderer },
      ),
    ).toBe('sent');
    expect(dispatched).toMatchObject({
      queued: 1,
      lines: ['Padaria Central: relatório de 09/2026 enfileirado com envio.'],
    });
    const [report] = await reportRows(s.client.id);
    expect(report?.sentAt).toEqual(NOW);
    expect(report?.generatedBy).toBe(s.gestor.id);
    expect(mailsTo(admin.email)).toHaveLength(1);
    expect(mailsTo(s.gestor.email)).toHaveLength(1);
    expect(await requestRows(s.client.id)).toEqual([]);

    // O job reenfileirado pelo envio (mesmo id, já existente) não faz nada; nem uma nova execução.
    for (const queued of await queuedReportJobs()) {
      expect(
        await runGenerateMonthlyReport(
          queued.data as JobData<typeof JobName.GenerateMonthlyReport>,
          { logger: log.logger, now: () => NOW, renderer: fakeRenderer() },
        ),
      ).toBe('skipped');
    }
    expect((await dispatchMonthlyReports({ now: NOW, logger: log.logger })).lines).toEqual([
      'Padaria Central: relatório de 09/2026 já enviado.',
    ]);
    expect(sentMail()).toHaveLength(2);
  });

  it('pedido do dia 1 parado na fila e "Gerar PDF" do mesmo mês depois de 30 min: o pedido novo herda o envio e o e-mail sai uma vez, com sent_at (METRICAS-166, METRICAS-280, APROVACAO-177)', async () => {
    const s = await scenario();
    await seedSeptember(s);
    const admin = await createUser({
      role: RoleName.ClientAdmin,
      type: 'client',
      clients: [s.client],
    });
    await dispatchMonthlyReports({ now: NOW, logger: log.logger });
    const late = new Date(NOW.getTime() + 40 * 60_000);
    const clicked = await requestMonthlyReport(
      await contextFor(s.gestor),
      { clientUlid: s.client.ulid, month: SEPTEMBER },
      { now: late },
    );
    expect(clicked.status).toBe('queued');
    const jobs = await queuedReportJobs();
    expect(jobs).toHaveLength(2);
    expect(jobs.every((queued) => queued.data.send === true)).toBe(true);
    // Os dois jobs, em qualquer ordem: um manda, o outro (pedido velho) não faz nada.
    const outcomes: string[] = [];
    for (const queued of [...jobs].reverse()) {
      outcomes.push(
        await runGenerateMonthlyReport(
          queued.data as JobData<typeof JobName.GenerateMonthlyReport>,
          { logger: log.logger, now: () => late, renderer: fakeRenderer() },
        ),
      );
    }
    expect(outcomes.sort()).toEqual(['sent', 'skipped']);
    const [report] = await reportRows(s.client.id);
    expect(report?.sentAt).toEqual(late);
    expect(report?.generatedBy).toBe(s.gestor.id);
    expect(mailsTo(admin.email)).toHaveLength(1);
    expect(mailsTo(s.gestor.email)).toHaveLength(1);
    expect(sentMail()).toHaveLength(2);
    expect(await requestRows(s.client.id)).toEqual([]);
  });

  it('nada de segredo no log nem no payload: só ids e o mês', async () => {
    const s = await scenario();
    await seedSeptember(s);
    await dispatchMonthlyReports({ now: NOW, logger: log.logger });
    const [queued] = await queuedReportJobs();
    await runGenerateMonthlyReport(queued?.data as JobData<typeof JobName.GenerateMonthlyReport>, {
      logger: log.logger,
      now: () => NOW,
      renderer: fakeRenderer(),
    });
    const everything = `${log.text()}${JSON.stringify(queued?.data)}`;
    expect(everything).not.toContain('IGAA');
    expect(everything).not.toContain('base64');
    expect(Object.keys(queued?.data ?? {}).sort()).toEqual([
      'clientId',
      'generatedBy',
      'month',
      'requestId',
      'send',
    ]);
  });
});
