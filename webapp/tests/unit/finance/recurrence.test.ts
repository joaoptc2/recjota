import { describe, expect, it } from 'vitest';
import {
  adjustmentPlan,
  endPlan,
  RECURRENCE_END_MAX_MONTHS_AHEAD,
  RECURRENCE_MESSAGES,
  recurrenceAlertTexts,
  recurrenceEntryDescription,
  recurrencePlan,
  recurrencePreview,
} from '@/shared/rules/finance-recurrence';

/**
 * Fee mensal (ESPEC-FASES-2-4, H.2.2-B e H.5; passo F4-5; F-D16): o plano do gerador (2 meses à
 * frente, 31 = último dia, mês do serviço ou seguinte, pausa sem retroativo), a prévia, o reajuste
 * só em aberto sem recebimento e o encerramento.
 */

const BASE = {
  status: 'active' as const,
  nextCompetence: '2027-01-01',
  endsOn: null,
  monthsAhead: 2,
  dueDay: 10,
  dueMonthOffset: 0,
  amounts: [{ validFrom: '2027-01-01', amountCents: 300_000 }],
};

describe('recurrencePlan (o que o gerador cria agora)', () => {
  it('2 meses à frente: em 05/01/2027 saem jan, fev e mar, cada uma no dia 10 do mês do serviço; o cursor vai para abril', () => {
    const plan = recurrencePlan({ ...BASE, today: '2027-01-05' });
    expect(plan.items).toEqual([
      { competence: '2027-01-01', dueOn: '2027-01-10', amountCents: 300_000 },
      { competence: '2027-02-01', dueOn: '2027-02-10', amountCents: 300_000 },
      { competence: '2027-03-01', dueOn: '2027-03-10', amountCents: 300_000 },
    ]);
    expect(plan.nextCompetence).toBe('2027-04-01');
  });

  it('idempotente: com o cursor já adiante (a outra rotina gerou), nada sai e o cursor fica onde está', () => {
    const first = recurrencePlan({ ...BASE, today: '2027-01-05' });
    const second = recurrencePlan({
      ...BASE,
      nextCompetence: first.nextCompetence,
      today: '2027-01-05',
    });
    expect(second.items).toEqual([]);
    expect(second.nextCompetence).toBe(first.nextCompetence);
    // No dia seguinte, ainda no mesmo mês, também nada; no mês seguinte, um mês novo.
    expect(
      recurrencePlan({ ...BASE, nextCompetence: '2027-04-01', today: '2027-01-31' }).items,
    ).toEqual([]);
    expect(
      recurrencePlan({ ...BASE, nextCompetence: '2027-04-01', today: '2027-02-01' }).items,
    ).toEqual([{ competence: '2027-04-01', dueOn: '2027-04-10', amountCents: 300_000 }]);
  });

  it('dia 31 = último dia do mês (fevereiro bissexto e comum, meses de 30)', () => {
    const plan = recurrencePlan({
      ...BASE,
      dueDay: 31,
      nextCompetence: '2028-01-01',
      amounts: [{ validFrom: '2028-01-01', amountCents: 100 }],
      monthsAhead: 3,
      today: '2028-01-02',
    });
    expect(plan.items.map((item) => item.dueOn)).toEqual([
      '2028-01-31',
      '2028-02-29',
      '2028-03-31',
      '2028-04-30',
    ]);
    const common = recurrencePlan({
      ...BASE,
      dueDay: 30,
      nextCompetence: '2027-02-01',
      amounts: [{ validFrom: '2027-01-01', amountCents: 100 }],
      monthsAhead: 0,
      today: '2027-02-15',
    });
    expect(common.items.map((item) => item.dueOn)).toEqual(['2027-02-28']);
  });

  it('vence no mês seguinte (offset 1): a competência de dezembro vence em janeiro do ano seguinte', () => {
    const plan = recurrencePlan({
      ...BASE,
      dueMonthOffset: 1,
      dueDay: 5,
      nextCompetence: '2026-12-01',
      amounts: [{ validFrom: '2026-12-01', amountCents: 100 }],
      monthsAhead: 0,
      today: '2026-12-20',
    });
    expect(plan.items).toEqual([
      { competence: '2026-12-01', dueOn: '2027-01-05', amountCents: 100 },
    ]);
  });

  it('para no último mês; pausado ou encerrado não gera', () => {
    expect(
      recurrencePlan({ ...BASE, endsOn: '2027-02-01', today: '2027-01-05' }).items.map(
        (item) => item.competence,
      ),
    ).toEqual(['2027-01-01', '2027-02-01']);
    expect(recurrencePlan({ ...BASE, status: 'paused', today: '2027-01-05' }).items).toEqual([]);
    expect(recurrencePlan({ ...BASE, status: 'ended', today: '2027-01-05' }).items).toEqual([]);
  });

  it('valor vigente por competência: o reajuste de março vale de março em diante', () => {
    const plan = recurrencePlan({
      ...BASE,
      amounts: [
        { validFrom: '2027-01-01', amountCents: 300_000 },
        { validFrom: '2027-03-01', amountCents: 313_860 },
      ],
      today: '2027-01-05',
    });
    expect(plan.items.map((item) => item.amountCents)).toEqual([300_000, 300_000, 313_860]);
  });

  it('meses à frente 0: só o mês de hoje; fee que começa no futuro só sai quando a janela o alcança', () => {
    expect(recurrencePlan({ ...BASE, monthsAhead: 0, today: '2027-01-05' }).items).toHaveLength(1);
    expect(
      recurrencePlan({
        ...BASE,
        nextCompetence: '2027-06-01',
        amounts: [{ validFrom: '2027-06-01', amountCents: 100 }],
        today: '2027-01-05',
      }).items,
    ).toEqual([]);
    expect(
      recurrencePlan({
        ...BASE,
        nextCompetence: '2027-06-01',
        amounts: [{ validFrom: '2027-06-01', amountCents: 100 }],
        today: '2027-04-01',
      }).items.map((item) => item.competence),
    ).toEqual(['2027-06-01']);
  });

  it('until (encerrar): gera até o mês pedido, além da janela, mas nunca depois do último mês', () => {
    expect(
      recurrencePlan({ ...BASE, today: '2027-01-05', until: '2027-06-01' }).items.map(
        (item) => item.competence,
      ),
    ).toEqual(['2027-01-01', '2027-02-01', '2027-03-01', '2027-04-01', '2027-05-01', '2027-06-01']);
    expect(
      recurrencePlan({ ...BASE, endsOn: '2027-02-01', today: '2027-01-05', until: '2027-06-01' })
        .items,
    ).toHaveLength(2);
    expect(
      recurrencePlan({ ...BASE, status: 'paused', today: '2027-01-05', until: '2027-06-01' }).items,
    ).toEqual([]);
  });

  it('para no primeiro mês sem valor (cursor antes da primeira linha de valor)', () => {
    const plan = recurrencePlan({
      ...BASE,
      amounts: [{ validFrom: '2027-02-01', amountCents: 100 }],
      today: '2027-01-05',
    });
    expect(plan.items).toEqual([]);
    expect(plan.nextCompetence).toBe('2027-01-01');
  });
});

