import { describe, expect, it } from 'vitest';
import {
  FinanceAccountKind,
  FinanceAdjustmentIndex,
  FinanceCategoryKind,
  FinanceChargeChannel,
  FinanceChargeLinkRevokedReason,
  FinanceCollectionKind,
  FinanceCollectionOutcome,
  FinanceDirection,
  FinanceEntryStatus,
  FinanceEventEntity,
  FinanceEventSource,
  FinanceEventType,
  FinanceFileKind,
  FinanceInvoiceStatus,
  FinancePaymentMethod,
  FinancePixKeyType,
  FinanceRecurrenceStatus,
} from '@/shared/enums';
import { InvalidStateTransition } from '@/shared/errors';

/**
 * Enums do financeiro (ESPEC-FASES-2-4, H.3.1 e H.3.2): os valores que viram CHECK no banco (passo
 * F4-2) e as transições de situação.
 */

describe('valores e rótulos', () => {
  const cases: Array<[string, { values: readonly string[]; label(v: string): string }, string[]]> =
    [
      ['FinanceDirection', FinanceDirection, ['receivable', 'payable']],
      ['FinanceEntryStatus', FinanceEntryStatus, ['open', 'paid', 'canceled']],
      ['FinanceAccountKind', FinanceAccountKind, ['bank', 'cash', 'card']],
      [
        'FinanceCategoryKind',
        FinanceCategoryKind,
        ['income', 'income_refund', 'expense', 'tax', 'owner_draw', 'owner_contribution'],
      ],
      [
        'FinancePaymentMethod',
        FinancePaymentMethod,
        ['pix', 'boleto', 'transfer', 'cash', 'card', 'pix_automatico', 'other'],
      ],
      ['FinanceRecurrenceStatus', FinanceRecurrenceStatus, ['active', 'paused', 'ended']],
      ['FinanceAdjustmentIndex', FinanceAdjustmentIndex, ['none', 'ipca', 'igpm', 'fixed']],
      ['FinanceInvoiceStatus', FinanceInvoiceStatus, ['issued', 'canceled']],
      [
        'FinanceFileKind',
        FinanceFileKind,
        ['receipt', 'boleto', 'invoice_pdf', 'invoice_xml', 'other'],
      ],
      [
        'FinanceCollectionKind',
        FinanceCollectionKind,
        ['reminder_email', 'manual_email', 'whatsapp', 'link_copied', 'payer_notice', 'note'],
      ],
      [
        'FinanceCollectionOutcome',
        FinanceCollectionOutcome,
        ['queued', 'not_queued', 'skipped', 'recorded'],
      ],
      ['FinanceChargeChannel', FinanceChargeChannel, ['email', 'whatsapp', 'copy', 'reminder']],
      [
        'FinanceEventSource',
        FinanceEventSource,
        // `galeria`: Fase 5 (ESPEC-FASE-5, G5-D18; migration 0021), no fim da lista.
        ['painel', 'portal', 'link', 'rotina', 'cli', 'restauracao', 'galeria'],
      ],
      ['FinancePixKeyType', FinancePixKeyType, ['cnpj', 'cpf', 'email', 'phone', 'evp']],
      // Passo F4-2: `finance_events.entity` e `finance_charge_links.revoked_reason` (A.4).
      [
        'FinanceEventEntity',
        FinanceEventEntity,
        [
          'entry',
          'payment',
          'recurrence',
          'invoice',
          'account',
          'category',
          'file',
          'charge_link',
          'settings',
          'client',
        ],
      ],
      [
        'FinanceChargeLinkRevokedReason',
        FinanceChargeLinkRevokedReason,
        ['manual', 'reissued', 'restore'],
      ],
    ];

  it.each(cases)('%s tem os valores da ESPEC, cada um com rótulo em pt-BR', (_, target, values) => {
    expect([...target.values]).toEqual(values);
    for (const value of target.values) {
      const label = target.label(value);
      expect(label, value).not.toBe(value);
      expect(label.length).toBeGreaterThan(1);
    }
  });

  it('FinanceEventType tem os 24 eventos de H.3.1 e o da Fase 5 no fim, com rótulo', () => {
    expect([...FinanceEventType.values]).toEqual([
      'created',
      'updated',
      'amount_changed',
      'due_date_changed',
      'payment_registered',
      'payment_voided',
      'canceled',
      'reopened',
      'recurrence_created',
      'recurrence_adjusted',
      'recurrence_paused',
      'recurrence_resumed',
      'recurrence_ended',
      'invoice_registered',
      'invoice_canceled',
      'invoice_waived',
      'file_added',
      'file_removed',
      'opening_balance_changed',
      'pix_key_changed',
      'tax_rate_changed',
      'client_erased',
      'restored_after_backup',
      'materialized_from_quote',
      // Fase 5 (ESPEC-FASE-5, G5-D18; migration 0021): o título das fotos extras da galeria.
      'materialized_from_gallery',
    ]);
    for (const value of FinanceEventType.values) {
      expect(FinanceEventType.label(value)).not.toBe(value);
    }
  });
});

