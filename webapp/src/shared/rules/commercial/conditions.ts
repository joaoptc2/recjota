/**
 * Condições do orçamento em blocos (ESPEC-FASES-2-4, G.1 E3 e G.2.1, item 2): Pagamento, Prazos,
 * Revisões, Direitos de uso, Não inclui, Validade e os opcionais Garantia, Infraestrutura e
 * Suporte. Ficam em `commercial_settings.default_conditions` (o padrão da agência) e em
 * `quote_versions.conditions` (o de cada orçamento), sempre como `[{ key, title, body }]`. Código
 * puro: o editor, os bloqueios de envio e o documento usam as mesmas chaves.
 */

export const QUOTE_CONDITION_KEYS = Object.freeze([
  'pagamento',
  'prazos',
  'revisoes',
  'direitos_uso',
  'nao_inclui',
  'validade',
  'garantia',
  'infraestrutura',
  'suporte',
] as const);
export type QuoteConditionKey = (typeof QUOTE_CONDITION_KEYS)[number];

export const QUOTE_CONDITION_TITLES: Readonly<Record<QuoteConditionKey, string>> = Object.freeze({
  pagamento: 'Pagamento',
  prazos: 'Prazos',
  revisoes: 'Revisões',
  direitos_uso: 'Direitos de uso',
  nao_inclui: 'Não inclui',
  validade: 'Validade',
  garantia: 'Garantia',
  infraestrutura: 'Infraestrutura',
  suporte: 'Suporte',
});

/** Os blocos que todo orçamento tem (os outros três são opcionais). */
export const REQUIRED_CONDITION_KEYS: readonly QuoteConditionKey[] = Object.freeze([
  'pagamento',
  'prazos',
  'revisoes',
  'direitos_uso',
  'nao_inclui',
  'validade',
]);

export interface QuoteCondition {
  key: QuoteConditionKey;
  title: string;
  body: string;
}

/** Limites do bloco (Zod): até 12 blocos, título até 80 e texto até 4.000 caracteres. */
export const QUOTE_CONDITION_LIMITS = Object.freeze({
  max: 12,
  titleMax: 80,
  bodyMax: 4000,
});

/**
 * Texto sugerido de cada bloco ("Restaurar texto sugerido"). Sem promessa jurídica que o sistema
 * não cumpre: multa e juros com os valores das configurações (PJ) e a regra da pessoa física no
 * contrato; nada de "não reembolsável".
 */
export const SUGGESTED_QUOTE_CONDITIONS: readonly QuoteCondition[] = Object.freeze([
  {
    key: 'pagamento',
    title: QUOTE_CONDITION_TITLES.pagamento,
    body:
      'Pagamento conforme o plano deste orçamento, por Pix ou transferência. Em caso de atraso, ' +
      'multa de 2% e juros de 1% ao mês sobre o valor em aberto, com correção pelo IPCA. Para ' +
      'pessoa física, a multa fica em até 2% e os juros seguem a taxa legal.',
  },
  {
    key: 'prazos',
    title: QUOTE_CONDITION_TITLES.prazos,
    body:
      'Os prazos de cada entrega estão nos itens, em dias úteis, contados a partir do aceite e do ' +
      'recebimento do material necessário. O atraso do contratante no envio de material ou na ' +
      'aprovação prorroga o prazo pelo mesmo período.',
  },
  {
    key: 'revisoes',
    title: QUOTE_CONDITION_TITLES.revisoes,
    body:
      'Cada peça inclui o número de rodadas de revisão indicado no item. Rodadas extras são ' +
      'orçadas à parte antes de começar.',
  },
  {
    key: 'direitos_uso',
    title: QUOTE_CONDITION_TITLES.direitos_uso,
    body:
      'Licença de uso não exclusiva das obras entregues, para as redes sociais e o site do ' +
      'contratante, durante a vigência do contrato, no Brasil. Usos fora disso são combinados ' +
      'por escrito.',
  },
  {
    key: 'nao_inclui',
    title: QUOTE_CONDITION_TITLES.nao_inclui,
    body:
      'Não inclui impulsionamento pago, figurino, maquiagem, aluguel de locação, deslocamento ' +
      'fora de Recife e o que não estiver descrito nos itens.',
  },
  {
    key: 'validade',
    title: QUOTE_CONDITION_TITLES.validade,
    body: 'Este orçamento vale pelo prazo indicado no cabeçalho. Depois disso, preços e prazos podem mudar.',
  },
] satisfies QuoteCondition[]);

/** Texto do bloco (aparado); bloco ausente ou vazio = `''`. */
export function conditionBody(
  conditions: readonly Pick<QuoteCondition, 'key' | 'body'>[],
  key: QuoteConditionKey,
): string {
  return conditions.find((condition) => condition.key === key)?.body.trim() ?? '';
}

/** Cópia funda das condições sugeridas (o padrão de uma agência nova). */
export function suggestedConditions(): QuoteCondition[] {
  return SUGGESTED_QUOTE_CONDITIONS.map((condition) => ({ ...condition }));
}
