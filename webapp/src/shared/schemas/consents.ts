import { z } from 'zod';
import { ConsentChannel } from '../enums/consent-channel';
import { ImageSubjectKind } from '../enums/image-subject-kind';
import { PatientPresence } from '../enums/patient-presence';
import {
  CONSENT_LIMITS,
  CONSENT_MESSAGES,
  isConsentDate,
  PATIENT_PRESENCE_CHOICES,
  PATIENT_PRESENCE_ORIGINS,
} from '../rules/consents';
import { cleanMultilineText, cleanSingleLineText } from '../rules/text';

/**
 * Formulários das autorizações de imagem (ESPEC-FASE-5, CFM-D9 a CFM-D15; trilha C1). Texto de uma
 * linha sem NUL nem marcas de direção (`cleanSingleLineText`); a finalidade em várias linhas. Termo,
 * cliente, mídia e post chegam por ULID e são conferidos no caso de uso (ULID malformado → 404 no
 * carregamento; de outro cliente → 403 pela policy). "Assinado depois de hoje" depende do fuso do
 * cliente: o caso de uso confere.
 */

export const CONSENT_FORM_FIELDS = Object.freeze({
  clientUlid: 'clientUlid',
  subjectKind: 'subjectKind',
  subjectName: 'subjectName',
  subjectIsMinor: 'subjectIsMinor',
  guardianName: 'guardianName',
  purpose: 'purpose',
  channels: 'channels',
  signedOn: 'signedOn',
  validUntil: 'validUntil',
});

/** Caixa de seleção de formulário: `on`/`true`/`1` marcada; o resto, não. */
const checkbox = z
  .union([z.boolean(), z.string(), z.null()])
  .optional()
  .transform((value) => value === true || value === 'on' || value === 'true' || value === '1');

function requiredSingleLine(max: number, required: string, tooLong: string) {
  return z
    .string(required)
    .overwrite(cleanSingleLineText)
    .trim()
    .min(1, { error: required, abort: true })
    .max(max, tooLong);
}

function optionalSingleLine(max: number, tooLong: string) {
  return z
    .string()
    .optional()
    .nullable()
    .transform((value) => cleanSingleLineText(value ?? '').trim())
    .refine((value) => value.length <= max, tooLong)
    .transform((value) => (value === '' ? null : value));
}

const requiredDate = z
  .string(CONSENT_MESSAGES.signedOnInvalid)
  .trim()
  .refine((value) => isConsentDate(value), CONSENT_MESSAGES.signedOnInvalid);

const optionalDate = z
  .string()
  .optional()
  .nullable()
  .transform((value) => (value ?? '').trim())
  .refine((value) => value === '' || isConsentDate(value), CONSENT_MESSAGES.validUntilInvalid)
  .transform((value) => (value === '' ? null : value));

/** Os campos do termo (cadastro e edição). */
const consentFields = {
  subjectKind: z.enum(ImageSubjectKind.values, { error: CONSENT_MESSAGES.subjectKind }),
  subjectName: requiredSingleLine(
    CONSENT_LIMITS.nameMax,
    CONSENT_MESSAGES.subjectNameRequired,
    CONSENT_MESSAGES.subjectNameTooLong,
  ),
  subjectIsMinor: checkbox,
  guardianName: optionalSingleLine(CONSENT_LIMITS.nameMax, CONSENT_MESSAGES.guardianTooLong),
  purpose: z
    .string(CONSENT_MESSAGES.purposeRequired)
    .overwrite(cleanMultilineText)
    .trim()
    .min(CONSENT_LIMITS.purposeMin, { error: CONSENT_MESSAGES.purposeRequired, abort: true })
    .max(CONSENT_LIMITS.purposeMax, CONSENT_MESSAGES.purposeTooLong),
  channels: z
    .array(z.string(), CONSENT_MESSAGES.channelsRequired)
    .transform((values) => [...new Set(values)])
    .pipe(
      z
        .array(z.enum(ConsentChannel.values, { error: CONSENT_MESSAGES.channelsRequired }))
        .min(1, CONSENT_MESSAGES.channelsRequired),
    ),
  signedOn: requiredDate,
  validUntil: optionalDate,
};

