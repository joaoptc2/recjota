'use client';

import { X } from 'lucide-react';
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Alert, type AlertType } from './display';

/**
 * Avisos passageiros (sucesso/erro de uma ação feita sem trocar de página).
 * `useToast().show('Convite enviado…', 'success')` em componente cliente;
 * `<FlashToast message=… />` mostra um aviso vindo do servidor ao montar.
 * Ficam numa região `aria-live` e somem sozinhos (erros ficam mais tempo).
 */

interface ToastItem {
  id: number;
  type: AlertType;
  message: ReactNode;
}

interface ToastApi {
  show: (message: ReactNode, type?: AlertType) => void;
  dismiss: (id: number) => void;
}

const ToastContext = createContext<ToastApi | null>(null);

export const TOAST_DURATION_MS: Record<AlertType, number> = {
  info: 6000,
  success: 6000,
  error: 12000,
};

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const nextId = useRef(1);
  const timers = useRef(new Map<number, ReturnType<typeof setTimeout>>());

  const dismiss = useCallback((id: number) => {
    setItems((current) => current.filter((item) => item.id !== id));
    const timer = timers.current.get(id);
    if (timer !== undefined) {
      clearTimeout(timer);
      timers.current.delete(id);
    }
  }, []);

  const show = useCallback(
    (message: ReactNode, type: AlertType = 'success') => {
      const id = nextId.current++;
      setItems((current) => [...current.slice(-2), { id, type, message }]);
      timers.current.set(
        id,
        setTimeout(() => dismiss(id), TOAST_DURATION_MS[type]),
      );
    },
    [dismiss],
  );

  useEffect(() => {
    const pending = timers.current;
    return () => {
      for (const timer of pending.values()) {
        clearTimeout(timer);
      }
    };
  }, []);

  const api = useMemo(() => ({ show, dismiss }), [show, dismiss]);

  return (
    <ToastContext.Provider value={api}>
      {children}
      <section
        aria-live="polite"
        aria-label="Avisos"
        className="pointer-events-none fixed inset-x-0 bottom-[calc(var(--spacing-bottomnav)+0.75rem)] z-50 flex flex-col items-center gap-2 px-4 lg:bottom-6"
      >
        {items.map((item) => (
          <div key={item.id} className="pointer-events-auto w-full max-w-md shadow-lg">
            <Alert type={item.type} className="items-start pr-2">
              <div className="flex items-start gap-2">
                <div className="min-w-0 flex-1">{item.message}</div>
                <button
                  type="button"
                  onClick={() => dismiss(item.id)}
                  className="-my-0.5 rounded p-0.5 opacity-70 hover:opacity-100"
                  aria-label="Fechar aviso"
                >
                  <X aria-hidden="true" size={16} strokeWidth={1.7} />
                </button>
              </div>
            </Alert>
          </div>
        ))}
      </section>
    </ToastContext.Provider>
  );
}

export function useToast(): ToastApi {
  const api = useContext(ToastContext);
  if (api === null) {
    throw new Error('useToast precisa estar dentro de <ToastProvider>.');
  }
  return api;
}

/** Como `useToast`, mas `null` fora do `<ToastProvider>` (componente usado também fora dele). */
export function useOptionalToast(): ToastApi | null {
  return useContext(ToastContext);
}

/** Mostra um aviso do servidor uma única vez, ao montar. */
export function FlashToast({ message, type = 'success' }: { message: string; type?: AlertType }) {
  const { show } = useToast();
  const shown = useRef(false);
  useEffect(() => {
    if (!shown.current) {
      shown.current = true;
      show(message, type);
    }
  }, [message, type, show]);
  return null;
}
