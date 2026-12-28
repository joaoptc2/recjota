import { describe, expect, it } from 'vitest';
import { exportReadme } from '@/server/modules/lgpd/export-rows';
import { financeDailySummary } from '@/shared/rules/finance-daily';
import {
  FINANCE_HEALTH_TEXT,
  financeDivergenceCount,
  financeRoutineState,
} from '@/shared/rules/finance-health';
import {
  anonymizedEntryDescription,
  erasedInvoiceFilePath,
  FINANCE_LGPD_TEXT,
  financeExportEntryName,
  storedExtension,
} from '@/shared/rules/finance-lgpd';
import {
  createdBeforeLine,
  FINANCE_RESTORE_SNOOZE_DAYS,
  FINANCE_RESTORE_TEXT,
  financeEntryLabel,
  restoreSnoozedUntil,
  settledBeforeLine,
  voidedLine,
} from '@/shared/rules/finance-restore';

/**
 * Regras puras do passo F4-9 (ESPEC-FASES-2-4, A.14, A.15, A.17, H.8 e H.9): os caminhos e textos da
 * LGPD do financeiro, o adiamento e as linhas da guarda de restauração e a linha "Rotina do
 * financeiro" da Saúde do sistema.
 */

const ULID = '01K0000000000000000000FN01';
const CLI = 'docker compose run --rm --no-deps worker node /app/worker/dist/cli.js';

describe('LGPD do financeiro: caminhos e textos', () => {
  it('a nota do cliente excluído vai para a pasta da agência do ano da emissão, só com o ULID e a extensão', () => {
    expect(erasedInvoiceFilePath(ULID, `clients/7/financeiro/${ULID}.PDF`, '2027-01-08')).toBe(
      `agencia/financeiro/2027/notas/${ULID}.pdf`,
    );
    expect(erasedInvoiceFilePath(ULID, 'clients/7/financeiro/nota.xml', '2026-12-30')).toBe(
      `agencia/financeiro/2026/notas/${ULID}.xml`,
    );
    // Sem extensão reconhecível: .bin (nunca o nome original).
    expect(erasedInvoiceFilePath(ULID, 'clients/7/financeiro/sem-extensao', '2027-01-08')).toBe(
      `agencia/financeiro/2027/notas/${ULID}.bin`,
    );
    // ULID ou data que não servem: nada é copiado para um caminho inventado.
    expect(erasedInvoiceFilePath('../../etc/passwd', 'x.pdf', '2027-01-08')).toBeNull();
    expect(erasedInvoiceFilePath(ULID, 'x.pdf', '2027/01/08')).toBeNull();
    expect(erasedInvoiceFilePath(ULID, 'x.pdf', '')).toBeNull();
  });

  it('a entrada do .zip é financeiro/<ulid>.<ext> (sem zip-slip pelo nome)', () => {
    expect(financeExportEntryName(ULID, 'clients/1/financeiro/comprovante.jpeg')).toBe(
      `financeiro/${ULID}.jpeg`,
    );
    expect(financeExportEntryName('../x', 'a.pdf')).toBeNull();
    expect(storedExtension('a.tar.GZ')).toBe('gz');
    expect(storedExtension('arquivo.muitolonga')).toBe('bin');
  });

  it('a descrição do título anonimizado é só o rótulo da categoria (sem o texto da agência)', () => {
    expect(anonymizedEntryDescription('Produção de fotos')).toBe('Produção de fotos');
    expect(anonymizedEntryDescription('  Fee mensal  ')).toBe('Fee mensal');
    expect(anonymizedEntryDescription(null)).toBe('Receita');
    expect(anonymizedEntryDescription('   ')).toBe('Receita');
    expect(anonymizedEntryDescription('x'.repeat(300))).toHaveLength(140);
  });

  it('o aviso da tela LGPD é o da H.9, palavra por palavra', () => {
    expect(FINANCE_LGPD_TEXT.eraseNotice).toBe(
      'Os recebimentos e as notas fiscais deste cliente ficam guardados sem o nome por 5 anos, por obrigação fiscal. O resto do financeiro dele será apagado.',
    );
  });

  it('o LEIA-ME cita os financeiro_*.json e a pasta financeiro/; sem as notas, diz quem as exporta; termina na agência', () => {
    const now = new Date('2026-12-11T13:05:09Z');
    const owner = exportReadme('Padaria Central', 'Agência Exemplo', now);
    for (const line of FINANCE_LGPD_TEXT.readme) {
      expect(owner).toContain(line);
    }
    expect(owner).not.toContain(FINANCE_LGPD_TEXT.readmeWithoutInvoices);
    expect(owner.endsWith('Gerado por Agência Exemplo.')).toBe(true);
    const gestor = exportReadme('Padaria Central', 'Agência Exemplo', now, {
      financeWithoutInvoices: true,
    });
    expect(gestor).toContain(FINANCE_LGPD_TEXT.readmeWithoutInvoices);
    expect(gestor.endsWith('Gerado por Agência Exemplo.')).toBe(true);
  });
});

