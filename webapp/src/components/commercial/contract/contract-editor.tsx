'use client';

import { useEffect, useRef, useState, useTransition } from 'react';
import { callActionSafely } from '@/components/feedback/action-connection';
import { focusFirstInvalidField } from '@/components/feedback/field-error-focus';
import { Button } from '@/components/ui/button';
import { Alert } from '@/components/ui/display';
import type { ActionResult } from '@/server/lib/action-result';
import type {
  SavedContractData,
  SentContractData,
} from '@/server/modules/commercial/agency-screen-actions';
import { CONTRACT_SCREEN_MESSAGES as M } from '@/shared/rules/commercial/agency-screens';
import {
  type ContractSignerForm,
  type ContractTermsForm,
  contractDraftPayload,
  contractFieldId,
  contractIssueFieldId,
} from '@/shared/rules/commercial/contract-editor';
import {
  type ContractTermsIssue,
  DEPOSIT_KIND_LABELS,
  DEPOSIT_KINDS,
  INTEREST_MODES,
  PENALTY_KINDS,
  TERM_KINDS,
} from '@/shared/rules/commercial/contract-terms';
import {
  LICENSE_KIND_LABELS,
  LICENSE_KINDS,
  LICENSE_MEDIA,
  LICENSE_MEDIUM_LABELS,
  LICENSE_PURPOSE_LABELS,
  LICENSE_PURPOSES,
} from '@/shared/rules/commercial/license';
import { QUOTE_CONNECTION_MESSAGES } from '@/shared/rules/commercial/quote-screens';
import { formatBrl } from '@/shared/rules/money';
import { CheckField, type Errors, SelectField, TextField } from '../document-fields';

export interface ContractEditorProps {
  contractUlid: string;
  versionUlid: string;
  lockVersion: number;
  contratanteKind: 'cpf' | 'cnpj';
  terms: ContractTermsForm;
  specialConditions: string;
  signer: ContractSignerForm;
  plan: ReadonlyArray<{ label: string; amountCents: number; due: string }>;
  hasPricedLicenseItem: boolean;
  adjustments: readonly string[];
  warnings: readonly string[];
  blockers: readonly ContractTermsIssue[];
  agencySigner: { name: string; title: string | null } | null;
  canUncheckConsumer: boolean;
  canSend: boolean;
  save: (input: Record<string, unknown>) => Promise<ActionResult<SavedContractData>>;
  send: (input: Record<string, unknown>) => Promise<ActionResult<SentContractData>>;
}

const fid = (path: string) => contractFieldId(`terms.${path}`);

function screenErrors(errors: Readonly<Record<string, readonly string[]>>): Errors {
  const out: Record<string, string[]> = {};
  for (const [path, messages] of Object.entries(errors)) {
    if (path === '_form') {
      continue;
    }
    const id = contractFieldId(path);
    out[id] = [...(out[id] ?? []), ...messages];
  }
  return out;
}

function Section({
  id,
  title,
  children,
}: {
  id: string;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section aria-labelledby={id} className="space-y-4">
      <h2
        id={id}
        tabIndex={-1}
        className="font-display text-lg font-semibold tracking-tight outline-none focus-visible:outline-2 focus-visible:outline-offset-2"
      >
        {title}
      </h2>
      {children}
    </section>
  );
}

/**
 * O editor do contrato (ESPEC-FASES-2-4, G.2.4; passo C10b): os campos de `ContractTerms` por
 * seção (escopo, peças por mês, prazos, licença, LGPD, pagamento, sinal, consumidor, vigência,
 * rescisão, foro), as condições especiais e quem assina pelo contratante. O plano de pagamento vem
 * do orçamento aceito e não muda aqui. "Salvar rascunho do contrato" mostra o que o servidor
 * ajustou sozinho (pessoa física), os avisos e as pendências (cada uma leva ao campo);
 * "Enviar para assinatura" pede a confirmação da cessão dos autores. A minuta é a contrato-v1, a
 * revisar com o advogado: a tela não promete validade de cartório.
 */
