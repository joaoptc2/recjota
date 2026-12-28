'use client';

import { Component, type ReactNode, useEffect, useRef } from 'react';
import { Button } from '@/components/ui/button';
import { Alert } from '@/components/ui/display';
import { APPROVAL_MESSAGES } from '@/shared/rules/approvals';

/**
 * A Server Action do link que não chegou ao servidor (sem conexão, comum no
 * celular) faz o `useActionState` lançar o erro na renderização. Sem esta
 * borda, a tela inteira virava a página "Erro 500 … O ocorrido foi
 * registrado" (falsa nas duas afirmações). Aqui só o formulário dá lugar ao
 * aviso de conexão, que **não** afirma que nada mudou (não dá para saber se
 * o pedido chegou), com "Tentar de novo" — o texto digitado fica guardado
 * acima desta borda e volta com o formulário. O foco vai para o aviso (o
 * botão que tinha o foco sumiu com o formulário).
 */
interface State {
  failed: boolean;
}

export class ConnectionBoundary extends Component<{ children: ReactNode }, State> {
  override state: State = { failed: false };

  static getDerivedStateFromError(): State {
    return { failed: true };
  }

  override render() {
    if (this.state.failed) {
      return <ConnectionLost onRetry={() => this.setState({ failed: false })} />;
    }
    return this.props.children;
  }
}

function ConnectionLost({ onRetry }: { onRetry: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.focus({ preventScroll: false });
  }, []);
  return (
    <div
      ref={ref}
      tabIndex={-1}
      className="space-y-3 rounded-lg outline-none focus-visible:outline-2 focus-visible:outline-brand-600"
      data-testid="connection-lost"
    >
      <Alert type="error">{APPROVAL_MESSAGES.connectionLost}</Alert>
      <Button type="button" variant="secondary" onClick={onRetry}>
        Tentar de novo
      </Button>
    </div>
  );
}
