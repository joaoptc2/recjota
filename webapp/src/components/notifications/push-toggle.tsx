'use client';

import { BellRing } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { ativarAvisos, conferirAvisos, desativarAvisos } from '@/app/_actions/push';
import { callActionSafely } from '@/components/feedback/action-connection';
import { Button } from '@/components/ui/button';
import { cn } from '@/components/ui/cn';
import { PUSH_MESSAGES, PUSH_SUBSCRIPTION_EVENT } from '@/shared/rules/push';

/**
 * "Avisos neste aparelho" (Web Push do PWA; docs/ARQUITETURA.md seção 23):
 * no painel inicial da agência e no "Seu painel" do portal, o lugar que a
 * pessoa abre primeiro. A inscrição vive no navegador (service worker
 * `public/sw.js`); o servidor guarda só o endereço e as chaves, presos a quem
 * está logado. Estados explicados na própria tela: navegador sem suporte
 * (com o caminho no iPhone), permissão bloqueada (como liberar), push
 * desligado no servidor (sem chaves VAPID) e ativado/desativado. Ao abrir,
 * a inscrição do navegador que o servidor diz não ser de quem está logado é
 * cancelada no próprio navegador (aparelho compartilhado, PUSH-SESSAO).
 *
 * Foco: o botão continua montado em todos os estados — muda o texto e, sem o
 * que fazer, fica indisponível por `aria-disabled` (nunca o atributo
 * `disabled`, que largaria no `<body>` o foco de quem acabou de clicar,
 * seção 15) e aponta para a explicação com `aria-describedby`. O retorno
 * (sucesso ou erro) aparece no texto ao lado, numa região `aria-live`.
 */

type PushState = 'checking' | 'unsupported' | 'unavailable' | 'blocked' | 'off' | 'on';

const STATE_TEXT: Record<Exclude<PushState, 'unavailable'>, string> = {
  checking: PUSH_MESSAGES.checking,
  unsupported: PUSH_MESSAGES.unsupported,
  blocked: PUSH_MESSAGES.blocked,
  off: PUSH_MESSAGES.off,
  on: PUSH_MESSAGES.on,
};

/** Chave pública VAPID (base64url) no formato que o `pushManager.subscribe` aceita. */
function applicationServerKey(publicKey: string): Uint8Array<ArrayBuffer> {
  const padded = `${publicKey}${'='.repeat((4 - (publicKey.length % 4)) % 4)}`;
  const raw = atob(padded.replaceAll('-', '+').replaceAll('_', '/'));
  const bytes = new Uint8Array(new ArrayBuffer(raw.length));
  for (let index = 0; index < raw.length; index += 1) {
    bytes[index] = raw.charCodeAt(index);
  }
  return bytes;
}

/** Avisa o botão "Sair" desta página da inscrição atual (endereço) ou de que não há mais (`null`). */
function announceSubscription(endpoint: string | null): void {
  window.dispatchEvent(
    new CustomEvent<string | null>(PUSH_SUBSCRIPTION_EVENT, { detail: endpoint }),
  );
}

function supportsPush(): boolean {
  return (
    typeof window !== 'undefined' &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window
  );
}

/** A Server Action não chegou ao servidor (sem conexão): o `fetch` dela rejeita. */
function isNetworkFailure(error: unknown): boolean {
  return error instanceof TypeError;
}

async function currentRegistration(): Promise<ServiceWorkerRegistration> {
  const existing = await navigator.serviceWorker.getRegistration('/');
  if (existing !== undefined) {
    return existing;
  }
  // Em produção o service worker já foi registrado pela casca; em desenvolvimento só aqui,
  // quando a pessoa pede os avisos.
  await navigator.serviceWorker.register('/sw.js', { scope: '/' });
  return navigator.serviceWorker.ready;
}

