import { describe, expect, it } from 'vitest';
import { MaterialItemKind, MaterialItemStatus, MaterialRequestStatus } from '@/shared/enums';
import {
  clientCanChangeItem,
  dueMaterialReminderStage,
  fullDueLabel,
  isCalendarDate,
  isPastDue,
  isReadyForReview,
  MATERIAL_REVIEW_STATUS,
  MATERIAL_ROUTES,
  type MaterialItemSnapshot,
  matchesMaterialFilter,
  materialDueAt,
  materialReminderKind,
  materialReminderWindow,
  materialRequestDisplay,
  materialRequestFlags,
  parseMaterialFilter,
  portalItemStatusLabel,
  portalProgressLabel,
  reviewAllowed,
  shortDueLabel,
  shouldAutoComplete,
} from '@/shared/rules/material-requests';
import {
  itemsFromRows,
  materialMarkSchema,
  materialRequestFormSchema,
  materialReviewSchema,
} from '@/shared/schemas/material-requests';

const RECIFE = 'America/Recife';
const SAO_PAULO = 'America/Sao_Paulo';
const RIO_BRANCO = 'America/Rio_Branco';

function item(
  status: MaterialItemStatus,
  required = true,
  kind: MaterialItemKind = MaterialItemKind.Media,
): MaterialItemSnapshot {
  return { status, required, kind };
}

describe('datas do pedido', () => {
  it('aceita só datas que existem no calendário', () => {
    expect(isCalendarDate('2026-01-10')).toBe(true);
    expect(isCalendarDate('2026-02-29')).toBe(false);
    expect(isCalendarDate('2028-02-29')).toBe(true);
    expect(isCalendarDate('2026-13-01')).toBe(false);
    expect(isCalendarDate('10/01/2026')).toBe(false);
  });

  it('"sex, 10/01" e "10/01/2026" a partir do AAAA-MM-DD, sem depender de fuso', () => {
    expect(shortDueLabel('2027-01-08')).toBe('sex, 08/01');
    expect(shortDueLabel('2026-12-27')).toBe('dom, 27/12');
    expect(shortDueLabel('lixo')).toBe('lixo');
    expect(fullDueLabel('2027-01-08')).toBe('08/01/2027');
  });

  it('o prazo termina às 23:59:59 do dia no fuso do cliente (revisão adversarial)', () => {
    expect(materialDueAt('2027-01-08', RECIFE).toISOString()).toBe('2027-01-09T02:59:59.999Z');
    expect(materialDueAt('2027-01-08', RIO_BRANCO).toISOString()).toBe('2027-01-09T04:59:59.999Z');
  });

  it('atrasado só depois do dia do prazo, no fuso do cliente', () => {
    // 01:30 UTC de 09/01 ainda é 08/01 no Recife (UTC-3).
    expect(isPastDue('2027-01-08', new Date('2027-01-09T01:30:00Z'), RECIFE)).toBe(false);
    expect(isPastDue('2027-01-08', new Date('2027-01-09T03:30:00Z'), RECIFE)).toBe(true);
    expect(isPastDue(null, new Date('2030-01-01T00:00:00Z'), RECIFE)).toBe(false);
  });
});

