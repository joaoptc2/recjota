'use client';

import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  useTransition,
} from 'react';
import { Button, type ButtonVariant } from '@/components/ui/button';
import { ConfirmButton } from '@/components/ui/confirm-button';
import { Alert } from '@/components/ui/display';

/**
 * Retorno das ações de lista (desativar, cancelar convite, remover acesso...)
 * no alerta do topo da página — verde no sucesso, vermelho no erro —, como o
 * `feedback`/`@error('users')` das telas Livewire do Laravel (AUTH-190,
 * CLIENTES-148, CLIENTES-151). Formulários mostram o próprio retorno acima
 * dos campos.
 */

export interface ActionOutcome {
  ok: boolean;
  message?: string;
}

interface FeedbackState {
  type: 'success' | 'error';
  message: string;
  key: number;
}

const FeedbackContext = createContext<((outcome: ActionOutcome) => void) | null>(null);

export function PageFeedbackProvider({
  children,
  initial,
  initialError,
}: {
  children: ReactNode;
  /** Aviso vindo de um redirecionamento (`?aviso=`), já resolvido no servidor. */
  initial?: string | null;
  /** Erro vindo de um redirecionamento (`?erro=`), já resolvido no servidor. */
  initialError?: string | null;
}) {
  const [state, setState] = useState<FeedbackState | null>(() => {
    if (initialError) {
      return { type: 'error', message: initialError, key: 0 };
    }
    return initial ? { type: 'success', message: initial, key: 0 } : null;
  });
  const anchor = useRef<HTMLDivElement>(null);
  const counter = useRef(1);

  const show = useCallback((outcome: ActionOutcome) => {
    if (!outcome.message) {
      setState(null);
      return;
    }
    setState({
      type: outcome.ok ? 'success' : 'error',
      message: outcome.message,
      key: counter.current++,
    });
    requestAnimationFrame(() => anchor.current?.scrollIntoView({ block: 'nearest' }));
  }, []);

  const value = useMemo(() => show, [show]);

  return (
    <FeedbackContext.Provider value={value}>
      <div ref={anchor} aria-live="polite" className="scroll-mt-20">
        {state !== null && (
          <Alert
            key={state.key}
            type={state.type}
            className="mb-4"
            data-testid={state.type === 'success' ? 'page-success' : 'page-error'}
          >
            {state.message}
          </Alert>
        )}
      </div>
      {children}
    </FeedbackContext.Provider>
  );
}

export function usePageFeedback(): (outcome: ActionOutcome) => void {
  const show = useContext(FeedbackContext);
  return show ?? (() => undefined);
}

/**
 * Botão que roda uma Server Action já ligada ao registro (`acao.bind(null,
 * ulid)`) e mostra o retorno no topo. Com `confirm`, pede confirmação num
 * diálogo antes (substitui `wire:confirm`/`confirm()`, que quebrava com
 * apóstrofo no nome, CLIENTES-197).
 */
export function ActionButton({
  action,
  children,
  confirm,
  confirmLabel = 'Confirmar',
  pendingLabel = 'Aguarde…',
  variant = 'secondary',
  confirmVariant = 'danger',
  className = 'px-3 py-1.5 text-xs',
}: {
  action: () => Promise<ActionOutcome>;
  children: ReactNode;
  confirm?: ReactNode;
  confirmLabel?: ReactNode;
  pendingLabel?: ReactNode;
  variant?: ButtonVariant;
  confirmVariant?: ButtonVariant;
  className?: string;
}) {
  const show = usePageFeedback();
  const [pending, startTransition] = useTransition();

  async function run() {
    const outcome = await action();
    show(outcome);
  }

  if (confirm !== undefined) {
    return (
      <ConfirmButton
        title={confirm}
        confirmLabel={confirmLabel}
        cancelLabel="Voltar"
        pendingLabel={pendingLabel}
        variant={variant}
        confirmVariant={confirmVariant}
        className={className}
        onConfirm={run}
      >
        {children}
      </ConfirmButton>
    );
  }
  return (
    <Button
      variant={variant}
      className={className}
      pending={pending}
      pendingLabel={pendingLabel}
      onClick={() => startTransition(run)}
    >
      {children}
    </Button>
  );
}
