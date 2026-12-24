import { defineEnum, frozenList } from './define';

/** Situação da aprovação (`../app/Support/Enums/ApprovalStatus.php`). */
const base = defineEnum(
  'ApprovalStatus',
  {
    /** Cliente dispensou aprovação (client_settings.approval_required = false). */
    NotRequired: 'not_required',
    Pending: 'pending',
    Approved: 'approved',
    Rejected: 'rejected',
    ChangesRequested: 'changes_requested',
  },
  {
    not_required: 'Sem aprovação',
    pending: 'Aguardando decisão',
    approved: 'Aprovado',
    rejected: 'Reprovado',
    changes_requested: 'Ajustes solicitados',
  },
);
export type ApprovalStatus = (typeof base.values)[number];

const DECISIONS = frozenList<ApprovalStatus>(base.Approved, base.Rejected, base.ChangesRequested);

const BADGES: Readonly<Record<ApprovalStatus, string>> = Object.freeze({
  not_required:
    'bg-slate-100 text-slate-600 ring-slate-500/20 dark:bg-slate-500/10 dark:text-slate-300 dark:ring-slate-400/30',
  pending:
    'bg-amber-50 text-amber-700 ring-amber-600/20 dark:bg-amber-500/10 dark:text-amber-300 dark:ring-amber-400/30',
  approved:
    'bg-emerald-50 text-emerald-700 ring-emerald-600/20 dark:bg-emerald-500/10 dark:text-emerald-300 dark:ring-emerald-400/30',
  rejected:
    'bg-rose-50 text-rose-700 ring-rose-600/20 dark:bg-rose-500/10 dark:text-rose-300 dark:ring-rose-400/30',
  changes_requested:
    'bg-sky-50 text-sky-700 ring-sky-600/20 dark:bg-sky-500/10 dark:text-sky-300 dark:ring-sky-400/30',
});

export const ApprovalStatus = Object.freeze({
  ...base,

  /** Estados que uma decisão registrada em `approvals` pode assumir. */
  isDecision(status: ApprovalStatus): boolean {
    return DECISIONS.includes(status);
  },

  badgeClasses(status: ApprovalStatus): string {
    return BADGES[status];
  },
});