export function ContractEditor(props: ContractEditorProps) {
  const [terms, setTerms] = useState<ContractTermsForm>(props.terms);
  const [special, setSpecial] = useState(props.specialConditions);
  const [signer, setSigner] = useState<ContractSignerForm>(props.signer);
  const [lockVersion, setLockVersion] = useState(props.lockVersion);
  const [adjustments, setAdjustments] = useState(props.adjustments);
  const [warnings, setWarnings] = useState(props.warnings);
  const [blockers, setBlockers] = useState(props.blockers);
  const [errors, setErrors] = useState<Errors>({});
  const [general, setGeneral] = useState<{ message: string; reload: boolean } | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [attested, setAttested] = useState(false);
  const [pending, startTransition] = useTransition();
  const [action, setAction] = useState<'save' | 'send' | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const pf = props.contratanteKind === 'cpf';

  useEffect(() => {
    if (Object.keys(errors).length > 0) {
      focusFirstInvalidField(rootRef.current);
    }
  }, [errors]);

  type ObjectKey = {
    [K in keyof ContractTermsForm]: ContractTermsForm[K] extends object
      ? ContractTermsForm[K] extends unknown[]
        ? never
        : K
      : never;
  }[keyof ContractTermsForm];

  function patch<K extends ObjectKey>(key: K, value: Partial<ContractTermsForm[K]>) {
    setTerms((previous) => ({
      ...previous,
      [key]: { ...(previous[key] as object), ...value },
    }));
  }

  function toggle<T extends string>(list: readonly T[], value: T, on: boolean): T[] {
    return on ? [...new Set([...list, value])] : list.filter((entry) => entry !== value);
  }

  function fail(result: Extract<ActionResult<unknown>, { ok: false }>) {
    const mapped = screenErrors(result.errors);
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
      () =>
        props.save(
          contractDraftPayload({
            contractUlid: props.contractUlid,
            versionUlid: props.versionUlid,
            lockVersion,
            terms,
            specialConditions: special,
            signer,
          }),
        ),
      QUOTE_CONNECTION_MESSAGES,
    );
    if (!result.ok) {
      fail(result);
      return false;
    }
    const data = result.data as SavedContractData;
    setLockVersion(data.lockVersion);
    setAdjustments(data.adjustments);
    setWarnings(data.warnings);
    setBlockers(data.blockers);
    setErrors({});
    setGeneral(null);
    setStatus(result.message ?? null);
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

  function onSend() {
    if (pending) {
      return;
    }
    if (!attested) {
      setErrors({
        'c-authorRightsAttested': [
          'Marque a confirmação da cessão dos fotógrafos e videomakers para enviar o contrato.',
        ],
      });
      return;
    }
    setAction('send');
    startTransition(async () => {
      // Salva antes: o envio congela o rascunho gravado, não o que está na tela.
      const saved = await runSave();
      if (!saved) {
        setAction(null);
        return;
      }
      const result = await callActionSafely(
        () =>
          props.send({
            versionUlid: props.versionUlid,
            lockVersion: lockVersionRef.current,
            authorRightsAttested: true,
          }),
        QUOTE_CONNECTION_MESSAGES,
      );
      setAction(null);
      if (!result.ok) {
        fail(result);
      }
    });
  }

  // O `lockVersion` novo do salvamento logo antes do envio (o estado só muda no próximo render).
  const lockVersionRef = useRef(lockVersion);
  lockVersionRef.current = lockVersion;

  return (
    <div ref={rootRef} className="space-y-8" data-testid="contract-editor">
      <Alert type="info" live={false} data-testid="contract-legal-note">
        {M.legalNote}
      </Alert>

      <Section id={fid('scopeSummary-sec')} title={M.sections.scope}>
        <TextField
          id={fid('scopeSummary')}
          label={M.scopeSummary}
          hint={M.scopeHint}
          value={terms.scopeSummary}
          onChange={(scopeSummary) => setTerms((previous) => ({ ...previous, scopeSummary }))}
          errors={errors}
          multiline
          maxLength={4000}
        />
      </Section>

      {terms.hasMonthly && (
        <Section id={fid('monthly-sec')} title={M.sections.monthly}>
          <div className="grid gap-4 sm:grid-cols-2">
            <TextField
              id={fid('monthly.piecesPerMonth')}
              label={M.piecesPerMonth}
              value={terms.monthly.piecesPerMonth}
              onChange={(piecesPerMonth) => patch('monthly', { piecesPerMonth })}
              errors={errors}
              inputMode="numeric"
              maxLength={4}
            />
            <TextField
              id={fid('monthly.revisionRoundsPerPiece')}
              label={M.roundsPerPiece}
              value={terms.monthly.revisionRoundsPerPiece}
              onChange={(revisionRoundsPerPiece) => patch('monthly', { revisionRoundsPerPiece })}
              errors={errors}
              inputMode="numeric"
              maxLength={2}
            />
            <TextField
              id={fid('monthly.extraPieceCents')}
              label={M.extraPiece}
              value={terms.monthly.extraPieceCents}
              onChange={(extraPieceCents) => patch('monthly', { extraPieceCents })}
              errors={errors}
              inputMode="decimal"
              maxLength={20}
            />
            <TextField
              id={fid('monthly.extraRoundCents')}
              label={M.extraRound}
              value={terms.monthly.extraRoundCents}
              onChange={(extraRoundCents) => patch('monthly', { extraRoundCents })}
              errors={errors}
              inputMode="decimal"
              maxLength={20}
            />
            <TextField
              id={fid('monthly.photosIncluded')}
              label={M.photosIncluded}
              hint={M.photosHint}
              value={terms.monthly.photosIncluded}
              onChange={(photosIncluded) => patch('monthly', { photosIncluded })}
              errors={errors}
              inputMode="numeric"
              maxLength={5}
            />
            <TextField
              id={fid('monthly.extraPhotoCents')}
              label={M.extraPhoto}
              value={terms.monthly.extraPhotoCents}
              onChange={(extraPhotoCents) => patch('monthly', { extraPhotoCents })}
              errors={errors}
              inputMode="decimal"
              maxLength={20}
            />
          </div>
        </Section>
      )}

      <Section id={fid('deadlines-sec')} title={M.sections.deadlines}>
        <div className="grid gap-4 sm:grid-cols-2">
          <TextField
            id={fid('deadlines.startDate')}
            label={M.startDate}
            value={terms.deadlines.startDate}
            onChange={(startDate) => patch('deadlines', { startDate })}
            errors={errors}
            type="date"
          />
          <TextField
            id={fid('deadlines.deliveryBusinessDays')}
            label={M.deliveryDays}
            value={terms.deadlines.deliveryBusinessDays}
            onChange={(deliveryBusinessDays) => patch('deadlines', { deliveryBusinessDays })}
            errors={errors}
            inputMode="numeric"
            maxLength={3}
          />
          <TextField
            id={fid('deadlines.clientFeedbackBusinessDays')}
            label={M.feedbackDays}
            hint={M.feedbackHint}
            value={terms.deadlines.clientFeedbackBusinessDays}
            onChange={(clientFeedbackBusinessDays) =>
              patch('deadlines', { clientFeedbackBusinessDays })
            }
            errors={errors}
            inputMode="numeric"
            maxLength={3}
          />
        </div>
      </Section>

      <Section id={fid('license-sec')} title={M.sections.license}>
        <div className="grid gap-4 sm:grid-cols-2">
          <SelectField
            id={fid('license.kind')}
            label={M.licenseKind}
            value={terms.license.kind}
            options={LICENSE_KINDS.map((value) => ({ value, label: LICENSE_KIND_LABELS[value] }))}
            onChange={(kind) => patch('license', { kind })}
            errors={errors}
          />
          <TextField
            id={fid('license.termMonths')}
            label={M.licenseTerm}
            value={terms.license.termMonths}
            onChange={(termMonths) => patch('license', { termMonths })}
            errors={errors}
            inputMode="numeric"
            maxLength={3}
          />
          <TextField
            id={fid('license.territory')}
            label={M.licenseTerritory}
            value={terms.license.territory}
            onChange={(territory) => patch('license', { territory })}
            errors={errors}
            maxLength={80}
          />
        </div>
        <fieldset
          className="space-y-1"
          aria-describedby={
            errors[fid('license.purposes')] ? `${fid('license.purposes')}-erro` : undefined
          }
        >
          <legend className="text-sm font-medium">{M.licensePurposes}</legend>
          <div id={fid('license.purposes')} tabIndex={-1} className="grid gap-x-4 sm:grid-cols-2">
            {LICENSE_PURPOSES.map((purpose) => (
              <CheckField
                key={purpose}
                id={fid(`license.purposes.${purpose}`)}
                label={LICENSE_PURPOSE_LABELS[purpose]}
                checked={terms.license.purposes.includes(purpose)}
                onChange={(on) =>
                  patch('license', { purposes: toggle(terms.license.purposes, purpose, on) })
                }
                errors={{}}
              />
            ))}
          </div>
          {errors[fid('license.purposes')]?.[0] !== undefined && (
            <p
              id={`${fid('license.purposes')}-erro`}
              className="text-sm text-rose-700 dark:text-rose-400"
            >
              {errors[fid('license.purposes')]?.[0]}
            </p>
          )}
        </fieldset>
        <fieldset className="space-y-1">
          <legend className="text-sm font-medium">{M.licenseMedia}</legend>
          <div className="grid gap-x-4 sm:grid-cols-2">
            {LICENSE_MEDIA.map((medium) => (
              <CheckField
                key={medium}
                id={fid(`license.media.${medium}`)}
                label={LICENSE_MEDIUM_LABELS[medium]}
                checked={terms.license.media.includes(medium)}
                onChange={(on) =>
                  patch('license', { media: toggle(terms.license.media, medium, on) })
                }
                errors={{}}
              />
            ))}
          </div>
        </fieldset>
        <div className="grid gap-x-4 sm:grid-cols-2">
          <CheckField
            id={fid('license.exclusive')}
            label={M.licenseExclusive}
            checked={terms.license.exclusive}
            onChange={(exclusive) => patch('license', { exclusive })}
            errors={errors}
          />
          <CheckField
            id={fid('license.creditRequired')}
            label={M.licenseCredit}
            checked={terms.license.creditRequired}
            onChange={(creditRequired) => patch('license', { creditRequired })}
            errors={errors}
          />
          <CheckField
            id={fid('license.editsAllowed')}
            label={M.licenseEdits}
            checked={terms.license.editsAllowed}
            onChange={(editsAllowed) => patch('license', { editsAllowed })}
            errors={errors}
          />
          <CheckField
            id={fid('license.portfolioUse')}
            label={M.licensePortfolio}
            checked={terms.license.portfolioUse}
            onChange={(portfolioUse) => patch('license', { portfolioUse })}
            errors={errors}
          />
        </div>
      </Section>

      <Section id={fid('lgpd-sec')} title={M.sections.lgpd}>
        <div className="grid gap-4 sm:grid-cols-2">
          <TextField
            id={fid('lgpd.incidentNoticeBusinessDays')}
            label={M.incidentDays}
            value={terms.lgpd.incidentNoticeBusinessDays}
            onChange={(incidentNoticeBusinessDays) => patch('lgpd', { incidentNoticeBusinessDays })}
            errors={errors}
            inputMode="numeric"
            maxLength={2}
          />
          <TextField
            id={fid('lgpd.retentionAfterEndDays')}
            label={M.retentionDays}
            value={terms.lgpd.retentionAfterEndDays}
            onChange={(retentionAfterEndDays) => patch('lgpd', { retentionAfterEndDays })}
            errors={errors}
            inputMode="numeric"
            maxLength={4}
          />
          <TextField
            id={fid('lgpd.suboperators')}
            label={M.suboperators}
            value={terms.lgpd.suboperators}
            onChange={(suboperators) => patch('lgpd', { suboperators })}
            errors={errors}
            multiline
            maxLength={1000}
            className="sm:col-span-2"
          />
        </div>
        <CheckField
          id={fid('lgpd.patientImages')}
          label={M.patientImages}
          checked={terms.lgpd.patientImages}
          onChange={(patientImages) => patch('lgpd', { patientImages })}
          errors={errors}
        />
      </Section>

      <Section id={fid('payment-sec')} title={M.sections.payment}>
        <div className="grid gap-4 sm:grid-cols-2">
          <TextField
            id={fid('payment.lateFeeBps')}
            label={M.lateFee}
            value={terms.payment.lateFeeBps}
            onChange={(lateFeeBps) => patch('payment', { lateFeeBps })}
            errors={errors}
            inputMode="decimal"
            maxLength={6}
          />
          <SelectField
            id={fid('payment.interestMode')}
            label={M.interestMode}
            value={terms.payment.interestMode}
            options={INTEREST_MODES.map((value) => ({ value, label: M.interestModes[value] }))}
            onChange={(interestMode) => patch('payment', { interestMode })}
            errors={errors}
          />
          {terms.payment.interestMode === 'fixed' && (
            <TextField
              id={fid('payment.interestMonthlyBps')}
              label={M.interestMonthly}
              value={terms.payment.interestMonthlyBps}
              onChange={(interestMonthlyBps) => patch('payment', { interestMonthlyBps })}
              errors={errors}
              inputMode="decimal"
              maxLength={6}
            />
          )}
          <TextField
            id={fid('payment.correctionIndex')}
            label={M.correctionIndex}
            value={terms.payment.correctionIndex}
            onChange={(correctionIndex) => patch('payment', { correctionIndex })}
            errors={errors}
            maxLength={40}
          />
        </div>
        <div className="card p-4" data-testid="contract-plan">
          <p className="text-sm font-medium">{M.planReadOnly}</p>
          <ul className="mt-2 space-y-1 text-sm">
            {props.plan.map((line) => (
              <li
                key={`${line.label}-${line.due}`}
                className="flex flex-wrap justify-between gap-x-4"
              >
                <span className="[overflow-wrap:anywhere]">{`${line.label} · ${line.due}`}</span>
                <span className="font-medium">{formatBrl(line.amountCents)}</span>
              </li>
            ))}
          </ul>
        </div>
      </Section>

      <Section id={fid('deposit-sec')} title={M.sections.deposit}>
        <SelectField
          id={fid('deposit.kind')}
          label={M.depositKind}
          value={terms.deposit.kind}
          options={DEPOSIT_KINDS.map((value) => ({ value, label: DEPOSIT_KIND_LABELS[value] }))}
          onChange={(kind) => patch('deposit', { kind })}
          errors={errors}
        />
      </Section>

      {pf && (
        <Section id={fid('consumer-sec')} title={M.sections.consumer}>
          <CheckField
            id={fid('consumer.isConsumer')}
            label={M.isConsumer}
            checked={terms.consumer.isConsumer}
            onChange={(isConsumer) => {
              if (isConsumer || props.canUncheckConsumer) {
                patch('consumer', { isConsumer });
              }
            }}
            errors={errors}
          />
          <div className="grid gap-4 sm:grid-cols-2">
            <TextField
              id={fid('consumer.withdrawalDays')}
              label={M.withdrawalDays}
              value={terms.consumer.withdrawalDays}
              onChange={(withdrawalDays) => patch('consumer', { withdrawalDays })}
              errors={errors}
              inputMode="numeric"
              maxLength={3}
            />
            {!terms.consumer.isConsumer && (
              <TextField
                id={fid('consumer.uncheckedReason')}
                label={M.uncheckedReason}
                value={terms.consumer.uncheckedReason}
                onChange={(uncheckedReason) => patch('consumer', { uncheckedReason })}
                errors={errors}
                multiline
                maxLength={500}
                className="sm:col-span-2"
              />
            )}
          </div>
        </Section>
      )}

      <Section id={fid('term-sec')} title={M.sections.term}>
        <div className="grid gap-4 sm:grid-cols-2">
          <SelectField
            id={fid('term.kind')}
            label={M.termKind}
            value={terms.term.kind}
            options={TERM_KINDS.map((value) => ({ value, label: M.termKinds[value] }))}
            onChange={(kind) => patch('term', { kind })}
            errors={errors}
          />
          {terms.term.kind === 'meses' && (
            <TextField
              id={fid('term.months')}
              label={M.termMonths}
              value={terms.term.months}
              onChange={(months) => patch('term', { months })}
              errors={errors}
              inputMode="numeric"
              maxLength={3}
            />
          )}
          <TextField
            id={fid('term.fidelityMonths')}
            label={M.fidelityMonths}
            value={terms.term.fidelityMonths}
            onChange={(fidelityMonths) => patch('term', { fidelityMonths })}
            errors={errors}
            inputMode="numeric"
            maxLength={3}
          />
        </div>
        <CheckField
          id={fid('term.autoRenew')}
          label={M.autoRenew}
          checked={terms.term.autoRenew}
          onChange={(autoRenew) => patch('term', { autoRenew })}
          errors={errors}
        />
      </Section>

      <Section id={fid('termination-sec')} title={M.sections.termination}>
        <div className="grid gap-4 sm:grid-cols-2">
          <TextField
            id={fid('termination.noticeDays')}
            label={M.noticeDays}
            value={terms.termination.noticeDays}
            onChange={(noticeDays) => patch('termination', { noticeDays })}
            errors={errors}
            inputMode="numeric"
            maxLength={3}
          />
          <SelectField
            id={fid('termination.penaltyKind')}
            label={M.penaltyKind}
            value={terms.termination.penaltyKind}
            options={PENALTY_KINDS.map((value) => ({ value, label: M.penaltyKinds[value] }))}
            onChange={(penaltyKind) => patch('termination', { penaltyKind })}
            errors={errors}
          />
          {terms.termination.penaltyKind !== 'sem_multa' && (
            <TextField
              id={fid('termination.penaltyValue')}
              label={M.penaltyValue}
              value={terms.termination.penaltyValue}
              onChange={(penaltyValue) => patch('termination', { penaltyValue })}
              errors={errors}
              inputMode="decimal"
              maxLength={6}
            />
          )}
        </div>
        <CheckField
          id={fid('retainDeliverablesOnDefault')}
          label={M.retainDeliverables}
          checked={terms.retainDeliverablesOnDefault}
          onChange={(retainDeliverablesOnDefault) =>
            setTerms((previous) => ({ ...previous, retainDeliverablesOnDefault }))
          }
          errors={errors}
        />
      </Section>

      <Section id={fid('forum-sec')} title={M.sections.forum}>
        <TextField
          id={fid('forum.cityUf')}
          label={M.forumCity}
          value={terms.forum.cityUf}
          onChange={(cityUf) => patch('forum', { cityUf })}
          errors={errors}
          maxLength={80}
        />
        {pf && (
          <CheckField
            id={fid('forum.consumerDomicileException')}
            label={M.consumerDomicile}
            checked={terms.forum.consumerDomicileException}
            onChange={(consumerDomicileException) => patch('forum', { consumerDomicileException })}
            errors={errors}
          />
        )}
      </Section>

      <Section id="c-special-sec" title={M.sections.special}>
        <TextField
          id={contractFieldId('specialConditions')}
          label={M.specialConditions}
          value={special}
          onChange={setSpecial}
          errors={errors}
          multiline
          maxLength={4000}
        />
      </Section>

      <Section id="c-signers-sec" title={M.sections.signers}>
        <div className="grid gap-4 sm:grid-cols-2">
          <TextField
            id={contractFieldId('signers.contratante.name')}
            label={M.signerName}
            value={signer.name}
            onChange={(name) => setSigner((previous) => ({ ...previous, name }))}
            errors={errors}
            maxLength={160}
            autoComplete="name"
          />
          <TextField
            id={contractFieldId('signers.contratante.document')}
            label={M.signerCpf}
            value={signer.document}
            onChange={(document) => setSigner((previous) => ({ ...previous, document }))}
            errors={errors}
            inputMode="numeric"
            maxLength={14}
          />
          <TextField
            id={contractFieldId('signers.contratante.roleTitle')}
            label={M.signerRole}
            value={signer.roleTitle}
            onChange={(roleTitle) => setSigner((previous) => ({ ...previous, roleTitle }))}
            errors={errors}
            maxLength={80}
          />
          <TextField
            id={contractFieldId('signers.contratante.email')}
            label={M.signerEmail}
            value={signer.email}
            onChange={(email) => setSigner((previous) => ({ ...previous, email }))}
            errors={errors}
            type="email"
            inputMode="email"
            maxLength={254}
            autoComplete="email"
          />
        </div>
        <p
          className="text-sm text-slate-700 dark:text-slate-200"
          data-testid="contract-agency-signer"
        >
          {props.agencySigner === null
            ? M.agencySignerMissing
            : M.agencySigner(props.agencySigner.name, props.agencySigner.title)}
        </p>
      </Section>

      <div aria-live="polite" className="space-y-3">
        {status !== null && (
          <Alert type="success" live={false} data-testid="contract-status">
            {status}
          </Alert>
        )}
        {adjustments.length > 0 && (
          <Alert type="info" live={false}>
            <p className="font-medium">{M.adjustmentsTitle}</p>
            <ul className="mt-1 list-disc pl-5">
              {adjustments.map((text) => (
                <li key={text}>{text}</li>
              ))}
            </ul>
          </Alert>
        )}
        {warnings.length > 0 && (
          <Alert type="info" live={false} data-testid="contract-warnings">
            <p className="font-medium">{M.warningsTitle}</p>
            <ul className="mt-1 list-disc pl-5">
              {warnings.map((text) => (
                <li key={text}>{text}</li>
              ))}
            </ul>
          </Alert>
        )}
      </div>

      <section aria-labelledby="c-blockers" className="space-y-2" data-testid="contract-blockers">
        <h2 id="c-blockers" className="text-base font-semibold">
          {M.blockersTitle}
        </h2>
        {blockers.length === 0 ? (
          <p className="text-sm text-slate-700 dark:text-slate-200">{M.noBlockers}</p>
        ) : (
          <ul className="space-y-2">
            {blockers.map((blocker) => (
              <li key={`${blocker.field}-${blocker.message}`}>
                <button
                  type="button"
                  className="w-full rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-left text-sm text-amber-950 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-100"
                  onClick={() =>
                    document.getElementById(contractIssueFieldId(blocker.field))?.focus()
                  }
                >
                  {blocker.message}
                </button>
              </li>
            ))}
          </ul>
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
              Recarregar a página
            </Button>
          )}
        </Alert>
      )}

      <div className="flex flex-col gap-2 sm:flex-row">
        <Button
          variant="secondary"
          className="min-h-11"
          pending={pending && action === 'save'}
          pendingLabel={M.saving}
          onClick={onSave}
          data-testid="contract-save"
        >
          {M.save}
        </Button>
      </div>

      {props.canSend && (
        <section
          aria-labelledby="c-send"
          className="card space-y-3 p-4"
          data-testid="contract-send"
        >
          <h2 id="c-send" className="text-base font-semibold">
            {M.sendTitle}
          </h2>
          <p className="text-sm text-slate-600 dark:text-slate-300">{M.sendIntro}</p>
          <CheckField
            id="c-authorRightsAttested"
            label="Confirmo que os fotógrafos e videomakers que trabalham neste projeto cederam à RecJota os direitos para a licença deste contrato."
            checked={attested}
            onChange={setAttested}
            errors={errors}
          />
          <Button
            className="min-h-11"
            pending={pending && action === 'send'}
            pendingLabel={M.sending}
            onClick={onSend}
            data-testid="contract-send-button"
          >
            {M.send}
          </Button>
        </section>
      )}
    </div>
  );
}
