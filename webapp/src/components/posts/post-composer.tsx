'use client';

import { ArrowLeft, ArrowRight, ImageOff, LoaderCircle, X } from 'lucide-react';
import { useRouter } from 'next/navigation';
import {
  type FocusEvent,
  type FormEvent,
  type ReactNode,
  type Ref,
  startTransition,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useTransition,
} from 'react';
import { type ComposerSubmitState, enviarParaAprovacao } from '@/app/_actions/approvals';
import { autosalvarPost, type ComposerFormState, salvarRascunho } from '@/app/_actions/posts';
import { fieldErrors, generalError } from '@/components/auth/form-state';
import { callActionSafely, useFallbackActionState } from '@/components/feedback/action-connection';
import { usePageFeedback } from '@/components/feedback/page-feedback';
import { Button, unavailableProps } from '@/components/ui/button';
import { cn } from '@/components/ui/cn';
import { Alert, Badge } from '@/components/ui/display';
import { Field, FieldError, fieldA11y, Input, Label, Select, Textarea } from '@/components/ui/form';
import { isFocusUnclaimed, preventImplicitSubmit } from '@/components/ui/form-keyboard';
import { useFormSizeGuard } from '@/components/ui/form-size-guard';
import { PostStatus } from '@/shared/enums/post-status';
import { PostType } from '@/shared/enums/post-type';
import { CLIENT_ROUTES } from '@/shared/panel-notices';
import type { ComposerData, ComposerMedia, ComposerPostState } from '@/shared/posts-view';
import { exceedsServerActionBodyLimit, FORM_TOO_LARGE_MESSAGE } from '@/shared/rules/form-size';
import { PLATFORM_LIMITS } from '@/shared/rules/limits';
import {
  applyHashtagSet,
  COMPOSER_MESSAGES,
  captionCounters,
  composerBlockingIssues,
  composerDataBehindSavedHere,
  composerWarnings,
  isComposerEmpty,
  mediaLimitMessage,
  moveMediaItem,
  newComposerOverSavedPost,
  scheduleHint,
} from '@/shared/rules/posts';
import { APPROVAL_FORM_FIELDS } from '@/shared/schemas/approvals';
import { POST_CAPTION_MAX, POST_FIRST_COMMENT_MAX, POST_FORM_FIELDS } from '@/shared/schemas/posts';
import { InstagramPreview } from './instagram-preview';
import { MediaPicker } from './media-picker';

/**
 * Composer de post (`PostComposer.php` + `post-composer.blade.php`): editor
 * à esquerda e preview "Como vai aparecer" à direita a partir de 1024 px
 * (abaixo, o preview vai para baixo do editor, POSTS-169). Tudo o que a
 * plataforma recusaria aparece na lista "Resolva antes de enviar para
 * aprovação", calculada aqui a cada mudança (`composerBlockingIssues`, a
 * mesma regra que o servidor confere).
 *
 * É um formulário de verdade: "Salvar rascunho" envia os campos para a
 * Server Action (`salvarRascunho`), que leva à edição do post com
 * "Rascunho salvo.". Só o botão envia: o Enter num campo de linha única não
 * salva (no Laravel, sem formulário, nenhum Enter salvava). O salvamento
 * automático manda o mesmo formulário a cada 20 s, só quando algo mudou
 * desde o último salvamento, e nunca interrompe quem escreve: o erro aparece
 * ao lado do indicador, e a resposta do "Salvar rascunho" não tira o foco de
 * quem voltou a escrever.
 *
 * Diferenças do Laravel (ARQUITETURA, seção 18): não cria post vazio; no
 * post novo, o primeiro salvamento automático troca o endereço para o da
 * edição (recarregar não cria outro); mostra situação e versão do post e
 * atualiza o aviso de post aprovado; os erros dos campos aparecem; a
 * edição simultânea é recusada com explicação; os controles das mídias
 * ficam sempre visíveis (no toque, sem depender do passar o mouse).
 */

const AUTOSAVE_EVERY_MS = 20_000;
/** Respostas que param o salvamento automático: sem acesso, post sumiu, versão desatualizada ou post que não se edita mais. */
const BLOCKING_STATUSES: ReadonlySet<number> = new Set([403, 404, 409]);
/** Id da região do retorno do salvamento, junto dos botões (lida pelo botão desabilitado). */
const SAVE_FEEDBACK_ID = 'post-save-feedback';
/** Id da nota que explica por que o "Enviar para aprovação" está indisponível. */
const SEND_NOTE_ID = 'post-send-note';

interface ComposerFields {
  type: PostType;
  caption: string;
  firstComment: string;
  socialAccount: string;
  campaign: string;
  scheduledAt: string;
  media: ComposerMedia[];
}

type AutosaveStatus =
  | { kind: 'idle' }
  | { kind: 'saving' }
  | { kind: 'saved'; at: string }
  | { kind: 'error'; message: string; lastSavedAt: string | null }
  /**
   * Versão desatualizada, post que não se edita mais, sem acesso: para de
   * salvar. `source` diz quem descobriu (o salvamento automático, enquanto a
   * pessoa pode estar no topo da tela, ou o "Salvar rascunho").
   */
  | { kind: 'blocked'; message: string; source: 'autosave' | 'save' };

interface SaveFeedback {
  type: 'success' | 'error';
  message: string;
  /** Erros dos campos repetidos junto dos botões (o campo pode estar fora da tela). */
  details: string[];
}

/**
 * Retorno do salvamento mostrado junto dos botões (POSTS-073, POSTS-331,
 * POSTS-332): quem clica em "Salvar rascunho" está no fim do composer, e o
 * alerta no topo do formulário ficava fora da tela (no celular e no
 * desktop). `stale` = um salvamento automático posterior tornou a última
 * resposta do "Salvar rascunho" antiga (ele gravou, ou ela era um sucesso e
 * houve mudança depois); um erro do "Salvar rascunho" continua à vista
 * enquanto o salvamento automático só repete o erro.
 */
function saveFeedback(input: {
  state: ComposerFormState | ComposerSubmitState;
  localError: string | null;
  stale: boolean;
  autosave: AutosaveStatus;
  fields: readonly string[];
}): SaveFeedback | null {
  const { state, localError, stale, autosave } = input;
  // Salvamento parado vence: o botão está desabilitado e esta é a explicação.
  if (autosave.kind === 'blocked') {
    return { type: 'error', message: autosave.message, details: [] };
  }
  if (!stale && localError !== null) {
    return { type: 'error', message: localError, details: [] };
  }
  if (!stale && state !== null) {
    if (!state.ok) {
      // Recusa do envio por bloqueios conferidos no servidor: a lista do que falta.
      const blockers = state.errors.blockers ?? [];
      if (blockers.length > 0) {
        return { type: 'error', message: state.message, details: [...blockers] };
      }
      const general = generalError(state, input.fields);
      if (general !== null) {
        return { type: 'error', message: general, details: [] };
      }
      const details = [...new Set(input.fields.flatMap((field) => state.errors[field] ?? []))];
      return { type: 'error', message: COMPOSER_MESSAGES.saveFieldErrors, details };
    }
    if (state.message !== undefined) {
      return { type: 'success', message: state.message, details: [] };
    }
  }
  return null;
}

function contentKey(fields: ComposerFields): string {
  return JSON.stringify({ ...fields, media: fields.media.map((item) => item.ulid) });
}

function MediaThumb({ item }: { item: ComposerMedia }) {
  if (item.thumbUrl !== null) {
    // biome-ignore lint/performance/noImgElement: miniatura autenticada (rota com a policy)
    return <img src={item.thumbUrl} alt="" className="size-full object-cover" />;
  }
  return (
    <span className="flex size-full flex-col items-center justify-center gap-1 p-1 text-center text-[10px] text-slate-600 dark:text-slate-400">
      {item.processingStatus === 'pending' ? (
        <LoaderCircle aria-hidden="true" size={16} className="animate-spin" />
      ) : (
        <ImageOff aria-hidden="true" size={16} />
      )}
      {item.processingStatus === 'pending' ? 'Processando…' : 'Sem miniatura'}
    </span>
  );
}

