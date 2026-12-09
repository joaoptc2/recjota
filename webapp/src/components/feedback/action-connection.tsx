'use client';

import { Component, type ReactNode, useEffect, useRef } from 'react';
import { Alert } from '@/components/ui/display';

/**
 * Formulário de `useActionState` com a Server Action direto no `action` (o
 * envio nativo continua funcionando sem JavaScript) quando a conexão cai.
 *
 * O `fetch` da Server Action rejeita (comum no celular), o `useActionState`
 * lança o erro na renderização e, sem esta borda, a tela inteira virava a
 * página "Erro 500 — Algo deu errado do nosso lado… O ocorrido foi
 * registrado" (falsa nas duas afirmações), o texto digitado se perdia e o
 * foco caía no `<body>`. É a mesma classe de falha do calendário (seção 19)
 * e do link mágico (`ConnectionBoundary`), com uma diferença: aqui o
 * formulário **continua na tela**, montado de novo (o `useActionState` que
 * lançou não volta a funcionar), com o que estava nos campos no instante do
 * envio (`arm(rascunho)`) e o aviso de conexão junto do botão, que recebe o
 * foco (o botão que tinha o foco foi recriado). O aviso não afirma que nada
 * mudou: não dá para saber se o pedido chegou ao servidor.
 *
 * Só vira aviso de conexão a rejeição do `fetch` (`TypeError`) que chega
 * **depois de um envio** deste formulário; qualquer outro erro (o
 * redirecionamento de uma Server Action, um defeito de renderização) segue
 * para a borda de cima, como antes. ARQUITETURA, seções 15 e 21.
 */

/** O `fetch` da Server Action sem resposta (sem rede, conexão cortada) rejeita com `TypeError`. */
export function isConnectionFailure(error: unknown): boolean {
  return error instanceof TypeError;
}

/**
 * Decide o que fazer com o erro que chegou à borda: aviso de conexão (com o
 * rascunho do envio) ou repassar para cima.
 */
export function connectionOutcome<D>(
  error: unknown,
  pending: { draft: D } | null,
): { lost: true; draft: D } | { lost: false } {
  if (pending !== null && isConnectionFailure(error)) {
    return { lost: true, draft: pending.draft };
  }
  return { lost: false };
}

/**
 * Para o formulário que já depende de JavaScript (campos controlados, como o
 * composer): a Server Action do `useActionState` passa por esta função, e a
 * rejeição do `fetch` vira uma recusa com o aviso de conexão (status 0: não se
 * sabe se o servidor recebeu o pedido), como no calendário e na fila. A tela
 * continua com o que foi escrito e mostra o aviso no lugar do retorno.
 * Qualquer outro erro (o redirecionamento do Next) segue como antes.
 */
export function withConnectionFallback<S, P>(
  action: (state: S, payload: P) => Promise<S>,
  message: string,
): (state: S, payload: P) => Promise<S | ConnectionFailure> {
  return async (state, payload) => {
    try {
      return await action(state, payload);
    } catch (error) {
      if (!isConnectionFailure(error)) {
        throw error;
      }
      return connectionFailure(message);
    }
  };
}

/** A recusa que a falha de conexão vira (o formato de `ActionFailure`). */
export interface ConnectionFailure {
  ok: false;
  message: string;
  errors: Record<string, string[]>;
  status: 0;
}

export function connectionFailure(message: string): ConnectionFailure {
  return { ok: false, message, errors: {}, status: 0 };
}

export interface ActionConnection<D> {
  /**
   * O rascunho do envio que não chegou (o formulário foi montado de novo com ele e mostra o
   * aviso de conexão), ou `null`.
   */
  lost: { draft: D } | null;
  /** Chame no `onSubmit` (sem `preventDefault`) com o que está nos campos. */
  arm: (draft: D) => void;
  /** Chame quando o `useActionState` devolver um estado (o envio terminou). */
  settle: () => void;
}

interface Props<D> {
  children: (connection: ActionConnection<D>) => ReactNode;
}

interface State<D> {
  caught: { error: unknown } | null;
  lost: { draft: D } | null;
}

export class ActionConnectionBoundary<D> extends Component<Props<D>, State<D>> {
  override state: State<D> = { caught: null, lost: null };
  /** O envio em andamento, com o que estava nos campos (`arm`). */
  private pending: { draft: D } | null = null;

  static getDerivedStateFromError(error: unknown) {
    return { caught: { error } };
  }

  private readonly arm = (draft: D) => {
    this.pending = { draft };
    if (this.state.lost !== null) {
      this.setState({ lost: null });
    }
  };

  private readonly settle = () => {
    this.pending = null;
  };

  override componentDidCatch(error: unknown) {
    const outcome = connectionOutcome(error, this.pending);
    this.pending = null;
    if (outcome.lost) {
      // A renderização do erro já montou o formulário de novo com o rascunho; agora só sai do
      // estado de erro (uma atualização comum: nada é recriado outra vez).
      this.setState({ caught: null, lost: { draft: outcome.draft } });
    }
  }

  override render() {
    const { caught } = this.state;
    let lost = this.state.lost;
    if (caught !== null) {
      const outcome = connectionOutcome(caught.error, this.pending);
      if (!outcome.lost) {
        // Não é a conexão: segue para a borda de cima (o redirecionamento do Next, o Erro 500).
        throw caught.error;
      }
      // O React recria a subárvore que lançou: o `useActionState` volta novo.
      lost = { draft: outcome.draft };
    }
    return this.props.children({ lost, arm: this.arm, settle: this.settle });
  }
}

/**
 * O aviso de conexão do formulário montado de novo: recebe o foco ao aparecer
 * (o botão que tinha o foco foi recriado junto; sem isso o foco ficava no
 * `<body>`).
 */
export function ConnectionLostAlert({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.focus({ preventScroll: true });
    ref.current?.scrollIntoView({ block: 'nearest' });
  }, []);
  return (
    <div
      ref={ref}
      tabIndex={-1}
      className="min-w-0 rounded-lg outline-none focus-visible:outline-2 focus-visible:outline-brand-600"
      data-testid="action-connection-lost"
    >
      <Alert type="error" live={false}>
        {children}
      </Alert>
    </div>
  );
}
