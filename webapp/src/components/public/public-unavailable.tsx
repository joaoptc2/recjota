import type { ReactNode } from 'react';
import { PublicContactButton } from './public-shell';

/**
 * Estado indisponível de uma página aberta por token (ESPEC-FASES-2-4 A.4 e A.19): o que
 * aconteceu (título), a explicação com a data quando houver ("ficou disponível até 15/03/2027") e
 * o próximo passo, com o botão **Falar com a {agência}** em destaque. `role="alert"` só quando a
 * tela inteira é o aviso (o leitor de tela anuncia ao abrir). Sem código de erro nem termo técnico.
 */
export function PublicUnavailable({
  title,
  children,
  agencyName,
  contactMessage,
  testId = 'public-unavailable',
}: {
  title: string;
  children: ReactNode;
  agencyName: string;
  contactMessage?: string;
  testId?: string;
}) {
  return (
    <section
      role="alert"
      aria-labelledby={`${testId}-titulo`}
      className="card p-6 [overflow-wrap:anywhere]"
      data-testid={testId}
    >
      <h1 id={`${testId}-titulo`} className="text-xl font-semibold tracking-tight">
        {title}
      </h1>
      <div className="mt-2 text-slate-700 dark:text-slate-300">{children}</div>
      <PublicContactButton
        agencyName={agencyName}
        message={contactMessage}
        variant="primary"
        className="mt-5 w-full sm:w-auto"
      />
    </section>
  );
}