export function PushToggle({
  publicKey,
  area,
  className,
}: {
  /** Chave pública VAPID; `null` = push desligado no servidor. */
  publicKey: string | null;
  area: 'agency' | 'portal';
  className?: string;
}) {
  const [state, setState] = useState<PushState>('checking');
  const [pending, setPending] = useState<'enable' | 'disable' | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(
    null,
  );
  const busy = useRef(false);
  const id = useId();
  const statusId = `${id}-estado`;

  useEffect(() => {
    let active = true;
    const settle = (next: PushState) => {
      if (active) setState(next);
    };
    (async () => {
      if (publicKey === null) return settle('unavailable');
      if (!supportsPush()) return settle('unsupported');
      if (Notification.permission === 'denied') return settle('blocked');
      try {
        const registration = await navigator.serviceWorker.getRegistration('/');
        const subscription = registration ? await registration.pushManager.getSubscription() : null;
        if (subscription === null) return settle('off');
        const result = await callActionSafely(
          () => conferirAvisos({ endpoint: subscription.endpoint }),
          PUSH_MESSAGES.offline,
        );
        if (result.ok && result.data?.subscribed) return settle('on');
        if (result.ok) {
          // O navegador está inscrito, mas não para quem está logado: de outra pessoa que usou
          // este aparelho, ou apagada com a sessão em que foi ativada (sair, senha redefinida,
          // sessão vencida). Cancela aqui: o aparelho para de receber os avisos de quem estava
          // antes (o próximo envio para aquela inscrição volta 410 e a linha é apagada).
          await subscription.unsubscribe().catch(() => false);
          announceSubscription(null);
        }
        settle('off');
      } catch {
        settle('off');
      }
    })();
    return () => {
      active = false;
    };
  }, [publicKey]);

  async function enable(key: string) {
    const permission =
      Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
    if (permission === 'denied') {
      setState('blocked');
      return;
    }
    if (permission !== 'granted') {
      setFeedback({ type: 'error', text: PUSH_MESSAGES.dismissed });
      return;
    }
    const registration = await currentRegistration();
    let subscription = await registration.pushManager.getSubscription();
    if (subscription === null) {
      try {
        subscription = await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: applicationServerKey(key),
        });
      } catch (error) {
        // Inscrição antiga com outra chave do servidor: cancela e faz de novo.
        if (error instanceof DOMException && error.name === 'InvalidStateError') {
          await (await registration.pushManager.getSubscription())?.unsubscribe();
          subscription = await registration.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: applicationServerKey(key),
          });
        } else {
          throw error;
        }
      }
    }
    const json = subscription.toJSON();
    const result = await callActionSafely(
      () =>
        ativarAvisos({
          endpoint: json.endpoint ?? subscription.endpoint,
          p256dh: json.keys?.p256dh,
          auth: json.keys?.auth,
          expirationTime: json.expirationTime ?? null,
        }),
      PUSH_MESSAGES.offline,
    );
    if (result.ok) {
      announceSubscription(subscription.endpoint);
      setState('on');
      setFeedback({ type: 'success', text: result.message ?? PUSH_MESSAGES.enabled });
    } else {
      setFeedback({ type: 'error', text: result.message });
    }
  }

  async function disable() {
    const registration = await navigator.serviceWorker.getRegistration('/');
    const subscription = registration ? await registration.pushManager.getSubscription() : null;
    if (subscription !== null) {
      const result = await callActionSafely(
        () => desativarAvisos({ endpoint: subscription.endpoint }),
        PUSH_MESSAGES.offline,
      );
      if (!result.ok) {
        setFeedback({ type: 'error', text: result.message });
        return;
      }
      await subscription.unsubscribe().catch(() => false);
    }
    announceSubscription(null);
    setState('off');
    setFeedback({ type: 'success', text: PUSH_MESSAGES.disabled });
  }

  async function onClick() {
    if (busy.current || publicKey === null) return;
    const action = state === 'on' ? 'disable' : 'enable';
    busy.current = true;
    setPending(action);
    setFeedback(null);
    try {
      if (action === 'enable') {
        await enable(publicKey);
      } else {
        await disable();
      }
    } catch (error) {
      setFeedback({
        type: 'error',
        text: isNetworkFailure(error)
          ? PUSH_MESSAGES.offline
          : action === 'enable'
            ? PUSH_MESSAGES.failed
            : PUSH_MESSAGES.disableFailed,
      });
    } finally {
      busy.current = false;
      setPending(null);
    }
  }

  const stateText =
    state === 'unavailable'
      ? area === 'portal'
        ? PUSH_MESSAGES.unavailablePortal
        : PUSH_MESSAGES.unavailableAgency
      : STATE_TEXT[state];
  const actionable = state === 'off' || state === 'on';

  return (
    <section
      className={cn('card min-w-0 p-4', className)}
      aria-labelledby={`${id}-titulo`}
      data-testid="push-toggle"
      data-push-state={state}
    >
      <div className="flex min-w-0 items-start gap-3">
        <BellRing
          aria-hidden="true"
          size={20}
          strokeWidth={1.7}
          className="mt-0.5 shrink-0 text-slate-500 dark:text-slate-400"
        />
        <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
          <h2 id={`${id}-titulo`} className="text-sm font-semibold">
            {PUSH_MESSAGES.title}
          </h2>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            {area === 'portal' ? PUSH_MESSAGES.portalDescription : PUSH_MESSAGES.agencyDescription}
          </p>
          <div role="status" aria-live="polite" id={statusId} className="mt-2 text-sm">
            {feedback === null ? (
              <p className="text-slate-700 dark:text-slate-300" data-testid="push-state-text">
                {stateText}
              </p>
            ) : (
              <p
                data-testid="push-feedback"
                className={
                  feedback.type === 'success'
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : 'text-rose-700 dark:text-rose-400'
                }
              >
                {feedback.text}
              </p>
            )}
          </div>
          <Button
            variant={state === 'on' ? 'secondary' : 'primary'}
            className="mt-3 px-3 py-1.5 text-sm"
            onClick={onClick}
            pending={pending !== null}
            pendingLabel={pending === 'disable' ? PUSH_MESSAGES.disabling : PUSH_MESSAGES.enabling}
            disabled={!actionable}
            focusableWhenDisabled
            aria-describedby={statusId}
          >
            {state === 'on' ? PUSH_MESSAGES.disable : PUSH_MESSAGES.enable}
          </Button>
        </div>
      </div>
    </section>
  );
}
