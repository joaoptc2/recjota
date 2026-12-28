import { defineEnum } from './define';

/** Situação do cliente (`../app/Support/Enums/ClientStatus.php`). */
const base = defineEnum(
  'ClientStatus',
  {
    Active: 'active',
    Paused: 'paused',
    Churned: 'churned',
  },
  {
    active: 'Ativo',
    paused: 'Pausado',
    churned: 'Encerrado',
  },
);
export type ClientStatus = (typeof base.values)[number];

const BADGES: Readonly<Record<ClientStatus, string>> = Object.freeze({
  active:
    'bg-emerald-50 text-emerald-700 ring-emerald-600/20 dark:bg-emerald-500/10 dark:text-emerald-300 dark:ring-emerald-400/30',
  paused:
    'bg-amber-50 text-amber-700 ring-amber-600/20 dark:bg-amber-500/10 dark:text-amber-300 dark:ring-amber-400/30',
  churned:
    'bg-slate-100 text-slate-600 ring-slate-500/20 dark:bg-slate-500/10 dark:text-slate-300 dark:ring-slate-400/30',
});

export const ClientStatus = Object.freeze({
  ...base,

  badgeClasses(status: ClientStatus): string {
    return BADGES[status];
  },
});
