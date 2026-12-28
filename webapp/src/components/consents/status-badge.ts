import type { ConsentStatus } from '@/shared/rules/consents';

/**
 * Cores dos selos das autorizações de imagem (ESPEC-FASE-5, C.5; trilha C1), com contraste AA nos
 * dois temas: texto escuro sobre fundo claro no tema claro, texto claro sobre fundo translúcido no
 * escuro (o mesmo padrão do `NEUTRAL_BADGE`).
 */
const STATUS_BADGES: Readonly<Record<ConsentStatus, string>> = Object.freeze({
  valid:
    'bg-emerald-50 text-emerald-800 ring-emerald-600/30 dark:bg-emerald-500/10 dark:text-emerald-200 dark:ring-emerald-400/30',
  incomplete:
    'bg-amber-50 text-amber-900 ring-amber-600/30 dark:bg-amber-500/10 dark:text-amber-200 dark:ring-amber-400/30',
  expired:
    'bg-rose-50 text-rose-800 ring-rose-600/30 dark:bg-rose-500/10 dark:text-rose-200 dark:ring-rose-400/30',
  revoked:
    'bg-slate-100 text-slate-700 ring-slate-500/30 dark:bg-slate-500/10 dark:text-slate-200 dark:ring-slate-400/30',
});

export function consentStatusBadgeClasses(status: ConsentStatus): string {
  return STATUS_BADGES[status];
}

/** Selo "Paciente"/"Sem classificação" fora da miniatura (no detalhe). */
export const PATIENT_BADGE_CLASSES = Object.freeze({
  patient:
    'bg-violet-50 text-violet-800 ring-violet-600/30 dark:bg-violet-500/10 dark:text-violet-200 dark:ring-violet-400/30',
  unknown:
    'bg-amber-50 text-amber-900 ring-amber-600/30 dark:bg-amber-500/10 dark:text-amber-200 dark:ring-amber-400/30',
});

/**
 * O mesmo selo por cima da miniatura: fundo sólido (a foto embaixo pode ser clara ou escura), igual
 * nos dois temas.
 */
export const PATIENT_OVERLAY_CLASSES = Object.freeze({
  patient: 'bg-violet-800 text-white ring-0 dark:bg-violet-800 dark:text-white',
  unknown: 'bg-amber-200 text-amber-950 ring-0 dark:bg-amber-200 dark:text-amber-950',
});
