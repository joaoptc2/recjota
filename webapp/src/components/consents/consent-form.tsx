'use client';

import { useRouter } from 'next/navigation';
import { type FormEvent, useId, useRef, useState, useTransition } from 'react';
import { cadastrarAutorizacao, salvarAutorizacao } from '@/app/_actions/consents';
import { callActionSafely } from '@/components/feedback/action-connection';
import { focusFirstInvalidField } from '@/components/feedback/field-error-focus';
import { Button, LinkButton } from '@/components/ui/button';
import { Alert } from '@/components/ui/display';
import { Field, FieldError, fieldA11y, Input, Select, Textarea } from '@/components/ui/form';
import { ConsentChannel, ImageSubjectKind } from '@/shared/enums';
import { PANEL_NOTICE_PARAM } from '@/shared/panel-notices';
import { CREATE_CONNECTION_MESSAGES, FORM_CONNECTION_MESSAGES } from '@/shared/rules/connection';
import { CONSENT_LIMITS, CONSENT_MESSAGES } from '@/shared/rules/consents';
import { CONSENT_FORM_FIELDS as F } from '@/shared/schemas/consents';
import { TermFileField, uploadConsentTerm } from './term-file-field';

export interface ConsentFormInitial {
  subjectKind: string;
  subjectName: string;
  subjectIsMinor: boolean;
  guardianName: string;
  purpose: string;
  channels: readonly string[];
  signedOn: string;
  validUntil: string;
}

export const BLANK_CONSENT: ConsentFormInitial = Object.freeze({
  subjectKind: ImageSubjectKind.Patient,
  subjectName: '',
  subjectIsMinor: false,
  guardianName: '',
  purpose: '',
  channels: [ConsentChannel.Instagram],
  signedOn: '',
  validUntil: '',
});

type Errors = Record<string, readonly string[] | undefined>;

/**
 * "Cadastrar autorização" e a edição do termo (ESPEC-FASE-5, C.5; trilha C1): quem aparece
 * (paciente, equipe ou outra pessoa), o nome como está no termo, menor de idade (com o nome de quem
 * assinou como responsável, LGPD art. 14), a finalidade, os canais, a data da assinatura e a
 * validade (em branco = sem prazo). No cadastro, o termo assinado vai junto: a autorização é criada,
 * o arquivo sobe pela porta de anexos (sem o nome original) e a tela vai para o detalhe; sem o
 * arquivo, a autorização nasce incompleta. Termo já em uso não muda finalidade, canais nem datas
 * (os campos ficam só para leitura; o servidor confere de novo).
 */
