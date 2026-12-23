import { describe, expect, it } from 'vitest';
import { suggestedConditions } from '@/shared/rules/commercial/conditions';
import {
  contratadaBlocker,
  contratadaMissing,
  QUOTE_BLOCKER_MESSAGES,
  type QuoteBlockerInput,
  quoteSendBlockers,
} from '@/shared/rules/commercial/quote-blockers';
import { BRL_SPACE } from '@/shared/rules/money';

/** Bloqueios do envio do orçamento com os textos exatos de G.2.2, item 4 (ESPEC-FASES-2-4). */

const plain = (text: string) => text.replaceAll(BRL_SPACE, ' ');

/** Um orçamento pronto para enviar (nenhum bloqueio). */
/** O item do orçamento pronto (sempre existe). */
function firstItem(): QuoteBlockerInput['items'][number] {
  const [item] = ready().items;
  if (item === undefined) {
    throw new Error('fixture sem item');
  }
  return item;
}

function ready(overrides: Partial<QuoteBlockerInput> = {}): QuoteBlockerInput {
  return {
    contratante: { name: 'Clínica Sol Ltda.' },
    items: [
      {
        name: 'Diária de foto',
        description: 'Até 8 horas, fotógrafo e assistente.',
        billing: 'once',
        includedRevisionRounds: 2,
        deliveryBusinessDays: 10,
      },
    ],
    conditions: suggestedConditions(),
    installments: [{ amountCents: 420_000 }, { amountCents: 420_000 }],
    totalOnceCents: 840_000,
    monthlyDueDay: null,
    validDays: 15,
    contratada: { legalName: 'RecJota Comunicação Ltda.', document: '12345678000195' },
    recipients: [{ email: 'ana@clinica.com.br' }],
    ...overrides,
  };
}

const codes = (input: QuoteBlockerInput) => quoteSendBlockers(input).map((b) => b.code);

describe('quoteSendBlockers', () => {
  it('orçamento completo não tem pendência', () => {
    expect(quoteSendBlockers(ready())).toEqual([]);
  });

  it('textos exatos da especificação', () => {
    expect(QUOTE_BLOCKER_MESSAGES.validity).toBe(
      'Falta a validade do orçamento. Defina até quando o preço vale.',
    );
    expect(QUOTE_BLOCKER_MESSAGES.deadlines).toBe(
      "Faltam os prazos de entrega. Diga em quantos dias úteis cada entrega sai, ou escreva 'a combinar na pauta' no bloco Prazos.",
    );
    expect(QUOTE_BLOCKER_MESSAGES.exclusions).toBe(
      "Faltam as exclusões. Liste o que não está incluído (ex.: impulsionamento pago, figurino) no bloco Não inclui, ou escreva 'Não se aplica'.",
    );
    expect(QUOTE_BLOCKER_MESSAGES.revisions).toBe(
      'Falta o número de revisões. Diga quantas rodadas cada peça inclui, no item ou no bloco Revisões.',
    );
    expect(QUOTE_BLOCKER_MESSAGES.lateFees).toBe(
      'Falta multa e juros no bloco Pagamento. Use o texto sugerido ou escreva os seus.',
    );
    expect(QUOTE_BLOCKER_MESSAGES.itemDescription('Diária de foto')).toBe(
      "O item 'Diária de foto' está sem descrição. Diga o que está incluído (horas, equipe, locações).",
    );
    expect(QUOTE_BLOCKER_MESSAGES.monthlyDueDay).toBe(
      'Há fee mensal sem dia de vencimento. Escolha o dia do mês (1 a 28).',
    );
    expect(QUOTE_BLOCKER_MESSAGES.contratada('CNPJ')).toBe(
      'Faltam os dados da contratada (CNPJ). Peça a um proprietário para preencher em Configurações → Comercial.',
    );
    expect(QUOTE_BLOCKER_MESSAGES.recipientEmail).toBe(
      'Falta o e-mail de quem vai receber. O link de aceite e o comprovante vão para ele.',
    );
  });

  it('plano que não fecha o total', () => {
    const blockers = quoteSendBlockers(ready({ installments: [{ amountCents: 800_000 }] }));
    expect(blockers).toHaveLength(1);
    expect(blockers[0]?.field).toBe('installments');
    expect(plain(blockers[0]?.message ?? '')).toBe(
      'O plano de pagamento soma R$ 8.000,00, mas o total é R$ 8.400,00. Ajuste as parcelas para fechar o total.',
    );
  });

  it('sem itens, sem contratante, item sem descrição', () => {
    // Os blocos sugeridos de Revisões e Prazos têm texto: só falta o item.
    expect(codes(ready({ items: [], installments: [], totalOnceCents: 0 }))).toEqual(['no_items']);
    expect(codes(ready({ contratante: { name: '  ' } }))).toEqual(['contratante']);
    const noDescription = quoteSendBlockers(
      ready({
        items: [{ ...firstItem(), description: '' }],
      }),
    );
    expect(noDescription.map((b) => [b.code, b.field])).toEqual([
      ['item_description', 'items.0.description'],
    ]);
  });

  it('revisões e prazos: no item ou no bloco das condições', () => {
    const item = { ...firstItem(), includedRevisionRounds: null, deliveryBusinessDays: null };
    // Os blocos sugeridos têm texto: passa.
    expect(codes(ready({ items: [item] }))).toEqual([]);
    const withoutBlocks = suggestedConditions().map((c) =>
      c.key === 'revisoes' || c.key === 'prazos' ? { ...c, body: '' } : c,
    );
    expect(codes(ready({ items: [item], conditions: withoutBlocks }))).toEqual([
      'revisions',
      'deadlines',
    ]);
    // Com os números em todos os itens, os blocos vazios não bloqueiam.
    expect(codes(ready({ conditions: withoutBlocks }))).toEqual([]);
  });

  it('exclusões e multa/juros no bloco Pagamento', () => {
    const conditions = suggestedConditions().map((c) =>
      c.key === 'nao_inclui'
        ? { ...c, body: ' ' }
        : c.key === 'pagamento'
          ? { ...c, body: 'Pix no aceite. Multa de 2%.' }
          : c,
    );
    expect(codes(ready({ conditions }))).toEqual(['exclusions', 'late_fees']);
  });

  it('fee mensal sem dia de vencimento', () => {
    const monthly = { ...firstItem(), billing: 'monthly' as const };
    expect(codes(ready({ items: [monthly], installments: [], totalOnceCents: 0 }))).toEqual([
      'monthly_due_day',
    ]);
    expect(
      codes(ready({ items: [monthly], installments: [], totalOnceCents: 0, monthlyDueDay: 10 })),
    ).toEqual([]);
    expect(
      codes(ready({ items: [monthly], installments: [], totalOnceCents: 0, monthlyDueDay: 31 })),
    ).toEqual(['monthly_due_day']);
  });

  it('validade fora de 1 a 90 dias', () => {
    expect(codes(ready({ validDays: null }))).toEqual(['validity']);
    expect(codes(ready({ validDays: 91 }))).toEqual(['validity']);
  });

  it('dados da contratada: razão social e CNPJ válido', () => {
    expect(quoteSendBlockers(ready({ contratada: null }))[0]?.message).toBe(
      QUOTE_BLOCKER_MESSAGES.contratada('razão social e CNPJ'),
    );
    expect(
      quoteSendBlockers(
        ready({ contratada: { legalName: 'RecJota', document: '41882106000147' } }),
      )[0]?.message,
    ).toBe(QUOTE_BLOCKER_MESSAGES.contratada('CNPJ'));
  });

  it('destinatários só no envio: sem e-mail bloqueia, ausente (editor) não', () => {
    expect(codes(ready({ recipients: [{ email: '' }] }))).toEqual(['recipient_email']);
    expect(codes(ready({ recipients: [] }))).toEqual(['recipient_email']);
    expect(codes(ready({ recipients: undefined }))).toEqual([]);
  });
});