describe('situação do título (H.3.1)', () => {
  it('open → paid e canceled; paid → open (estorno); canceled → open (reabrir)', () => {
    expect(FinanceEntryStatus.allowedTransitions('open')).toEqual(['paid', 'canceled']);
    expect(FinanceEntryStatus.canTransitionTo('paid', 'open')).toBe(true);
    expect(FinanceEntryStatus.canTransitionTo('canceled', 'open')).toBe(true);
    expect(FinanceEntryStatus.canTransitionTo('canceled', 'paid')).toBe(false);
    expect(() => FinanceEntryStatus.assertCanTransitionTo('open', 'paid')).not.toThrow();
  });

  it('paid → canceled é proibido com o texto de H.3.1 (409)', () => {
    try {
      FinanceEntryStatus.assertCanTransitionTo('paid', 'canceled');
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(InvalidStateTransition);
      expect((error as InvalidStateTransition).status).toBe(409);
      expect((error as Error).message).toBe(
        'Este título já está pago. Estorne o recebimento antes de cancelar.',
      );
    }
    expect(() => FinanceEntryStatus.assertCanTransitionTo('canceled', 'paid')).toThrow(
      /Atualize a página/,
    );
  });

  it('só o título em aberto é cobrável', () => {
    expect(FinanceEntryStatus.isCollectible('open')).toBe(true);
    expect(FinanceEntryStatus.isCollectible('paid')).toBe(false);
    expect(FinanceEntryStatus.isCollectible('canceled')).toBe(false);
  });
});

describe('fee e nota', () => {
  it('fee: active ⇄ paused; active e paused → ended; encerrado não volta', () => {
    expect(FinanceRecurrenceStatus.canTransitionTo('active', 'paused')).toBe(true);
    expect(FinanceRecurrenceStatus.canTransitionTo('paused', 'active')).toBe(true);
    expect(FinanceRecurrenceStatus.canTransitionTo('paused', 'ended')).toBe(true);
    expect(FinanceRecurrenceStatus.allowedTransitions('ended')).toEqual([]);
    expect(() => FinanceRecurrenceStatus.assertCanTransitionTo('ended', 'active')).toThrow(
      'Este fee já foi encerrado. Para voltar a cobrar, crie um fee novo.',
    );
    expect(FinanceRecurrenceStatus.generates('active')).toBe(true);
    expect(FinanceRecurrenceStatus.generates('paused')).toBe(false);
  });

  it('nota: issued → canceled, sem volta', () => {
    expect(FinanceInvoiceStatus.canTransitionTo('issued', 'canceled')).toBe(true);
    expect(FinanceInvoiceStatus.canTransitionTo('canceled', 'issued')).toBe(false);
  });
});

describe('ajudantes', () => {
  it('sinal do caixa, conta com saldo, categoria no resultado, arquivo visível ao cliente', () => {
    expect(FinanceDirection.cashSign('receivable')).toBe(1);
    expect(FinanceDirection.cashSign('payable')).toBe(-1);
    expect(FinanceAccountKind.hasBalance('card')).toBe(false);
    expect(FinanceAccountKind.hasBalance('cash')).toBe(true);
    expect(FinanceCategoryKind.countsInResult('owner_draw')).toBe(false);
    expect(FinanceCategoryKind.countsInResult('owner_contribution')).toBe(false);
    expect(FinanceCategoryKind.countsInResult('tax')).toBe(true);
    expect(
      FinanceFileKind.values.filter((kind) => FinanceFileKind.visibleToClientByDefault(kind)),
    ).toEqual(['boleto', 'invoice_pdf']);
    expect(FinanceFileKind.values.filter((kind) => FinanceFileKind.isInvoiceFile(kind))).toEqual([
      'invoice_pdf',
      'invoice_xml',
    ]);
  });
});
