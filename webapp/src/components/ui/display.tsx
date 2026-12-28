import { CircleCheck, CircleExclamationPoint, Info } from 'lucide-react';
import type { ComponentProps, ReactNode } from 'react';
import { LinkButton } from './button';
import { cn } from './cn';

/**
 * Componentes de exibição do Laravel (`resources/views/components`):
 * `.card`, `x-badge`, `x-alert`, `x-empty-state`, `x-stat` (TELAS-046 a
 * TELAS-049), e o Skeleton de carregamento.
 */

export function Card({ className, ...props }: ComponentProps<'div'>) {
  return <div className={cn('card', className)} {...props} />;
}

/** Cores neutras do `x-badge`; os enums trazem as suas (`PostStatus.badgeClasses`). */
export const NEUTRAL_BADGE =
  'bg-slate-100 text-slate-600 ring-slate-500/20 dark:bg-slate-500/10 dark:text-slate-300 dark:ring-slate-400/30';

export function Badge({
  classes = NEUTRAL_BADGE,
  className,
  ...props
}: ComponentProps<'span'> & { classes?: string }) {
  return <span className={cn('badge', classes, className)} {...props} />;
}

export type AlertType = 'info' | 'success' | 'error';

const ALERT_STYLES: Record<AlertType, string> = {
  info: 'border-sky-200 bg-sky-50 text-sky-800 dark:border-sky-900 dark:bg-sky-950 dark:text-sky-200',
  success:
    'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950 dark:text-emerald-200',
  error:
    'border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-900 dark:bg-rose-950 dark:text-rose-200',
};

const ALERT_ICONS = { info: Info, success: CircleCheck, error: CircleExclamationPoint } as const;

/**
 * Alerta (`x-alert`): `role="status"`, como no Laravel. Com `live={false}`,
 * sem o papel: dentro de uma região que já anuncia a mudança (o anúncio não
 * sai duas vezes) ou quando outro elemento anuncia o mesmo texto.
 */
export function Alert({
  type = 'info',
  live = true,
  className,
  children,
  ...props
}: ComponentProps<'div'> & { type?: AlertType; live?: boolean }) {
  const IconComponent = ALERT_ICONS[type];
  return (
    <div
      role={live ? 'status' : undefined}
      className={cn(
        'flex gap-2 rounded-lg border px-4 py-3 text-sm',
        ALERT_STYLES[type],
        className,
      )}
      {...props}
    >
      <IconComponent aria-hidden="true" size={18} strokeWidth={1.7} className="mt-px shrink-0" />
      <div className="min-w-0 [overflow-wrap:anywhere]">{children}</div>
    </div>
  );
}

export interface EmptyStateProps {
  /** O que está vazio ("Nada travado com o cliente"). */
  title: ReactNode;
  /** O próximo passo — obrigatório: estado vazio sempre diz o que fazer. */
  children: ReactNode;
  /**
   * Ação opcional: só aparece com rótulo **e** destino (TELAS-049). `focusAfterNavigation`:
   * id do elemento que recebe o foco quando a tela do destino chega (o link some com ela;
   * `FocusAfterNavigation`).
   */
  action?: { label: string; href: string; focusAfterNavigation?: string };
  className?: string;
}

export function EmptyState({ title, children, action, className }: EmptyStateProps) {
  return (
    <div
      className={cn(
        'flex flex-col items-center justify-center gap-2 px-6 py-10 text-center [overflow-wrap:anywhere]',
        className,
      )}
    >
      <p className="text-sm font-medium text-slate-700 dark:text-slate-200">{title}</p>
      <div className="max-w-sm text-sm text-slate-500 dark:text-slate-400">{children}</div>
      {action && (
        <LinkButton
          href={action.href}
          className="mt-2"
          data-focus-after-navigation={action.focusAfterNavigation}
        >
          {action.label}
        </LinkButton>
      )}
    </div>
  );
}

export type StatTone = 'default' | 'good' | 'warn' | 'alert';

const STAT_TONES: Record<StatTone, string> = {
  default: 'text-slate-900 dark:text-slate-50',
  alert: 'text-rose-600 dark:text-rose-400',
  warn: 'text-amber-600 dark:text-amber-400',
  good: 'text-emerald-600 dark:text-emerald-400',
};

/** Texto de métrica ausente: nunca zero (regra do projeto). */
export const UNAVAILABLE = 'indisponível';

export interface StatProps {
  label: ReactNode;
  /** `null`/`undefined` aparece como "indisponível". */
  value: ReactNode | null | undefined;
  hint?: ReactNode;
  tone?: StatTone;
  className?: string;
  /** `data-testid` do cartão (e2e). */
  testId?: string;
}

export function Stat({ label, value, hint, tone = 'default', className, testId }: StatProps) {
  const missing = value === null || value === undefined || value === '';
  return (
    <div className={cn('card p-4', className)} data-testid={testId}>
      <p className="text-xs font-medium uppercase tracking-wide text-slate-500 dark:text-slate-400">
        {label}
      </p>
      <p
        className={cn(
          'mt-1 text-2xl font-semibold',
          missing ? 'text-base font-medium text-slate-500 dark:text-slate-400' : STAT_TONES[tone],
        )}
      >
        {missing ? UNAVAILABLE : value}
      </p>
      {hint !== undefined && (
        <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">{hint}</p>
      )}
    </div>
  );
}

/** Bloco cinza pulsante enquanto a tela carrega (`loading.tsx`). */
export function Skeleton({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div
      aria-hidden="true"
      className={cn('animate-pulse rounded-lg bg-slate-200 dark:bg-slate-800', className)}
      {...props}
    />
  );
}