function StatusLine({ post, ref }: { post: ComposerPostState; ref?: Ref<HTMLDivElement> }) {
  return (
    // Focável pelo script (fora da ordem do Tab): alvo do foco que estava na tela de releitura.
    <div
      ref={ref}
      tabIndex={-1}
      className="flex flex-wrap items-center gap-2"
      data-testid="composer-status"
    >
      <Badge classes={post.statusClasses}>{post.statusLabel}</Badge>
      <Badge classes={post.approvalClasses}>{post.approvalLabel}</Badge>
      <span className="text-xs text-slate-500 dark:text-slate-400">versão {post.version}</span>
    </div>
  );
}

/** O salvamento automático sem resposta do servidor (o próximo tenta de novo sozinho). */
const AUTOSAVE_CONNECTION_MESSAGES = Object.freeze({
  offline: 'Sem conexão com o servidor. Continue escrevendo: tentamos de novo em 20 segundos.',
  badResponse:
    'O servidor não respondeu direito (ele pode estar sendo atualizado). Continue escrevendo: tentamos de novo em 20 segundos.',
});

/**
 * Último token de concorrência (`lock_version`) que um salvamento **desta aba** devolveu, por
 * post (vive com o JavaScript da página, entre as navegações dela). O Voltar do navegador
 * remonta o composer com os dados que o roteador guardou ao abrir a tela; se esta aba gravou
 * o post depois (salvou, ou o salvamento automático gravou, e saiu pela página do post), os
 * dados estão velhos e o salvamento seguinte levaria 409 por causa da própria aba (VS-03).
 */
const lockVersionsSavedHere = new Map<string, number>();

function rememberSavedHere(post: ComposerPostState): void {
  const previous = lockVersionsSavedHere.get(post.ulid);
  if (previous === undefined || post.lockVersion > previous) {
    lockVersionsSavedHere.set(post.ulid, post.lockVersion);
  }
}

/**
 * Sem resposta da releitura em tanto tempo, a tela oferece recarregar a página inteira (VS-03).
 * Nunca mostra o formulário velho: a resposta que chegasse depois remontaria o composer e
 * apagaria o que tivesse sido digitado nele (LS-1).
 */
const RELOAD_SLOW_MS = 8_000;

/**
 * Endereço em que o foco estava dentro da tela de releitura (o "Recarregar"), para o
 * formulário que a substitui levá-lo a um alvo previsível em vez do `<body>` (a resposta
 * tardia remonta o composer e tira o botão da tela; ARQUITETURA §15). Vive com o JavaScript
 * da página, como `lockVersionsSavedHere`; o formulário consome na montagem.
 */
let reloadFocusPath: string | null = null;

/**
 * Enquanto a tela de releitura está montada (VC-01): o clique comum num link do próprio app
 * para no `window` (fase de captura) antes de chegar ao `<Link>` do Next, e o navegador segue
 * o link sozinho, como página inteira; Voltar e Avançar recarregam o endereço que o histórico
 * já mostra. A navegação suave ficaria esperando a releitura. Clique com modificador (nova
 * aba), link com `target`, `download`, de outra origem ou só de âncora na mesma página
 * (o "Pular para o conteúdo") seguem como sempre. Devolve a função que desfaz.
 */
function leaveByFullNavigation(): () => void {
  const onClick = (event: MouseEvent) => {
    if (
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey ||
      !(event.target instanceof Element)
    ) {
      return;
    }
    const anchor = event.target.closest('a[href]');
    if (
      !(anchor instanceof HTMLAnchorElement) ||
      (anchor.target !== '' && anchor.target !== '_self') ||
      anchor.hasAttribute('download')
    ) {
      return;
    }
    const url = new URL(anchor.href);
    const samePage =
      url.pathname === window.location.pathname && url.search === window.location.search;
    if (url.origin !== window.location.origin || (samePage && url.hash !== '')) {
      return;
    }
    event.stopPropagation();
  };
  const onPopState = () => {
    window.location.reload();
  };
  window.addEventListener('click', onClick, true);
  window.addEventListener('popstate', onPopState);
  return () => {
    window.removeEventListener('click', onClick, true);
    window.removeEventListener('popstate', onPopState);
  };
}

/**
 * Releitura do composer restaurado pelo histórico com dados velhos (VS-03): pede ao servidor
 * a versão atual (`router.refresh()`) e, enquanto ela não chega, mostra só "Carregando a
 * versão atual do post…", nunca o formulário velho. Com os dados novos a página remonta o
 * composer (a `key` leva versão e token), e o formulário aparece já com o post como está:
 * nada foi digitado, nada se perde. Passados 8 s sem resposta, acrescenta "Está demorando.
 * Recarregue a página para ver a versão atual." com o botão "Recarregar" (recarga completa);
 * a releitura continua correndo e, se chegar, troca o aviso pelo formulário atual. Se a
 * releitura terminar sem trazer dados mais novos (falhou: o composer continua montado com os
 * dados velhos), a tela diz isso de imediato, com o mesmo botão: "Não deu para carregar a
 * versão atual do post…", sem "Carregando…" nem "Está demorando" (VC-02). Antes, depois dos
 * 8 s, o formulário velho aparecia e a resposta tardia o trocava sem aviso, apagando o que a
 * pessoa tivesse escrito (LS-1). Falha de rede no `refresh()` o próprio Next resolve
 * recarregando a página inteira.
 *
 * Enquanto esta tela está montada, a navegação **suave** do app não sai do lugar: a transição
 * do `router.refresh()` segura as seguintes do roteador até a resposta (o link "Post", o menu,
 * o Avançar do navegador ficavam esperando, VC-01). Por isso, aqui, o clique num link do app
 * segue pelo navegador (página inteira: o clique não chega ao `<Link>`), e o Voltar/Avançar
 * recarrega o endereço novo. A tela não tem o que perder: nada foi digitado nela.
 *
 * Foco (Fase E, VC-02): o Voltar monta esta tela com o foco no `<body>`; ela o leva à região
 * `role="status"` e, quando o "Recarregar" aparece, ao botão. Daí a remontagem com os dados
 * novos o passa à situação do post (`reloadFocusPath`), nunca ao `<body>`.
 */