type ConsentFieldsShape = {
  subjectIsMinor: boolean;
  guardianName: string | null;
  signedOn: string;
  validUntil: string | null;
};

/** Menor de idade exige o responsável; a validade não vem antes da assinatura. */
function crossFieldChecks<T extends ConsentFieldsShape>(value: T, context: z.RefinementCtx): void {
  if (value.subjectIsMinor && value.guardianName === null) {
    context.addIssue({
      code: 'custom',
      path: ['guardianName'],
      message: CONSENT_MESSAGES.guardianRequired,
    });
  }
  if (value.validUntil !== null && value.validUntil < value.signedOn) {
    context.addIssue({
      code: 'custom',
      path: ['validUntil'],
      message: CONSENT_MESSAGES.validUntilBeforeSigned,
    });
  }
}

export const consentCreateSchema = z
  .object({
    clientUlid: z
      .string(CONSENT_MESSAGES.client)
      .trim()
      .min(1, { error: CONSENT_MESSAGES.client, abort: true }),
    ...consentFields,
  })
  .superRefine(crossFieldChecks)
  .transform((value) => ({
    ...value,
    // Sem menor, o responsável não é guardado.
    guardianName: value.subjectIsMinor ? value.guardianName : null,
  }));

export type ConsentCreateInput = z.input<typeof consentCreateSchema>;
export type ConsentCreateData = z.output<typeof consentCreateSchema>;

export const consentUpdateSchema = z
  .object({
    consentUlid: z.string(CONSENT_MESSAGES.notFound),
    ...consentFields,
  })
  .superRefine(crossFieldChecks)
  .transform((value) => ({
    ...value,
    guardianName: value.subjectIsMinor ? value.guardianName : null,
  }));

export type ConsentUpdateData = z.output<typeof consentUpdateSchema>;

export const consentRefSchema = z.object({ consentUlid: z.string(CONSENT_MESSAGES.notFound) });

export const consentRevokeSchema = z.object({
  consentUlid: z.string(CONSENT_MESSAGES.notFound),
  note: optionalSingleLine(CONSENT_LIMITS.noteMax, CONSENT_MESSAGES.noteTooLong),
});

export const consentDeleteSchema = z.object({
  consentUlid: z.string(CONSENT_MESSAGES.notFound),
  confirmation: z
    .string(CONSENT_MESSAGES.deleteConfirmation)
    .transform((value) => value.trim().toLowerCase())
    .refine((value) => value === 'excluir', CONSENT_MESSAGES.deleteConfirmation),
});

export const consentLinkSchema = z.object({
  consentUlid: z.string(CONSENT_MESSAGES.notFound),
  mediaUlids: z
    .array(z.string(), CONSENT_MESSAGES.linkMediaRequired)
    .transform((values) =>
      [...new Set(values.map((value) => value.trim()))].filter((v) => v !== ''),
    )
    .pipe(
      z
        .array(z.string())
        .min(1, CONSENT_MESSAGES.linkMediaRequired)
        .max(CONSENT_LIMITS.linkMax, CONSENT_MESSAGES.linkTooMany),
    ),
});

export const consentUnlinkSchema = z.object({
  consentUlid: z.string(CONSENT_MESSAGES.notFound),
  mediaUlid: z.string(CONSENT_MESSAGES.linkMediaNotFound),
});

export const consentTakedownSchema = z.object({
  consentUlid: z.string(CONSENT_MESSAGES.notFound),
  postUlid: z.string(CONSENT_MESSAGES.takedownNotPending),
  note: optionalSingleLine(CONSENT_LIMITS.noteMax, CONSENT_MESSAGES.noteTooLong),
});

export const patientPresenceSchema = z.object({
  mediaUlid: z.string(CONSENT_MESSAGES.linkMediaNotFound),
  presence: z.enum(PATIENT_PRESENCE_CHOICES, { error: CONSENT_MESSAGES.presenceInvalid }),
  /** A marcação que a tela mostrou (tela velha → 409). */
  expectedPresence: z.enum(PatientPresence.values, { error: CONSENT_MESSAGES.presenceStale }),
  origin: z.enum(PATIENT_PRESENCE_ORIGINS).default('biblioteca'),
});

export type PatientPresenceData = z.output<typeof patientPresenceSchema>;
