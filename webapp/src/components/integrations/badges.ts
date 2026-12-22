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

/** Âmbar de aviso em texto pequeno (amber-700: 5:1 sobre branco; amber-300 no escuro). */
export const WARN_TEXT = 'text-amber-700 dark:text-amber-300';

export const EXPIRY_TONE_CLASSES = Object.freeze({
  normal: '',
  warn: WARN_TEXT,
  expired: 'text-rose-700 dark:text-rose-300',
});

export const ERROR_TEXT = 'text-rose-700 dark:text-rose-300';

/** "Reconectar" de quem precisa (vermelho) e de quem só tem um aviso (neutro). */
export const RECONNECT_URGENT =
  'border-rose-300 text-rose-700 hover:bg-rose-50 dark:border-rose-700 dark:text-rose-300 dark:hover:bg-rose-950';
export const RECONNECT_NEUTRAL =
  'border-slate-300 text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800';
export const MUTED_TEXT = 'text-slate-500 dark:text-slate-400';