describe('estágios do lembrete (A-D24, revisão adversarial)', () => {
  const dueOn = '2027-01-08';

  it('2 dias antes, no dia e 2 dias depois, às 09:00 no fuso do cliente', () => {
    // Recife: 09:00 local = 12:00 UTC.
    expect(
      dueMaterialReminderStage({
        now: new Date('2027-01-06T11:59:00Z'),
        dueOn,
        timeZone: RECIFE,
        currentStage: 0,
      }),
    ).toBeNull();
    expect(
      dueMaterialReminderStage({
        now: new Date('2027-01-06T12:40:00Z'),
        dueOn,
        timeZone: RECIFE,
        currentStage: 0,
      }),
    ).toBe(1);
    expect(
      dueMaterialReminderStage({
        now: new Date('2027-01-08T12:40:00Z'),
        dueOn,
        timeZone: RECIFE,
        currentStage: 1,
      }),
    ).toBe(2);
    expect(
      dueMaterialReminderStage({
        now: new Date('2027-01-10T12:40:00Z'),
        dueOn,
        timeZone: RECIFE,
        currentStage: 2,
      }),
    ).toBe(3);
  });

  it('o estágio "no dia" sai às 09:00 do dia do prazo (com 00:00 ele já teria passado)', () => {
    expect(
      dueMaterialReminderStage({
        now: new Date('2027-01-08T12:40:00Z'),
        dueOn,
        timeZone: RECIFE,
        currentStage: 0,
      }),
    ).toBe(2);
  });

  it('no Acre (UTC-5) a rotina das 14:40 UTC pega as 09:40 locais', () => {
    expect(
      dueMaterialReminderStage({
        now: new Date('2027-01-08T13:40:00Z'),
        dueOn,
        timeZone: RIO_BRANCO,
        currentStage: 1,
      }),
    ).toBeNull();
    expect(
      dueMaterialReminderStage({
        now: new Date('2027-01-08T14:40:00Z'),
        dueOn,
        timeZone: RIO_BRANCO,
        currentStage: 1,
      }),
    ).toBe(2);
  });

  it('pula estágios: com 0 enviado e o "no dia" começado, devolve 2 (a reivindicação usa < n)', () => {
    expect(
      dueMaterialReminderStage({
        now: new Date('2027-01-08T15:00:00Z'),
        dueOn,
        timeZone: SAO_PAULO,
        currentStage: 0,
      }),
    ).toBe(2);
  });

  it('um dia de atraso aceito: lembrete velho não sai', () => {
    // 23 h depois do início do estágio 1 (06/01 12:00 UTC) ainda sai; 25 h depois, não.
    expect(
      dueMaterialReminderStage({
        now: new Date('2027-01-07T11:00:00Z'),
        dueOn,
        timeZone: RECIFE,
        currentStage: 0,
      }),
    ).toBe(1);
    expect(
      dueMaterialReminderStage({
        now: new Date('2027-01-07T13:00:00Z'),
        dueOn,
        timeZone: RECIFE,
        currentStage: 0,
      }),
    ).toBeNull();
    expect(
      dueMaterialReminderStage({
        now: new Date('2027-01-11T13:00:00Z'),
        dueOn,
        timeZone: RECIFE,
        currentStage: 2,
      }),
    ).toBeNull();
  });

  it('estágio já enviado não volta; data inválida não lembra', () => {
    expect(
      dueMaterialReminderStage({
        now: new Date('2027-01-08T12:40:00Z'),
        dueOn,
        timeZone: RECIFE,
        currentStage: 2,
      }),
    ).toBeNull();
    expect(
      dueMaterialReminderStage({
        now: new Date('2027-01-08T12:40:00Z'),
        dueOn: '2027-02-30',
        timeZone: RECIFE,
        currentStage: 0,
      }),
    ).toBeNull();
  });

  it('tipo do lembrete por estágio e janela da consulta', () => {
    expect(materialReminderKind(1)).toBe('before');
    expect(materialReminderKind(2)).toBe('today');
    expect(materialReminderKind(3)).toBe('after');
    expect(() => materialReminderKind(4)).toThrow(RangeError);
    expect(materialReminderWindow(new Date('2027-01-08T12:40:00Z'))).toEqual({
      from: '2027-01-04',
      to: '2027-01-11',
    });
  });
});

