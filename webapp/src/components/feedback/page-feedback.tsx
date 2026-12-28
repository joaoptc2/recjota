'use client';

import NextLink from 'next/link';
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
import { ACTION_CONNECTION_MESSAGES, type ConnectionMessages } from '@/shared/rules/connection';
import { callActionSafely } from './action-connection';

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
  /**
   * Próximo passo junto do aviso (o "Revisar módulos" depois de uma troca de papel que tirou
   * módulos, LENTE-07): um link dentro do alerta, logo depois do texto.
   */
  link?: { href: string; label: string } | null;
}

interface FeedbackState {
  type: 'success' | 'error';
  message: string;
  link: { href: string; label: string } | null;
  key: number;
}

/** Por quanto tempo, depois do retorno, a perda do foco é conferida a cada quadro. */
const RESCUE_AFTER_FEEDBACK_MS = 3_000;
/** Idem, depois de um `focusout` sem destino enquanto a conferência vale. */
const RESCUE_AFTER_FOCUSOUT_MS = 500;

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
      return { type: 'error', message: initialError, link: null, key: 0 };
    }
    return initial ? { type: 'success', message: initial, link: null, key: 0 } : null;
  });
  const anchor = useRef<HTMLDivElement>(null);
  const counter = useRef(1);
  /**
   * Um retorno acabou de aparecer: se a ação levou embora o elemento que tinha o foco (o
   * briefing que saiu do filtro com o botão "Mudar situação", a linha do convite cancelado com
   * o diálogo que a confirmou), o foco vai para o alerta, em vez de ficar no <body>. A perda
   * pode vir depois do retorno (o diálogo de confirmação fecha em seguida e devolve o foco a um
   * gatilho que já não existe): a conferência se repete a cada quadro por alguns segundos e a
   * cada `focusout` sem destino, até a próxima tecla ou toque da pessoa. Quem já está em outro
   * controle continua onde está (docs/ARQUITETURA.md, seção 15).
   */
  const rescueArmed = useRef(false);
  const rescueDeadline = useRef(0);
  const rescueFrame = useRef(0);

  const watchFocus = useCallback(() => {
    rescueFrame.current = 0;
    if (!rescueArmed.current) {
      return;
    }
    const active = document.activeElement;
    if (active === null || active === document.body) {
      // Continua conferindo: o diálogo que fecha pode devolver o foco ao gatilho logo depois,
      // e a tela relida tirar o gatilho em seguida (a ordem muda com a rede).
      anchor.current?.focus({ preventScroll: true });
    }
    if (performance.now() < rescueDeadline.current) {
      rescueFrame.current = requestAnimationFrame(watchFocus);
    }
  }, []);

  const watchFor = useCallback(
    (ms: number) => {
      rescueDeadline.current = Math.max(rescueDeadline.current, performance.now() + ms);
      if (rescueFrame.current === 0) {
        rescueFrame.current = requestAnimationFrame(watchFocus);
      }
    },
    [watchFocus],
  );

  useEffect(() => {
    // O elemento focado que some (ou fica desabilitado) dispara `focusout` sem destino.
    const onFocusOut = (event: FocusEvent) => {
      if (rescueArmed.current && event.relatedTarget === null) {
        watchFor(RESCUE_AFTER_FOCUSOUT_MS);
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
      cancelAnimationFrame(rescueFrame.current);
      rescueFrame.current = 0;
    };
  }, [watchFor]);
  const hadUrlNotice = Boolean(initial || initialError);

  // O aviso que chegou pela URL (criar campanha, registrar briefing, criar/salvar/excluir
  // evento, cadastrar cliente, o post novo salvo): a página nova entra com o foco perdido (o
  // botão que o tinha ficou na página anterior; o Next não mexe no foco na navegação), e o
  // alerta nasce dentro da região `aria-live` já com o texto, que o leitor de tela não
  // anuncia. O mesmo resgate do `show()`: se o foco estiver no <body>, ele vai para o alerta
  // (que o leitor lê); quem já está em outro controle continua onde está, e a próxima tecla
  // ou toque desarma (B-22, ARQUITETURA §15). Só na montagem: é quando o aviso chega.
  // biome-ignore lint/correctness/useExhaustiveDependencies: só o aviso com que a página montou
  useEffect(() => {
    if (!hadUrlNotice) {
      return;
    }
    rescueArmed.current = true;
    watchFor(RESCUE_AFTER_FEEDBACK_MS);
    requestAnimationFrame(() => anchor.current?.scrollIntoView({ block: 'nearest' }));
  }, []);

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
        link: outcome.link ?? null,
        key: counter.current++,
      });
      rescueArmed.current = true;
      watchFor(RESCUE_AFTER_FEEDBACK_MS);
      requestAnimationFrame(() => anchor.current?.scrollIntoView({ block: 'nearest' }));
    },
    [watchFor],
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
        {/* Sem o papel do alerta (`live={false}`): a região em volta já anuncia a mudança, e o
            leitor de tela não lê o mesmo texto duas vezes (ARQUITETURA §15, "Alerta"). */}
        {state !== null && (
          <Alert
            key={state.key}
            type={state.type}
            live={false}
            className="mb-4"
            data-testid={state.type === 'success' ? 'page-success' : 'page-error'}
          >
            {state.message}
            {state.link !== null && (
              <>
                {' '}
                <NextLink
                  href={state.link.href}
                  prefetch={false}
                  className="font-semibold underline underline-offset-2"
                  data-testid="page-feedback-link"
                >
                  {state.link.label}
                </NextLink>
              </>
            )}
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

/** A Server Action não respondeu (rede caiu): não dá para saber se o pedido chegou ao servidor. */
export const ACTION_CONNECTION_LOST_MESSAGE = ACTION_CONNECTION_MESSAGES.offline;

/**
 * Botão que roda uma Server Action já ligada ao registro (`acao.bind(null,
 * ulid)`) e mostra o retorno no topo. Com `confirm`, pede confirmação num
 * diálogo antes (substitui `wire:confirm`/`confirm()`, que quebrava com
 * apóstrofo no nome, CLIENTES-197). Sem conexão (o `fetch` da Server Action
 * rejeita) ou com uma resposta que não é a da ação (o 502 do proxy no
 * deploy), o aviso vai para o topo, como qualquer recusa (`callActionSafely`);
 * antes a falha derrubava a tela inteira na página "Erro 500 … O ocorrido foi
 * registrado" (ARQUITETURA, seção 15). O erro do servidor segue para a borda
 * de cima.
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
  connectionLostMessage = ACTION_CONNECTION_MESSAGES,
}: {
  action: () => Promise<ActionOutcome>;
  children: ReactNode;
  confirm?: ReactNode;
  confirmLabel?: ReactNode;
  pendingLabel?: ReactNode;
  variant?: ButtonVariant;
  confirmVariant?: ButtonVariant;
  className?: string;
  /**
   * O que dizer quando a Server Action não chega ao servidor (um texto só vale para "sem
   * conexão"; a resposta inesperada usa o texto padrão).
   */
  connectionLostMessage?: string | ConnectionMessages;
}) {
  const show = usePageFeedback();
  const [pending, startTransition] = useTransition();

  async function run() {
    show(await callActionSafely(action, connectionLostMessage));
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
