import { describe, expect, it } from 'vitest';
import { PANEL_NOTICES, panelNoticeText } from '@/shared/panel-notices';
import {
  AGENCY_DOCUMENT_NOTICES,
  CONTRACT_SCREEN_MESSAGES,
} from '@/shared/rules/commercial/agency-screens';
import { suggestedConditions } from '@/shared/rules/commercial/conditions';
import { contractFieldId, contractIssueFieldId } from '@/shared/rules/commercial/contract-editor';
import {
  hexOfDigest,
  sameSha256,
  VERIFY_MESSAGES,
} from '@/shared/rules/commercial/contract-screens';
import {
  blankInstallment,
  blankItem,
  type EditorState,
  editorBlockers,
  editorFieldId,
  editorPayload,
  errorsByFieldId,
  installmentsForPreset,
  liveTotals,
  missingConditionKeys,
} from '@/shared/rules/commercial/quote-editor';
import { COMMERCIAL_SCREEN_MESSAGES } from '@/shared/rules/commercial/screens';

function state(overrides: Partial<EditorState> = {}): EditorState {
  return {
    title: 'Conteúdo mensal',
    subtitle: '',
    contratante: {
      kind: 'cnpj',
      name: 'Clínica Sorriso Ltda',
      tradeName: '',
      document: '',
      cityUf: 'Recife/PE',
      address: '',
      email: 'ana@exemplo.com',
      phone: '',
      representativeName: 'Ana',
      representativeRole: 'Sócia',
    },
    items: [],
    discountKind: 'none',
    discountValue: '',
    installments: [],
    monthlyDueDay: '',
    conditions: suggestedConditions(),
    validDays: '15',
    contractRequired: true,
    estimatedTaxes: '',
    ...overrides,
  };
}

describe('editor do orçamento: totais ao vivo (C10b)', () => {
  it('soma as linhas com a mesma conta do servidor e aplica o desconto só no único', () => {
    const items = [
      {
        ...blankItem(),
        name: 'Diária',
        description: 'até 8 h',
        quantity: '2',
        unitPrice: '1.500,00',
      },
      {
        ...blankItem(),
        name: 'Fee',
        description: 'posts',
        quantity: '1',
        unitPrice: '800,00',
        billing: 'monthly' as const,
      },
    ];
    const totals = liveTotals(state({ items, discountKind: 'percent', discountValue: '10' }));
    expect(totals.lineTotals).toEqual([300000, 80000]);
    expect(totals.subtotalCents).toBe(300000);
    expect(totals.discountTotalCents).toBe(30000);
    expect(totals.totalOnceCents).toBe(270000);
    expect(totals.totalMonthlyCents).toBe(80000);
    expect(totals.unreadableLines).toEqual([]);
  });

  it('linha ilegível entra como zero e fica marcada; desconto ilegível também', () => {
    const items = [
      { ...blankItem(), name: 'X', description: 'y', quantity: 'abc', unitPrice: '10,00' },
    ];
    const totals = liveTotals(state({ items, discountKind: 'amount', discountValue: 'zz' }));
    expect(totals.unreadableLines).toEqual([0]);
    expect(totals.discountUnreadable).toBe(true);
    expect(totals.totalOnceCents).toBe(0);
  });

  it('o plano pronto fecha o total e a pendência do plano some', () => {
    const items = [
      {
        ...blankItem(),
        name: 'Ensaio',
        description: 'fotos',
        quantity: '1',
        unitPrice: '1.000,00',
        includedRevisionRounds: '2',
        deliveryBusinessDays: '10',
      },
    ];
    const base = state({ items });
    const total = liveTotals(base).totalOnceCents;
    const withPlan = { ...base, installments: installmentsForPreset('sinal_entrega', total) };
    expect(liveTotals(withPlan).planSumCents).toBe(total);
    const codes = editorBlockers(withPlan, {
      legalName: 'RecJota',
      document: '11222333000181',
    }).map((b) => b.code);
    expect(codes).not.toContain('payment_plan');
    expect(
      editorBlockers(base, { legalName: 'RecJota', document: '11222333000181' }).map((b) => b.code),
    ).toContain('payment_plan');
  });

  it('sem itens e sem contratante: as pendências levam aos campos da tela', () => {
    const blockers = editorBlockers(state({ contratante: { ...state().contratante, name: '' } }), {
      legalName: null,
      document: null,
    });
    const fields = blockers.map((b) => b.field);
    expect(fields).toContain('contratante');
    expect(fields).toContain('items');
    expect(editorFieldId('items.0.description')).toBe('q-items-0-description');
    expect(editorFieldId('conditions.prazos')).toBe('q-conditions-prazos');
  });

  it('o objeto do salvamento manda texto (o Zod converte) e zera o que não se aplica', () => {
    const items = [
      {
        ...blankItem(),
        name: 'A',
        description: 'B',
        quantity: '1,5',
        unitPrice: '100,00',
        months: '6',
      },
    ];
    const payload = editorPayload(state({ items, installments: [blankInstallment(1)] }), {
      quoteUlid: 'Q',
      versionUlid: 'V',
      lockVersion: 3,
    }) as Record<string, unknown> & { items: Array<Record<string, unknown>> };
    expect(payload.lockVersion).toBe(3);
    expect(payload.items[0]?.quantity).toBe('1,5');
    expect(payload.items[0]?.months).toBeNull();
    expect(payload.monthlyDueDay).toBeNull();
    expect(payload.discount).toEqual({ kind: 'none' });
  });

  it('erros do servidor por id do campo; blocos que faltam', () => {
    expect(errorsByFieldId({ 'items.1.name': ['x'], _form: ['y'] })).toEqual({
      'q-items-1-name': ['x'],
    });
    expect(
      missingConditionKeys(suggestedConditions().filter((c) => c.key !== 'garantia')),
    ).toContain('garantia');
  });
});

describe('contrato e verificação (C10b/C11b)', () => {
  it('ids dos campos do contrato: Zod e bloqueios levam ao mesmo campo', () => {
    expect(contractFieldId('terms.license.kind')).toBe('c-terms-license-kind');
    expect(contractIssueFieldId('license.kind')).toBe('c-terms-license-kind');
    expect(contractIssueFieldId('signers.contratante.document')).toBe(
      'c-signers-contratante-document',
    );
  });

  it('SHA-256 do navegador em hexadecimal e comparação sem diferenciar maiúsculas', () => {
    expect(hexOfDigest(new Uint8Array([0, 15, 255]))).toBe('000fff');
    expect(sameSha256('ABC', 'abc')).toBe(true);
    expect(sameSha256('abc', null)).toBe(false);
    expect(sameSha256('abc', 'abd')).toBe(false);
  });

  it('textos jurídicos: minuta a revisar, sem cartório e sem Lei 14.063', () => {
    const texts = [CONTRACT_SCREEN_MESSAGES.legalNote, VERIFY_MESSAGES.intro].join(' ');
    expect(CONTRACT_SCREEN_MESSAGES.legalNote).toMatch(/a revisar com o advogado/);
    expect(texts).not.toMatch(/cart[óo]rio|14\.063/i);
  });

  it('avisos do redirecionamento: chave conhecida na URL, texto daqui', () => {
    expect(panelNoticeText('contrato-enviado-assine')).toBe(
      AGENCY_DOCUMENT_NOTICES.contractSentSignNow,
    );
    expect(Object.keys(PANEL_NOTICES)).toContain('orcamento-criado');
    expect(COMMERCIAL_SCREEN_MESSAGES.hub.quotesEmpty).toMatch(/Novo orçamento/);
  });
});
