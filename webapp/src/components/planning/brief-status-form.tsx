'use client';

import { type FormEvent, useId, useTransition } from 'react';
import { mudarSituacaoBriefing } from '@/app/_actions/briefs';
import { callActionSafely } from '@/components/feedback/action-connection';
import { usePageFeedback } from '@/components/feedback/page-feedback';
import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/form';
import { UNEXPECTED_CONNECTION_MESSAGE } from './messages';

/**
 * "Situação" de um briefing (`briefs.manage` no cliente): a lista com Enviado,
 * Em produção, Atendido e Arquivado e o botão "Mudar". O retorno vai para o
 * alerta do topo da página (verde no sucesso, vermelho na recusa). A troca é
 * pelo botão, não ao mudar a lista (a seta do teclado trocaria sozinha, WCAG
 * 3.2.2).
 */
export function BriefStatusForm({
  briefUlid,
  briefTitle,
  status,
  options,
}: {
  briefUlid: string;
  briefTitle: string;
  status: string;
  options: ReadonlyArray<{ value: string; label: string }>;
}) {
  const show = usePageFeedback();
  const [pending, startTransition] = useTransition();
  const id = useId();

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = String(new FormData(event.currentTarget).get('status') ?? '');
    startTransition(async () => {
      show(
        await callActionSafely(
          () => mudarSituacaoBriefing(briefUlid, value),
          UNEXPECTED_CONNECTION_MESSAGE,
        ),
      );
    });
  }

  return (
    <form onSubmit={submit} className="flex flex-wrap items-center gap-2">
      <label htmlFor={id} className="sr-only">
        Situação do briefing {briefTitle}
      </label>
      {/* Só a lista é recriada quando a situação gravada muda (o `defaultValue` passa a ser a
          nova): o botão continua montado, e o foco de quem o acionou pelo teclado fica nele (o
          formulário inteiro recriado o largava no <body>). */}
      <Select
        key={status}
        id={id}
        name="status"
        defaultValue={status}
        className="w-auto py-1.5 text-sm"
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </Select>
      <Button
        type="submit"
        variant="secondary"
        className="px-3 py-1.5 text-xs"
        pending={pending}
        pendingLabel="Mudando…"
      >
        Mudar situação
      </Button>
    </form>
  );
}
