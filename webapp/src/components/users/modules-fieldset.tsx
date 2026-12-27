'use client';

import { useId, useState } from 'react';
import { errorId, FieldError } from '@/components/ui/form';
import type { ModuleRow } from '@/server/modules/users/module-edit';
import type { AppModule } from '@/shared/enums';
import { joinLabels } from '@/shared/rules/modules';
import { MODULES_TEXT, type ModulesMode } from '@/shared/schemas/users';

export interface ModulesFieldsetProps {
  /** Rótulo do grupo (`legend`): "Módulos de {nome}" na página, "Módulos" no convite. */
  legend: string;
  rows: readonly ModuleRow[];
  /** Nome do campo do modo: `mode` na página, `modulesMode` no convite. */
  modeName: string;
  initialMode: ModulesMode;
  /** Caixas marcadas ao montar (padrão: as marcadas em `rows`). */
  initialChecked?: readonly AppModule[] | null;
  /** Rótulo da primeira opção (padrão: "Todos os módulos que o papel permite"). */
  allLabel?: string;
  /** Quem edita tem todo o teto do papel: senão a primeira opção fica travada, com o motivo. */
  canChooseAll: boolean;
  errors?: readonly string[];
}

/** Caixa travada pelo papel ou por quem edita (não muda com as outras caixas). */
function lockedByRule(row: ModuleRow): boolean {
  return row.state === 'fora-do-papel' || row.state === 'autor-nao-tem';
}

/**
 * Escolha dos módulos (ESPEC-FASE-5, P.5; trilha P2): "Todos os módulos que o papel permite" ou
 * "Escolher módulos", que mostra uma caixa por módulo (rótulo do público certo e uma linha de
 * descrição). Caixa travada diz o motivo por `aria-describedby` (fora do papel, quem edita não tem,
 * ou "Precisa de …"); desmarcar Calendário e posts desmarca o que depende dele e avisa numa região
 * viva. Caixa travada e marcada (módulo que quem edita não tem) vai num campo oculto: continua
 * gravada como estava. Alvos de 44 px; nada passa da largura em 320 px.
 */