function ComposerReload() {
  const router = useRouter();
  const [pending, startReload] = useTransition();
  const started = useRef(false);
  const sawPending = useRef(false);
  const [slow, setSlow] = useState(false);
  const [failed, setFailed] = useState(false);
  if (pending) {
    sawPending.current = true;
  }
  useEffect(() => {
    if (started.current) {
      return;
    }
    started.current = true;
    startReload(() => {
      router.refresh();
    });
  }, [router]);
  useEffect(() => {
    // A releitura terminou e o composer não foi remontado: não veio nada mais novo.
    if (sawPending.current && !pending) {
      setFailed(true);
    }
  }, [pending]);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), RELOAD_SLOW_MS);
    return () => clearTimeout(timer);
  }, []);
  useEffect(() => leaveByFullNavigation(), []);
  const stuck = slow || failed;
  const regionRef = useRef<HTMLDivElement>(null);
  const reloadRef = useRef<HTMLButtonElement>(null);
  // O Voltar do navegador deixa o foco no <body> (a tela do histórico é montada sem ninguém
  // focado): ele vai para a região que diz o que está acontecendo, em vez de ficar perdido
  // (ARQUITETURA §15). Quem já está em outro controle continua lá.
  useEffect(() => {
    if (isFocusUnclaimed(document.activeElement, document.body, [])) {
      regionRef.current?.focus();
    }
  }, []);
  // Apareceu o "Recarregar" (prazo de 8 s ou releitura que terminou sem novidade): o foco que
  // estava na região, ou perdido, passa para ele — é a ação que resta (VC-02).
  useEffect(() => {
    if (stuck && isFocusUnclaimed(document.activeElement, document.body, [regionRef.current])) {
      reloadRef.current?.focus();
    }
  }, [stuck]);
  /** O foco que está nesta tela passa ao formulário que a substitui (`reloadFocusPath`). */
  const keepFocusPath = () => {
    reloadFocusPath = window.location.pathname;
  };
  const dropFocusPath = (event: FocusEvent<HTMLElement>) => {
    // Só o foco que foi para outro controle da página; o que some com a tela (a resposta
    // remontou o composer) não tem destino e fica para o formulário.
    if (event.relatedTarget !== null) {
      reloadFocusPath = null;
    }
  };
  return (
    <div className="min-w-0 space-y-3" data-testid="composer-reloading">
      <div
        ref={regionRef}
        tabIndex={-1}
        role="status"
        onFocus={keepFocusPath}
        onBlur={dropFocusPath}
        className="space-y-1 text-sm text-slate-600 outline-none dark:text-slate-400"
      >
        {failed ? (
          <p data-testid="composer-reload-failed">{COMPOSER_MESSAGES.reloadFailed}</p>
        ) : (
          <>
            <p className="flex items-center gap-2">
              <LoaderCircle aria-hidden="true" size={16} className="animate-spin" />
              {COMPOSER_MESSAGES.reloadingRestored}
            </p>
            {slow && <p data-testid="composer-reload-slow">{COMPOSER_MESSAGES.reloadingSlow}</p>}
          </>
        )}
      </div>
      {stuck && (
        <Button
          ref={reloadRef}
          type="button"
          variant="secondary"
          onClick={() => {
            window.location.reload();
          }}
          onFocus={keepFocusPath}
          onBlur={dropFocusPath}
        >
          Recarregar
        </Button>
      )}
    </div>
  );
}

export function PostComposer(props: {
  data: ComposerData;
  /** Seletor de cliente do post novo (some quando o post passa a existir). */
  clientPicker?: ReactNode;
}) {
  const post = props.data.post;
  // Decidido só na montagem: o formulário em uso nunca vira a tela de releitura (o salvamento
  // desta aba sobe o token guardado acima do que a página trouxe), e a tela de releitura só
  // sai com a remontagem que traz os dados novos (`key`). O endereço muda com o salvamento
  // automático do post novo: o "Novo post" restaurado pelo Voltar no endereço do post que ele
  // já criou relê a tela, em vez de mostrar o formulário vazio (VS-03).
  const [reload] = useState(
    () =>
      (post === null &&
        newComposerOverSavedPost(
          typeof window === 'undefined' ? null : window.location.pathname,
        )) ||
      (post !== null &&
        composerDataBehindSavedHere(lockVersionsSavedHere.get(post.ulid), post.lockVersion)),
  );
  if (reload) {
    return <ComposerReload />;
  }
  return <ComposerForm {...props} />;
}