describe('guarda de restauração do financeiro', () => {
  it('adia a régua por 7 dias a partir de hoje, sem encurtar um adiamento maior', () => {
    expect(FINANCE_RESTORE_SNOOZE_DAYS).toBe(7);
    expect(restoreSnoozedUntil('2027-01-28', null)).toBe('2027-02-04');
    expect(restoreSnoozedUntil('2027-01-28', '2027-01-30')).toBe('2027-02-04');
    expect(restoreSnoozedUntil('2027-01-28', '2027-03-01')).toBe('2027-03-01');
    // Virada de ano e fevereiro.
    expect(restoreSnoozedUntil('2026-12-29', null)).toBe('2027-01-05');
  });

  it('as linhas citam o código e o cliente (o a pagar sem código leva o ULID), o valor e a data', () => {
    expect(financeEntryLabel({ ulid: ULID, code: '2027/0012', party: 'Clínica Sol' })).toBe(
      '2027/0012 (Clínica Sol)',
    );
    expect(financeEntryLabel({ ulid: ULID, code: null, party: null })).toBe(ULID);
    expect(
      settledBeforeLine({
        ulid: ULID,
        code: '2027/0012',
        party: 'Clínica Sol',
        receivedCents: 150_000,
      }),
    ).toBe(`${ULID}  2027/0012 (Clínica Sol)  recebido depois do ponto: R$\u00a01.500,00`);
    expect(
      createdBeforeLine({
        ulid: ULID,
        code: null,
        party: 'Fotógrafo parceiro',
        amountCents: 45_000,
        dueOn: '2027-02-10',
        payable: true,
      }),
    ).toBe(`${ULID}  ${ULID} (Fotógrafo parceiro)  a pagar de R$\u00a0450,00, vence em 10/02/2027`);
    expect(
      voidedLine(
        { ulid: 'P1', principalCents: 10_000, paidOn: '2027-01-08' },
        { ulid: ULID, code: '2027/0012', party: null },
      ),
    ).toBe('P1  2027/0012  recebimento de R$\u00a0100,00 em 08/01/2027');
  });

  it('a recusa do laravel-rollback conta títulos e recebimentos, diz que nada foi gerado e como seguir', () => {
    const refused = FINANCE_RESTORE_TEXT.rollbackRefused(3, 1, CLI);
    expect(refused).toContain('3 títulos e 1 recebimento ficam só no banco novo');
    expect(refused).toContain('Nada foi gerado');
    expect(refused).toContain(`${CLI} finance:export --de=`);
    expect(refused).toContain('--aceito-perder-financeiro');
    expect(FINANCE_RESTORE_TEXT.rollbackAccepted(1, 0)).toContain(
      '1 título e 0 recebimentos ficam só no banco novo',
    );
  });
});

describe('Saúde do sistema: "Rotina do financeiro"', () => {
  const now = new Date('2027-01-10T12:00:00Z');
  const hoursAgo = (hours: number) => new Date(now.getTime() - hours * 3_600_000);

  it('nunca rodou, em dia (até 26 h) e parada (mais de 26 h)', () => {
    expect(financeRoutineState(null, now)).toBe('never');
    expect(financeRoutineState(hoursAgo(2), now)).toBe('ok');
    expect(financeRoutineState(hoursAgo(26), now)).toBe('ok');
    expect(financeRoutineState(hoursAgo(26.01), now)).toBe('stale');
  });

  it('a divergência vem da situação do batimento e o número do resumo da rotina', () => {
    const counts = {
      generated: 0,
      recurrences: 0,
      adjustmentAlerts: 0,
      endAlerts: 0,
      issues: 2,
      locked: 0,
      failed: 0,
      materialized: 0,
    };
    expect(financeDivergenceCount('divergencia', financeDailySummary(counts))).toBe(2);
    // O resumo com a rede de segurança do F4-8 (orçamentos liberados que viraram cobrança agora).
    expect(
      financeDivergenceCount('divergencia', financeDailySummary({ ...counts, materialized: 3 })),
    ).toBe(2);
    expect(
      financeDivergenceCount('divergencia', financeDailySummary({ ...counts, issues: 1 })),
    ).toBe(1);
    expect(financeDivergenceCount('divergencia', null)).toBe(0);
    expect(financeDivergenceCount('ok', financeDailySummary({ ...counts, issues: 0 }))).toBeNull();
    expect(financeDivergenceCount('parcial', 'qualquer')).toBeNull();
  });

  it('os textos dizem o que aconteceu e o que fazer (sem "nunca executado")', () => {
    expect(FINANCE_HEALTH_TEXT.title).toBe('Rotina do financeiro');
    expect(FINANCE_HEALTH_TEXT.neverRun).toBe('ainda não rodou neste servidor');
    const stale = FINANCE_HEALTH_TEXT.stale('09/01/2027 06:17', CLI);
    expect(stale).toMatch(/^A rotina do financeiro não roda desde 09\/01\/2027 06:17\. /);
    expect(stale).toContain('Os fees do mês e os lembretes podem não ter saído.');
    expect(stale).toContain(`${CLI} finance:daily`);
    const divergence = FINANCE_HEALTH_TEXT.divergence(2, CLI);
    expect(divergence).toMatch(
      /^Inconsistência no financeiro: a última conferência achou 2 divergências/,
    );
    expect(divergence).toContain(`${CLI} finance:check`);
    expect(FINANCE_HEALTH_TEXT.divergence(0, CLI)).toContain('achou divergência');
    for (const text of [stale, divergence, FINANCE_HEALTH_TEXT.neverRunHint]) {
      expect(text).not.toContain('nunca executado');
    }
  });
});