describe('contratadaBlocker (orçamento e contrato)', () => {
  const ok = { legalName: 'RecJota Comunicação Ltda.', document: '12345678000195' };

  it('completa (razão social e CNPJ válido, com ou sem pontuação): sem pendência', () => {
    expect(contratadaBlocker(ok)).toBeNull();
    expect(contratadaBlocker({ ...ok, document: '12.345.678/0001-95' })).toBeNull();
    expect(contratadaMissing(ok)).toEqual([]);
  });

  it('CNPJ em branco (as configurações nascem assim) ou que não fecha o dígito: pendência no campo contratada com o texto do orçamento', () => {
    for (const document of [
      '',
      '   ',
      null,
      '41882106000147',
      '41.882.106/0001-47',
      '52998224725',
    ]) {
      expect(contratadaBlocker({ ...ok, document }), String(document)).toEqual({
        field: 'contratada',
        message: QUOTE_BLOCKER_MESSAGES.contratada('CNPJ'),
      });
    }
  });

  it('razão social em branco, os dois, ou sem configurações: diz o que falta, na ordem', () => {
    expect(contratadaBlocker({ ...ok, legalName: '  ' })?.message).toBe(
      QUOTE_BLOCKER_MESSAGES.contratada('razão social'),
    );
    expect(contratadaBlocker({ legalName: null, document: '' })?.message).toBe(
      QUOTE_BLOCKER_MESSAGES.contratada('razão social e CNPJ'),
    );
    expect(contratadaMissing(null)).toEqual(['razão social', 'CNPJ']);
  });

  it('o envio do orçamento usa a mesma regra (CNPJ vazio bloqueia com o mesmo texto)', () => {
    const blockers = quoteSendBlockers(ready({ contratada: { ...ok, document: '' } }));
    expect(blockers).toEqual([
      {
        code: 'contratada',
        field: 'contratada',
        message: QUOTE_BLOCKER_MESSAGES.contratada('CNPJ'),
      },
    ]);
  });
});
