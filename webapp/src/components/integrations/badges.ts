/**
 * Classes das telas de integrações (selo e semáforo), conferidas com contraste de 4,5:1 nos
 * textos (seção 15, B-27). O âmbar do Laravel (`text-amber-600`, 3,2:1 sobre branco) virou
 * `amber-700` no texto pequeno; o "desde HH:MM" (`slate-400`, 2,6:1) virou `slate-500`.
 */
export const HEALTHY_BADGE =
  'bg-emerald-50 text-emerald-700 ring-emerald-600/20 dark:bg-emerald-500/10 dark:text-emerald-300 dark:ring-emerald-400/30';
export const UNHEALTHY_BADGE =
  'bg-rose-50 text-rose-700 ring-rose-600/20 dark:bg-rose-500/10 dark:text-rose-300 dark:ring-rose-400/30';

export const LIGHT_CLASSES = Object.freeze({
  green: 'bg-emerald-500',
  amber: 'bg-amber-500',
  red: 'bg-rose-500',
});

export const EXPIRY_TONE_CLASSES = Object.freeze({
  normal: '',
  warn: 'text-amber-700 dark:text-amber-300',
  expired: 'text-rose-700 dark:text-rose-300',
});

export const ERROR_TEXT = 'text-rose-700 dark:text-rose-300';
export const MUTED_TEXT = 'text-slate-500 dark:text-slate-400';
