import { describe, expect, it } from 'vitest';
import {
  type CellContext,
  cleanText,
  parseMysqlDate,
  parseMysqlDateTime,
  stripImportedControls,
  stripNulDeep,
  toBoolean,
  toDecimal,
  toInteger,
  toJson,
  toText,
  toTimestamp,
} from '@/server/modules/import/convert';
import { ImportReport } from '@/server/modules/import/report';

/** Conversões de valor MySQL → Postgres do importador (ARQUITETURA §31). */

function cell(column = 'coluna', id: number | null = 7) {
  const report = new ImportReport('simulate');
  const ctx: CellContext = { table: 'tabela', column, id, sink: report };
  return { report, ctx };
}

describe('datas do MySQL (UTC sem fuso)', () => {
  it('DATETIME/TIMESTAMP em texto vira o instante UTC, com fração de segundo', () => {
    expect(parseMysqlDateTime('2026-11-10 12:00:00').date?.toISOString()).toBe(
      '2026-11-10T12:00:00.000Z',
    );
    expect(parseMysqlDateTime('2026-11-10 12:00:00.123456').date?.toISOString()).toBe(
      '2026-11-10T12:00:00.123Z',
    );
    expect(parseMysqlDateTime('0099-01-01 00:00:00').date?.getUTCFullYear()).toBe(99);
    expect(parseMysqlDateTime(null)).toEqual({ date: null, invalid: false });
  });

  it('data zerada ou inválida (31/02, mês 13, hora 25) vira nulo com aviso, nunca grava em silêncio', () => {
    for (const value of [
      '0000-00-00 00:00:00',
      '2026-02-31 10:00:00',
      '2026-13-01 10:00:00',
      '2026-01-01 25:00:00',
      'ontem',
    ]) {
      expect(parseMysqlDateTime(value)).toEqual({ date: null, invalid: true });
    }
    const { report, ctx } = cell('published_at', 3);
    expect(toTimestamp('0000-00-00 00:00:00', ctx)).toBeNull();
    expect([...report.warnings.values()]).toEqual([
      expect.objectContaining({ table: 'tabela', count: 1, ids: [3] }),
    ]);
  });

  it('DATE: AAAA-MM-DD; zerada ou inválida → nulo (o chamador decide aviso ou erro)', () => {
    expect(parseMysqlDate('2026-01-15')).toEqual({ day: '2026-01-15', invalid: false });
    expect(parseMysqlDate('0000-00-00')).toEqual({ day: null, invalid: true });
    expect(parseMysqlDate('2026-02-30')).toEqual({ day: null, invalid: true });
  });
});

describe('texto e JSON', () => {
  it('NUL sai com aviso (o Postgres recusa); emoji, acentos e quebras de linha ficam', () => {
    const { report, ctx } = cell('caption');
    expect(cleanText('Pão 🧀\nok', ctx)).toBe('Pão 🧀\nok');
    expect(report.warnings.size).toBe(0);
    expect(cleanText('a\u0000b', ctx)).toBe('ab');
    expect(report.warnings.size).toBe(1);
    expect(toText(Buffer.from('café ☕'), ctx)).toBe('café ☕');
  });

  it('controles de terminal (ESC, BEL, CR solto), C1 e os de direção do Unicode saem com um aviso; tabulação, \\n e \\r\\n ficam; o caminho de arquivo os mantém para a checagem recusar', () => {
    const { report, ctx } = cell('name');
    expect(cleanText('Padaria \u001b[2J\u001b]0;HACK\u0007 Sul', ctx)).toBe(
      'Padaria [2J]0;HACK Sul',
    );
    expect(cleanText('fim \u202egnp.exe \u009b31m', ctx)).toBe('fim gnp.exe 31m');
    expect(cleanText('linha 1\r\nlinha 2\tok', ctx)).toBe('linha 1\r\nlinha 2\tok');
    expect([...report.warnings.values()].map((issue) => [issue.message, issue.count])).toEqual([
      [
        'name: caracteres de controle removidos (sequências de terminal ou de direção do texto, que a tela do webapp também recusa)',
        2,
      ],
    ]);
    const path = cell('local_path');
    expect(toText('clients/1/a\u0007b.jpg', path.ctx, { keepControls: true })).toBe(
      'clients/1/a\u0007b.jpg',
    );
    expect(stripImportedControls('a\u0000b\u001bc\u200fd')).toBe('abcd');
  });

  it('JSON em texto vira objeto; \\u0000 escapado (o jsonb recusa) sai das chaves e dos valores com um aviso', () => {
    const { report, ctx } = cell('raw');
    expect(toJson('{"a":[1,"dois"],"b":null}', ctx)).toEqual({ a: [1, 'dois'], b: null });
    expect(toJson('{"x\\u0000y":"a\\u0000b","l":["\\u0000"]}', ctx)).toEqual({
      xy: 'ab',
      l: [''],
    });
    expect([...report.warnings.values()].map((issue) => issue.count)).toEqual([1]);
    expect(toJson('"Agência"', ctx)).toBe('Agência');
  });

  it('JSON inválido: nulo com aviso na coluna anulável, erro na obrigatória', () => {
    const first = cell('tags');
    expect(toJson('{quebrado', first.ctx)).toBeNull();
    expect(first.report.warnings.size).toBe(1);
    expect(first.report.hasErrors()).toBe(false);
    const second = cell('snapshot');
    expect(toJson('{quebrado', second.ctx, { required: true })).toBeNull();
    expect(second.report.hasErrors()).toBe(true);
  });

  it('stripNulDeep avisa uma vez por valor', () => {
    let calls = 0;
    expect(stripNulDeep({ a: 'x\u0000', b: ['\u0000'] }, () => calls++)).toEqual({
      a: 'x',
      b: [''],
    });
    expect(calls).toBe(2);
  });
});

describe('números e booleanos', () => {
  it('tinyint(1) → boolean; inteiros dentro da faixa; decimal em texto → número', () => {
    expect(toBoolean(1)).toBe(true);
    expect(toBoolean('0')).toBe(false);
    expect(toBoolean(null)).toBeNull();
    expect(toInteger('42', 0, 100)).toBe(42);
    expect(toInteger('-1', 0, 100)).toBeUndefined();
    expect(toInteger('9007199254740993', 0, Number.MAX_SAFE_INTEGER)).toBeUndefined();
    expect(toInteger('1.5', 0, 100)).toBeUndefined();
    expect(toDecimal('7.3333')).toBe(7.3333);
    expect(toDecimal('abc')).toBeUndefined();
    expect(toDecimal(null)).toBeNull();
  });
});
