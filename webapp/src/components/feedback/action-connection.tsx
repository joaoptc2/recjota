'use client';

import {
  Component,
  type FormEvent,
  type ReactNode,
  useActionState,
  useCallback,
  useEffect,
  useMemo,
  useRef,
} from 'react';
import { Alert } from '@/components/ui/display';
import {
  ACTION_CONNECTION_MESSAGES,
  type ConnectionMessages,
  connectionMessages,
  FORM_CONNECTION_MESSAGES,
} from '@/shared/rules/connection';
import { focusFirstInvalidField, focusUnclaimedSince, hasFieldErrors } from './field-error-focus';

/**
 * Server Action que não chega ao servidor, ou cuja resposta não é a dela
 * (ARQUITETURA, seção 15, "Sem conexão nos formulários").
 *
 * O `fetch` da Server Action rejeita quando a conexão cai (comum no celular),
 * e o cliente do Next lança um erro comum quando a resposta não é da Server
 * Action (o 502/503 em HTML do Caddy com o app reiniciando no deploy, a ação
 * que o servidor atualizado não conhece mais). Sem tratamento, o erro subia
 * até `src/app/error.tsx` e a tela inteira virava a página "Erro 500 — Algo
 * deu errado do nosso lado… O ocorrido foi registrado" (falsa nas duas
 * afirmações), o texto digitado se perdia, o foco caía no `<body>` e a casca
 * do painel sumia.
 *
 * Por tipo de chamada (o teste `tests/unit/ui/action-connection-coverage.test.ts`
 * confere que nenhum componente fica de fora):
 *
 * - **Formulário com a Server Action direto no `action`** (o envio nativo
 *   continua funcionando sem JavaScript): `withActionConnection` em volta do
 *   componente e `useConnectedActionState` no lugar do `useActionState`. O
 *   envio guarda o que está nos campos (sem senha nem arquivo); na falha, o
 *   formulário é montado de novo (o `useActionState` que lançou não volta a
 *   funcionar) com esse rascunho e o aviso junto do botão, que recebe o foco
 *   (o botão que o tinha foi recriado junto).
 * - **Formulário que já depende de JavaScript** (o composer):
 *   `useFallbackActionState` — a falha vira uma recusa com status 0 e o aviso,
 *   no retorno de sempre.
 * - **Chamada direta** (botões, diálogos, a biblioteca): `callActionSafely`,
 *   que devolve a mesma recusa; o `ActionButton` e o `ConfirmButton` já fazem
 *   isso por padrão.
 *
 * Só a falha **de comunicação** vira aviso: o erro do servidor (defeito,
 * redirecionamento, 404/403) chega com `digest` e segue para a borda de cima,
 * como antes. O aviso nunca afirma que nada mudou: não dá para saber se o
 * pedido chegou ao servidor.
 */

/** Por que a Server Action não respondeu. */
export type ConnectionFailureKind = 'offline' | 'bad-response';

function hasDigest(error: Error): boolean {
  return typeof (error as { digest?: unknown }).digest === 'string';
}

/**
 * - `offline`: o `fetch` rejeitou (`TypeError`: sem rede, conexão cortada);
 * - `bad-response`: outro `Error` **sem `digest`** — o que o cliente do Next
 *   lança quando a resposta não é da Server Action ("An unexpected response
 *   was received from the server.", o texto de um `text/plain` com status de
 *   erro, a ação desconhecida depois de um deploy);
 * - `null`: não é falha de comunicação. O erro que o servidor lançou chega
 *   com `digest` (o defeito, que liga ao log; o `redirect()`, o `notFound()`,
 *   o `forbidden()`) e segue como antes.
 */
export function connectionFailureKind(error: unknown): ConnectionFailureKind | null {
  if (!(error instanceof Error) || hasDigest(error)) {
    return null;
  }
  return error instanceof TypeError ? 'offline' : 'bad-response';
}

export function isConnectionFailure(error: unknown): boolean {
  return connectionFailureKind(error) !== null;
}