describe('recurrencePreview (prévia do formulário)', () => {
  it('é o mesmo plano para um fee novo', () => {
    expect(
      recurrencePreview({
        startsOn: '2027-01-01',
        endsOn: null,
        monthsAhead: 1,
        dueDay: 10,
        dueMonthOffset: 0,
        amountCents: 150_000,
        today: '2027-01-05',
      }),
    ).toEqual([
      { competence: '2027-01-01', dueOn: '2027-01-10', amountCents: 150_000 },
      { competence: '2027-02-01', dueOn: '2027-02-10', amountCents: 150_000 },
    ]);
  });
});

describe('recurrenceEntryDescription', () => {
  it('"Gestão de redes — jan/2027" e corta o começo para caber em 140', () => {
    expect(recurrenceEntryDescription('Gestão de redes', '2027-01-01')).toBe(
      'Gestão de redes — jan/2027',
    );
    const long = recurrenceEntryDescription('x'.repeat(140), '2027-12-01');
    expect(long.length).toBe(140);
    expect(long.endsWith(' — dez/2027')).toBe(true);
  });
});

describe('adjustmentPlan (reajuste só em aberto e sem recebimento)', () => {
  const entries = [
    {
      id: 1,
      competence: '2027-02-01',
      status: 'open' as const,
      amountCents: 300_000,
      paidCents: 0,
    },
    {
      id: 2,
      competence: '2027-03-01',
      status: 'open' as const,
      amountCents: 300_000,
      paidCents: 0,
    },
    {
      id: 3,
      competence: '2027-04-01',
      status: 'open' as const,
      amountCents: 300_000,
      paidCents: 50_000,
    },
    {
      id: 4,
      competence: '2027-05-01',
      status: 'paid' as const,
      amountCents: 300_000,
      paidCents: 300_000,
    },
    {
      id: 5,
      competence: '2027-06-01',
      status: 'canceled' as const,
      amountCents: 300_000,
      paidCents: 0,
    },
    {
      id: 6,
      competence: '2027-07-01',
      status: 'open' as const,
      amountCents: 300_000,
      paidCents: 0,
    },
  ];

  it('4,62% a partir de março: R$ 3.000,00 → R$ 3.138,60 nos em aberto sem recebimento; parcial fica e é listado', () => {
    const plan = adjustmentPlan({
      startsOn: '2027-01-01',
      amounts: [{ validFrom: '2027-01-01', amountCents: 300_000 }],
      validFrom: '2027-03-01',
      percentBps: 462,
      newAmountCents: null,
      entries,
    });
    if (!plan.ok) throw new Error(plan.problem);
    expect(plan.baseCents).toBe(300_000);
    expect(plan.newCents).toBe(313_860);
    expect(plan.updates).toEqual([
      { id: 2, fromCents: 300_000, toCents: 313_860 },
      { id: 6, fromCents: 300_000, toCents: 313_860 },
    ]);
    expect(plan.keptPartial).toEqual([3]);
    expect(plan.amounts).toEqual([
      { validFrom: '2027-01-01', amountCents: 300_000 },
      { validFrom: '2027-03-01', amountCents: 313_860 },
    ]);
  });

  it('valor novo (também para baixo); um reajuste posterior já gravado continua valendo depois dele', () => {
    const plan = adjustmentPlan({
      startsOn: '2027-01-01',
      amounts: [
        { validFrom: '2027-01-01', amountCents: 300_000 },
        { validFrom: '2027-07-01', amountCents: 350_000 },
      ],
      validFrom: '2027-02-01',
      percentBps: null,
      newAmountCents: 280_000,
      entries: entries.map((entry) =>
        entry.id === 6 ? { ...entry, amountCents: 350_000 } : entry,
      ),
    });
    if (!plan.ok) throw new Error(plan.problem);
    expect(plan.updates).toEqual([
      { id: 1, fromCents: 300_000, toCents: 280_000 },
      { id: 2, fromCents: 300_000, toCents: 280_000 },
    ]);
  });

  it('recusa antes do primeiro mês, acima do teto e o mesmo valor numa linha que já existe', () => {
    const amounts = [{ validFrom: '2027-01-01', amountCents: 300_000 }];
    expect(
      adjustmentPlan({
        startsOn: '2027-01-01',
        amounts,
        validFrom: '2026-12-01',
        percentBps: 100,
        newAmountCents: null,
        entries: [],
      }),
    ).toEqual({ ok: false, problem: 'before_start' });
    expect(
      adjustmentPlan({
        startsOn: '2027-01-01',
        amounts: [{ validFrom: '2027-01-01', amountCents: 999_999_000 }],
        validFrom: '2027-03-01',
        percentBps: 10_000,
        newAmountCents: null,
        entries: [],
      }),
    ).toEqual({ ok: false, problem: 'too_high' });
    expect(
      adjustmentPlan({
        startsOn: '2027-01-01',
        amounts,
        validFrom: '2027-01-01',
        percentBps: null,
        newAmountCents: 300_000,
        entries: [],
      }),
    ).toEqual({ ok: false, problem: 'same_amount' });
  });
});

