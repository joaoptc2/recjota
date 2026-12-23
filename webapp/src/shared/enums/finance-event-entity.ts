import { defineEnum } from './define';

/**
 * De que registro fala o histórico só de inclusão do financeiro (`finance_events.entity`,
 * ESPEC-FASES-2-4, H.3.2; passo F4-2). Só do webapp. A ESPEC não listava os valores: são os
 * registros do financeiro que o histórico acompanha. `settings` (chave Pix, alíquota, régua) não
 * tem ULID (`entity_ulid` nulo); `client` é o evento `client_erased`, com o ULID do cliente que
 * deixou de existir.
 */
const base = defineEnum(
  'FinanceEventEntity',
  {
    Entry: 'entry',
    Payment: 'payment',
    Recurrence: 'recurrence',
    Invoice: 'invoice',
    Account: 'account',
    Category: 'category',
    File: 'file',
    ChargeLink: 'charge_link',
    Settings: 'settings',
    Client: 'client',
  },
  {
    entry: 'Título',
    payment: 'Recebimento ou pagamento',
    recurrence: 'Fee mensal',
    invoice: 'Nota fiscal',
    account: 'Conta',
    category: 'Categoria',
    file: 'Arquivo',
    charge_link: 'Link de cobrança',
    settings: 'Configurações do financeiro',
    client: 'Cliente',
  },
);
export type FinanceEventEntity = (typeof base.values)[number];

export const FinanceEventEntity = Object.freeze({ ...base });