/** O texto do aviso para o tipo de falha. */
export function connectionLostText(
  kind: ConnectionFailureKind,
  messages: string | ConnectionMessages,
): string {
  const resolved = connectionMessages(messages);
  return kind === 'offline' ? resolved.offline : resolved.badResponse;
}

/** A recusa que a falha de comunicação vira (o formato de `ActionFailure`). */
export interface ConnectionFailure {
  ok: false;
  message: string;
  errors: Record<string, string[]>;
  /** 0: não se sabe se o servidor recebeu o pedido. */
  status: 0;
}

export function connectionFailure(message: string): ConnectionFailure {
  return { ok: false, message, errors: {}, status: 0 };
}

/**
 * Chamada direta de uma Server Action (botão, diálogo, a biblioteca): a falha
 * de comunicação vira a recusa com o aviso, que o chamador mostra como
 * qualquer recusa; o erro do servidor (com `digest`) continua lançando.
 * Use sempre com a chamada dentro da função: `callActionSafely(() =>
 * excluirPasta(ulid), MENSAGEM)`.
 */
export async function callActionSafely<T>(
  call: () => Promise<T>,
  messages: string | ConnectionMessages = ACTION_CONNECTION_MESSAGES,
): Promise<T | ConnectionFailure> {
  try {
    return await call();
  } catch (error) {
    const kind = connectionFailureKind(error);
    if (kind === null) {
      throw error;
    }
    return connectionFailure(connectionLostText(kind, messages));
  }
}

/**
 * Para a função de um `useActionState` que já depende de JavaScript: a falha
 * de comunicação vira a recusa com o aviso (status 0). Prefira
 * `useFallbackActionState`.
 */
export function withConnectionFallback<S, P>(
  action: (state: S, payload: P) => Promise<S>,
  messages: string | ConnectionMessages,
): (state: S, payload: P) => Promise<S | ConnectionFailure> {
  return (state, payload) => callActionSafely(() => action(state, payload), messages);
}

/**
 * `useActionState` de um formulário que já depende de JavaScript (campos
 * controlados, como o composer): a Server Action passa por
 * `withConnectionFallback`, e a falha aparece no retorno de sempre, com a
 * tela e o foco onde estavam.
 */
export function useFallbackActionState<S, P>(
  action: (state: S, payload: P) => Promise<S>,
  initialState: S,
  messages: string | ConnectionMessages,
): [S | ConnectionFailure, (payload: P) => void, boolean] {
  const { offline, badResponse } = connectionMessages(messages);
  const wrapped = useMemo(
    // As Server Actions do projeto ignoram o estado anterior: a recusa de conexão pode ser ele.
    () =>
      withConnectionFallback(action, { offline, badResponse }) as (
        state: Awaited<S | ConnectionFailure>,
        payload: P,
      ) => Promise<S | ConnectionFailure>,
    [action, offline, badResponse],
  );
  return useActionState<S | ConnectionFailure, P>(
    wrapped,
    initialState as Awaited<S | ConnectionFailure>,
  ) as [S | ConnectionFailure, (payload: P) => void, boolean];
}

/**
 * Decide o que fazer com o erro que chegou à borda: aviso (com o rascunho do
 * envio) ou repassar para cima. Só vira aviso a falha de comunicação que chega
 * **depois de um envio** deste formulário.
 */
export function connectionOutcome<D>(
  error: unknown,
  pending: { draft: D } | null,
): { lost: true; draft: D; kind: ConnectionFailureKind } | { lost: false } {
  const kind = connectionFailureKind(error);
  if (pending !== null && kind !== null) {
    return { lost: true, draft: pending.draft, kind };
  }
  return { lost: false };
}

export interface LostSubmission<D> {
  draft: D;
  kind: ConnectionFailureKind;
}

