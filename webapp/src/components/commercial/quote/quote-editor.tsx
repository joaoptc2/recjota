'use client';

import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
import { type ReactNode, useEffect, useMemo, useRef, useState, useTransition } from 'react';
import { callActionSafely } from '@/components/feedback/action-connection';
import { focusFirstInvalidField } from '@/components/feedback/field-error-focus';
import { BrDocumentInput } from '@/components/ui/br-document-input';
import { Button } from '@/components/ui/button';
import { CopyButton } from '@/components/ui/copy-button';
import { Alert } from '@/components/ui/display';
import { Checkbox, Field, fieldA11y, Input, Select } from '@/components/ui/form';
import { WhatsAppButton } from '@/components/ui/whatsapp-button';
import type { ActionResult } from '@/server/lib/action-result';
import type {
  SavedDraftData,
  SentQuoteData,
} from '@/server/modules/commercial/agency-screen-actions';
import { BillingKind } from '@/shared/enums/billing-kind';
import { InstallmentDueKind } from '@/shared/enums/installment-due-kind';
import { InstallmentKind } from '@/shared/enums/installment-kind';
import { PaymentMethodHint } from '@/shared/enums/payment-method-hint';
import { ServiceUnit } from '@/shared/enums/service-unit';
import { QUOTE_EDITOR_MESSAGES as M } from '@/shared/rules/commercial/agency-screens';
import {
  QUOTE_CONDITION_TITLES,
  type QuoteConditionKey,
  REQUIRED_CONDITION_KEYS,
  suggestedConditions,
} from '@/shared/rules/commercial/conditions';
import {
  PAYMENT_PLAN_PRESET_LABELS,
  PAYMENT_PLAN_PRESETS,
  type PaymentPlanPreset,
} from '@/shared/rules/commercial/payment-plan';
import type { QuoteBlocker } from '@/shared/rules/commercial/quote-blockers';
import {
  blankInstallment,
  blankItem,
  type EditorCatalogItem,
  type EditorInstallment,
  type EditorItem,
  type EditorParty,
  type EditorState,
  editorBlockers,
  editorPayload,
  editorFieldId as fid,
  installmentsForPreset,
  itemFromCatalog,
  liveTotals,
  missingConditionKeys,
  sendPayload,
} from '@/shared/rules/commercial/quote-editor';
import { QUOTE_CONNECTION_MESSAGES } from '@/shared/rules/commercial/quote-screens';
import { formatBrl } from '@/shared/rules/money';
import { type Errors, SelectField, TextField } from '../document-fields';
import { QuoteDocument } from './quote-document';

interface Recipient {
  key: string;
  name: string;
  email: string;
  phone: string;
}

export interface QuoteEditorProps {
  quoteUlid: string;
  versionUlid: string;
  lockVersion: number;
  initialState: EditorState;
  catalog: readonly EditorCatalogItem[];
  contratada: { legalName: string | null; document: string | null };
  /** As pendências do rascunho salvo (o servidor). */
  savedBlockers: readonly QuoteBlocker[];
  canSend: boolean;
  nextNumber: string | null;
  /** Prévia do documento a partir do rascunho salvo (relida a cada salvamento). */
  previewHtml: string;
  quoteHref: string;
  save: (input: Record<string, unknown>) => Promise<ActionResult<SavedDraftData>>;
  send: (input: Record<string, unknown>) => Promise<ActionResult<SentQuoteData>>;
}

type Mode = 'edit' | 'review' | 'sent';

/** O campo da tela que cada pendência abre (as âncoras de `quoteSendBlockers`). */
function blockerTarget(field: string): string | null {
  if (field === 'contratada') {
    return null;
  }
  if (field === 'contratante') {
    return fid('contratante.name');
  }
  return fid(field);
}

/** Os erros do Zod do servidor nos ids da tela (condição por índice → pela chave do bloco). */
function screenErrors(errors: Readonly<Record<string, readonly string[]>>, state: EditorState) {
  const out: Record<string, string[]> = {};
  for (const [path, messages] of Object.entries(errors)) {
    if (path === '_form') {
      continue;
    }
    let target = path;
    const condition = /^conditions\.(\d+)\.(body|title)$/.exec(path);
    if (condition !== null) {
      const key = state.conditions[Number(condition[1])]?.key;
      if (key !== undefined) {
        target = condition[2] === 'title' ? `conditions.${key}.title` : `conditions.${key}`;
      }
    } else if (path.startsWith('discount')) {
      target = 'discountValue';
    } else if (path === 'contratante') {
      target = 'contratante.name';
    } else if (path === 'estimatedTaxesBps') {
      target = 'estimatedTaxes';
    }
    const id = target.startsWith('recipients') ? `r-${target.replace(/\W+/g, '-')}` : fid(target);
    out[id] = [...(out[id] ?? []), ...messages];
  }
  return out;
}

let recipientSeq = 0;
function blankRecipient(name = '', email = '', phone = ''): Recipient {
  recipientSeq += 1;
  return { key: `destinatario-${recipientSeq}`, name, email, phone };
}

function SectionTitle({ id, children }: { id: string; children: ReactNode }) {
  return (
    <h2
      id={id}
      tabIndex={-1}
      className="font-display text-lg font-semibold tracking-tight text-slate-900 outline-none focus-visible:outline-2 focus-visible:outline-offset-2 dark:text-slate-100"
    >
      {children}
    </h2>
  );
}

function enumOptions<V extends string>(enumeration: {
  values: readonly V[];
  label: (value: V) => string;
}) {
  return enumeration.values.map((value) => ({ value, label: enumeration.label(value) }));
}

/**
 * O editor do orçamento (ESPEC-FASES-2-4, G.2.2 item 3; passo C10b): título, contratante, itens
 * (do catálogo ou em branco, com grupo, cobrança, rodadas e prazo), desconto geral, plano de
 * pagamento (planos prontos ou parcelas à mão), condições em blocos e validade. Os **totais ao
 * vivo** usam a mesma função pura do servidor; o rodapé fixo mostra o total com "Salvar rascunho"
 * e "Revisar e enviar". "Revisar e enviar" salva e abre, na mesma tela, a prévia do documento, as
 * pendências (cada uma leva ao campo) e os destinatários (até 3); o envio mostra, por destinatário,
 * "Abrir WhatsApp" e "Copiar link". Erro de campo vai para o campo e recebe o foco; sem conexão,
 * nada do que foi digitado se perde.
 */