describe('situação derivada do pedido (A-D23)', () => {
  const now = new Date('2027-01-09T15:00:00Z');

  it('conclui sozinho quando todo obrigatório foi aceito ou dispensado', () => {
    expect(
      shouldAutoComplete([
        item(MaterialItemStatus.Accepted),
        item(MaterialItemStatus.Dismissed),
        item(MaterialItemStatus.Pending, false),
      ]),
    ).toBe(true);
    expect(
      shouldAutoComplete([item(MaterialItemStatus.Accepted), item(MaterialItemStatus.Sent)]),
    ).toBe(false);
  });

  it('sem obrigatório, vale todos os itens; sem item nenhum, nunca conclui sozinho', () => {
    expect(
      shouldAutoComplete([
        item(MaterialItemStatus.Accepted, false),
        item(MaterialItemStatus.Pending, false),
      ]),
    ).toBe(false);
    expect(shouldAutoComplete([item(MaterialItemStatus.Accepted, false)])).toBe(true);
    expect(shouldAutoComplete([])).toBe(false);
  });

  it('"Pronto para conferir": obrigatórios enviados; "Não tenho isso" não conta', () => {
    expect(
      isReadyForReview([item(MaterialItemStatus.Sent), item(MaterialItemStatus.Pending, false)]),
    ).toBe(true);
    expect(
      isReadyForReview([item(MaterialItemStatus.Sent), item(MaterialItemStatus.Unavailable)]),
    ).toBe(false);
    expect(isReadyForReview([item(MaterialItemStatus.Accepted)])).toBe(false);
  });

  it('rótulos: para conferir antes de atrasado; atrasado só com obrigatório pendente', () => {
    const items = [item(MaterialItemStatus.Pending), item(MaterialItemStatus.Sent)];
    const flags = materialRequestFlags({
      status: MaterialRequestStatus.Open,
      dueOn: '2027-01-08',
      items,
      now,
      timeZone: RECIFE,
    });
    expect(flags).toEqual({ toReview: true, overdue: true, missing: 1, total: 2 });
    expect(materialRequestDisplay(MaterialRequestStatus.Open, flags)).toBe('para_conferir');
    expect(
      materialRequestDisplay(MaterialRequestStatus.Open, { toReview: false, overdue: true }),
    ).toBe('atrasado');
    expect(
      materialRequestDisplay(MaterialRequestStatus.Open, { toReview: false, overdue: false }),
    ).toBe('em_andamento');
    expect(materialRequestDisplay(MaterialRequestStatus.Draft, flags)).toBe('rascunho');
    expect(materialRequestDisplay(MaterialRequestStatus.Completed, flags)).toBe('concluido');
    expect(materialRequestDisplay(MaterialRequestStatus.Canceled, flags)).toBe('cancelado');
    const optionalOnly = materialRequestFlags({
      status: MaterialRequestStatus.Open,
      dueOn: '2027-01-08',
      items: [item(MaterialItemStatus.Accepted), item(MaterialItemStatus.Pending, false)],
      now,
      timeZone: RECIFE,
    });
    expect(optionalOnly.overdue).toBe(false);
  });

  it('filtros da lista da agência', () => {
    const flags = { toReview: true, overdue: false };
    expect(matchesMaterialFilter('abertos', MaterialRequestStatus.Draft, flags)).toBe(true);
    expect(matchesMaterialFilter('abertos', MaterialRequestStatus.Canceled, flags)).toBe(false);
    expect(matchesMaterialFilter('para-conferir', MaterialRequestStatus.Open, flags)).toBe(true);
    expect(matchesMaterialFilter('atrasados', MaterialRequestStatus.Open, flags)).toBe(false);
    expect(matchesMaterialFilter('concluidos', MaterialRequestStatus.Completed, flags)).toBe(true);
    expect(matchesMaterialFilter('todos', MaterialRequestStatus.Canceled, flags)).toBe(true);
    expect(parseMaterialFilter('atrasados')).toBe('atrasados');
    expect(parseMaterialFilter(['concluidos'])).toBe('concluidos');
    expect(parseMaterialFilter('qualquer')).toBe('abertos');
  });

  it('topo do portal: "Faltam 2 de 5 · até sex, 08/01"', () => {
    expect(portalProgressLabel({ missing: 2, total: 5, dueOn: '2027-01-08' })).toBe(
      'Faltam 2 de 5 · até sex, 08/01',
    );
    expect(portalProgressLabel({ missing: 1, total: 3, dueOn: null })).toBe('Falta 1 de 3');
    expect(portalProgressLabel({ missing: 0, total: 3, dueOn: null })).toBe('Tudo respondido');
  });
});

describe('transições do item', () => {
  it('o cliente mexe até a agência conferir', () => {
    expect(clientCanChangeItem(MaterialItemStatus.Pending)).toBe(true);
    expect(clientCanChangeItem(MaterialItemStatus.Sent)).toBe(true);
    expect(clientCanChangeItem(MaterialItemStatus.Unavailable)).toBe(true);
    expect(clientCanChangeItem(MaterialItemStatus.Accepted)).toBe(false);
    expect(clientCanChangeItem(MaterialItemStatus.Dismissed)).toBe(false);
  });

  it('aceitar só o enviado; pedir de novo o respondido ou aceito; dispensar o que não fechou', () => {
    expect(reviewAllowed(MaterialItemStatus.Sent, 'accept')).toBe(true);
    expect(reviewAllowed(MaterialItemStatus.Pending, 'accept')).toBe(false);
    expect(reviewAllowed(MaterialItemStatus.Unavailable, 'redo')).toBe(true);
    expect(reviewAllowed(MaterialItemStatus.Accepted, 'redo')).toBe(true);
    expect(reviewAllowed(MaterialItemStatus.Pending, 'redo')).toBe(false);
    expect(reviewAllowed(MaterialItemStatus.Pending, 'dismiss')).toBe(true);
    expect(reviewAllowed(MaterialItemStatus.Dismissed, 'dismiss')).toBe(false);
    expect(MATERIAL_REVIEW_STATUS.redo).toBe(MaterialItemStatus.Pending);
  });

  it('o portal nunca mostra "Pendente" seco', () => {
    expect(portalItemStatusLabel(MaterialItemStatus.Pending)).toBe('Aguardando você');
    expect(portalItemStatusLabel(MaterialItemStatus.Accepted)).toBe('Conferido pela agência');
  });

  it('endereços só com ULID', () => {
    expect(MATERIAL_ROUTES.list({ situacao: 'abertos' })).toBe('/painel/pedidos');
    expect(MATERIAL_ROUTES.list({ cliente: 'C', situacao: 'atrasados' })).toBe(
      '/painel/pedidos?cliente=C&situacao=atrasados',
    );
    expect(MATERIAL_ROUTES.upload('CLI', 'ITEM')).toBe('/api/midia/enviar?cliente=CLI&pedido=ITEM');
  });
});