export interface ActionConnection<D> {
  /**
   * O envio que não se confirmou (o formulário foi montado de novo com o
   * rascunho dele e mostra o aviso), ou `null`.
   */
  lost: LostSubmission<D> | null;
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
  lost: LostSubmission<D> | null;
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
      this.setState({ caught: null, lost: { draft: outcome.draft, kind: outcome.kind } });
    }
  }

  override render() {
    const { caught } = this.state;
    let lost = this.state.lost;
    if (caught !== null) {
      const outcome = connectionOutcome(caught.error, this.pending);
      if (!outcome.lost) {
        // Não é a comunicação: segue para a borda de cima (o redirecionamento do Next, o Erro 500).
        throw caught.error;
      }
      // O React recria a subárvore que lançou: o `useActionState` volta novo.
      lost = { draft: outcome.draft, kind: outcome.kind };
    }
    return this.props.children({ lost, arm: this.arm, settle: this.settle });
  }
}

/** O que estava nos campos no instante do envio, por nome (o primeiro valor). */
export type FormDraft = Readonly<Record<string, string>>;

/**
 * O rascunho de um formulário: os valores de texto pelo nome, **sem senha**
 * (a senha nunca volta preenchida) e sem arquivo.
 */
export function formDraftOf(form: HTMLFormElement): FormDraft {
  const draft: Record<string, string> = {};
  for (const [name, value] of new FormData(form).entries()) {
    if (typeof value !== 'string' || Object.hasOwn(draft, name)) {
      continue;
    }
    const field = form.elements.namedItem(name);
    if (field instanceof HTMLInputElement && field.type === 'password') {
      continue;
    }
    draft[name] = value;
  }
  return draft;
}

/** As props que `withActionConnection` acrescenta. */
export interface ConnectionProp {
  connection: ActionConnection<FormDraft>;
}

/**
 * Põe o formulário dentro da borda de conexão: na falha de comunicação depois
 * de um envio, ele é montado de novo com o rascunho (`useConnectedActionState`).
 */
export function withActionConnection<P extends object>(
  Form: (props: P & ConnectionProp) => ReactNode,
): (props: P) => ReactNode {
  function Connected(props: P) {
    return (
      <ActionConnectionBoundary<FormDraft>>
        {(connection) => <Form {...props} connection={connection} />}
      </ActionConnectionBoundary>
    );
  }
  return Connected;
}

export interface ConnectedActionOptions<S = unknown> {
  /** Os textos do aviso (padrão: os do formulário de edição). Um texto só vale para "sem conexão". */
  messages?: string | ConnectionMessages;
  /**
   * Mostra o aviso em outro lugar (o alerta do topo, para um formulário de
   * uma linha da lista, como "Mudar papel"); sem isto, `lostAlert` traz o
   * aviso para pôr junto do botão.
   */
  onLost?: (message: string) => void;
  /**
   * Recebe o retorno da Server Action dentro da própria ação, no mesmo render
   * que traz a tela nova: para o formulário que some no sucesso (a resposta do
   * `refresh()` já vem sem ele, como "Marcar como publicado") pôr o aviso num
   * lugar que fica, o alerta do topo. Um efeito sobre `state` não rodaria: o
   * formulário desmonta nesse mesmo render. Sem esta opção, a Server Action
   * vai direto ao `useActionState`, como sempre.
   */
  onResult?: (state: S) => void;
}

export interface ConnectedActionState<S> {
  state: S;
  formAction: (payload: FormData) => void;
  pending: boolean;
  /**
   * Ponha no `onSubmit` do formulário, depois das outras guardas: guarda o
   * rascunho do envio (nada acontece se uma guarda deu `preventDefault`).
   */
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  /**
   * O que estava nos campos no envio que não se confirmou, enquanto nenhum
   * retorno novo chegou (use como `defaultValue` antes do valor inicial), ou
   * `null`.
   */
  draft: FormDraft | null;
  /** O aviso para pôr junto do botão (com o foco ao aparecer), ou `null`. */
  lostAlert: ReactNode;
}

