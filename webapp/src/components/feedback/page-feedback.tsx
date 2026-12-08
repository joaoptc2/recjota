'use client';

import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useTransition,
} from 'react';
import { Button, type ButtonVariant } from '@/components/ui/button';
import { ConfirmButton } from '@/components/ui/confirm-button';
import { Alert } from '@/components/ui/display';
import { PANEL_ERROR_PARAM, PANEL_NOTICE_PARAM } from '@/shared/panel-notices';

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
  consumeUrlNotice = false,
}: {
  children: ReactNode;
  /** Aviso vindo de um redirecionamento (`?aviso=`), já resolvido no servidor. */
  initial?: string | null;
  /** Erro vindo de um redirecionamento (`?erro=`), já resolvido no servidor. */
  initialError?: string | null;
  /**
   * Tira `?aviso=`/`?erro=` do endereço depois de mostrar o aviso: recarregar
   * a página (ou voltar a ela) não repete um aviso de algo que não aconteceu
   * de novo (a edição do post, que continua aberta depois do salvamento).
   */
  consumeUrlNotice?: boolean;
}) {
  const [state, setState] = useState<FeedbackState | null>(() => {
    if (initialError) {
      return { type: 'error', message: initialError, key: 0 };
    }
    return initial ? { type: 'success', message: initial, key: 0 } : null;
  });
  const anchor = useRef<HTMLDivElement>(null);
  const counter = useRef(1);
  /**
   * Um retorno acabou de aparecer: se a ação levou embora o elemento que tinha o foco (o
   * briefing que saiu do filtro com o botão "Mudar situação", a linha do convite cancelado,
   * a mídia excluída), o foco vai para o alerta, em vez de cair no <body>. Vale até a
   * próxima tecla ou toque da pessoa.
   */
  const rescueArmed = useRef(false);

  const rescueIfLost = useCallback(() => {
    if (!rescueArmed.current) {
      return;
    }
    const active = document.activeElement;
    if (active === null || active === document.body) {
      rescueArmed.current = false;
      anchor.current?.focus({ preventScroll: true });
    }
  }, []);

  useEffect(() => {
    // O elemento focado que some (ou fica desabilitado) dispara `focusout` sem destino.
    const onFocusOut = (event: FocusEvent) => {
      if (rescueArmed.current && event.relatedTarget === null) {
        requestAnimationFrame(rescueIfLost);
      }
    };
    const disarm = () => {
      rescueArmed.current = false;
    };
    document.addEventListener('focusout', onFocusOut, true);
    document.addEventListener('pointerdown', disarm, true);
    document.addEventListener('keydown', disarm, true);
    return () => {
      document.removeEventListener('focusout', onFocusOut, true);
      document.removeEventListener('pointerdown', disarm, true);
      document.removeEventListener('keydown', disarm, true);
    };
  }, [rescueIfLost]);
  const hadUrlNotice = Boolean(initial || initialError);

  useEffect(() => {
    if (!consumeUrlNotice || !hadUrlNotice) {
      return;
    }
    const url = new URL(window.location.href);
    if (!url.searchParams.has(PANEL_NOTICE_PARAM) && !url.searchParams.has(PANEL_ERROR_PARAM)) {
      return;
    }
    url.searchParams.delete(PANEL_NOTICE_PARAM);
    url.searchParams.delete(PANEL_ERROR_PARAM);
    window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
  }, [consumeUrlNotice, hadUrlNotice]);

  const show = useCallback(
    (outcome: ActionOutcome) => {
      if (!outcome.message) {
        setState(null);
        return;
      }
      setState({
        type: outcome.ok ? 'success' : 'error',
        message: outcome.message,
        key: counter.current++,
      });
      rescueArmed.current = true;
      requestAnimationFrame(() => {
        anchor.current?.scrollIntoView({ block: 'nearest' });
        // A tela relida pode ter chegado antes do retorno e já ter levado o foco embora.
        rescueIfLost();
      });
    },
    [rescueIfLost],
  );

  const value = useMemo(() => show, [show]);

  return (
    <FeedbackContext.Provider value={value}>
      <div
        ref={anchor}
        tabIndex={-1}
        aria-live="polite"
        className="scroll-mt-20 outline-none"
        data-testid="page-feedback"
      >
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

/** Fora do provedor: nada a mostrar. Constante, para a identidade não mudar a cada renderização. */
const NO_PAGE_FEEDBACK = (_outcome: ActionOutcome): void => undefined;

/**
 * A função que mostra o retorno no topo. É estável (mesma função a cada
 * renderização, com ou sem provedor): pode ir na lista de dependências de um
 * efeito sem fazê-lo rodar a cada renderização.
 */
export function usePageFeedback(): (outcome: ActionOutcome) => void {
  const show = useContext(FeedbackContext);
  return show ?? NO_PAGE_FEEDBACK;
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
