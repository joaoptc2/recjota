import 'server-only';
import { and, eq, inArray, type SQL, sql } from 'drizzle-orm';
import type { RequestContext } from '@/server/authz/context';
import { imageConsentPolicy, mediaAssetPolicy } from '@/server/authz/policies';
import { can } from '@/server/authz/policy';
import { getDb } from '@/server/db/client';
import { imageConsentMedia, imageConsents, mediaAssets } from '@/server/db/schema';
import { PatientPresence } from '@/shared/enums';
import {
  CONSENT_ROUTES,
  CONSENT_STATUS_LABELS,
  type ConsentStatus,
  coverageBlocksPublishing,
  hasPatient,
  PATIENT_PRESENCE_CHOICE_LABELS,
  type PatientFilter,
  patientBadgeLabel,
} from '@/shared/rules/consents';
import { type ConsentOption, consentOptionsForClient } from './queries';
import {
  type ClientBasics,
  clientBasicsOf,
  clientToday,
  coverageOf,
  decryptConsentNames,
  linkedConsentsOfMedia,
  statusOf,
} from './records';

/**
 * A marcação de paciente na Biblioteca (ESPEC-FASE-5, C.5; trilha C1): selo na grade ("Paciente";
 * "Sem classificação" só em cliente da área médica), filtro `?paciente=`, e no detalhe "Paciente na
 * imagem", "Autorizações ligadas" (nome só com `consents.view`) e "Ligar autorização". Só leitura;
 * quem chama já passou pela policy da Biblioteca e pelo escopo do cliente.
 */

export interface LinkedConsentView {
  ulid: string;
  status: ConsentStatus;
  statusLabel: string;
  /** Nome de quem aparece: só para quem tem `consents.view` no cliente. */
  name: string | null;
  /** O detalhe do termo: só para quem tem `consents.view` no cliente. */
  href: string | null;
}

export interface MediaPatientView {
  presence: PatientPresence;
  /** "Sem classificação", "Não aparece paciente", "Aparece sem identificação"… */
  presenceLabel: string;
  /** Selo da grade, ou `null` sem selo. */
  badge: string | null;
  /** Paciente sem autorização válida no dia (ligada revogada, vencida ou ausente). */
  missingConsent: boolean;
  linked: LinkedConsentView[];
}

export interface LibraryPatientPermissions {
  /** Marcar paciente (subir a marcação). */
  canClassify: boolean;
  /** Tirar a marcação (`consents.manage`). */
  canLower: boolean;
  canViewConsents: boolean;
  canLink: boolean;
  /** Termos que recebem mídia (válidos e incompletos), para "Ligar autorização". */
  consentOptions: ConsentOption[];
  /** A lista de autorizações do cliente (com `consents.view`). */
  consentsHref: string | null;
  /** "Cadastrar autorização" (com `consents.manage`). */
  createConsentHref: string | null;
}

export interface LibraryPatientContext {
  medical: boolean;
  today: string;
}

export const UNKNOWN_PRESENCE_LABEL = 'Sem classificação';

export function presenceLabel(presence: PatientPresence): string {
  return presence === PatientPresence.Unknown
    ? UNKNOWN_PRESENCE_LABEL
    : PATIENT_PRESENCE_CHOICE_LABELS[presence];
}

/** Cliente da Biblioteca: área médica e o dia de hoje no fuso dele. */
export async function libraryPatientContext(
  clientId: number,
  now: Date = new Date(),
): Promise<LibraryPatientContext & { client: ClientBasics | null }> {
  const client = await clientBasicsOf(getDb(), clientId);
  return {
    client,
    medical: client?.medical ?? false,
    today: client === null ? now.toISOString().slice(0, 10) : clientToday(client, now),
  };
}

/** Existe termo válido no dia ligado à mídia (com arquivo, não revogado, dentro da validade). */
function validConsentExists(today: string): SQL {
  return sql`exists (
    select 1 from ${imageConsentMedia}
      join ${imageConsents} on ${imageConsents.id} = ${imageConsentMedia.imageConsentId}
     where ${imageConsentMedia.mediaAssetId} = ${mediaAssets.id}
       and ${imageConsents.revokedAt} is null
       and ${imageConsents.filePath} is not null
       and (${imageConsents.validUntil} is null or ${imageConsents.validUntil} >= ${today})
  )`;
}