/**
 * O `useActionState` de um formulário com a Server Action direto no `action`,
 * dentro de `withActionConnection`: guarda o rascunho no envio, libera a borda
 * quando o retorno chega e entrega o aviso da falha de comunicação. Na recusa
 * com erro de campo, leva o foco ao primeiro campo inválido (o erro fica à
 * vista e é lido pelo leitor de tela; `field-error-focus.ts`); no sucesso e no
 * erro geral, o foco fica no botão.
 */
export function useConnectedActionState<S>(
  connection: ActionConnection<FormDraft>,
  action: (state: Awaited<S>, payload: FormData) => S | Promise<S>,
  initialState: Awaited<S>,
  options: ConnectedActionOptions<Awaited<S>> = {},
): ConnectedActionState<Awaited<S>> {
  const onResult = useRef(options.onResult);
  onResult.current = options.onResult;
  const reporting = useCallback(
    async (previous: Awaited<S>, payload: FormData): Promise<Awaited<S>> => {
      // A falha de comunicação (a promessa rejeita) segue para a borda, como sem o embrulho.
      const result = await action(previous, payload);
      onResult.current?.(result);
      return result;
    },
    [action],
  );
  const [state, formAction, pending] = useActionState(
    options.onResult === undefined ? action : reporting,
    initialState,
  );
  const { lost, arm, settle } = connection;
  // O rascunho desta montagem: a borda monta o formulário de novo a cada falha.
  const mountedDraft = useRef(lost?.draft ?? null);
  const message =
    lost === null
      ? null
      : connectionLostText(lost.kind, options.messages ?? FORM_CONNECTION_MESSAGES);
  const onLost = useRef(options.onLost);
  onLost.current = options.onLost;
  /** O formulário enviado e quem tinha o foco no envio (o botão, ou o campo do Enter). */
  const submitted = useRef<{ form: HTMLFormElement; focus: ReadonlyArray<Element | null> } | null>(
    null,
  );

  useEffect(() => {
    if (state !== initialState) {
      settle();
    }
  }, [state, initialState, settle]);

  // Recusa com erro de campo: o foco vai ao primeiro campo inválido, com o erro à vista e lido
  // pelo leitor de tela (ARQUITETURA §15, "Erro de campo depois do envio"); quem já foi para
  // outro controle enquanto o servidor respondia continua onde está.
  useEffect(() => {
    const sent = submitted.current;
    if (state === initialState || sent === null || !hasFieldErrors(state)) {
      return;
    }
    submitted.current = null;
    if (sent.form.isConnected && focusUnclaimedSince(sent.focus)) {
      focusFirstInvalidField(sent.form);
    }
  }, [state, initialState]);

  useEffect(() => {
    if (message !== null) {
      onLost.current?.(message);
    }
  }, [message]);

  const onSubmit = useCallback(
    (event: FormEvent<HTMLFormElement>) => {
      if (!event.defaultPrevented) {
        const submitter = (event.nativeEvent as SubmitEvent).submitter ?? null;
        submitted.current = {
          form: event.currentTarget,
          focus: [document.activeElement, submitter],
        };
        arm(formDraftOf(event.currentTarget));
      }
    },
    [arm],
  );

  return {
    state,
    formAction,
    pending,
    onSubmit,
    draft: state === initialState ? mountedDraft.current : null,
    lostAlert:
      message === null || options.onLost !== undefined ? null : (
        <ConnectionLostAlert>{message}</ConnectionLostAlert>
      ),
  };
}

/**
 * O aviso do formulário montado de novo: recebe o foco ao aparecer (o botão
 * que tinha o foco foi recriado junto; sem isso o foco ficava no `<body>`).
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
      className="min-w-0 rounded-lg outline-none [overflow-wrap:anywhere] focus-visible:outline-2 focus-visible:outline-brand-600"
      data-testid="action-connection-lost"
    >
      <Alert type="error" live={false}>
        {children}
      </Alert>
    </div>
  );
}