describe('formulários (Zod)', () => {
  const base = {
    clientUlid: '01HZZZZZZZZZZZZZZZZZZZZZZZ',
    title: 'Fotos da clínica',
    message: '',
    dueOn: '2027-01-08',
    items: [{ label: 'Fachada', hint: '', kind: 'media', required: true }],
  };

  it('limpa NUL e marcas de direção do título e dos itens', () => {
    const parsed = materialRequestFormSchema.parse({
      ...base,
      title: 'Fotos\u0000 da\u202e clínica',
      items: [{ label: ' Logo\u200f ', hint: '  ', kind: 'media', required: false }],
    });
    expect(parsed.title).toBe('Fotos da clínica');
    expect(parsed.items[0]).toEqual({ label: 'Logo', hint: null, kind: 'media', required: false });
    expect(parsed.message).toBeNull();
  });

  it('recusa prazo inexistente, item sem texto, tipo desconhecido e mais de 30 itens', () => {
    expect(materialRequestFormSchema.safeParse({ ...base, dueOn: '2027-02-30' }).success).toBe(
      false,
    );
    expect(
      materialRequestFormSchema.safeParse({
        ...base,
        items: [{ label: '  ', kind: 'media', required: true }],
      }).success,
    ).toBe(false);
    expect(
      materialRequestFormSchema.safeParse({
        ...base,
        items: [{ label: 'PDF', kind: 'pdf', required: true }],
      }).success,
    ).toBe(false);
    expect(
      materialRequestFormSchema.safeParse({
        ...base,
        items: Array.from({ length: 31 }, (_, i) => ({ label: `I${i}`, kind: 'text' })),
      }).success,
    ).toBe(false);
    expect(materialRequestFormSchema.safeParse({ ...base, items: [] }).success).toBe(false);
    expect(materialRequestFormSchema.safeParse({ ...base, title: 'x'.repeat(121) }).success).toBe(
      false,
    );
  });

  it('linhas do formulário: em branco somem; "Obrigatório" vem do select', () => {
    expect(
      itemsFromRows({
        labels: ['Fachada', '', 'CRM'],
        hints: ['de dia', '', ''],
        kinds: ['media', 'media', 'text'],
        required: ['sim', 'sim', 'nao'],
      }),
    ).toEqual([
      { label: 'Fachada', hint: 'de dia', kind: 'media', required: true },
      { label: 'CRM', hint: '', kind: 'text', required: false },
    ]);
  });

  it('marcar: texto e recado limpos; tamanhos', () => {
    const parsed = materialMarkSchema.parse({
      itemUlid: 'X',
      outcome: 'sent',
      text: 'CRM 12345\r\nRQE 678',
      note: '',
    });
    expect(parsed.text).toBe('CRM 12345\nRQE 678');
    expect(parsed.note).toBeNull();
    expect(
      materialMarkSchema.safeParse({ itemUlid: 'X', outcome: 'sent', text: 'x'.repeat(4001) })
        .success,
    ).toBe(false);
    expect(materialMarkSchema.safeParse({ itemUlid: 'X', outcome: 'talvez' }).success).toBe(false);
  });

  it('"Pedir de novo" exige o recado; aceitar não', () => {
    expect(
      materialReviewSchema.safeParse({ itemUlid: 'X', outcome: 'redo', note: ' ' }).success,
    ).toBe(false);
    expect(materialReviewSchema.safeParse({ itemUlid: 'X', outcome: 'accept' }).success).toBe(true);
  });
});