export function QuoteEditor(props: QuoteEditorProps) {
  const [state, setState] = useState<EditorState>(props.initialState);
  const [lockVersion, setLockVersion] = useState(props.lockVersion);
  const [savedBlockers, setSavedBlockers] = useState<readonly QuoteBlocker[]>(props.savedBlockers);
  const [errors, setErrors] = useState<Errors>({});
  const [general, setGeneral] = useState<{ message: string; reload: boolean } | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>('edit');
  const [catalogOpen, setCatalogOpen] = useState(false);
  const [catalogQuery, setCatalogQuery] = useState('');
  const [preset, setPreset] = useState<Exclude<PaymentPlanPreset, 'personalizado'>>('a_vista');
  const [conditionToAdd, setConditionToAdd] = useState<QuoteConditionKey | ''>('');
  const [recipients, setRecipients] = useState<Recipient[]>(() => [
    blankRecipient(
      props.initialState.contratante.representativeName || props.initialState.contratante.name,
      props.initialState.contratante.email,
      props.initialState.contratante.phone,
    ),
  ]);
  const [sent, setSent] = useState<SentQuoteData | null>(null);
  const [sendBlockers, setSendBlockers] = useState<readonly QuoteBlocker[] | null>(null);
  const [pending, startTransition] = useTransition();
  const [action, setAction] = useState<'save' | 'review' | 'send' | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const reviewHeadingRef = useRef<HTMLHeadingElement>(null);
  const sentHeadingRef = useRef<HTMLHeadingElement>(null);
  const statusRef = useRef<HTMLDivElement>(null);
  const pendingFocus = useRef<string | null>(null);

  const totals = useMemo(() => liveTotals(state), [state]);
  const localBlockers = useMemo(
    () => editorBlockers(state, props.contratada),
    [state, props.contratada],
  );
  const hasMonthly = state.items.some((item) => item.billing === 'monthly');

  // O foco acompanha a troca de modo: título da revisão; "Orçamento enviado"; de volta à edição,
  // o campo da pendência tocada.
  useEffect(() => {
    if (mode === 'review') {
      reviewHeadingRef.current?.focus();
    } else if (mode === 'sent') {
      sentHeadingRef.current?.focus();
    } else if (pendingFocus.current !== null) {
      const target = document.getElementById(pendingFocus.current);
      pendingFocus.current = null;
      target?.focus();
    }
  }, [mode]);

  // Erro de campo depois de salvar ou enviar: o foco vai ao primeiro campo recusado.
  useEffect(() => {
    if (Object.keys(errors).length > 0) {
      focusFirstInvalidField(rootRef.current);
    }
  }, [errors]);

  function update(patch: Partial<EditorState>) {
    setState((previous) => ({ ...previous, ...patch }));
  }
  function updateParty(patch: Partial<EditorParty>) {
    setState((previous) => ({ ...previous, contratante: { ...previous.contratante, ...patch } }));
  }
  function updateItem(index: number, patch: Partial<EditorItem>) {
    setState((previous) => ({
      ...previous,
      items: previous.items.map((item, position) =>
        position === index ? { ...item, ...patch } : item,
      ),
    }));
  }
  function moveItem(index: number, delta: -1 | 1) {
    setState((previous) => {
      const items = [...previous.items];
      const target = index + delta;
      if (target < 0 || target >= items.length) {
        return previous;
      }
      const [moved] = items.splice(index, 1);
      if (moved !== undefined) {
        items.splice(target, 0, moved);
      }
      return { ...previous, items };
    });
    pendingFocusAfterRender(`q-item-${index + delta}-heading`);
  }
  function removeItem(index: number) {
    const name = state.items[index]?.name.trim() || `${index + 1}`;
    setState((previous) => ({
      ...previous,
      items: previous.items.filter((_, position) => position !== index),
    }));
    setStatus(M.itemRemoved(name));
    pendingFocusAfterRender(fid('items'));
  }
  function addItem(item: EditorItem) {
    const position = state.items.length;
    setState((previous) => ({ ...previous, items: [...previous.items, item] }));
    setCatalogOpen(false);
    setCatalogQuery('');
    pendingFocusAfterRender(fid(`items.${position}.name`));
  }
  function updateInstallment(index: number, patch: Partial<EditorInstallment>) {
    setState((previous) => ({
      ...previous,
      installments: previous.installments.map((installment, position) =>
        position === index ? { ...installment, ...patch } : installment,
      ),
    }));
  }

  /** Foca um elemento depois do próximo render (ele ainda não existe ou mudou de lugar). */
  function pendingFocusAfterRender(id: string) {
    window.requestAnimationFrame(() => document.getElementById(id)?.focus());
  }

  const refs = { quoteUlid: props.quoteUlid, versionUlid: props.versionUlid, lockVersion };

  function fail(result: Extract<ActionResult<unknown>, { ok: false }>) {
    const mapped = screenErrors(result.errors, state);
    setErrors(mapped);
    setStatus(null);
    setGeneral(
      Object.keys(mapped).length > 0
        ? null
        : { message: result.message, reload: result.status === 409 },
    );
  }

  async function runSave(): Promise<boolean> {
    const result = await callActionSafely(
      () => props.save(editorPayload(state, refs)),
      QUOTE_CONNECTION_MESSAGES,
    );
    if (!result.ok) {
      fail(result);
      return false;
    }
    const data = result.data as SavedDraftData;
    setLockVersion(data.lockVersion);
    setSavedBlockers(data.blockers);
    setErrors({});
    setGeneral(null);
    setStatus(result.message ?? M.saved);
    return true;
  }

  function onSave() {
    if (pending) {
      return;
    }
    setAction('save');
    startTransition(async () => {
      await runSave();
      setAction(null);
    });
  }

  function onReview() {
    if (pending) {
      return;
    }
    setAction('review');
    startTransition(async () => {
      const ok = await runSave();
      setAction(null);
      if (ok) {
        setSendBlockers(null);
        setStatus(null);
        setMode('review');
      }
    });
  }

  function goToField(field: string) {
    const target = blockerTarget(field);
    pendingFocus.current = target;
    setMode('edit');
  }

  function onSend() {
    if (pending) {
      return;
    }
    setAction('send');
    startTransition(async () => {
      const result = await callActionSafely(
        () => props.send(sendPayload({ versionUlid: props.versionUlid, lockVersion }, recipients)),
        QUOTE_CONNECTION_MESSAGES,
      );
      setAction(null);
      if (!result.ok) {
        const recipientErrors = Object.fromEntries(
          Object.entries(result.errors).filter(([path]) => path.startsWith('recipients')),
        );
        // A trava otimista (outra aba salvou) não é pendência do orçamento: vai para o aviso geral
        // com "Recarregar a página".
        const stale = result.errors.lockVersion !== undefined;
        const blockerEntries = Object.entries(result.errors).filter(
          ([path]) => !path.startsWith('recipients') && path !== '_form' && path !== 'lockVersion',
        );
        if (result.status === 422 && blockerEntries.length > 0) {
          setSendBlockers(
            blockerEntries.map(([field, messages]) => ({
              code: 'contratante',
              field,
              message: messages[0] ?? result.message,
            })),
          );
        }
        setErrors(screenErrors(recipientErrors, state));
        setGeneral(
          Object.keys(recipientErrors).length > 0 && blockerEntries.length === 0 && !stale
            ? null
            : {
                message: stale
                  ? (result.errors.lockVersion?.[0] ?? result.message)
                  : result.message,
                reload: stale || result.status === 409,
              },
        );
        return;
      }
      setErrors({});
      setGeneral(null);
      setSent(result.data as SentQuoteData);
      setMode('sent');
    });
  }

  const reviewBlockers = sendBlockers ?? savedBlockers;

  if (mode === 'sent' && sent !== null) {
    return (
      <section className="space-y-4" aria-labelledby="orcamento-enviado" data-testid="quote-sent">
        <h2
          id="orcamento-enviado"
          ref={sentHeadingRef}
          tabIndex={-1}
          className="font-display text-xl font-semibold tracking-tight outline-none focus-visible:outline-2 focus-visible:outline-offset-2"
        >
          {M.sentTitle}
        </h2>
        <Alert type="success" role="status">
          {sent.messages.map((message) => (
            <p key={message}>{message}</p>
          ))}
        </Alert>
        <ul className="space-y-3">
          {sent.recipients.map((recipient) => (
            <li
              key={recipient.email}
              className="card space-y-2 p-4"
              data-testid="quote-sent-recipient"
            >
              <p className="font-medium [overflow-wrap:anywhere]">{recipient.name}</p>
              <p className="text-sm text-slate-600 [overflow-wrap:anywhere] dark:text-slate-300">
                {recipient.email}
              </p>
              <div className="flex flex-wrap gap-2">
                <WhatsAppButton
                  href={recipient.whatsAppUrl}
                  aria-label={M.whatsAppOf(recipient.name)}
                  testId="quote-sent-whatsapp"
                >
                  {M.openWhatsApp}
                </WhatsAppButton>
                <CopyButton
                  text={recipient.url}
                  copiedMessage={M.linkCopied}
                  aria-label={M.copyLinkOf(recipient.name)}
                  testId="quote-sent-copy"
                >
                  {M.copyLink}
                </CopyButton>
              </div>
            </li>
          ))}
        </ul>
        <a href={props.quoteHref} className="btn-primary min-h-11" data-testid="quote-sent-open">
          {M.openQuote}
        </a>
      </section>
    );
  }

  if (mode === 'review') {
    return (
      <div ref={rootRef} className="space-y-6" data-testid="quote-review">
        <section aria-labelledby="revisar-titulo" className="space-y-3">
          <h2
            id="revisar-titulo"
            ref={reviewHeadingRef}
            tabIndex={-1}
            className="font-display text-xl font-semibold tracking-tight outline-none focus-visible:outline-2 focus-visible:outline-offset-2"
          >
            {M.reviewTitle}
          </h2>
          <p className="text-sm text-slate-600 dark:text-slate-300">{M.reviewIntro}</p>
          {props.nextNumber !== null && (
            <p className="font-mono text-xs text-slate-600 dark:text-slate-300">
              {M.nextNumberHint(props.nextNumber)}
            </p>
          )}
        </section>

        <section aria-labelledby="pendencias-titulo" data-testid="quote-blockers">
          <h3 id="pendencias-titulo" className="text-base font-semibold">
            {M.blockersTitle}
          </h3>
          {reviewBlockers.length === 0 ? (
            <p className="mt-2 text-sm text-slate-700 dark:text-slate-200">{M.noBlockers}</p>
          ) : (
            <>
              <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">{M.blockersIntro}</p>
              <ul className="mt-2 space-y-2">
                {reviewBlockers.map((blocker) => (
                  <li key={`${blocker.field}-${blocker.message}`}>
                    {blockerTarget(blocker.field) === null ? (
                      <Alert type="info" live={false}>
                        {blocker.message}
                      </Alert>
                    ) : (
                      <button
                        type="button"
                        className="w-full rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-left text-sm text-amber-950 underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-100"
                        onClick={() => goToField(blocker.field)}
                      >
                        {blocker.message}
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>

        <section aria-labelledby="previa-titulo">
          <h3 id="previa-titulo" className="text-base font-semibold">
            {M.previewTitle}
          </h3>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">{M.previewNote}</p>
          <QuoteDocument html={props.previewHtml} label={M.previewTitle} />
        </section>

        <section aria-labelledby="destinatarios-titulo" className="space-y-3">
          <h3 id="destinatarios-titulo" className="text-base font-semibold">
            {M.recipientsTitle}
          </h3>
          <p className="text-sm text-slate-600 dark:text-slate-300">{M.recipientsHint}</p>
          {recipients.map((recipient, index) => {
            const base = `r-recipients-${index}`;
            const set = (patch: Partial<Recipient>) =>
              setRecipients((previous) =>
                previous.map((row, position) => (position === index ? { ...row, ...patch } : row)),
              );
            return (
              <fieldset
                key={recipient.key}
                className="card space-y-3 p-4"
                data-testid="quote-recipient"
              >
                <legend className="px-1 text-sm font-semibold">
                  {M.recipientHeading(index + 1)}
                </legend>
                <TextField
                  id={`${base}-name`}
                  label={M.recipientName}
                  value={recipient.name}
                  onChange={(name) => set({ name })}
                  errors={errors}
                  maxLength={120}
                  autoComplete="name"
                />
                <TextField
                  id={`${base}-email`}
                  label={M.recipientEmail}
                  value={recipient.email}
                  onChange={(email) => set({ email })}
                  errors={errors}
                  type="email"
                  inputMode="email"
                  maxLength={254}
                  autoComplete="email"
                />
                <TextField
                  id={`${base}-phone`}
                  label={M.recipientPhone}
                  value={recipient.phone}
                  onChange={(phone) => set({ phone })}
                  errors={errors}
                  type="tel"
                  inputMode="tel"
                  maxLength={40}
                  autoComplete="tel"
                />
                {recipients.length > 1 && (
                  <Button
                    variant="ghost"
                    className="min-h-11 px-3 text-sm"
                    onClick={() => {
                      setRecipients((previous) =>
                        previous.filter((_, position) => position !== index),
                      );
                      pendingFocusAfterRender('destinatarios-adicionar');
                    }}
                  >
                    <Trash2 aria-hidden="true" size={16} strokeWidth={1.7} />
                    {M.recipientRemove(index + 1)}
                  </Button>
                )}
              </fieldset>
            );
          })}
          {recipients.length < 3 && (
            <Button
              id="destinatarios-adicionar"
              variant="secondary"
              className="min-h-11"
              onClick={() => {
                const position = recipients.length;
                setRecipients((previous) => [...previous, blankRecipient()]);
                pendingFocusAfterRender(`r-recipients-${position}-name`);
              }}
            >
              <Plus aria-hidden="true" size={16} strokeWidth={1.7} />
              {M.recipientAdd}
            </Button>
          )}
        </section>

        {general !== null && (
          <Alert type="error" role="alert" live={false}>
            <p>{general.message}</p>
            {general.reload && (
              <Button
                variant="secondary"
                className="mt-2 min-h-11"
                onClick={() => window.location.reload()}
              >
                {M.reload}
              </Button>
            )}
          </Alert>
        )}

        <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
          <Button
            className="min-h-11"
            pending={pending && action === 'send'}
            pendingLabel={M.sending}
            disabled={!props.canSend}
            onClick={onSend}
            data-testid="quote-send"
          >
            {M.send}
          </Button>
          <Button
            variant="secondary"
            className="min-h-11"
            onClick={() => {
              setGeneral(null);
              setErrors({});
              setMode('edit');
            }}
          >
            {M.backToEdit}
          </Button>
        </div>
      </div>
    );
  }

  const catalogMatches = props.catalog.filter((entry) =>
    entry.name.toLocaleLowerCase('pt-BR').includes(catalogQuery.trim().toLocaleLowerCase('pt-BR')),
  );
  const pj = state.contratante.kind === 'cnpj';
  const blockersShown = localBlockers.length;

  return (
    <div ref={rootRef} className="space-y-8" data-testid="quote-editor">
      <section aria-labelledby={fid('general')} className="space-y-4">
        <SectionTitle id={fid('general')}>{M.sections.general}</SectionTitle>
        <TextField
          id={fid('title')}
          label={M.titleLabel}
          value={state.title}
          onChange={(title) => update({ title })}
          errors={errors}
          maxLength={160}
        />
        <TextField
          id={fid('subtitle')}
          label={M.subtitleLabel}
          value={state.subtitle}
          onChange={(subtitle) => update({ subtitle })}
          errors={errors}
          maxLength={200}
        />
      </section>

      <section aria-labelledby={fid('contratante')} className="space-y-4">
        <SectionTitle id={fid('contratante')}>{M.sections.contratante}</SectionTitle>
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium text-slate-700 dark:text-slate-200">
            {M.partyKindLabel}
          </legend>
          {/* "Empresa (CNPJ)" primeiro: a maioria dos clientes é PJ (ESPEC-FASE-5, D-D1). */}
          <div className="flex flex-col gap-2 sm:flex-row sm:gap-6">
            {(['cnpj', 'cpf'] as const).map((kind) => (
              <label key={kind} className="flex min-h-11 items-center gap-2 text-sm">
                <input
                  type="radio"
                  name="q-party-kind"
                  value={kind}
                  checked={state.contratante.kind === kind}
                  onChange={() => updateParty({ kind })}
                  className="size-4 accent-brand-600"
                />
                {M.partyKind[kind]}
              </label>
            ))}
          </div>
        </fieldset>
        <div className="grid gap-4 sm:grid-cols-2">
          <TextField
            id={fid('contratante.name')}
            label={pj ? M.partyNamePj : M.partyNamePf}
            value={state.contratante.name}
            onChange={(name) => updateParty({ name })}
            errors={errors}
            maxLength={160}
          />
          <TextField
            id={fid('contratante.tradeName')}
            label={M.partyTradeName}
            value={state.contratante.tradeName}
            onChange={(tradeName) => updateParty({ tradeName })}
            errors={errors}
            maxLength={160}
          />
          {/* CNPJ com teclado de texto (letras do CNPJ novo); CPF com teclado numérico; a
              pontuação entra ao sair do campo (ESPEC-FASE-5, D-D2). */}
          <Field
            id={fid('contratante.document')}
            label={pj ? M.partyDocumentPj : M.partyDocumentPf}
            errors={errors[fid('contratante.document')]}
          >
            <BrDocumentInput
              {...fieldA11y(fid('contratante.document'), errors[fid('contratante.document')])}
              accepts={pj ? 'cnpj' : 'cpf'}
              value={state.contratante.document}
              onValueChange={(document) => updateParty({ document })}
            />
          </Field>
          <TextField
            id={fid('contratante.cityUf')}
            label={M.partyCity}
            value={state.contratante.cityUf}
            onChange={(cityUf) => updateParty({ cityUf })}
            errors={errors}
            maxLength={80}
          />
          <TextField
            id={fid('contratante.address')}
            label={M.partyAddress}
            value={state.contratante.address}
            onChange={(address) => updateParty({ address })}
            errors={errors}
            maxLength={240}
            className="sm:col-span-2"
          />
          <TextField
            id={fid('contratante.email')}
            label={M.partyEmail}
            value={state.contratante.email}
            onChange={(email) => updateParty({ email })}
            errors={errors}
            type="email"
            inputMode="email"
            maxLength={254}
          />
          <TextField
            id={fid('contratante.phone')}
            label={M.partyPhone}
            value={state.contratante.phone}
            onChange={(phone) => updateParty({ phone })}
            errors={errors}
            type="tel"
            inputMode="tel"
            maxLength={40}
          />
          {pj && (
            <>
              <TextField
                id={fid('contratante.representativeName')}
                label={M.partyRepresentative}
                value={state.contratante.representativeName}
                onChange={(representativeName) => updateParty({ representativeName })}
                errors={errors}
                maxLength={160}
              />
              <TextField
                id={fid('contratante.representativeRole')}
                label={M.partyRepresentativeRole}
                value={state.contratante.representativeRole}
                onChange={(representativeRole) => updateParty({ representativeRole })}
                errors={errors}
                maxLength={80}
              />
            </>
          )}
        </div>
      </section>

      <section aria-labelledby={fid('items')} className="space-y-4" data-testid="quote-items">
        <SectionTitle id={fid('items')}>{M.sections.items}</SectionTitle>
        {errors[fid('items')] !== undefined && (
          <p className="text-sm text-rose-700 dark:text-rose-400">{errors[fid('items')]?.[0]}</p>
        )}
        {state.items.length === 0 && (
          <p className="text-sm text-slate-600 dark:text-slate-300">{M.itemsEmpty}</p>
        )}
        <ol className="space-y-4">
          {state.items.map((item, index) => {
            const base = `items.${index}`;
            const lineTotal = totals.lineTotals[index] ?? 0;
            const unreadable = totals.unreadableLines.includes(index);
            return (
              <li key={item.key} className="card space-y-4 p-4" data-testid="quote-item">
                <h3
                  id={`q-item-${index}-heading`}
                  tabIndex={-1}
                  className="text-base font-semibold [overflow-wrap:anywhere] outline-none focus-visible:outline-2 focus-visible:outline-offset-2"
                >
                  {M.itemHeading(index + 1, item.name)}
                </h3>
                <div className="grid gap-4 sm:grid-cols-2">
                  <TextField
                    id={fid(`${base}.name`)}
                    label={M.itemName}
                    value={item.name}
                    onChange={(name) => updateItem(index, { name })}
                    errors={errors}
                    maxLength={160}
                    className="sm:col-span-2"
                  />
                  <TextField
                    id={fid(`${base}.description`)}
                    label={M.itemDescription}
                    hint={M.itemDescriptionHint}
                    value={item.description}
                    onChange={(description) => updateItem(index, { description })}
                    errors={errors}
                    multiline
                    maxLength={2000}
                    className="sm:col-span-2"
                  />
                  <TextField
                    id={fid(`${base}.quantity`)}
                    label={M.itemQuantity}
                    hint={M.itemQuantityHint}
                    value={item.quantity}
                    onChange={(quantity) => updateItem(index, { quantity })}
                    errors={errors}
                    inputMode="decimal"
                    maxLength={14}
                  />
                  <SelectField
                    id={fid(`${base}.unit`)}
                    label={M.itemUnit}
                    value={item.unit}
                    options={enumOptions(ServiceUnit)}
                    onChange={(unit) => updateItem(index, { unit })}
                    errors={errors}
                  />
                  {item.unit === 'outro' && (
                    <TextField
                      id={fid(`${base}.unitLabel`)}
                      label={M.itemUnitLabel}
                      value={item.unitLabel}
                      onChange={(unitLabel) => updateItem(index, { unitLabel })}
                      errors={errors}
                      maxLength={40}
                    />
                  )}
                  <TextField
                    id={fid(`${base}.unitPrice`)}
                    label={M.itemPrice}
                    value={item.unitPrice}
                    onChange={(unitPrice) => updateItem(index, { unitPrice })}
                    errors={errors}
                    inputMode="decimal"
                    maxLength={20}
                  />
                  <SelectField
                    id={fid(`${base}.billing`)}
                    label={M.itemBilling}
                    value={item.billing}
                    options={enumOptions(BillingKind)}
                    onChange={(billing) => updateItem(index, { billing })}
                    errors={errors}
                  />
                  {item.billing === 'monthly' && (
                    <TextField
                      id={fid(`${base}.months`)}
                      label={M.itemMonths}
                      value={item.months}
                      onChange={(months) => updateItem(index, { months })}
                      errors={errors}
                      inputMode="numeric"
                      maxLength={3}
                    />
                  )}
                  <TextField
                    id={fid(`${base}.groupLabel`)}
                    label={M.itemGroup}
                    hint={M.itemGroupHint}
                    value={item.groupLabel}
                    onChange={(groupLabel) => updateItem(index, { groupLabel })}
                    errors={errors}
                    maxLength={80}
                  />
                  <TextField
                    id={fid(`${base}.includedRevisionRounds`)}
                    label={M.itemRounds}
                    value={item.includedRevisionRounds}
                    onChange={(includedRevisionRounds) =>
                      updateItem(index, { includedRevisionRounds })
                    }
                    errors={errors}
                    inputMode="numeric"
                    maxLength={2}
                  />
                  <TextField
                    id={fid(`${base}.deliveryBusinessDays`)}
                    label={M.itemDeadline}
                    value={item.deliveryBusinessDays}
                    onChange={(deliveryBusinessDays) => updateItem(index, { deliveryBusinessDays })}
                    errors={errors}
                    inputMode="numeric"
                    maxLength={3}
                  />
                </div>
                {item.unit === 'pacote_fotos' && (
                  <div
                    className="grid grid-cols-1 gap-3 sm:grid-cols-2"
                    data-testid="quote-item-photo-package"
                  >
                    <TextField
                      id={fid(`${base}.photosIncluded`)}
                      label="Fotos incluídas"
                      value={item.photosIncluded}
                      onChange={(photosIncluded) => updateItem(index, { photosIncluded })}
                      errors={errors}
                      inputMode="numeric"
                      maxLength={4}
                    />
                    <TextField
                      id={fid(`${base}.extraPhotoPrice`)}
                      label="Preço da foto extra (R$)"
                      hint="Vazio = este pacote não vende fotos extras."
                      value={item.extraPhotoPrice}
                      onChange={(extraPhotoPrice) => updateItem(index, { extraPhotoPrice })}
                      errors={errors}
                      inputMode="decimal"
                      maxLength={20}
                    />
                  </div>
                )}
                {item.unit === 'licenca_uso' && (
                  <p className="text-sm text-slate-600 dark:text-slate-300">{M.licenseNote}</p>
                )}
                <p
                  className="font-medium text-slate-900 dark:text-slate-100"
                  data-testid="quote-item-total"
                >
                  {item.billing === 'monthly'
                    ? M.itemTotalMonthly(formatBrl(lineTotal))
                    : M.itemTotal(formatBrl(lineTotal))}
                </p>
                {unreadable && (
                  <p className="text-sm text-amber-800 dark:text-amber-300">{M.itemUnreadable}</p>
                )}
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="ghost"
                    className="min-h-11 px-3 text-sm"
                    disabled={index === 0}
                    focusableWhenDisabled
                    aria-label={M.itemMoveUp(index + 1)}
                    onClick={() => moveItem(index, -1)}
                  >
                    <ArrowUp aria-hidden="true" size={16} strokeWidth={1.7} />
                  </Button>
                  <Button
                    variant="ghost"
                    className="min-h-11 px-3 text-sm"
                    disabled={index === state.items.length - 1}
                    focusableWhenDisabled
                    aria-label={M.itemMoveDown(index + 1)}
                    onClick={() => moveItem(index, 1)}
                  >
                    <ArrowDown aria-hidden="true" size={16} strokeWidth={1.7} />
                  </Button>
                  <Button
                    variant="ghost"
                    className="min-h-11 px-3 text-sm"
                    onClick={() => removeItem(index)}
                  >
                    <Trash2 aria-hidden="true" size={16} strokeWidth={1.7} />
                    {M.itemRemove(index + 1)}
                  </Button>
                </div>
              </li>
            );
          })}
        </ol>
        {totals.groups.some((group) => group.label !== null) && (
          <ul
            className="space-y-1 text-sm text-slate-700 dark:text-slate-200"
            data-testid="quote-groups"
          >
            {totals.groups.map((group) => (
              <li key={group.label ?? '-'} className="flex justify-between gap-4">
                <span className="[overflow-wrap:anywhere]">{group.label ?? 'Sem grupo'}</span>
                <span className="shrink-0 font-medium">
                  {formatBrl(group.onceCents)}
                  {group.monthlyCents > 0 ? ` + ${formatBrl(group.monthlyCents)}/mês` : ''}
                </span>
              </li>
            ))}
          </ul>
        )}
        <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
          <Button
            variant="secondary"
            className="min-h-11"
            aria-expanded={catalogOpen}
            aria-controls="q-catalogo"
            onClick={() => {
              setCatalogOpen((open) => !open);
              pendingFocusAfterRender('q-catalogo-busca');
            }}
            data-testid="quote-add-catalog"
          >
            <Plus aria-hidden="true" size={16} strokeWidth={1.7} />
            {M.addFromCatalog}
          </Button>
          <Button
            variant="secondary"
            className="min-h-11"
            onClick={() => addItem(blankItem())}
            data-testid="quote-add-blank"
          >
            <Plus aria-hidden="true" size={16} strokeWidth={1.7} />
            {M.addBlank}
          </Button>
        </div>
        {catalogOpen && (
          <div id="q-catalogo" className="card space-y-3 p-4" data-testid="quote-catalog">
            {props.catalog.length === 0 ? (
              <p className="text-sm text-slate-600 dark:text-slate-300">{M.catalogEmpty}</p>
            ) : (
              <>
                <Field id="q-catalogo-busca" label={M.catalogSearch}>
                  <Input
                    id="q-catalogo-busca"
                    type="search"
                    value={catalogQuery}
                    autoComplete="off"
                    onChange={(event) => setCatalogQuery(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        event.preventDefault();
                      }
                    }}
                  />
                </Field>
                {catalogMatches.length === 0 ? (
                  <p className="text-sm text-slate-600 dark:text-slate-300">{M.catalogNoMatch}</p>
                ) : (
                  <ul className="space-y-2">
                    {catalogMatches.map((entry) => (
                      <li key={entry.ulid}>
                        <button
                          type="button"
                          className="flex min-h-11 w-full flex-col items-start gap-0.5 rounded-lg border border-slate-300 px-3 py-2 text-left text-sm hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 dark:border-slate-600 dark:hover:bg-slate-800"
                          aria-label={M.catalogPick(entry.name)}
                          onClick={() => addItem(itemFromCatalog(entry))}
                        >
                          <span className="font-medium [overflow-wrap:anywhere]">{entry.name}</span>
                          <span className="text-slate-600 dark:text-slate-300">
                            {entry.defaultPriceCents === 0
                              ? M.catalogZeroPrice
                              : `${formatBrl(entry.defaultPriceCents)} · ${ServiceUnit.label(entry.unit)}`}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </>
            )}
          </div>
        )}
      </section>

      <section aria-labelledby={fid('discount')} className="space-y-4">
        <SectionTitle id={fid('discount')}>{M.sections.discount}</SectionTitle>
        <div className="grid gap-4 sm:grid-cols-2">
          <SelectField
            id={fid('discountKind')}
            label={M.discountKind}
            value={state.discountKind}
            options={(['none', 'percent', 'amount'] as const).map((value) => ({
              value,
              label: M.discountKinds[value],
            }))}
            onChange={(discountKind) => update({ discountKind, discountValue: '' })}
            errors={errors}
          />
          {state.discountKind !== 'none' && (
            <TextField
              id={fid('discountValue')}
              label={state.discountKind === 'percent' ? M.discountPercent : M.discountAmount}
              hint={M.discountHint}
              value={state.discountValue}
              onChange={(discountValue) => update({ discountValue })}
              errors={errors}
              inputMode="decimal"
              maxLength={20}
            />
          )}
        </div>
      </section>

      <section aria-labelledby={fid('installments')} className="space-y-4" data-testid="quote-plan">
        <SectionTitle id={fid('installments')}>{M.sections.plan}</SectionTitle>
        <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
          <SelectField
            id="q-plan-preset"
            label={M.planPresetLabel}
            value={preset}
            options={PAYMENT_PLAN_PRESETS.filter(
              (value): value is Exclude<PaymentPlanPreset, 'personalizado'> =>
                value !== 'personalizado',
            ).map((value) => ({ value, label: PAYMENT_PLAN_PRESET_LABELS[value] }))}
            onChange={setPreset}
            errors={errors}
            className="sm:min-w-64"
          />
          <Button
            variant="secondary"
            className="min-h-11"
            onClick={() => {
              update({ installments: installmentsForPreset(preset, totals.totalOnceCents) });
              setStatus(M.planApplied(PAYMENT_PLAN_PRESET_LABELS[preset]));
            }}
            data-testid="quote-plan-apply"
          >
            {M.planApply}
          </Button>
        </div>
        {state.installments.length === 0 && (
          <p className="text-sm text-slate-600 dark:text-slate-300">{M.planEmpty}</p>
        )}
        <ol className="space-y-4">
          {state.installments.map((installment, index) => {
            const base = `installments.${index}`;
            return (
              <li
                key={installment.key}
                className="card space-y-4 p-4"
                data-testid="quote-installment"
              >
                <h3 className="text-base font-semibold">{M.installmentHeading(index + 1)}</h3>
                <div className="grid gap-4 sm:grid-cols-2">
                  <TextField
                    id={fid(`${base}.label`)}
                    label={M.installmentLabel}
                    value={installment.label}
                    onChange={(label) => updateInstallment(index, { label })}
                    errors={errors}
                    maxLength={80}
                  />
                  <SelectField
                    id={fid(`${base}.kind`)}
                    label={M.installmentKind}
                    value={installment.kind}
                    options={enumOptions(InstallmentKind)}
                    onChange={(kind) => updateInstallment(index, { kind })}
                    errors={errors}
                  />
                  <TextField
                    id={fid(`${base}.amount`)}
                    label={M.installmentAmount}
                    value={installment.amount}
                    onChange={(amount) => updateInstallment(index, { amount })}
                    errors={errors}
                    inputMode="decimal"
                    maxLength={20}
                  />
                  <SelectField
                    id={fid(`${base}.dueKind`)}
                    label={M.installmentDueKind}
                    value={installment.dueKind}
                    options={enumOptions(InstallmentDueKind)}
                    onChange={(dueKind) => updateInstallment(index, { dueKind })}
                    errors={errors}
                  />
                  {installment.dueKind === 'days_after_acceptance' && (
                    <TextField
                      id={fid(`${base}.dueDays`)}
                      label={M.installmentDueDays}
                      value={installment.dueDays}
                      onChange={(dueDays) => updateInstallment(index, { dueDays })}
                      errors={errors}
                      inputMode="numeric"
                      maxLength={3}
                    />
                  )}
                  {installment.dueKind === 'fixed_date' && (
                    <TextField
                      id={fid(`${base}.dueDate`)}
                      label={M.installmentDueDate}
                      value={installment.dueDate}
                      onChange={(dueDate) => updateInstallment(index, { dueDate })}
                      errors={errors}
                      type="date"
                    />
                  )}
                  {installment.dueKind === 'on_delivery' && (
                    <TextField
                      id={fid(`${base}.milestoneLabel`)}
                      label={M.installmentMilestone}
                      value={installment.milestoneLabel}
                      onChange={(milestoneLabel) => updateInstallment(index, { milestoneLabel })}
                      errors={errors}
                      maxLength={80}
                    />
                  )}
                  <SelectField
                    id={fid(`${base}.methodHint`)}
                    label={M.installmentMethod}
                    value={installment.methodHint}
                    options={enumOptions(PaymentMethodHint)}
                    onChange={(methodHint) => updateInstallment(index, { methodHint })}
                    errors={errors}
                  />
                </div>
                <Button
                  variant="ghost"
                  className="min-h-11 px-3 text-sm"
                  onClick={() => {
                    setState((previous) => ({
                      ...previous,
                      installments: previous.installments.filter(
                        (_, position) => position !== index,
                      ),
                    }));
                    pendingFocusAfterRender('q-plan-add');
                  }}
                >
                  <Trash2 aria-hidden="true" size={16} strokeWidth={1.7} />
                  {M.planRemove(index + 1)}
                </Button>
              </li>
            );
          })}
        </ol>
        <Button
          id="q-plan-add"
          variant="secondary"
          className="min-h-11"
          onClick={() => {
            const position = state.installments.length;
            update({ installments: [...state.installments, blankInstallment(position + 1)] });
            pendingFocusAfterRender(fid(`installments.${position}.label`));
          }}
        >
          <Plus aria-hidden="true" size={16} strokeWidth={1.7} />
          {M.planAdd}
        </Button>
        {state.installments.length > 0 && (
          <p
            className={
              totals.planSumCents === totals.totalOnceCents
                ? 'text-sm text-slate-700 dark:text-slate-200'
                : 'text-sm font-medium text-amber-800 dark:text-amber-300'
            }
            data-testid="quote-plan-sum"
          >
            {M.planSum(formatBrl(totals.planSumCents), formatBrl(totals.totalOnceCents))}
            {totals.planSumCents === totals.totalOnceCents ? ` ${M.planMatches}` : ''}
          </p>
        )}
        {hasMonthly && (
          <TextField
            id={fid('monthlyDueDay')}
            label={M.monthlyDueDay}
            value={state.monthlyDueDay}
            onChange={(monthlyDueDay) => update({ monthlyDueDay })}
            errors={errors}
            inputMode="numeric"
            maxLength={2}
            className="sm:max-w-xs"
          />
        )}
      </section>

      <section aria-labelledby={fid('conditions')} className="space-y-4">
        <SectionTitle id={fid('conditions')}>{M.sections.conditions}</SectionTitle>
        {state.conditions.map((condition, index) => {
          const title = QUOTE_CONDITION_TITLES[condition.key];
          const optional = !REQUIRED_CONDITION_KEYS.includes(condition.key);
          return (
            <div key={condition.key} className="card space-y-3 p-4" data-testid="quote-condition">
              <TextField
                id={fid(`conditions.${condition.key}.title`)}
                label={M.conditionTitle(title)}
                value={condition.title}
                onChange={(value) =>
                  setState((previous) => ({
                    ...previous,
                    conditions: previous.conditions.map((row, position) =>
                      position === index ? { ...row, title: value } : row,
                    ),
                  }))
                }
                errors={errors}
                maxLength={80}
              />
              <TextField
                id={fid(`conditions.${condition.key}`)}
                label={M.conditionBody(title)}
                value={condition.body}
                onChange={(value) =>
                  setState((previous) => ({
                    ...previous,
                    conditions: previous.conditions.map((row, position) =>
                      position === index ? { ...row, body: value } : row,
                    ),
                  }))
                }
                errors={errors}
                multiline
                maxLength={4000}
              />
              {optional && (
                <Button
                  variant="ghost"
                  className="min-h-11 px-3 text-sm"
                  onClick={() => {
                    setState((previous) => ({
                      ...previous,
                      conditions: previous.conditions.filter((_, position) => position !== index),
                    }));
                    pendingFocusAfterRender('q-condition-add');
                  }}
                >
                  <Trash2 aria-hidden="true" size={16} strokeWidth={1.7} />
                  {M.conditionRemove(title)}
                </Button>
              )}
            </div>
          );
        })}
        {missingConditionKeys(state.conditions).length > 0 && (
          <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
            <Field id="q-condition-pick" label={M.conditionAddLabel} className="sm:min-w-64">
              <Select
                id="q-condition-pick"
                value={conditionToAdd}
                onChange={(event) =>
                  setConditionToAdd(event.target.value as QuoteConditionKey | '')
                }
              >
                <option value="">{M.newChoose}</option>
                {missingConditionKeys(state.conditions).map((key) => (
                  <option key={key} value={key}>
                    {QUOTE_CONDITION_TITLES[key]}
                  </option>
                ))}
              </Select>
            </Field>
            <Button
              id="q-condition-add"
              variant="secondary"
              className="min-h-11"
              onClick={() => {
                if (conditionToAdd === '') {
                  document.getElementById('q-condition-pick')?.focus();
                  return;
                }
                const suggested = suggestedConditions().find((row) => row.key === conditionToAdd);
                const key = conditionToAdd;
                update({
                  conditions: [
                    ...state.conditions,
                    suggested ?? { key, title: QUOTE_CONDITION_TITLES[key], body: '' },
                  ],
                });
                setConditionToAdd('');
                pendingFocusAfterRender(fid(`conditions.${key}`));
              }}
            >
              <Plus aria-hidden="true" size={16} strokeWidth={1.7} />
              {M.conditionAdd}
            </Button>
          </div>
        )}
      </section>

      <section aria-labelledby={fid('validity')} className="space-y-4">
        <SectionTitle id={fid('validity')}>{M.sections.validity}</SectionTitle>
        <div className="grid gap-4 sm:grid-cols-2">
          <TextField
            id={fid('validDays')}
            label={M.validDays}
            hint={M.validDaysHint}
            value={state.validDays}
            onChange={(validDays) => update({ validDays })}
            errors={errors}
            inputMode="numeric"
            maxLength={3}
          />
          <TextField
            id={fid('estimatedTaxes')}
            label={M.estimatedTaxes}
            hint={M.estimatedTaxesHint}
            value={state.estimatedTaxes}
            onChange={(estimatedTaxes) => update({ estimatedTaxes })}
            errors={errors}
            inputMode="decimal"
            maxLength={6}
          />
        </div>
        <div>
          <Checkbox
            id={fid('contractRequired')}
            label={M.contractRequired}
            checked={state.contractRequired}
            onChange={(event) => update({ contractRequired: event.target.checked })}
            className="min-h-11"
          />
          <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
            {M.contractRequiredHint}
          </p>
        </div>
      </section>

      <section
        className="sticky bottom-[calc(var(--spacing-bottomnav)+env(safe-area-inset-bottom))] z-20 rounded-lg border border-slate-200 bg-white/95 px-4 py-3 shadow-lg backdrop-blur lg:bottom-2 dark:border-slate-700 dark:bg-slate-900/95"
        aria-label={M.footerLabel}
        data-testid="quote-footer"
        data-quote-footer=""
      >
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <p className="eyebrow">{M.totalLabel}</p>
            <p
              className="font-display text-xl font-semibold tracking-tight text-slate-950 dark:text-slate-50"
              data-testid="quote-live-total"
            >
              {formatBrl(totals.totalOnceCents)}
              {totals.totalMonthlyCents > 0 && (
                <span className="text-base font-medium">{` + ${formatBrl(totals.totalMonthlyCents)}/mês`}</span>
              )}
            </p>
            {totals.discountTotalCents > 0 && (
              <p className="text-xs text-slate-600 dark:text-slate-400">
                {`Subtotal ${formatBrl(totals.subtotalCents)} − desconto ${formatBrl(totals.discountTotalCents)}`}
              </p>
            )}
          </div>
          <div ref={statusRef} className="min-w-0 sm:max-w-sm" aria-live="polite">
            {status !== null && general === null && (
              <p className="text-sm text-slate-700 dark:text-slate-200" data-testid="quote-status">
                {status}
              </p>
            )}
            {general === null && status === null && blockersShown > 0 && (
              <p className="text-xs text-slate-600 dark:text-slate-400">
                {blockersShown === 1
                  ? 'Falta 1 pendência para enviar.'
                  : `Faltam ${blockersShown} pendências para enviar.`}
              </p>
            )}
          </div>
          <div className="flex gap-2">
            <Button
              variant="secondary"
              className="min-h-11 flex-1 sm:flex-none"
              pending={pending && action === 'save'}
              pendingLabel={M.saving}
              onClick={onSave}
              data-testid="quote-save"
            >
              {M.save}
            </Button>
            <Button
              className="min-h-11 flex-1 sm:flex-none"
              pending={pending && action === 'review'}
              pendingLabel={M.saving}
              onClick={onReview}
              data-testid="quote-review-open"
            >
              {M.review}
            </Button>
          </div>
        </div>
        {general !== null && (
          <div className="mt-2">
            <Alert type="error" role="alert" live={false}>
              <p>{general.message}</p>
              {general.reload && (
                <Button
                  variant="secondary"
                  className="mt-2 min-h-11"
                  onClick={() => window.location.reload()}
                >
                  {M.reload}
                </Button>
              )}
            </Alert>
          </div>
        )}
      </section>
    </div>
  );
}