export function ConsentForm({
  clientUlid,
  consentUlid = null,
  initial,
  today,
  cancelHref,
  termsLocked = false,
}: {
  clientUlid: string;
  consentUlid?: string | null;
  initial: ConsentFormInitial;
  today: string;
  cancelHref: string;
  termsLocked?: boolean;
}) {
  const router = useRouter();
  const ids = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const creating = consentUlid === null;
  const [minor, setMinor] = useState(initial.subjectIsMinor);
  const [file, setFile] = useState<File | null>(null);
  const [errors, setErrors] = useState<Errors>({});
  const [general, setGeneral] = useState<{ ok: boolean; message: string } | null>(null);
  const [stage, setStage] = useState<'idle' | 'saving' | 'uploading'>('idle');
  const [, startTransition] = useTransition();

  const fieldId = (name: string) => `${ids}-${name}`;
  const err = (name: string) => errors[name];

  function fail(fieldErrors: Errors, message: string) {
    setErrors(fieldErrors);
    setGeneral({ ok: false, message });
    setStage('idle');
    window.requestAnimationFrame(() => {
      if (!focusFirstInvalidField(formRef.current)) {
        formRef.current?.querySelector<HTMLElement>('[data-form-alert]')?.focus();
      }
    });
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (stage !== 'idle') {
      return;
    }
    const formData = new FormData(event.currentTarget);
    if (creating && errors.file !== undefined && file !== null) {
      fail({ file: errors.file }, errors.file[0] ?? CONSENT_MESSAGES.fileBadType);
      return;
    }
    setStage('saving');
    startTransition(async () => {
      if (!creating) {
        const result = await callActionSafely(
          () => salvarAutorizacao(null, formData),
          FORM_CONNECTION_MESSAGES,
        );
        if (result === null) {
          setStage('idle');
          return;
        }
        if (!result.ok) {
          fail(result.errors, result.message);
          return;
        }
        setErrors({});
        setGeneral({ ok: true, message: result.message ?? CONSENT_MESSAGES.updated });
        setStage('idle');
        return;
      }
      const result = await callActionSafely(
        () => cadastrarAutorizacao(null, formData),
        CREATE_CONNECTION_MESSAGES,
      );
      if (result === null) {
        setStage('idle');
        return;
      }
      if (!result.ok) {
        fail(result.errors, result.message);
        return;
      }
      const created = result.data;
      if (created === undefined) {
        router.push(result.redirectTo ?? cancelHref);
        return;
      }
      if (file === null) {
        router.push(result.redirectTo ?? created.detailUrl);
        return;
      }
      setStage('uploading');
      const upload = await uploadConsentTerm(created.uploadUrl, file);
      const notice = upload.ok ? 'autorizacao-com-termo' : 'autorizacao-sem-termo';
      router.push(`${created.detailUrl}?${PANEL_NOTICE_PARAM}=${notice}`);
    });
  }

  const busy = stage !== 'idle';
  const lockedHint = termsLocked
    ? 'Esta autorização já está em uso: finalidade, canais e datas não mudam. Para mudar, revogue e cadastre outra.'
    : undefined;

  return (
    <form ref={formRef} onSubmit={submit} className="space-y-4" noValidate>
      <input type="hidden" name={F.clientUlid} value={clientUlid} />
      {consentUlid !== null && <input type="hidden" name="consentUlid" value={consentUlid} />}
      <div aria-live="polite">
        {general !== null && (
          <div tabIndex={-1} data-form-alert className="focus:outline-none">
            <Alert type={general.ok ? 'success' : 'error'} live={false}>
              {general.message}
            </Alert>
          </div>
        )}
      </div>

      <Field id={fieldId(F.subjectKind)} label="Quem aparece na imagem" errors={err(F.subjectKind)}>
        <Select
          {...fieldA11y(fieldId(F.subjectKind), err(F.subjectKind))}
          name={F.subjectKind}
          defaultValue={initial.subjectKind}
          className="w-full"
        >
          {ImageSubjectKind.values.map((value) => (
            <option key={value} value={value}>
              {ImageSubjectKind.label(value)}
            </option>
          ))}
        </Select>
      </Field>

      <Field
        id={fieldId(F.subjectName)}
        label="Nome de quem aparece, como está no termo"
        errors={err(F.subjectName)}
        hint="O nome fica guardado cifrado e só aparece para quem cuida das autorizações."
      >
        <Input
          {...fieldA11y(fieldId(F.subjectName), err(F.subjectName))}
          name={F.subjectName}
          defaultValue={initial.subjectName}
          maxLength={CONSENT_LIMITS.nameMax}
          autoComplete="off"
          className="w-full"
        />
      </Field>

      <div className="space-y-2">
        <label htmlFor={fieldId(F.subjectIsMinor)} className="flex items-start gap-2 text-sm">
          <input
            id={fieldId(F.subjectIsMinor)}
            type="checkbox"
            name={F.subjectIsMinor}
            value="on"
            checked={minor}
            onChange={(event) => setMinor(event.target.checked)}
            className="mt-0.5 size-5 shrink-0 rounded border-slate-300 accent-brand-600 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600"
          />
          <span>Pessoa menor de idade</span>
        </label>
        {minor && (
          <Field
            id={fieldId(F.guardianName)}
            label="Nome de quem assinou como responsável"
            errors={err(F.guardianName)}
            hint={CONSENT_MESSAGES.guardianRequired}
          >
            <Input
              {...fieldA11y(fieldId(F.guardianName), err(F.guardianName))}
              name={F.guardianName}
              defaultValue={initial.guardianName}
              maxLength={CONSENT_LIMITS.nameMax}
              autoComplete="off"
              className="w-full"
            />
          </Field>
        )}
      </div>

      <Field
        id={fieldId(F.purpose)}
        label="Finalidade autorizada no termo"
        errors={err(F.purpose)}
        hint={lockedHint ?? 'Por exemplo: "Divulgação do tratamento no Instagram da clínica".'}
      >
        <Textarea
          {...fieldA11y(fieldId(F.purpose), err(F.purpose))}
          name={F.purpose}
          defaultValue={initial.purpose}
          maxLength={CONSENT_LIMITS.purposeMax}
          readOnly={termsLocked}
          className="w-full"
        />
      </Field>

      <fieldset
        className="space-y-1.5"
        aria-describedby={err(F.channels) === undefined ? undefined : `${fieldId(F.channels)}-erro`}
      >
        <legend className="label">Onde a imagem pode ser usada</legend>
        <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
          {ConsentChannel.values.map((value) => {
            const inputId = `${fieldId(F.channels)}-${value}`;
            const checked = initial.channels.includes(value);
            return (
              <label key={value} htmlFor={inputId} className="flex items-center gap-2 text-sm">
                <input
                  id={inputId}
                  type="checkbox"
                  name={termsLocked ? undefined : F.channels}
                  value={value}
                  defaultChecked={checked}
                  disabled={termsLocked}
                  aria-invalid={err(F.channels) === undefined ? undefined : true}
                  className="size-5 shrink-0 rounded border-slate-300 accent-brand-600 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600"
                />
                {ConsentChannel.label(value)}
                {termsLocked && checked && <input type="hidden" name={F.channels} value={value} />}
              </label>
            );
          })}
        </div>
        <FieldError id={fieldId(F.channels)} messages={err(F.channels)} />
      </fieldset>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field id={fieldId(F.signedOn)} label="Data da assinatura" errors={err(F.signedOn)}>
          <Input
            {...fieldA11y(fieldId(F.signedOn), err(F.signedOn))}
            type="date"
            name={F.signedOn}
            defaultValue={initial.signedOn}
            max={today}
            readOnly={termsLocked}
            className="w-full"
          />
        </Field>
        <Field
          id={fieldId(F.validUntil)}
          label="Válida até (opcional)"
          errors={err(F.validUntil)}
          hint="Deixe em branco se o termo não tem prazo."
        >
          <Input
            {...fieldA11y(fieldId(F.validUntil), err(F.validUntil))}
            type="date"
            name={F.validUntil}
            defaultValue={initial.validUntil}
            readOnly={termsLocked}
            className="w-full"
          />
        </Field>
      </div>

      {creating && (
        <TermFileField
          file={file}
          errors={err('file')}
          disabled={busy}
          onChange={(chosen, problem) => {
            setFile(chosen);
            setErrors((current) => ({
              ...current,
              file: problem === null ? undefined : [problem],
            }));
          }}
        />
      )}

      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <LinkButton href={cancelHref} variant="secondary" prefetch={false} className="min-h-11">
          Voltar
        </LinkButton>
        <Button
          type="submit"
          className="min-h-11"
          pending={busy}
          pendingLabel={stage === 'uploading' ? 'Enviando o termo…' : 'Salvando…'}
        >
          {creating ? 'Cadastrar autorização' : 'Salvar autorização'}
        </Button>
      </div>
    </form>
  );
}