/** Condição SQL do filtro "Paciente" da Biblioteca (`?paciente=`). */
export function patientFilterCondition(filter: PatientFilter, today: string): SQL | undefined {
  const withPatient = inArray(mediaAssets.patientPresence, [
    PatientPresence.Anonymized,
    PatientPresence.Recognizable,
  ]);
  switch (filter) {
    case 'sem-classificacao':
      return eq(mediaAssets.patientPresence, PatientPresence.Unknown);
    case 'com-paciente':
      return withPatient;
    case 'sem-autorizacao':
      return and(withPatient, sql`not ${validConsentExists(today)}`);
    default:
      return undefined;
  }
}

/** Selo, marcação e termos ligados de cada mídia da página (pelo id da mídia). */
export async function libraryPatientFacts(
  ctx: RequestContext,
  client: { id: number; ulid: string },
  media: ReadonlyArray<{ id: number; patientPresence: PatientPresence }>,
  context: LibraryPatientContext,
): Promise<Map<number, MediaPatientView>> {
  const out = new Map<number, MediaPatientView>();
  if (media.length === 0) {
    return out;
  }
  const clientId = client.id;
  const canView = can(ctx, imageConsentPolicy, 'view', { clientId });
  const linked = await linkedConsentsOfMedia(
    getDb(),
    media.map((item) => item.id),
  );
  // Os nomes cifrados só para quem pode ver (uma consulta para a página toda).
  const ids = [...new Set([...linked.values()].flat().map((consent) => consent.consentId))];
  const rows =
    ids.length === 0
      ? []
      : await getDb()
          .select()
          .from(imageConsents)
          .where(and(inArray(imageConsents.id, ids), eq(imageConsents.clientId, clientId)));
  const byId = new Map(rows.map((row) => [row.id, row]));
  for (const item of media) {
    const consents = linked.get(item.id) ?? [];
    const coverage = coverageOf(item.patientPresence, consents, context.today);
    out.set(item.id, {
      presence: item.patientPresence,
      presenceLabel: presenceLabel(item.patientPresence),
      badge: patientBadgeLabel(item.patientPresence, context.medical),
      missingConsent: hasPatient(item.patientPresence) && coverageBlocksPublishing(coverage.kind),
      linked: consents.flatMap((consent) => {
        const row = byId.get(consent.consentId);
        if (row === undefined) {
          return [];
        }
        const status = statusOf(row, context.today);
        return [
          {
            ulid: row.ulid,
            status,
            statusLabel: CONSENT_STATUS_LABELS[status],
            name: canView ? decryptConsentNames(row).subjectName : null,
            href: canView ? CONSENT_ROUTES.show(client.ulid, row.ulid) : null,
          },
        ];
      }),
    });
  }
  return out;
}

/** O que a pessoa pode fazer com a marcação e os termos na Biblioteca deste cliente. */
export async function libraryPatientPermissions(
  ctx: RequestContext,
  client: { id: number; ulid: string; archived: boolean },
  now: Date = new Date(),
): Promise<LibraryPatientPermissions> {
  const record = { clientId: client.id };
  const active = !client.archived;
  const canViewConsents = can(ctx, imageConsentPolicy, 'view', record);
  const canLink = active && can(ctx, imageConsentPolicy, 'link', record);
  return {
    canClassify: active && can(ctx, mediaAssetPolicy, 'classifyPatient', record),
    canLower: active && can(ctx, mediaAssetPolicy, 'lowerPatientFlag', record),
    canViewConsents,
    canLink,
    consentOptions: canLink ? await consentOptionsForClient(ctx, client.id, now) : [],
    consentsHref: canViewConsents ? CONSENT_ROUTES.list(client.ulid) : null,
    createConsentHref:
      active && can(ctx, imageConsentPolicy, 'create', record)
        ? CONSENT_ROUTES.create(client.ulid)
        : null,
  };
}
