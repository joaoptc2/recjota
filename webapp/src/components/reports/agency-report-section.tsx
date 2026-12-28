'use client';

import { useEffect, useId, useRef, useState } from 'react';
import {
  type ConnectionProp,
  useConnectedActionState,
  withActionConnection,
} from '@/components/feedback/action-connection';
import { Alert } from '@/components/ui/display';
import { FieldError, fieldA11y, Label, Select } from '@/components/ui/form';
import { SubmitButton } from '@/components/ui/submit-button';
import type { ActionResult } from '@/server/lib/action-result';
import {
  type AgencyReportsSectionView,
  REPORT_PDF_ROUTES,
  type ReportListView,
} from '@/shared/report-view';
import { REPORT_MESSAGES, REPORT_POLL, reportPollAfterFailure } from '@/shared/rules/reports';
import { ReportList } from './report-list';

type State = ActionResult<{ list: ReportListView }> | null;

interface Notice {
  type: 'success' | 'error' | 'info';
  text: string;
}

/** O que mudou de "Gerando…" para pronto ou falho entre duas leituras da lista. */
function finishedNotice(previous: ReportListView, next: ReportListView): Notice | null {
  for (const item of next.items) {
    const before = previous.items.find((old) => old.month === item.month);
    if (before?.state !== 'generating' || item.state === 'generating') {
      continue;
    }
    return item.state === 'ready'
      ? {
          type: 'success',
          text: REPORT_MESSAGES.generated(item.label, item.sizeLabel ?? 'tamanho indisponível'),
        }
      : { type: 'error', text: REPORT_MESSAGES.failedFor(item.label) };
  }
  return null;
}

/**
 * "Relatórios em PDF" da agência (METRICAS-066, METRICAS-067, METRICAS-072, METRICAS-079,
 * METRICAS-138, METRICAS-139; ARQUITETURA §28): "Mês do PDF" (o mês corrente no fuso do cliente
 * e os 11 anteriores) + "Gerar PDF" e a lista dos 12 mais recentes. O PDF é gerado no worker: o
 * pedido volta na hora com a lista já mostrando "Gerando…", e a seção confere a lista (GET leve,
 * em JSON) a cada 2 s **só enquanto houver geração em andamento** — o equivalente do `wire:poll`,
 * que o Laravel nem precisava (o PDF saía na requisição). Quando termina, o aviso "Relatório de
 * {Mês/AAAA} gerado ({tamanho})." (ou a falha, com o que fazer) entra numa região viva educada:
 * nada muda de lugar nem rouba o foco, e o "Gerar PDF" continua montado com o foco de quem o
 * acionou. A conferência para sozinha com a sessão expirada (401) ou o cliente fora do alcance
 * (403/404), e depois de falhas seguidas demais (`reportPollAfterFailure`), sempre com o aviso do
 * que fazer. Depois do envio (pronto, já em andamento ou com erro) o "Mês do PDF" continua no mês
 * pedido. Sem conexão, o formulário volta com o mês escolhido e o aviso (borda de conexão).
 */
