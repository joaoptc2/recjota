import { defineEnum } from './define';

/** De onde veio o registro do histórico do financeiro (`finance_events.source`, H.3.2). Só do webapp. */
const base = defineEnum(
  'FinanceEventSource',
  {
    Painel: 'painel',
    Portal: 'portal',
    Link: 'link',
    Rotina: 'rotina',
    Cli: 'cli',
    Restauracao: 'restauracao',
    // Fase 5 (ESPEC-FASE-5, G5-D18; migration 0021): a escolha enviada na galeria.
    Galeria: 'galeria',
  },
  {
    painel: 'Painel',
    portal: 'Portal do cliente',
    link: 'Link de cobrança',
    rotina: 'Rotina automática',
    cli: 'Linha de comando',
    restauracao: 'Restauração do backup',
    galeria: 'Galeria',
  },
);
export type FinanceEventSource = (typeof base.values)[number];

export const FinanceEventSource = Object.freeze({ ...base });
