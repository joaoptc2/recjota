import { describe, expect, it } from 'vitest';
import { FinanceFileKind } from '@/shared/enums';
import {
  FINANCE_CORE_MESSAGES,
  FINANCE_FILE_LIMITS,
  financeFileDirectory,
  financeFileKindAllowed,
  financeUploadRules,
  latestPaidOn,
} from '@/shared/rules/finance-core';

/** Regras puras do núcleo do financeiro (ESPEC-FASES-2-4, A.12 e H.3.2; passos F4-3 e F4-4). */

describe('arquivos do financeiro', () => {
  it('o título nunca leva arquivo de nota; a nota só leva PDF e XML dela', () => {
    for (const kind of FinanceFileKind.values) {
      const invoiceFile = FinanceFileKind.isInvoiceFile(kind);
      expect(financeFileKindAllowed('finance_entry', kind)).toBe(!invoiceFile);
      expect(financeFileKindAllowed('finance_invoice', kind)).toBe(invoiceFile);
    }
  });

  it('tipos, teto e textos por tipo: XML só no invoice_xml (1 MB); PDF da nota só PDF', () => {
    expect(financeUploadRules('receipt')).toEqual({
      kinds: ['pdf', 'jpeg', 'png', 'webp'],
      maxBytes: 10 * 1024 * 1024,
      messages: {
        tooLarge: FINANCE_CORE_MESSAGES.fileTooLarge,
        badType: FINANCE_CORE_MESSAGES.badType,
      },
    });
    expect(financeUploadRules('boleto').kinds).toEqual(financeUploadRules('other').kinds);
    expect(financeUploadRules('invoice_pdf')).toMatchObject({
      kinds: ['pdf'],
      maxBytes: FINANCE_FILE_LIMITS.maxBytes,
    });
    expect(financeUploadRules('invoice_xml')).toEqual({
      kinds: ['xml'],
      maxBytes: 1024 * 1024,
      messages: {
        tooLarge: FINANCE_CORE_MESSAGES.xmlTooLarge,
        badType: FINANCE_CORE_MESSAGES.xmlBadType,
      },
    });
    for (const kind of ['receipt', 'boleto', 'other', 'invoice_pdf'] as const) {
      expect(financeUploadRules(kind).kinds).not.toContain('xml');
    }
  });

  it('pasta por direção: a receber e nota com o cliente; a pagar com a agência pelo ano da competência', () => {
    expect(
      financeFileDirectory({ direction: 'receivable', clientId: 7, competence: '2027-01-01' }),
    ).toBe('clients/7/financeiro');
    expect(financeFileDirectory({ direction: 'invoice', clientId: 7, competence: null })).toBe(
      'clients/7/financeiro',
    );
    expect(
      financeFileDirectory({ direction: 'payable', clientId: null, competence: '2026-12-01' }),
    ).toBe('agencia/financeiro/2026');
    expect(() =>
      financeFileDirectory({ direction: 'payable', clientId: null, competence: null }),
    ).toThrow(RangeError);
    expect(() =>
      financeFileDirectory({ direction: 'receivable', clientId: null, competence: '2027-01-01' }),
    ).toThrow(RangeError);
    expect(() =>
      financeFileDirectory({ direction: 'invoice', clientId: 0, competence: null }),
    ).toThrow(RangeError);
  });
});

describe('latestPaidOn', () => {
  it('a maior data entre os recebimentos que valem; sem nenhum, null', () => {
    expect(latestPaidOn([])).toBeNull();
    expect(
      latestPaidOn([
        { paidOn: '2027-01-08', voided: false },
        { paidOn: '2027-01-20', voided: true },
        { paidOn: '2027-01-12', voided: false },
      ]),
    ).toBe('2027-01-12');
    expect(latestPaidOn([{ paidOn: '2027-01-20', voided: true }])).toBeNull();
  });
});

describe('textos', () => {
  it('toda mensagem fixa é um texto não vazio; as com valor citam o valor', () => {
    for (const [key, value] of Object.entries(FINANCE_CORE_MESSAGES)) {
      if (typeof value === 'string') {
        expect(value.trim().length, key).toBeGreaterThan(3);
      }
    }
    expect(FINANCE_CORE_MESSAGES.fileVisibilitySaved(true)).not.toBe(
      FINANCE_CORE_MESSAGES.fileVisibilitySaved(false),
    );
    expect(FINANCE_CORE_MESSAGES.invoiceNumberTaken('123')).toContain('123');
  });
});