export const AgencyReportSection = withActionConnection(function AgencyReportSection({
  view,
  action,
  connection,
}: {
  view: AgencyReportsSectionView;
  action: (state: State, formData: FormData) => Promise<State>;
} & ConnectionProp) {
  const { state, formAction, onSubmit, draft, lostAlert } = useConnectedActionState<State>(
    connection,
    action,
    null,
  );
  const selectId = useId();
  const [list, setList] = useState<ReportListView>(view.list);
  const [notice, setNotice] = useState<Notice | null>(null);
  // O mês do último envio: o formulário do React 19 se reinicia depois da ação, e o "Mês do PDF"
  // volta a ele (não ao mês corrente).
  const [chosen, setChosen] = useState<string | null>(null);
  // Cada pedido aceito recomeça a conferência (mesmo que a lista já estivesse em andamento).
  const [pollRound, setPollRound] = useState(0);
  const [stoppedPoll, setStoppedPoll] = useState<string | null>(null);
  const pollKey = `${pollRound}:${list.pending ? 'pending' : 'idle'}`;
  const listRef = useRef(list);
  listRef.current = list;

  // A página trouxe uma lista mais nova (troca de período, volta do navegador): fica com ela.
  useEffect(() => {
    if (view.list.asOf > listRef.current.asOf) {
      setList(view.list);
    }
  }, [view.list]);

  // Retorno do "Gerar PDF": a lista nova (com o "Gerando…") e a mensagem.
  useEffect(() => {
    if (state === null) {
      return;
    }
    if (state.ok) {
      const next = state.data?.list;
      if (next !== undefined && next.asOf >= listRef.current.asOf) {
        setList(next);
      }
      setPollRound((round) => round + 1);
      setNotice({ type: 'info', text: state.message ?? '' });
    } else if (state.errors.month === undefined) {
      setNotice({ type: 'error', text: state.message });
    } else {
      setNotice(null);
    }
  }, [state]);

  // Confere a lista enquanto há geração em andamento; para sozinha quando não há, quando a
  // resposta não vai melhorar (sessão expirada, sem acesso) ou depois de falhas seguidas demais.
  useEffect(() => {
    if (!list.pending) {
      return;
    }
    let cancelled = false;
    let failures = 0;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      let status: number | null = null;
      try {
        const response = await fetch(REPORT_PDF_ROUTES.list(view.clientUlid), {
          cache: 'no-store',
          credentials: 'same-origin',
          headers: { Accept: 'application/json' },
        });
        if (!response.ok) {
          status = response.status;
          throw new Error(`HTTP ${response.status}`);
        }
        const next = (await response.json()) as ReportListView;
        if (cancelled) {
          return;
        }
        failures = 0;
        if (next.asOf > listRef.current.asOf) {
          const finished = finishedNotice(listRef.current, next);
          if (finished !== null) {
            setNotice(finished);
          }
          setList(next);
          if (!next.pending) {
            return;
          }
        }
        timer = setTimeout(tick, REPORT_POLL.intervalMs);
      } catch {
        if (cancelled) {
          return;
        }
        failures += 1;
        const step = reportPollAfterFailure(status, failures);
        if (step.notice !== null) {
          setNotice({ type: 'error', text: step.notice });
        }
        if (step.stop) {
          setStoppedPoll(pollKey);
          return;
        }
        timer = setTimeout(tick, step.delayMs);
      }
    };
    timer = setTimeout(tick, REPORT_POLL.intervalMs);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [list.pending, view.clientUlid, pollKey]);

  const monthErrors = state !== null && !state.ok ? state.errors.month : undefined;
  const selected =
    draft?.month ??
    (state !== null && !state.ok ? state.values?.month : undefined) ??
    chosen ??
    view.monthOptions[0]?.value ??
    '';

  return (
    <section
      className="card min-w-0"
      aria-labelledby="relatorios-pdf"
      data-testid="report-pdfs"
      data-pending={list.pending ? 'true' : 'false'}
      data-polling={list.pending && stoppedPoll !== pollKey ? 'on' : 'off'}
    >
      <header className="flex flex-wrap items-end justify-between gap-3 border-b border-slate-200 px-4 py-3 dark:border-slate-800">
        <h2 id="relatorios-pdf" className="text-sm font-semibold">
          {REPORT_MESSAGES.sectionTitle}
        </h2>
        {view.canGenerate && (
          <form
            action={formAction}
            onSubmit={(event) => {
              const month = new FormData(event.currentTarget).get('month');
              if (typeof month === 'string' && month !== '') {
                setChosen(month);
              }
              onSubmit(event);
            }}
            className="flex min-w-0 flex-wrap items-end gap-2"
            data-testid="report-generate-form"
          >
            <input type="hidden" name="clientUlid" value={view.clientUlid} />
            <div className="min-w-0">
              <Label htmlFor={selectId} className="text-xs">
                {REPORT_MESSAGES.monthLabel}
              </Label>
              {/* Recriado quando o mês pedido muda: o `defaultValue` passa a ser ele, e o reinício
                  do formulário depois da ação volta a ele (o botão não é recriado: o foco fica). */}
              <Select
                key={selected}
                {...fieldA11y(selectId, monthErrors)}
                name="month"
                defaultValue={selected}
                className="w-auto py-1.5 text-xs"
                required
              >
                {view.monthOptions.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </Select>
            </div>
            <SubmitButton
              className="px-3 py-1.5 text-xs"
              pendingLabel={REPORT_MESSAGES.generatePending}
              data-testid="report-generate"
            >
              {REPORT_MESSAGES.generate}
            </SubmitButton>
          </form>
        )}
      </header>
      <div className="space-y-2 px-4 empty:hidden [&:not(:empty)]:pt-3">
        <FieldError id={selectId} messages={monthErrors} />
        {lostAlert}
      </div>
      {/* Região viva sempre montada: o aviso do pedido e o do fim da geração. */}
      <div aria-live="polite" aria-atomic="true" data-testid="report-notice">
        {notice !== null && notice.text !== '' && (
          <div className="px-4 pt-3">
            <Alert type={notice.type} live={false}>
              {notice.text}
            </Alert>
          </div>
        )}
      </div>
      <ReportList list={list} emptyText={REPORT_MESSAGES.emptyAgency} />
    </section>
  );
});
