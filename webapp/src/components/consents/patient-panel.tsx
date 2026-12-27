'use client';

import Link from 'next/link';
import { type FormEvent, useId, useState, useTransition } from 'react';
import { ligarMidiasAutorizacao, marcarPacienteNaMidia } from '@/app/_actions/consents';
import { callActionSafely } from '@/components/feedback/action-connection';
import { Button } from '@/components/ui/button';
import { Alert, Badge } from '@/components/ui/display';
import { Label, Select } from '@/components/ui/form';
import type {
  LibraryPatientPermissions,
  MediaPatientView,
} from '@/server/modules/consents/library';
import { PatientPresence } from '@/shared/enums';
import { ACTION_CONNECTION_MESSAGES } from '@/shared/rules/connection';
import {
  CONSENT_MESSAGES,
  isLoweringPresence,
  PATIENT_PRESENCE_CHOICE_LABELS,
  PATIENT_PRESENCE_CHOICES,
  type PatientPresenceChoice,
} from '@/shared/rules/consents';
import { consentStatusBadgeClasses, PATIENT_BADGE_CLASSES } from './status-badge';

interface Feedback {
  ok: boolean;
  message: string;
}

const LINK_CLASSES =
  'font-medium text-brand-700 underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600 dark:text-brand-300';

/**
 * Detalhe da mídia na Biblioteca (ESPEC-FASE-5, C.5; trilha C1): "Paciente na imagem" (a marcação,
 * com as três opções para quem pode marcar), "Autorizações ligadas" (nome só com `consents.view`;
 * para os outros, só a situação) e "Ligar autorização". Marcar paciente fica com a agência que envia
 * mídia; tirar a marcação (ir para "Não aparece paciente" ou de reconhecível para sem identificação)
 * só com quem cuida das autorizações: as opções aparecem indisponíveis, com o porquê. O retorno fica
 * junto dos botões (o diálogo cobre o aviso do topo).
 */
