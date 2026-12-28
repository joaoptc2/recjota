import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SystemHealthSection } from '@/components/settings/system-health-section';
import { getDb } from '@/server/db/client';
import { systemHeartbeats } from '@/server/db/schema';
import { formatDateTime } from '@/server/lib/dates';
import { CLI_RUN } from '@/server/modules/publishing/restore-list';
import { getSystemHealthPanel, type SystemHealthPanel } from '@/server/modules/system/queries';
import { RoleName } from '@/shared/enums';
import {
  FINANCE_DAILY_STATUS,
  FINANCE_HEARTBEAT_NAME,
  financeDailySummary,
} from '@/shared/rules/finance-daily';
import { FINANCE_HEALTH_TEXT } from '@/shared/rules/finance-health';
import { contextFor } from '../../helpers/auth';
import { resetDb, resetRedis } from '../../helpers/db';
import { createUser } from '../../helpers/factories';
import { resetFakeRequest } from '../../helpers/next';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);
vi.mock('next/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/navigation')>()),
  useRouter: () => ({ refresh: () => undefined }),
}));

/**
 * A linha "Rotina do financeiro" da Saúde do sistema (ESPEC-FASES-2-4, A.17 e H.8; passo F4-9): o
 * batimento `financeiro` que o `runFinanceDaily` grava — "ainda não rodou neste servidor" antes da
 * primeira execução (sem alarme), a última execução com o resumo, a atenção com mais de 26 h e
 * "Inconsistência no financeiro: …" quando a última conferência achou divergência.
 */

const NOW = new Date('2027-01-10T15:00:00.000Z');
const HOUR = 60 * 60 * 1000;
const COUNTS = {
  generated: 2,
  recurrences: 2,
  locked: 0,
  failed: 0,
  adjustmentAlerts: 0,
  endAlerts: 0,
  issues: 0,
  materialized: 0,
};

async function ownerPanel(): Promise<SystemHealthPanel> {
  const ctx = await contextFor(await createUser({ role: RoleName.Owner }));
  const panel = await getSystemHealthPanel(ctx, NOW);
  if (panel === null) throw new Error('o owner vê a Saúde do sistema');
  return panel;
}

async function beat(hoursAgo: number, status: string, message: string): Promise<Date> {
  const lastRunAt = new Date(NOW.getTime() - hoursAgo * HOUR);
  await getDb().insert(systemHeartbeats).values({
    name: FINANCE_HEARTBEAT_NAME,
    lastRunAt,
    lastDurationMs: 1200,
    lastStatus: status,
    lastMessage: message,
  });
  return lastRunAt;
}

function render(panel: SystemHealthPanel): string {
  return renderToStaticMarkup(SystemHealthSection({ panel }));
}

describe('Saúde do sistema: Rotina do financeiro', () => {
  beforeEach(async () => {
    await resetDb();
    await resetRedis();
    resetFakeRequest();
  });

  it('sem batimento: "ainda não rodou neste servidor", quando ela roda, sem alarme (e sem "nunca executado")', async () => {
    const panel = await ownerPanel();
    expect(panel.finance).toEqual({
      available: true,
      state: 'never',
      value: FINANCE_HEALTH_TEXT.neverRun,
      hint: FINANCE_HEALTH_TEXT.neverRunHint,
      warning: null,
      divergence: null,
    });
    const html = render(panel);
    expect(html).toContain('data-testid="finance-health"');
    expect(html).toContain('data-testid="finance-routine-never"');
    expect(html).toContain(FINANCE_HEALTH_TEXT.title);
    expect(html).not.toContain('data-testid="finance-stale"');
    expect(html).not.toContain('nunca executado');
  });

  it('rodou há 2 h: a última execução e o resumo das contagens, sem atenção', async () => {
    const summary = financeDailySummary(COUNTS);
    const at = await beat(2, FINANCE_DAILY_STATUS.Ok, summary);
    const panel = await ownerPanel();
    if (!panel.finance.available) throw new Error('indisponível');
    expect(panel.finance.state).toBe('ok');
    expect(panel.finance.value).toBe(
      FINANCE_HEALTH_TEXT.lastRun(formatDateTime(at, 'America/Sao_Paulo')),
    );
    expect(panel.finance.hint).toBe(summary);
    expect(panel.finance.warning).toBeNull();
    expect(panel.finance.divergence).toBeNull();
    const html = render(panel);
    expect(html).toContain('data-testid="finance-routine-ok"');
    expect(html).not.toContain('data-testid="finance-divergence"');
  });

  it('mais de 26 h sem rodar: atenção com o texto da H.8 e o comando para rodar agora', async () => {
    const at = await beat(30, FINANCE_DAILY_STATUS.Ok, financeDailySummary(COUNTS));
    const panel = await ownerPanel();
    if (!panel.finance.available) throw new Error('indisponível');
    expect(panel.finance.state).toBe('stale');
    expect(panel.finance.warning).toBe(
      FINANCE_HEALTH_TEXT.stale(formatDateTime(at, 'America/Sao_Paulo'), CLI_RUN),
    );
    const html = render(panel);
    expect(html).toContain('data-testid="finance-routine-stale"');
    expect(html).toContain('data-testid="finance-stale"');
    expect(html).toContain('Os fees do mês e os lembretes podem não ter saído.');
  });

  it('a última conferência achou divergência: "Inconsistência no financeiro: …" com a quantidade e o finance:check', async () => {
    await beat(1, FINANCE_DAILY_STATUS.Divergence, financeDailySummary({ ...COUNTS, issues: 3 }));
    const panel = await ownerPanel();
    if (!panel.finance.available) throw new Error('indisponível');
    expect(panel.finance.state).toBe('ok');
    expect(panel.finance.divergence).toBe(FINANCE_HEALTH_TEXT.divergence(3, CLI_RUN));
    const html = render(panel);
    expect(html).toContain('data-testid="finance-divergence"');
    expect(html).toContain(FINANCE_HEALTH_TEXT.checkTitle);
    expect(html).toContain(
      'Inconsistência no financeiro: a última conferência achou 3 divergências',
    );
  });

  it('quem não vê a Saúde do sistema não recebe a linha', async () => {
    const gestor = await createUser({ role: RoleName.Gestor });
    expect(await getSystemHealthPanel(await contextFor(gestor), NOW)).toBeNull();
  });
});