describe('endPlan (encerrar)', () => {
  const entries = [
    { id: 1, competence: '2027-01-01', status: 'paid' as const },
    { id: 2, competence: '2027-02-01', status: 'open' as const },
    { id: 3, competence: '2027-03-01', status: 'open' as const },
    { id: 4, competence: '2027-04-01', status: 'canceled' as const },
  ];

  it('último mês já gerado: nada a gerar; com a caixa, cancela os em aberto depois dele', () => {
    const plan = endPlan({
      status: 'active',
      startsOn: '2027-01-01',
      nextCompetence: '2027-04-01',
      lastCompetence: '2027-02-01',
      today: '2027-01-20',
      cancelOpenAfter: true,
      entries,
    });
    expect(plan).toEqual({
      ok: true,
      lastCompetence: '2027-02-01',
      generateUntil: null,
      cancel: [3],
      keep: [],
    });
    const keep = endPlan({
      status: 'active',
      startsOn: '2027-01-01',
      nextCompetence: '2027-04-01',
      lastCompetence: '2027-02-01',
      today: '2027-01-20',
      cancelOpenAfter: false,
      entries,
    });
    expect(keep).toMatchObject({ ok: true, cancel: [], keep: [3] });
  });

  it('último mês ainda não gerado: gera até ele (ativo); pausado não gera', () => {
    expect(
      endPlan({
        status: 'active',
        startsOn: '2027-01-01',
        nextCompetence: '2027-04-01',
        lastCompetence: '2027-06-01',
        today: '2027-01-20',
        cancelOpenAfter: true,
        entries,
      }),
    ).toMatchObject({ ok: true, generateUntil: '2027-06-01', cancel: [] });
    expect(
      endPlan({
        status: 'paused',
        startsOn: '2027-01-01',
        nextCompetence: '2027-04-01',
        lastCompetence: '2027-06-01',
        today: '2027-01-20',
        cancelOpenAfter: true,
        entries,
      }),
    ).toMatchObject({ ok: true, generateUntil: null });
  });

  it('recusa antes do primeiro mês e além de 24 meses à frente', () => {
    const base = {
      status: 'active' as const,
      startsOn: '2027-01-01',
      nextCompetence: '2027-04-01',
      today: '2027-01-20',
      cancelOpenAfter: false,
      entries: [],
    };
    expect(endPlan({ ...base, lastCompetence: '2026-12-01' })).toEqual({
      ok: false,
      problem: 'before_start',
    });
    expect(RECURRENCE_END_MAX_MONTHS_AHEAD).toBe(24);
    expect(endPlan({ ...base, lastCompetence: '2029-01-01' })).toMatchObject({ ok: true });
    expect(endPlan({ ...base, lastCompetence: '2029-02-01' })).toEqual({
      ok: false,
      problem: 'too_far',
    });
  });
});

