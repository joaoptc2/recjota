import { describe, expect, it } from 'vitest';
import { DocumentSequenceScope } from '@/shared/enums';
import {
  DOCUMENT_NUMBER_PADDING,
  documentHeaderDate,
  formatDocumentNumber,
  parseDocumentNumber,
} from '@/shared/rules/document-number';

/** Numeração anual dos documentos (ESPEC-FASES-2-4, A.8 e G.10). */
describe('DocumentSequenceScope', () => {
  it('os três escopos já existem na Fase 3 (o de cobrança fica reservado para a Fase 4)', () => {
    expect([...DocumentSequenceScope.values]).toEqual(['quote', 'contract', 'receivable']);
    expect(DocumentSequenceScope.label('quote')).toBe('Orçamento');
    expect(DOCUMENT_NUMBER_PADDING).toEqual({ quote: 3, contract: 3, receivable: 4 });
  });
});

describe('formatDocumentNumber', () => {
  it('orçamento 2026/112, contrato 2026/045, cobrança 2026/0123', () => {
    expect(formatDocumentNumber('quote', 2026, 112)).toBe('2026/112');
    expect(formatDocumentNumber('quote', 2026, 7)).toBe('2026/007');
    expect(formatDocumentNumber('contract', 2026, 45)).toBe('2026/045');
    expect(formatDocumentNumber('receivable', 2026, 123)).toBe('2026/0123');
  });

  it('sequencial maior que o preenchimento sai inteiro', () => {
    expect(formatDocumentNumber('quote', 2027, 1000)).toBe('2027/1000');
  });

  it('recusa ano e sequencial inválidos (bug de quem chamou)', () => {
    expect(() => formatDocumentNumber('quote', 1999, 1)).toThrow(RangeError);
    expect(() => formatDocumentNumber('quote', 2026, 0)).toThrow(RangeError);
    expect(() => formatDocumentNumber('quote', 2026, 1.5)).toThrow(RangeError);
  });
});

describe('parseDocumentNumber', () => {
  it('lê o número digitado na busca', () => {
    expect(parseDocumentNumber('2026/112')).toEqual({ year: 2026, seq: 112 });
    expect(parseDocumentNumber(' 2026 / 0112 ')).toEqual({ year: 2026, seq: 112 });
    expect(parseDocumentNumber('112')).toBeNull();
    expect(parseDocumentNumber('2026/0')).toBeNull();
    expect(parseDocumentNumber('Clínica Sol')).toBeNull();
    expect(parseDocumentNumber(null)).toBeNull();
  });
});

describe('documentHeaderDate', () => {
  it('"14 SET 2026" e "08 JAN 2027" a partir da data de calendário', () => {
    expect(documentHeaderDate('2026-09-14')).toBe('14 SET 2026');
    expect(documentHeaderDate('2027-01-08')).toBe('08 JAN 2027');
    expect(documentHeaderDate('2026-12-24')).toBe('24 DEZ 2026');
  });

  it('instante lido no fuso da agência (Recife): 02:30 UTC de 1º/1 ainda é 31/12 em Recife', () => {
    expect(documentHeaderDate(new Date('2027-01-01T02:30:00Z'))).toBe('31 DEZ 2026');
    expect(documentHeaderDate(new Date('2027-01-01T03:00:00Z'))).toBe('01 JAN 2027');
  });

  it('recusa data fora do formato', () => {
    expect(() => documentHeaderDate('14/09/2026')).toThrow(RangeError);
  });
});