function ComposerForm({ data, clientPicker }: { data: ComposerData; clientPicker?: ReactNode }) {
  // As duas Server Actions do composer sem conexão (o `fetch` rejeita, comum no celular) ou
  // com a resposta inesperada do servidor (o 502 do proxy no deploy): viram uma recusa com o
  // aviso junto dos botões, e a tela continua com o que foi escrito (os campos são
  // controlados). Antes a falha derrubava o composer inteiro na página "Erro 500 … O ocorrido
  // foi registrado", e o texto se perdia (ARQUITETURA, seções 15 e 18). O composer já depende
  // de JavaScript (campos controlados, salvamento automático, mídias): por isso a função do
  // `useActionState` pode envolver a Server Action.
  const [state, formAction, submitting] = useFallbackActionState<ComposerFormState, FormData>(
    salvarRascunho,
    null,
    COMPOSER_MESSAGES.saveConnectionLost,
  );
  const guard = useFormSizeGuard(state);
  /** "Enviar para aprovação": salva e envia na mesma transação; no sucesso leva à página do post. */
  const [sendState, sendAction, sending] = useFallbackActionState<ComposerSubmitState, FormData>(
    enviarParaAprovacao,
    null,
    COMPOSER_MESSAGES.sendConnectionLost,
  );
  const formRef = useRef<HTMLFormElement>(null);
  const saveButtonRef = useRef<HTMLButtonElement>(null);
  const sendButtonRef = useRef<HTMLButtonElement>(null);
  const feedbackRef = useRef<HTMLDivElement>(null);
  const pickerButtonRef = useRef<HTMLButtonElement>(null);
  const mediaListRef = useRef<HTMLOListElement>(null);
  /** Seletor do botão que recebe o foco depois de mexer na lista de mídias (o clicado pode sumir ou ficar desabilitado). */
  const pendingMediaFocus = useRef<string | null>(null);
  const showPageNotice = usePageFeedback();
  // Lido por referência no efeito da resposta: ele só pode rodar quando chega uma
  // resposta nova (se rodasse a cada renderização, moveria o foco sem parar).
  const showPageNoticeRef = useRef(showPageNotice);
  showPageNoticeRef.current = showPageNotice;
  const startedNew = data.post === null;
  const statusRef = useRef<HTMLDivElement>(null);
  // Montado no lugar da tela de releitura que tinha o foco (o "Recarregar" que a resposta
  // tardia tirou da tela): o foco vai para a situação do post, que diz a versão que chegou, em
  // vez de cair no <body> (ARQUITETURA §15). Quem já está em outro controle continua lá.
  useEffect(() => {
    const path = reloadFocusPath;
    reloadFocusPath = null;
    if (
      path === window.location.pathname &&
      isFocusUnclaimed(document.activeElement, document.body, [])
    ) {
      statusRef.current?.focus();
    }
  }, []);

  const [fields, setFields] = useState<ComposerFields>(() => ({ ...data.initial }));
  const [extraAccounts, setExtraAccounts] = useState<string[]>([]);
  const [post, setPost] = useState<ComposerPostState | null>(data.post);
  const [mediaError, setMediaError] = useState<string | null>(null);
  const [showPicker, setShowPicker] = useState(false);
  /**
   * A biblioteca do post continua montada (escondida) depois de aberta uma vez: "Fechar
   * biblioteca" com um envio ou uma importação da nuvem em andamento não perde o resultado — a
   * mídia ainda entra no post quando o worker termina (MIDIA-034, MIDIA-350).
   */
  const [pickerMounted, setPickerMounted] = useState(false);
  /**
   * Lugar, fora da biblioteca escondida, em que as importações da nuvem (e o aviso "sem
   * conexão") e o andamento e as recusas do envio de arquivos aparecem enquanto ela está
   * fechada: a falha que termina depois de fechar fica visível e é anunciada, junto da mídia do
   * post. Aberta, as listas voltam para dentro dela (um lugar só por vez).
   */
  const [cloudImportsOutlet, setCloudImportsOutlet] = useState<HTMLDivElement | null>(null);
  const [autosave, setAutosave] = useState<AutosaveStatus>({ kind: 'idle' });
  /** Um salvamento automático posterior tornou antiga a última resposta do "Salvar rascunho". */
  const [resultStale, setResultStale] = useState(false);
  const stateRef = useRef(state);
  stateRef.current = state;
  /** Muda a cada resposta do "Salvar rascunho" (ou recusa no navegador): leva o retorno e o foco para junto do botão. */
  const [feedbackTick, setFeedbackTick] = useState(0);
  /**
   * O último retorno do "Salvar rascunho" foi levado à tela (o foco estava livre). Quando não
   * foi (a pessoa voltou à legenda durante o envio), o motivo de um salvamento parado aparece
   * também no alerta fixo do topo: o retorno junto dos botões fica fora da tela.
   */
  const [feedbackOnScreen, setFeedbackOnScreen] = useState(true);
  /**
   * "Salvar rascunho" pedido com o salvamento automático em andamento: sai assim que ele
   * responder, com a versão que ele gravou (os dois com a mesma versão davam um falso 409).
   */
  const [saveQueued, setSaveQueued] = useState(false);
  /**
   * "Enviar para aprovação" pedido com um salvamento em andamento (o automático ou o do
   * botão): sai quando ele responder, com a versão que ele gravou.
   */
  const [sendQueued, setSendQueued] = useState(false);
  /** "Enviar para aprovação" recusado no navegador: formulário grande demais para a Server Action. */
  const [sendLocalError, setSendLocalError] = useState<string | null>(null);
  /** Qual botão deu o último retorno junto dos botões. */
  const [lastResponse, setLastResponse] = useState<'save' | 'send'>('save');
  const lastResponseRef = useRef(lastResponse);
  lastResponseRef.current = lastResponse;
  const savedKey = useRef(contentKey(data.initial));
  const busy = useRef(false);
  /** Hora do último salvamento automático que deu certo (mostrada junto do erro). */
  const lastSavedAt = useRef<string | null>(null);
  // Referências lidas pelo temporizador (sem reiniciar o intervalo a cada tecla).
  const fieldsRef = useRef(fields);
  fieldsRef.current = fields;
  const postRef = useRef(post);
  const blockedRef = useRef(false);
  const submittingRef = useRef(submitting);
  submittingRef.current = submitting;
  /**
   * O "Salvar rascunho" saiu e a resposta ainda não chegou. Marcado no próprio envio: o
   * `submitting` do `useActionState` só chega numa renderização posterior, e o temporizador
   * que disparasse nesse meio-tempo mandaria a mesma versão (um dos dois levaria 409).
   */
  const saveInFlight = useRef(false);
  /** O "Enviar para aprovação" saiu e a resposta ainda não chegou (o temporizador espera). */
  const sendInFlight = useRef(false);
  const sendStateRef = useRef(sendState);
  sendStateRef.current = sendState;
  /** Conteúdo no momento do "Salvar rascunho" (vira o "salvo" quando a resposta chega). */
  const submitKey = useRef<string | null>(null);

  // Resposta do "Salvar rascunho" num post em edição: situação nova, sem recarregar a tela.
  // 403/404/409 também param o salvamento automático (ele receberia a mesma recusa).
  useEffect(() => {
    if (state === null) {
      return;
    }
    saveInFlight.current = false;
    if (state.ok && state.data) {
      const saved = state.data;
      rememberSavedHere(saved.post);
      setPost(saved.post);
      postRef.current = saved.post;
      if (submitKey.current !== null) {
        savedKey.current = submitKey.current;
      }
    }
    if (!state.ok && BLOCKING_STATUSES.has(state.status)) {
      blockedRef.current = true;
      setAutosave({ kind: 'blocked', message: state.message, source: 'save' });
    }
    // O aviso "Rascunho salvo." que veio pela URL é de outro salvamento: sai do topo.
    showPageNoticeRef.current({ ok: true });
    setLastResponse('save');
    setResultStale(false);
    setFeedbackTick((tick) => tick + 1);
  }, [state]);

  // Resposta do "Enviar para aprovação" que ficou na tela: só a recusa (o sucesso leva à
  // página do post). Nada foi gravado (o envio salva e envia na mesma transação): o
  // salvamento automático continua; se o post mudou em outro lugar, ele descobre sozinho.
  useEffect(() => {
    if (sendState === null) {
      return;
    }
    sendInFlight.current = false;
    showPageNoticeRef.current({ ok: true });
    setLastResponse('send');
    setResultStale(false);
    setFeedbackTick((tick) => tick + 1);
  }, [sendState]);

  useEffect(() => {
    if (!sending) {
      sendInFlight.current = false;
    }
  }, [sending]);

  // O retorno aparece junto dos botões. Se o foco se perdeu (o "Salvar rascunho" ficou
  // desabilitado durante o envio e o largou no <body>), a tela vai até o retorno e o foco
  // volta ao botão ou, se ele continua desabilitado (salvamento parado), vai para a
  // mensagem. Quem voltou a outro controle durante o envio (continuou escrevendo na
  // legenda, abriu a biblioteca) fica onde está, sem rolar a tela: a região aria-live
  // anuncia o retorno. Tirar o foco dela perdia o que se digitava, e o Espaço seguinte
  // acionava o botão, gravando uma versão que ninguém pediu.
  useEffect(() => {
    if (feedbackTick === 0) {
      return;
    }
    const frame = requestAnimationFrame(() => {
      const region = feedbackRef.current;
      // O foco volta ao botão que deu o retorno ("Salvar rascunho" ou "Enviar para aprovação").
      const button =
        lastResponseRef.current === 'send' ? sendButtonRef.current : saveButtonRef.current;
      if (
        region === null ||
        !isFocusUnclaimed<Node>(document.activeElement, document.body, [
          saveButtonRef.current,
          sendButtonRef.current,
          region,
        ])
      ) {
        setFeedbackOnScreen(false);
        return;
      }
      setFeedbackOnScreen(true);
      region.scrollIntoView({ block: 'nearest' });
      if (button !== null && button.getAttribute('aria-disabled') !== 'true') {
        button.focus({ preventScroll: true });
      } else {
        region.focus({ preventScroll: true });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [feedbackTick]);

  // O envio sai só depois da renderização com a resposta do salvamento automático: o campo
  // oculto da versão já tem a que ele gravou. Se ele descobriu um bloqueio (409, 403, 404),
  // nada sai e o motivo aparece junto do botão, como na resposta do próprio botão.
  useEffect(() => {
    if (!saveQueued || autosave.kind === 'saving') {
      return;
    }
    setSaveQueued(false);
    if (autosave.kind === 'blocked') {
      setResultStale(false);
      setFeedbackTick((tick) => tick + 1);
      return;
    }
    formRef.current?.requestSubmit(saveButtonRef.current);
  }, [saveQueued, autosave]);

  // O envio para aprovação que esperava um salvamento sai com o que ele gravou. Montado à
  // mão (não por `requestSubmit`): a resposta do "Salvar rascunho" só chega ao campo oculto
  // da versão numa renderização posterior, e o envio com a versão antiga levaria 409.
  useEffect(() => {
    if (!sendQueued || autosave.kind === 'saving' || saveQueued || submitting) {
      return;
    }
    setSendQueued(false);
    const form = formRef.current;
    if (autosave.kind === 'blocked' || form === null) {
      setLastResponse('save');
      setResultStale(false);
      setFeedbackTick((tick) => tick + 1);
      return;
    }
    const formData = new FormData(form);
    const saved = postRef.current;
    formData.set(POST_FORM_FIELDS.postUlid, saved?.ulid ?? '');
    formData.set(POST_FORM_FIELDS.expectedVersion, saved === null ? '' : String(saved.version));
    formData.set(
      POST_FORM_FIELDS.expectedLockVersion,
      saved === null ? '' : String(saved.lockVersion),
    );
    formData.set(APPROVAL_FORM_FIELDS.expectedStatus, saved?.status ?? '');
    if (exceedsServerActionBodyLimit(formData.entries(), sendStateRef.current)) {
      setLastResponse('send');
      setSendLocalError(FORM_TOO_LARGE_MESSAGE);
      setResultStale(false);
      setFeedbackTick((tick) => tick + 1);
      return;
    }
    setSendLocalError(null);
    sendInFlight.current = true;
    startTransition(() => sendAction(formData));
  }, [sendQueued, autosave, saveQueued, submitting, sendAction]);

  // Resposta que não chegou ao efeito acima (o envio terminou sem estado novo): libera o temporizador.
  useEffect(() => {
    if (!submitting) {
      saveInFlight.current = false;
    }
  }, [submitting]);

  // Depois de remover ou mover uma mídia pelos botões, o foco não pode cair no <body>.
  useEffect(() => {
    const selector = pendingMediaFocus.current;
    if (selector === null) {
      return;
    }
    pendingMediaFocus.current = null;
    const target =
      selector === 'picker'
        ? pickerButtonRef.current
        : mediaListRef.current?.querySelector<HTMLButtonElement>(selector);
    target?.focus();
  });

  const set = useCallback(<K extends keyof ComposerFields>(key: K, value: ComposerFields[K]) => {
    setFields((current) => ({ ...current, [key]: value }));
  }, []);

  const account = data.accounts.find((item) => item.ulid === fields.socialAccount) ?? null;
  const counters = captionCounters(fields.caption);
  const max = PostType.maxMediaItems(fields.type);
  const selectedUlids = useMemo(() => fields.media.map((item) => item.ulid), [fields.media]);
  // Data gravada: o mesmo texto no campo vale ela (horário repetido do fim do horário de verão).
  const currentScheduledAt =
    post?.scheduledAtIso === null || post?.scheduledAtIso === undefined
      ? null
      : new Date(post.scheduledAtIso);
  // Publicação automática desligada (Fase 1, ARQUITETURA §34): sem conta exigida, sem "Conta"
  // nem "Publicar também em" na tela, e a data é a "Data planejada".
  const automatic = data.instagramEnabled;
  const blockers = composerBlockingIssues({
    type: fields.type,
    media: fields.media,
    account,
    clientHasAccounts: data.accounts.length > 0,
    caption: fields.caption,
    scheduledAt: fields.scheduledAt,
    currentScheduledAt,
    timeZone: data.client.timeZone,
    now: new Date(),
    instagramEnabled: automatic,
  });
  const warnings = composerWarnings({
    type: fields.type,
    media: fields.media,
    account,
    instagramEnabled: automatic,
  });
  const hint = scheduleHint(fields.scheduledAt, data.client.timeZone, currentScheduledAt);
  const bestHours = !automatic || account === null ? null : (data.bestHours[account.ulid] ?? null);
  const approved =
    post !== null && (post.status === PostStatus.Approved || post.status === PostStatus.Scheduled);
  const extraOptions = data.accounts.filter((item) => item.ulid !== fields.socialAccount);
  const showExtra = automatic && startedNew && data.accounts.length > 1;

  // Escolher na biblioteca ou "✕": entra no fim (até o máximo do tipo) ou sai (POSTS-068).
  const toggleMedia = useCallback((item: ComposerMedia) => {
    const current = fieldsRef.current;
    if (current.media.some((media) => media.ulid === item.ulid)) {
      setMediaError(null);
      setFields({ ...current, media: current.media.filter((media) => media.ulid !== item.ulid) });
      return;
    }
    if (current.media.length >= PostType.maxMediaItems(current.type)) {
      setMediaError(mediaLimitMessage(current.type));
      return;
    }
    setMediaError(null);
    const next = { ...current, media: [...current.media, item] };
    fieldsRef.current = next;
    setFields(next);
  }, []);

  // Salvamento automático: a cada 20 s, só com mudança desde o último salvamento.
  useEffect(() => {
    const timer = setInterval(() => {
      const form = formRef.current;
      if (
        form === null ||
        busy.current ||
        saveInFlight.current ||
        submittingRef.current ||
        sendInFlight.current
      ) {
        return;
      }
      const key = contentKey(fieldsRef.current);
      if (key === savedKey.current || blockedRef.current) {
        return;
      }
      if (postRef.current === null && isComposerEmpty(fieldsRef.current)) {
        return;
      }
      const formData = new FormData(form);
      formData.delete(POST_FORM_FIELDS.extraAccounts);
      if (exceedsServerActionBodyLimit(formData.entries())) {
        setAutosave({
          kind: 'error',
          message: FORM_TOO_LARGE_MESSAGE,
          lastSavedAt: lastSavedAt.current,
        });
        return;
      }
      busy.current = true;
      setAutosave({ kind: 'saving' });
      callActionSafely(() => autosalvarPost(formData), AUTOSAVE_CONNECTION_MESSAGES)
        .then((result) => {
          // Livre antes de a tela mudar: um "Salvar rascunho" que esperava por este salvamento
          // (`saveQueued`) sai na renderização com a resposta e não pode encontrar `busy` ligado.
          busy.current = false;
          if (result.ok || stateRef.current?.ok === true) {
            setResultStale(true);
          }
          if (result.ok && result.data) {
            const saved = result.data;
            rememberSavedHere(saved.post);
            savedKey.current = key;
            setPost(saved.post);
            lastSavedAt.current = saved.savedAtLabel;
            setAutosave({ kind: 'saved', at: saved.savedAtLabel });
            if (postRef.current === null && window.location.pathname !== saved.editUrl) {
              // Recarregar abre a edição deste post, em vez de um composer novo.
              window.history.replaceState(null, '', saved.editUrl);
            }
            postRef.current = saved.post;
            return;
          }
          // Erro de campo: a mensagem do campo (o salvamento automático não marca os campos).
          const message = result.ok
            ? ''
            : (Object.values(result.errors).flat()[0] ?? result.message);
          const status = result.ok ? 200 : result.status;
          if (BLOCKING_STATUSES.has(status)) {
            blockedRef.current = true;
            setAutosave({ kind: 'blocked', message, source: 'autosave' });
          } else {
            setAutosave({ kind: 'error', message, lastSavedAt: lastSavedAt.current });
          }
        })
        .catch(() => {
          busy.current = false;
          setAutosave({
            kind: 'error',
            message:
              'Sem conexão com o servidor. Continue escrevendo: tentamos de novo em 20 segundos.',
            lastSavedAt: lastSavedAt.current,
          });
        })
        .finally(() => {
          busy.current = false;
        });
    }, AUTOSAVE_EVERY_MS);
    return () => clearInterval(timer);
  }, []);

  // Erros de campo da última resposta (do "Salvar rascunho" ou do "Enviar para aprovação";
  // a recusa por bloqueios não marca campo: a lista vem junto dos botões).
  const responseState = lastResponse === 'send' ? sendState : state;
  const errors = (field: string) =>
    resultStale ||
    (responseState !== null && !responseState.ok && responseState.errors.blockers !== undefined)
      ? undefined
      : fieldErrors(responseState, field);
  const dateReadOnly = !data.permissions.canSchedule;
  const F = POST_FORM_FIELDS;
  const feedback = saveFeedback({
    state: responseState,
    localError: lastResponse === 'send' ? sendLocalError : guard.error,
    stale: resultStale,
    autosave,
    fields: Object.values(F),
  });
  const mediaFieldError = mediaError ?? errors(F.media)?.[0];
  const sendUnavailable =
    !data.permissions.canRequestApproval || blockers.length > 0 || autosave.kind === 'blocked';
  const sendNote = !data.permissions.canRequestApproval
    ? COMPOSER_MESSAGES.creatorCannotSend
    : blockers.length > 0
      ? COMPOSER_MESSAGES.sendBlocked
      : autosave.kind === 'blocked'
        ? null
        : COMPOSER_MESSAGES.sendSavesFirst;

  const removeMedia = (item: ComposerMedia, index: number) => {
    const remaining = fields.media.length - 1;
    const next = fields.media[index + 1] ?? fields.media[index - 1];
    pendingMediaFocus.current =
      remaining === 0 || next === undefined ? 'picker' : `[data-media-remove="${next.ulid}"]`;
    toggleMedia(item);
  };

  const moveMedia = (item: ComposerMedia, index: number, to: number) => {
    // O foco fica na seta clicada, que acompanha a mídia: o React pode reinserir o item na
    // lista (e o navegador tira o foco do que é reinserido). Na ponta ela continua focável,
    // indisponível (`aria-disabled`), em vez de largar o foco no <body>.
    const direction = to < index ? 'left' : 'right';
    pendingMediaFocus.current = `[data-media-move="${direction}"][data-media-ulid="${item.ulid}"]`;
    set('media', moveMediaItem(fields.media, index, to));
  };

  // "Enviar para aprovação" (POSTS-075 a POSTS-077): com um salvamento em andamento, espera
  // a resposta dele (`sendQueued`); senão sai com o formulário, pelo `formAction` do botão.
  const submitForApproval = (event: FormEvent<HTMLFormElement>, submitter: HTMLElement) => {
    if (busy.current || saveInFlight.current || submittingRef.current || saveQueued) {
      event.preventDefault();
      setSendLocalError(null);
      setSendQueued(true);
      return;
    }
    if (sendInFlight.current) {
      event.preventDefault();
      return;
    }
    const formData = new FormData(event.currentTarget, submitter);
    if (exceedsServerActionBodyLimit(formData.entries(), sendState)) {
      event.preventDefault();
      setSendLocalError(FORM_TOO_LARGE_MESSAGE);
      setLastResponse('send');
      setResultStale(false);
      setFeedbackTick((tick) => tick + 1);
      return;
    }
    setSendLocalError(null);
    sendInFlight.current = true;
  };

  return (
    <>
      {post === null && clientPicker !== undefined && <div className="mb-4">{clientPicker}</div>}
      <form
        ref={formRef}
        action={formAction}
        onSubmit={(event) => {
          const submitter = (event.nativeEvent as SubmitEvent).submitter ?? null;
          if (submitter !== null && submitter === sendButtonRef.current) {
            submitForApproval(event, submitter);
            return;
          }
          if (sendInFlight.current || sendQueued) {
            // O envio para aprovação já salva o que está na tela.
            event.preventDefault();
            return;
          }
          if (busy.current) {
            // O salvamento automático já saiu (o temporizador pode ter disparado no mesmo
            // instante do clique, antes de a tela mudar): o "Salvar rascunho" espera a
            // resposta dele e sai em seguida.
            event.preventDefault();
            setSaveQueued(true);
            return;
          }
          submitKey.current = contentKey(fieldsRef.current);
          guard.onSubmit(event);
          if (event.defaultPrevented) {
            // Recusado no navegador (grande demais): a explicação vai para junto do botão.
            setLastResponse('save');
            setResultStale(false);
            setFeedbackTick((tick) => tick + 1);
            return;
          }
          saveInFlight.current = true;
        }}
        // Sem envio implícito: o Enter num campo de linha única ("Agendar para" ou "Data
        // planejada", as caixas
        // de "Publicar também em") não é o "Salvar rascunho", que sai só do botão (como no
        // Laravel, onde o composer não era formulário).
        onKeyDown={preventImplicitSubmit}
        className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_380px]"
        noValidate
      >
        <input type="hidden" name={F.clientUlid} value={data.client.ulid} />
        <input type="hidden" name={F.postUlid} value={post?.ulid ?? ''} />
        <input type="hidden" name={F.expectedVersion} value={post?.version ?? ''} />
        {/* Token de concorrência: qualquer gravação do post depois desta resposta (outra aba, o
            envio, a decisão do cliente, o calendário) faz o salvamento seguinte receber 409. */}
        <input type="hidden" name={F.expectedLockVersion} value={post?.lockVersion ?? ''} />
        {/* Situação que a tela mostra: um segundo envio (ou de uma aba antiga) recebe 409. */}
        <input
          type="hidden"
          name={APPROVAL_FORM_FIELDS.expectedStatus}
          value={post?.status ?? ''}
        />
        {fields.media.map((item) => (
          <input key={item.ulid} type="hidden" name={F.media} value={item.ulid} />
        ))}

        <div className="min-w-0 space-y-4">
          {post !== null && <StatusLine post={post} ref={statusRef} />}

          {approved && <Alert type="info">{COMPOSER_MESSAGES.approvedEdit}</Alert>}
          {post?.status === PostStatus.AwaitingClient && (
            <Alert type="info" data-testid="awaiting-client-edit">
              {COMPOSER_MESSAGES.awaitingClientEdit}
            </Alert>
          )}
          {data.removedMediaCount > 0 && (
            <Alert type="info">
              {data.removedMediaCount === 1
                ? 'Uma mídia deste post foi excluída da biblioteca e saiu da seleção. Escolha outra se precisar.'
                : `${data.removedMediaCount} mídias deste post foram excluídas da biblioteca e saíram da seleção. Escolha outras se precisar.`}
            </Alert>
          )}
          {autosave.kind === 'blocked' && (autosave.source === 'autosave' || !feedbackOnScreen) && (
            // Quem escreve no meio do composer (na legenda, com o retorno dos botões fora da
            // tela) vê por que parou: o alerta acompanha a rolagem, logo abaixo do cabeçalho.
            // O anúncio para leitor de tela sai uma vez só, pela região junto dos botões.
            <Alert
              type="error"
              live={false}
              className="sticky top-16 z-10 shadow-md lg:top-4"
              data-testid="autosave-blocked"
            >
              {autosave.message}
            </Alert>
          )}

          {blockers.length > 0 && (
            <div
              className="rounded-lg border border-rose-200 bg-rose-50 p-4 text-sm dark:border-rose-900 dark:bg-rose-950/60"
              data-testid="blocking-issues"
            >
              <p className="font-semibold text-rose-800 dark:text-rose-200">
                {COMPOSER_MESSAGES.blockingTitle}
              </p>
              <ul className="mt-2 space-y-1 text-rose-700 [overflow-wrap:anywhere] dark:text-rose-300">
                {blockers.map((issue) => (
                  <li key={issue}>· {issue}</li>
                ))}
              </ul>
            </div>
          )}
          {warnings.map((warning) => (
            <Alert key={warning} type="info">
              {warning}
            </Alert>
          ))}

          <section className="card p-4" aria-label={automatic ? 'Tipo e conta' : 'Tipo'}>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field id="post-type" label="Tipo" errors={errors(F.type)}>
                <Select
                  {...fieldA11y('post-type', errors(F.type))}
                  name={F.type}
                  value={fields.type}
                  onChange={(event) => set('type', event.target.value as PostType)}
                >
                  {PostType.values.map((type) => (
                    <option key={type} value={type}>
                      {PostType.label(type)}
                    </option>
                  ))}
                </Select>
              </Field>
              {automatic ? (
                <Field id="post-account" label="Conta" errors={errors(F.socialAccount)}>
                  <Select
                    {...fieldA11y('post-account', errors(F.socialAccount))}
                    name={F.socialAccount}
                    value={fields.socialAccount}
                    onChange={(event) => set('socialAccount', event.target.value)}
                  >
                    <option value="">A definir</option>
                    {data.accounts.map((item) => (
                      <option key={item.ulid} value={item.ulid}>
                        {item.label}
                      </option>
                    ))}
                  </Select>
                </Field>
              ) : (
                // Sem publicação automática a conta não aparece; a que o post já tinha (de antes
                // da Fase 1) continua gravada.
                <input type="hidden" name={F.socialAccount} value={fields.socialAccount} />
              )}
            </div>
            {automatic && data.accounts.length === 0 && (
              // O próximo passo real (PostComposer.php: "Conecte uma na página do cliente antes
              // de agendar"): o link para quem conecta, a quem pedir para quem não conecta.
              <p
                className="mt-3 text-xs text-slate-500 [overflow-wrap:anywhere] dark:text-slate-400"
                data-testid="composer-no-account"
              >
                Este cliente ainda não tem conta do Instagram conectada. Salve o rascunho agora e{' '}
                {data.permissions.canConnectInstagram ? (
                  <>
                    conecte uma na{' '}
                    <a
                      href={CLIENT_ROUTES.show(data.client.ulid)}
                      className="font-medium text-brand-700 underline underline-offset-2 dark:text-brand-300"
                    >
                      página do cliente
                    </a>{' '}
                    antes de agendar.
                  </>
                ) : (
                  'peça a quem gerencia as integrações da agência para conectar uma na página do cliente antes de agendar.'
                )}
              </p>
            )}
            {showExtra && extraOptions.length > 0 && (
              <fieldset className="mt-4">
                <legend className="label">Publicar também em</legend>
                <p className="mb-2 text-xs text-slate-500 dark:text-slate-400">
                  Cada conta recebe um post independente, com seu próprio ciclo de aprovação. Os
                  posts das contas marcadas nascem ao clicar em "Salvar rascunho", com o conteúdo
                  daquele momento.
                </p>
                <div className="flex flex-wrap gap-3">
                  {extraOptions.map((item) => (
                    <label key={item.ulid} className="flex min-w-0 items-center gap-2 text-sm">
                      <input
                        type="checkbox"
                        name={F.extraAccounts}
                        value={item.ulid}
                        checked={extraAccounts.includes(item.ulid)}
                        onChange={(event) =>
                          setExtraAccounts((current) =>
                            event.target.checked
                              ? [...current, item.ulid]
                              : current.filter((ulid) => ulid !== item.ulid),
                          )
                        }
                        className="size-4 rounded border-slate-300 accent-brand-600"
                      />
                      <span className="min-w-0 [overflow-wrap:anywhere]">{item.handle}</span>
                    </label>
                  ))}
                </div>
                <FieldError id="post-extra" messages={errors(F.extraAccounts)} />
              </fieldset>
            )}
          </section>

          <section className="card p-4" aria-labelledby="post-media-title">
            <div className="flex items-center justify-between gap-2">
              <h2 id="post-media-title" className="text-sm font-semibold">
                Mídia
              </h2>
              <span
                className="text-xs text-slate-500 dark:text-slate-400"
                data-testid="media-count"
              >
                {fields.media.length}/{max}
              </span>
            </div>
            {mediaFieldError !== undefined && mediaFieldError !== null && (
              <p
                className="mt-2 min-w-0 text-sm text-rose-600 [overflow-wrap:anywhere] dark:text-rose-400"
                role="alert"
                data-testid="media-error"
              >
                {mediaFieldError}
              </p>
            )}
            {fields.media.length > 0 && (
              <ol
                ref={mediaListRef}
                className="mt-3 grid grid-cols-3 gap-2 sm:grid-cols-5"
                aria-label="Mídias do post, na ordem"
              >
                {fields.media.map((item, index) => (
                  <li
                    key={item.ulid}
                    className="min-w-0 overflow-hidden rounded-lg border border-slate-200 dark:border-slate-700"
                    data-testid="selected-media"
                  >
                    <div className="relative aspect-square bg-slate-100 dark:bg-slate-800">
                      <MediaThumb item={item} />
                      <span className="absolute left-1 top-1 rounded bg-black/60 px-1.5 text-[10px] font-semibold text-white">
                        {index + 1}
                      </span>
                    </div>
                    <p className="sr-only">{item.filename}</p>
                    <div className="flex justify-between bg-slate-50 dark:bg-slate-800/80">
                      <button
                        type="button"
                        {...unavailableProps(index === 0, () => moveMedia(item, index, index - 1))}
                        data-media-move="left"
                        data-media-ulid={item.ulid}
                        aria-label={`Mover ${item.filename} para a esquerda`}
                        title="Mover para a esquerda"
                        className="flex flex-1 justify-center py-1.5 text-slate-700 hover:bg-slate-200 focus-visible:outline-2 focus-visible:outline-brand-600 aria-disabled:cursor-default aria-disabled:opacity-30 dark:text-slate-200 dark:hover:bg-slate-700"
                      >
                        <ArrowLeft aria-hidden="true" size={14} />
                      </button>
                      <button
                        type="button"
                        onClick={() => removeMedia(item, index)}
                        data-media-remove={item.ulid}
                        aria-label={`Remover ${item.filename}`}
                        title="Remover"
                        className="flex flex-1 justify-center py-1.5 text-rose-700 hover:bg-rose-100 focus-visible:outline-2 focus-visible:outline-brand-600 dark:text-rose-300 dark:hover:bg-rose-950"
                      >
                        <X aria-hidden="true" size={14} />
                      </button>
                      <button
                        type="button"
                        {...unavailableProps(index === fields.media.length - 1, () =>
                          moveMedia(item, index, index + 1),
                        )}
                        data-media-move="right"
                        data-media-ulid={item.ulid}
                        aria-label={`Mover ${item.filename} para a direita`}
                        title="Mover para a direita"
                        className="flex flex-1 justify-center py-1.5 text-slate-700 hover:bg-slate-200 focus-visible:outline-2 focus-visible:outline-brand-600 aria-disabled:cursor-default aria-disabled:opacity-30 dark:text-slate-200 dark:hover:bg-slate-700"
                      >
                        <ArrowRight aria-hidden="true" size={14} />
                      </button>
                    </div>
                  </li>
                ))}
              </ol>
            )}
            <Button
              ref={pickerButtonRef}
              type="button"
              variant="secondary"
              className="mt-3"
              aria-expanded={showPicker}
              aria-controls="post-media-picker"
              onClick={() => {
                setPickerMounted(true);
                setShowPicker((open) => !open);
              }}
            >
              {showPicker ? 'Fechar biblioteca' : 'Escolher da biblioteca'}
            </Button>
            <div
              ref={setCloudImportsOutlet}
              className="min-w-0"
              data-testid="post-importacoes-nuvem"
            />
            {(showPicker || pickerMounted) && (
              <div
                id="post-media-picker"
                hidden={!showPicker}
                className="mt-4 rounded-lg border border-slate-200 p-3 dark:border-slate-700"
              >
                <MediaPicker
                  clientUlid={data.client.ulid}
                  selected={selectedUlids}
                  onToggle={toggleMedia}
                  canUpload={data.permissions.canUploadMedia}
                  cloud={data.cloud}
                  cloudImportsOutlet={showPicker ? null : cloudImportsOutlet}
                />
              </div>
            )}
          </section>

          <section className="card p-4" aria-label="Texto do post">
            <Label htmlFor="post-caption">Legenda</Label>
            <Textarea
              {...fieldA11y('post-caption', errors(F.caption))}
              name={F.caption}
              rows={7}
              maxLength={POST_CAPTION_MAX}
              value={fields.caption}
              onChange={(event) => set('caption', event.target.value)}
              placeholder="Escreva a legenda. Hashtags contam; emojis também."
              className="font-normal"
            />
            <FieldError id="post-caption" messages={errors(F.caption)} />
            <div
              className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs"
              data-testid="caption-counters"
            >
              <span
                className={
                  counters.lengthOver
                    ? 'font-semibold text-rose-600 dark:text-rose-400'
                    : 'text-slate-500 dark:text-slate-400'
                }
              >
                {counters.length}/{PLATFORM_LIMITS.captionMaxChars} caracteres
              </span>
              <span
                className={
                  counters.hashtagsOver
                    ? 'font-semibold text-rose-600 dark:text-rose-400'
                    : 'text-slate-500 dark:text-slate-400'
                }
              >
                {counters.hashtags}/{PLATFORM_LIMITS.hashtagsMax} hashtags
              </span>
              <span
                className={
                  counters.mentionsOver
                    ? 'font-semibold text-rose-600 dark:text-rose-400'
                    : 'text-slate-500 dark:text-slate-400'
                }
              >
                {counters.mentions}/{PLATFORM_LIMITS.mentionsMax} menções
              </span>
              {counters.truncated && (
                <span className="text-amber-700 dark:text-amber-400">
                  corta em {PLATFORM_LIMITS.captionTruncateAt} caracteres no feed
                </span>
              )}
            </div>
            {fields.type === PostType.Story && (
              <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">
                Stories não levam legenda na publicação: o texto fica guardado só como anotação do
                post.
              </p>
            )}
            {data.hashtagSets.length > 0 && (
              <fieldset className="mt-3 flex flex-wrap gap-2">
                <legend className="sr-only">Conjuntos de hashtags</legend>
                {data.hashtagSets.map((set_) => (
                  <Button
                    key={set_.ulid}
                    type="button"
                    variant="secondary"
                    className="max-w-full px-3 py-1.5 text-xs [overflow-wrap:anywhere]"
                    title={set_.hashtags.join(' ')}
                    onClick={() => set('caption', applyHashtagSet(fields.caption, set_.hashtags))}
                  >
                    + {set_.name}
                  </Button>
                ))}
              </fieldset>
            )}
            {PostType.acceptsCaption(fields.type) ? (
              <div className="mt-5">
                <Label htmlFor="post-first-comment">Primeiro comentário</Label>
                <Textarea
                  {...fieldA11y('post-first-comment', errors(F.firstComment))}
                  name={F.firstComment}
                  rows={2}
                  maxLength={POST_FIRST_COMMENT_MAX}
                  value={fields.firstComment}
                  onChange={(event) => set('firstComment', event.target.value)}
                  placeholder="Publicado logo após o post — bom lugar para o bloco de hashtags."
                />
                <FieldError id="post-first-comment" messages={errors(F.firstComment)} />
              </div>
            ) : (
              // Story não tem primeiro comentário, mas o texto já digitado continua guardado.
              <input type="hidden" name={F.firstComment} value={fields.firstComment} />
            )}
          </section>

          <section
            className="card p-4"
            aria-label={automatic ? 'Agendamento e campanha' : 'Data planejada e campanha'}
          >
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="min-w-0">
                <Label htmlFor="post-scheduled-at">
                  {automatic ? 'Agendar para' : 'Data planejada'}
                </Label>
                <Input
                  {...fieldA11y('post-scheduled-at', errors(F.scheduledAt))}
                  type="datetime-local"
                  name={F.scheduledAt}
                  value={fields.scheduledAt}
                  readOnly={dateReadOnly}
                  aria-readonly={dateReadOnly || undefined}
                  onChange={(event) => set('scheduledAt', event.target.value)}
                  className={cn(dateReadOnly && 'bg-slate-50 dark:bg-slate-800/60')}
                />
                <FieldError id="post-scheduled-at" messages={errors(F.scheduledAt)} />
                {dateReadOnly && (
                  <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400">
                    {automatic
                      ? 'Seu papel não define a data de publicação: um gestor agenda o post.'
                      : 'Seu papel não define a data planejada: um gestor define a data do post.'}
                  </p>
                )}
                {bestHours !== null && (
                  <p
                    className={cn(
                      'mt-1.5 text-xs',
                      bestHours.sentence
                        ? 'text-emerald-700 dark:text-emerald-300'
                        : 'text-slate-500 dark:text-slate-400',
                    )}
                    data-testid="best-hours"
                  >
                    {bestHours.sentence ?? bestHours.unavailable}
                  </p>
                )}
                {hint !== null && (
                  <p
                    className="mt-1.5 text-xs text-slate-500 dark:text-slate-400"
                    data-testid="schedule-hint"
                  >
                    {hint}
                  </p>
                )}
              </div>
              <Field
                id="post-campaign"
                label="Campanha"
                errors={errors(F.campaign)}
                className="min-w-0"
              >
                <Select
                  {...fieldA11y('post-campaign', errors(F.campaign))}
                  name={F.campaign}
                  value={fields.campaign}
                  onChange={(event) => set('campaign', event.target.value)}
                >
                  <option value="">Sem campanha</option>
                  {data.campaigns.map((campaign) => (
                    <option key={campaign.ulid} value={campaign.ulid}>
                      {campaign.name}
                    </option>
                  ))}
                </Select>
              </Field>
            </div>
          </section>

          <div className="space-y-2">
            {/* Retorno do "Salvar rascunho" e motivo do salvamento parado, junto dos botões
                (no topo ficava fora da tela de quem clica). Região sempre presente para o
                leitor de tela anunciar a mudança; recebe o foco quando o botão fica desabilitado. */}
            <div
              ref={feedbackRef}
              id={SAVE_FEEDBACK_ID}
              tabIndex={-1}
              aria-live="polite"
              aria-atomic="true"
              data-testid="save-feedback"
              className="min-w-0 scroll-mt-20 scroll-mb-28 rounded-lg focus-visible:outline-2 focus-visible:outline-brand-600 lg:scroll-mb-6"
            >
              {feedback !== null && (
                <Alert
                  type={feedback.type}
                  live={false}
                  data-testid={feedback.type === 'error' ? 'form-error' : 'save-success'}
                >
                  {feedback.message}
                  {feedback.details.length > 0 && (
                    <ul className="mt-1 list-disc pl-5">
                      {feedback.details.map((detail) => (
                        <li key={detail}>{detail}</li>
                      ))}
                    </ul>
                  )}
                </Alert>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-3">
              {/* Não fica indisponível durante o salvamento automático (o clique espera por ele,
                  `saveQueued`); com o salvamento parado, continua focável (`aria-disabled`) e
                  aponta para o motivo: o foco de quem estava nele não cai no <body>. */}
              <Button
                type="submit"
                ref={saveButtonRef}
                variant="secondary"
                pending={saveQueued || submitting}
                pendingLabel="Salvando…"
                disabled={autosave.kind === 'blocked' || sending || sendQueued}
                focusableWhenDisabled
                aria-describedby={autosave.kind === 'blocked' ? SAVE_FEEDBACK_ID : undefined}
              >
                Salvar rascunho
              </Button>
              {/* Indisponível com bloqueios, com o salvamento parado ou para quem não envia
                  (criador): focável (`aria-disabled`), apontando para a explicação. */}
              <Button
                type="submit"
                ref={sendButtonRef}
                formAction={sendAction}
                pending={sending || sendQueued}
                pendingLabel="Enviando…"
                disabled={sendUnavailable}
                focusableWhenDisabled
                aria-describedby={
                  autosave.kind === 'blocked'
                    ? SAVE_FEEDBACK_ID
                    : sendNote === null
                      ? undefined
                      : SEND_NOTE_ID
                }
                data-testid="send-for-approval"
              >
                Enviar para aprovação
              </Button>
              {/* Item próprio do flex, com min-w-0: a mensagem pode trazer um nome de arquivo
                  sem espaço, que alargaria a tela a 390 px e cobriria os botões. */}
              <span
                className="min-w-0 text-xs text-slate-500 [overflow-wrap:anywhere] dark:text-slate-400"
                aria-live="polite"
                data-testid="autosave-status"
              >
                {autosave.kind === 'saving' && 'salvando…'}
                {autosave.kind === 'saved' && `salvo automaticamente às ${autosave.at}`}
                {autosave.kind === 'error' &&
                  `Não foi possível salvar automaticamente: ${autosave.message}${
                    autosave.lastSavedAt === null
                      ? ''
                      : ` O último salvamento foi às ${autosave.lastSavedAt}.`
                  }`}
                {autosave.kind === 'blocked' && COMPOSER_MESSAGES.autosaveStopped}
              </span>
            </div>
            {sendNote !== null && (
              <p
                id={SEND_NOTE_ID}
                className="text-xs text-slate-500 dark:text-slate-400"
                data-testid="send-note"
              >
                {sendNote}
              </p>
            )}
          </div>
        </div>

        <aside className="min-w-0 lg:sticky lg:top-6 lg:self-start" aria-label="Como vai aparecer">
          <p className="mb-3 text-xs font-medium uppercase tracking-wide text-slate-500 dark:text-slate-400">
            Como vai aparecer
          </p>
          <InstagramPreview
            type={fields.type}
            account={account}
            media={fields.media}
            caption={fields.caption}
          />
        </aside>
      </form>
    </>
  );
}