describe('textos do fee', () => {
  it('avisos de reajuste e de fim com o cliente e o mês (H.2.2-B)', () => {
    expect(recurrenceAlertTexts('adjustment', 'Padaria Sol', '2027-03-01')).toEqual({
      title: 'Reajuste do fee de Padaria Sol em mar/2027',
      message:
        'Reajuste do fee de Padaria Sol em mar/2027: confira o índice do período e aplique em Financeiro → Fee mensal.',
      pushTitle: 'Reajuste do fee — Padaria Sol',
    });
    expect(recurrenceAlertTexts('end', 'Padaria Sol', '2027-03-01').message).toBe(
      'O fee de Padaria Sol termina em mar/2027 (última parcela). Renove ou encerre.',
    );
  });

  it('mensagens dizem o que aconteceu e o que fazer', () => {
    expect(RECURRENCE_MESSAGES.resumed(0)).toContain('sem cobrar os meses da pausa');
    expect(RECURRENCE_MESSAGES.resumed(2)).toBe(
      'Fee retomado. 2 parcelas já estão em A receber; os meses da pausa não foram cobrados.',
    );
    expect(RECURRENCE_MESSAGES.endDone('2027-03-01', 0)).toBe(
      'Fee encerrado. A última parcela é a de mar/2027.',
    );
    expect(RECURRENCE_MESSAGES.endDone('2027-03-01', 2)).toContain('2 parcelas em aberto');
    expect(RECURRENCE_MESSAGES.validFromBeforeStart('2027-01-01')).toContain('jan/2027');
    expect(RECURRENCE_MESSAGES.lastTooFar('2029-01-01')).toContain('jan/2029');
  });
});