export function ModulesFieldset({
  legend,
  rows,
  modeName,
  initialMode,
  initialChecked = null,
  allLabel = MODULES_TEXT.modeAll,
  canChooseAll,
  errors,
}: ModulesFieldsetProps) {
  const baseId = useId();
  const id = (suffix: string) => `${baseId}-${suffix}`;
  const fieldId = id('modulos');
  const [mode, setMode] = useState<ModulesMode>(
    initialMode === 'all' && !canChooseAll ? 'custom' : initialMode,
  );
  const [checked, setChecked] = useState<ReadonlySet<AppModule>>(
    () => new Set(initialChecked ?? rows.filter((row) => row.checked).map((row) => row.key)),
  );
  const [notice, setNotice] = useState('');
  const labelOf = (key: AppModule) => rows.find((row) => row.key === key)?.label ?? key;
  const invalid = errors !== undefined && errors.length > 0;

  function toggle(row: ModuleRow, on: boolean) {
    const next = new Set(checked);
    setNotice('');
    if (on) {
      next.add(row.key);
      setChecked(next);
      return;
    }
    next.delete(row.key);
    const dependents = rows.filter(
      (other) => other.requires.includes(row.key) && next.has(other.key) && !lockedByRule(other),
    );
    for (const dependent of dependents) {
      next.delete(dependent.key);
    }
    setChecked(next);
    if (dependents.length > 0) {
      setNotice(
        MODULES_TEXT.dependentsCleared(
          row.label,
          dependents.map((dependent) => dependent.label),
        ),
      );
    }
  }

  // A opção escolhida carrega o erro do grupo: na recusa, o foco vai a ela e o leitor de tela lê o
  // erro junto (`field-error-focus.ts`).
  const radioA11y = (value: ModulesMode) =>
    invalid && mode === value
      ? ({ 'aria-invalid': true, 'aria-describedby': errorId(fieldId) } as const)
      : {};

  return (
    <fieldset className="min-w-0" aria-describedby={invalid ? errorId(fieldId) : undefined}>
      <legend className="label">{legend}</legend>
      <div className="mt-1 flex flex-col">
        <label className="flex min-h-11 items-center gap-2 text-sm">
          <input
            type="radio"
            name={modeName}
            value="all"
            className="size-4 shrink-0"
            checked={mode === 'all'}
            disabled={!canChooseAll}
            aria-describedby={canChooseAll ? undefined : id('todos-motivo')}
            onChange={() => {
              setMode('all');
              setNotice('');
            }}
            {...radioA11y('all')}
          />
          <span className="min-w-0 [overflow-wrap:anywhere]">{allLabel}</span>
        </label>
        {!canChooseAll && (
          <p
            id={id('todos-motivo')}
            className="mb-1 ml-6 text-xs text-slate-600 dark:text-slate-300"
          >
            {MODULES_TEXT.allDisabled}
          </p>
        )}
        <label className="flex min-h-11 items-center gap-2 text-sm">
          <input
            type="radio"
            name={modeName}
            value="custom"
            className="size-4 shrink-0"
            checked={mode === 'custom'}
            onChange={() => setMode('custom')}
            {...radioA11y('custom')}
          />
          <span id={id('escolher')} className="min-w-0 [overflow-wrap:anywhere]">
            {MODULES_TEXT.modeCustom}
          </span>
        </label>
      </div>
      {mode === 'custom' && (
        // As caixas formam um grupo com o nome da opção que as mostra ("Escolher módulos").
        <fieldset className="mt-2 min-w-0" aria-labelledby={id('escolher')}>
          {/* Rascunho das caixas para a borda de conexão (o rascunho guarda um valor por nome). */}
          <input type="hidden" name="modulesDraft" value={[...checked].join(',')} />
          <ul className="grid gap-1 sm:grid-cols-2">
            {rows.map((row) => {
              const isChecked = checked.has(row.key);
              const missing = row.requires.filter((key) => !checked.has(key));
              const ruled = lockedByRule(row);
              const locked = ruled || missing.length > 0;
              const reason = ruled
                ? row.reason
                : missing.length > 0
                  ? MODULES_TEXT.requires(joinLabels(missing.map(labelOf)))
                  : null;
              const inputId = id(`caixa-${row.key}`);
              const describedBy = [
                id(`descricao-${row.key}`),
                reason ? id(`motivo-${row.key}`) : null,
              ]
                .filter(Boolean)
                .join(' ');
              return (
                <li key={row.key} className="min-w-0" data-testid="module-option">
                  <label
                    htmlFor={inputId}
                    className="flex min-h-11 items-start gap-3 py-1.5 text-sm"
                  >
                    <input
                      id={inputId}
                      type="checkbox"
                      name="modules"
                      value={row.key}
                      className="mt-0.5 size-4 shrink-0 rounded border-slate-300 accent-brand-600 focus-visible:outline-brand-600"
                      checked={isChecked}
                      disabled={locked}
                      aria-labelledby={id(`nome-${row.key}`)}
                      aria-describedby={describedBy}
                      onChange={(event) => toggle(row, event.currentTarget.checked)}
                    />
                    <span className="min-w-0 [overflow-wrap:anywhere]">
                      {/* O nome da caixa é só o rótulo; descrição e motivo vão como descrição. */}
                      <span
                        id={id(`nome-${row.key}`)}
                        className="block font-medium text-slate-800 dark:text-slate-100"
                      >
                        {row.label}
                      </span>
                      <span
                        id={id(`descricao-${row.key}`)}
                        className="block text-xs text-slate-600 dark:text-slate-300"
                      >
                        {row.description}
                      </span>
                      {reason !== null && (
                        <span
                          id={id(`motivo-${row.key}`)}
                          className="mt-0.5 block text-xs font-medium text-slate-700 dark:text-slate-200"
                        >
                          {reason}
                        </span>
                      )}
                    </span>
                  </label>
                  {locked && isChecked && <input type="hidden" name="modules" value={row.key} />}
                </li>
              );
            })}
          </ul>
        </fieldset>
      )}
      <p role="status" className="text-sm text-slate-700 dark:text-slate-200">
        {notice}
      </p>
      <FieldError id={fieldId} messages={errors} />
    </fieldset>
  );
}