export function PatientPanel({
  mediaUlid,
  patient,
  permissions,
}: {
  mediaUlid: string;
  patient: MediaPatientView;
  permissions: LibraryPatientPermissions;
}) {
  const ids = useId();
  const current = patient.presence;
  const [choice, setChoice] = useState<PatientPresenceChoice | ''>(
    current === PatientPresence.Unknown ? '' : (current as PatientPresenceChoice),
  );
  const [consentUlid, setConsentUlid] = useState(permissions.consentOptions[0]?.ulid ?? '');
  const [presenceFeedback, setPresenceFeedback] = useState<Feedback | null>(null);
  const [linkFeedback, setLinkFeedback] = useState<Feedback | null>(null);
  const [saving, startSaving] = useTransition();
  const [linking, startLinking] = useTransition();

  function savePresence(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (choice === '') {
      setPresenceFeedback({ ok: false, message: CONSENT_MESSAGES.presenceInvalid });
      return;
    }
    startSaving(async () => {
      const result = await callActionSafely(
        () =>
          marcarPacienteNaMidia({
            mediaUlid,
            presence: choice,
            expectedPresence: current,
            origin: 'biblioteca',
          }),
        ACTION_CONNECTION_MESSAGES,
      );
      setPresenceFeedback({
        ok: result.ok,
        message: result.message ?? CONSENT_MESSAGES.presenceSaved,
      });
    });
  }

  function link(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (consentUlid === '') {
      setLinkFeedback({ ok: false, message: CONSENT_MESSAGES.linkMediaRequired });
      return;
    }
    startLinking(async () => {
      const result = await callActionSafely(
        () => ligarMidiasAutorizacao(consentUlid, [mediaUlid]),
        ACTION_CONNECTION_MESSAGES,
      );
      setLinkFeedback({ ok: result.ok, message: result.message ?? CONSENT_MESSAGES.linkedOne });
    });
  }

  const canLinkHere =
    permissions.canLink && current !== PatientPresence.None && choice !== PatientPresence.None;

  return (
    <div className="mt-5 space-y-5 border-t border-slate-200 pt-4 dark:border-slate-800">
      <section aria-labelledby={`${ids}-presence`} className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <h3 id={`${ids}-presence`} className="text-sm font-semibold">
            Paciente na imagem
          </h3>
          {patient.badge !== null && (
            <Badge
              classes={PATIENT_BADGE_CLASSES[patient.badge === 'Paciente' ? 'patient' : 'unknown']}
            >
              {patient.badge}
            </Badge>
          )}
        </div>
        <p className="text-sm text-slate-700 dark:text-slate-200" data-testid="patient-presence">
          {patient.presenceLabel}
        </p>
        {patient.missingConsent && (
          <Alert type="error" live={false}>
            Esta mídia tem paciente e não tem autorização de imagem válida. Ligue uma autorização
            válida abaixo ou troque a mídia nos posts.
          </Alert>
        )}
        {permissions.canClassify && (
          <form onSubmit={savePresence} className="space-y-2" noValidate>
            <fieldset className="space-y-1.5">
              <legend className="sr-only">Escolha se aparece paciente na imagem</legend>
              {PATIENT_PRESENCE_CHOICES.map((value) => {
                const blocked = !permissions.canLower && isLoweringPresence(current, value);
                const inputId = `${ids}-presence-${value}`;
                return (
                  <div key={value} className="flex items-start gap-2">
                    <input
                      id={inputId}
                      type="radio"
                      name="presence"
                      value={value}
                      checked={choice === value}
                      disabled={blocked || saving}
                      aria-describedby={blocked ? `${ids}-lower-hint` : undefined}
                      onChange={() => {
                        setChoice(value);
                        setPresenceFeedback(null);
                      }}
                      className="mt-0.5 size-5 shrink-0 accent-brand-600 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600"
                    />
                    <Label
                      htmlFor={inputId}
                      className={blocked ? 'text-slate-500 dark:text-slate-400' : undefined}
                    >
                      {PATIENT_PRESENCE_CHOICE_LABELS[value]}
                    </Label>
                  </div>
                );
              })}
            </fieldset>
            {!permissions.canLower && (
              <p id={`${ids}-lower-hint`} className="text-xs text-slate-600 dark:text-slate-400">
                {CONSENT_MESSAGES.presenceLowerForbidden}
              </p>
            )}
            <div aria-live="polite">
              {presenceFeedback !== null && (
                <Alert type={presenceFeedback.ok ? 'success' : 'error'} live={false}>
                  {presenceFeedback.message}
                </Alert>
              )}
            </div>
            <Button
              type="submit"
              variant="secondary"
              className="min-h-11 px-3 text-sm"
              pending={saving}
              pendingLabel="Salvando…"
            >
              Salvar marcação
            </Button>
          </form>
        )}
      </section>

      <section aria-labelledby={`${ids}-linked`} className="space-y-2">
        <h3 id={`${ids}-linked`} className="text-sm font-semibold">
          Autorizações ligadas
        </h3>
        {patient.linked.length === 0 ? (
          <p className="text-sm text-slate-600 dark:text-slate-400">
            Nenhuma autorização ligada a esta mídia.
          </p>
        ) : (
          <ul className="space-y-1.5" data-testid="linked-consents">
            {patient.linked.map((consent) => (
              <li
                key={consent.ulid}
                className="flex flex-wrap items-center gap-2 text-sm [overflow-wrap:anywhere]"
              >
                <span className="min-w-0">{consent.name ?? 'Autorização de imagem'}</span>
                <Badge classes={consentStatusBadgeClasses(consent.status)}>
                  {consent.statusLabel}
                </Badge>
                {consent.href !== null && (
                  <Link href={consent.href} prefetch={false} className={LINK_CLASSES}>
                    Ver<span className="sr-only"> a autorização</span>
                  </Link>
                )}
              </li>
            ))}
          </ul>
        )}
        {!permissions.canViewConsents && patient.linked.length > 0 && (
          <p className="text-xs text-slate-600 dark:text-slate-400">
            {CONSENT_MESSAGES.noPermissionNames}
          </p>
        )}
      </section>

      {canLinkHere && (
        <section aria-labelledby={`${ids}-link`} className="space-y-2">
          <h3 id={`${ids}-link`} className="text-sm font-semibold">
            Ligar autorização
          </h3>
          {permissions.consentOptions.length === 0 ? (
            <p className="text-sm text-slate-700 dark:text-slate-200">
              Este cliente não tem autorização válida para ligar.{' '}
              {permissions.createConsentHref !== null ? (
                <Link
                  href={permissions.createConsentHref}
                  prefetch={false}
                  className={LINK_CLASSES}
                >
                  Cadastrar autorização
                </Link>
              ) : (
                'Peça a quem cuida das autorizações de imagem para cadastrar o termo.'
              )}
            </p>
          ) : (
            <form onSubmit={link} className="flex flex-wrap items-end gap-2" noValidate>
              <div className="min-w-0 flex-1 basis-56">
                <Label htmlFor={`${ids}-consent`}>Autorização</Label>
                <Select
                  id={`${ids}-consent`}
                  value={consentUlid}
                  onChange={(event) => {
                    setConsentUlid(event.target.value);
                    setLinkFeedback(null);
                  }}
                  className="w-full"
                >
                  {permissions.consentOptions.map((option) => (
                    <option key={option.ulid} value={option.ulid}>
                      {option.label}
                    </option>
                  ))}
                </Select>
              </div>
              <Button
                type="submit"
                variant="secondary"
                className="min-h-11 px-3 text-sm"
                pending={linking}
                pendingLabel="Ligando…"
              >
                Ligar
              </Button>
              <div aria-live="polite" className="basis-full">
                {linkFeedback !== null && (
                  <Alert type={linkFeedback.ok ? 'success' : 'error'} live={false}>
                    {linkFeedback.message}
                  </Alert>
                )}
              </div>
            </form>
          )}
        </section>
      )}
    </div>
  );
}
