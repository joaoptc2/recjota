import { createHash, randomBytes } from 'node:crypto';
import { type DbOrTx, getDb } from '@/server/db/client';
import {
  approvalGuests,
  clientComplianceProfiles,
  contentIdeas,
  imageConsentMedia,
  imageConsentPostTakedowns,
  imageConsents,
  materialRequestItems,
  materialRequests,
  postComplianceChecks,
} from '@/server/db/schema';
import { encryptSecret } from '@/server/lib/crypto';
import {
  ApprovalRole,
  ComplianceArea,
  ComplianceCheckStatus,
  ConsentChannel,
  ContentIdeaStatus,
  DecisionChannel,
  IdentificationPlacement,
  ImageSubjectKind,
  MaterialItemKind,
  MaterialItemStatus,
  MaterialRequestStatus,
} from '@/shared/enums';
import { localDateIn } from '@/shared/rules/agency-time';
import {
  createClient,
  createMediaAsset,
  createPost,
  daysFromNow,
  type FactoryOptions,
  type MediaAssetRow,
  nextSequence,
  type PostRow,
} from './factories';

/**
 * Fábricas da Fase 5 (ESPEC-FASE-5, trilha F0): uma por tabela nova, no molde de `factories.ts`
 * (gravam direto no banco de teste, ou no `db` de `options`, e devolvem a linha). As colunas novas das
 * tabelas antigas (`approval_links.access`, `posts.content_idea_id`, `media_assets.patient_presence`,
 * `comments.timecode_ms`, `galleries.package_*`, `finance_entries.gallery_id`…) entram pelos `attrs`
 * das fábricas de sempre (`Partial<$inferInsert>`).
 *
 *   const idea = await createContentIdea({ clientId: client.id, state: 'awaiting' });
 *   const request = await createMaterialRequest({ clientId: client.id, state: 'open' });
 *   const item = await createMaterialRequestItem({ request });
 *   const consent = await createImageConsent({ clientId: client.id });
 *   await linkImageConsentMedia({ consent, mediaAsset });
 *
 * Nome de quem aparece num termo: sempre fictício e cifrado como no código real (`encryptSecret`).
 */

export type ApprovalGuestRow = typeof approvalGuests.$inferSelect;
export type ContentIdeaRow = typeof contentIdeas.$inferSelect;
export type MaterialRequestRow = typeof materialRequests.$inferSelect;
export type MaterialRequestItemRow = typeof materialRequestItems.$inferSelect;
export type ClientComplianceProfileRow = typeof clientComplianceProfiles.$inferSelect;
export type PostComplianceCheckRow = typeof postComplianceChecks.$inferSelect;
export type ImageConsentRow = typeof imageConsents.$inferSelect;
export type ImageConsentMediaRow = typeof imageConsentMedia.$inferSelect;
export type ImageConsentPostTakedownRow = typeof imageConsentPostTakedowns.$inferSelect;

function database(options?: FactoryOptions): DbOrTx {
  return options?.db ?? getDb();
}

function first<T>(rows: T[], what: string): T {
  const [row] = rows;
  if (row === undefined) {
    throw new Error(`A factory não conseguiu gravar ${what}.`);
  }
  return row;
}

/** `AAAA-MM` do mês corrente (UTC). */
export function currentMonth(now = new Date()): string {
  return now.toISOString().slice(0, 7);
}

// ---------------------------------------------------------------------------
// Pessoas da aprovação (frente A)

/** Pessoa da aprovação sem conta, papel "Decide" e recebendo e-mail por padrão. */
export async function createApprovalGuest(
  attrs: Partial<typeof approvalGuests.$inferInsert> = {},
  options?: FactoryOptions,
): Promise<ApprovalGuestRow> {
  const n = nextSequence();
  const clientId = attrs.clientId ?? (await createClient({}, options)).id;
  return first(
    await database(options)
      .insert(approvalGuests)
      .values({
        name: `Pessoa da aprovação ${n}`,
        email: `aprovacao${n}@example.com`,
        role: ApprovalRole.Decider,
        ...attrs,
        clientId,
      })
      .returning(),
    'pessoa da aprovação',
  );
}

// ---------------------------------------------------------------------------
// Pauta (frente A)

export type ContentIdeaState =
  | 'draft'
  | 'awaiting'
  | 'approved'
  | 'changesRequested'
  | 'rejected'
  | 'canceled';

function contentIdeaStateColumns(
  state: ContentIdeaState,
): Partial<typeof contentIdeas.$inferInsert> {
  const decided = (status: ContentIdeaStatus) => ({
    status,
    sentAt: daysFromNow(-2),
    dueAt: daysFromNow(1),
    decidedVersion: 1,
    decidedAt: daysFromNow(-1),
    decidedByName: 'Cliente de teste',
    decidedVia: DecisionChannel.Portal,
  });
  switch (state) {
    case 'draft':
      return { status: ContentIdeaStatus.Draft };
    case 'awaiting':
      return {
        status: ContentIdeaStatus.AwaitingClient,
        sentAt: daysFromNow(-1),
        dueAt: daysFromNow(3),
      };
    case 'approved':
      return decided(ContentIdeaStatus.Approved);
    case 'changesRequested':
      return { ...decided(ContentIdeaStatus.ChangesRequested), decisionNote: 'Trocar o foco.' };
    case 'rejected':
      return { ...decided(ContentIdeaStatus.Rejected), decisionNote: 'Fora do momento.' };
    case 'canceled':
      return { status: ContentIdeaStatus.Canceled };
  }
}

/** Tema da pauta do mês corrente, em rascunho por padrão. */
export async function createContentIdea(
  attrs: Partial<typeof contentIdeas.$inferInsert> & { state?: ContentIdeaState } = {},
  options?: FactoryOptions,
): Promise<ContentIdeaRow> {
  const { state = 'draft', ...columns } = attrs;
  const n = nextSequence();
  const clientId = columns.clientId ?? (await createClient({}, options)).id;
  return first(
    await database(options)
      .insert(contentIdeas)
      .values({
        month: currentMonth(),
        title: `Tema ${n}`,
        position: n,
        ...contentIdeaStateColumns(state),
        ...columns,
        clientId,
      })
      .returning(),
    'tema da pauta',
  );
}

// ---------------------------------------------------------------------------
// Pedidos de material (frente A)

export type MaterialRequestState = 'draft' | 'open' | 'completed' | 'canceled';

function materialRequestStateColumns(
  state: MaterialRequestState,
): Partial<typeof materialRequests.$inferInsert> {
  switch (state) {
    case 'draft':
      return { status: MaterialRequestStatus.Draft };
    case 'open':
      return { status: MaterialRequestStatus.Open, sentAt: daysFromNow(-1) };
    case 'completed':
      return {
        status: MaterialRequestStatus.Completed,
        sentAt: daysFromNow(-3),
        completedAt: daysFromNow(-1),
      };
    case 'canceled':
      return { status: MaterialRequestStatus.Canceled, canceledAt: daysFromNow(-1) };
  }
}

/** Pedido de material em rascunho, com prazo daqui a 7 dias, por padrão. */
export async function createMaterialRequest(
  attrs: Partial<typeof materialRequests.$inferInsert> & { state?: MaterialRequestState } = {},
  options?: FactoryOptions,
): Promise<MaterialRequestRow> {
  const { state = 'draft', ...columns } = attrs;
  const n = nextSequence();
  const clientId = columns.clientId ?? (await createClient({}, options)).id;
  return first(
    await database(options)
      .insert(materialRequests)
      .values({
        title: `Pedido de material ${n}`,
        dueOn: daysFromNow(7).toISOString().slice(0, 10),
        ...materialRequestStateColumns(state),
        ...columns,
        clientId,
      })
      .returning(),
    'pedido de material',
  );
}

/** Item de mídia pendente; herda o cliente do pedido (padrão: um pedido aberto novo). */
export async function createMaterialRequestItem(
  attrs: Partial<typeof materialRequestItems.$inferInsert> & {
    request?: Pick<MaterialRequestRow, 'id' | 'clientId'>;
  } = {},
  options?: FactoryOptions,
): Promise<MaterialRequestItemRow> {
  const { request: given, ...columns } = attrs;
  const n = nextSequence();
  const request = given ?? (await createMaterialRequest({ state: 'open' }, options));
  return first(
    await database(options)
      .insert(materialRequestItems)
      .values({
        label: `Item ${n}`,
        kind: MaterialItemKind.Media,
        status: MaterialItemStatus.Pending,
        position: n % 30,
        ...columns,
        requestId: request.id,
        clientId: request.clientId,
      })
      .returning(),
    'item do pedido de material',
  );
}

// ---------------------------------------------------------------------------
// Conferência CFM (frente C)

/** Perfil CFM de cliente da área médica, identificação "Em cada peça". */
export async function createClientComplianceProfile(
  attrs: Partial<typeof clientComplianceProfiles.$inferInsert> = {},
  options?: FactoryOptions,
): Promise<ClientComplianceProfileRow> {
  const clientId = attrs.clientId ?? (await createClient({}, options)).id;
  return first(
    await database(options)
      .insert(clientComplianceProfiles)
      .values({
        area: ComplianceArea.Medical,
        identificationPlacement: IdentificationPlacement.EachPiece,
        ...attrs,
        clientId,
      })
      .returning(),
    'perfil CFM',
  );
}

/** Respostas mínimas do schema v1 (o Zod de verdade é da trilha C2). */
export function complianceAnswersV1(): Record<string, unknown> {
  return {
    v: 1,
    identification: { confirmed: true },
    patient: 'none',
    beforeAfter: { present: false },
    price: { present: false },
    artTextChecked: true,
    riskTerms: [],
  };
}

/** SHA-256 (hex) de um texto: o "conteúdo conferido" das fábricas. */
export function contentSha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

/** Conferência em rascunho por padrão; `state: 'confirmed'` grava a confirmação (imutável). */
export async function createPostComplianceCheck(
  attrs: Partial<typeof postComplianceChecks.$inferInsert> & {
    post?: Pick<PostRow, 'id' | 'clientId' | 'currentVersion'>;
    state?: 'draft' | 'confirmed';
  } = {},
  options?: FactoryOptions,
): Promise<PostComplianceCheckRow> {
  const { post: given, state = 'draft', ...columns } = attrs;
  const post = given ?? (await createPost({}, options));
  const confirmed =
    state === 'confirmed'
      ? {
          status: ComplianceCheckStatus.Confirmed,
          confirmedAt: new Date(),
          confirmedByName: 'Gestor de teste',
        }
      : { status: ComplianceCheckStatus.Draft };
  return first(
    await database(options)
      .insert(postComplianceChecks)
      .values({
        postVersion: post.currentVersion,
        contentSha256: contentSha256(`post-${post.id}-v${post.currentVersion}`),
        identificationPlacement: IdentificationPlacement.EachPiece,
        answers: complianceAnswersV1(),
        ...confirmed,
        ...columns,
        postId: post.id,
        clientId: post.clientId,
      })
      .returning(),
    'conferência CFM',
  );
}

// ---------------------------------------------------------------------------
// Termos de imagem (frente C)

/**
 * Termo de paciente adulto, só Instagram, assinado hoje e sem validade, com arquivo. `subjectName`
 * e `guardianName` vêm em claro e são gravados cifrados (como o caso de uso da C1).
 */
export async function createImageConsent(
  attrs: Partial<typeof imageConsents.$inferInsert> & {
    subjectName?: string;
    guardianName?: string | null;
    withFile?: boolean;
  } = {},
  options?: FactoryOptions,
): Promise<ImageConsentRow> {
  const { subjectName, guardianName, withFile = true, ...columns } = attrs;
  const n = nextSequence();
  const clientId = columns.clientId ?? (await createClient({}, options)).id;
  const file = withFile
    ? {
        filePath: `clients/${clientId}/autorizacoes/termo-${n}.pdf`,
        fileMime: 'application/pdf',
        fileSize: 120_000,
        fileSha256: randomBytes(32).toString('hex'),
      }
    : {};
  return first(
    await database(options)
      .insert(imageConsents)
      .values({
        subjectKind: ImageSubjectKind.Patient,
        subjectNameEncrypted: encryptSecret(subjectName ?? `Pessoa fictícia ${n}`),
        guardianNameEncrypted:
          guardianName === undefined || guardianName === null ? null : encryptSecret(guardianName),
        purpose: 'Divulgação do tratamento nas redes da clínica.',
        channels: [ConsentChannel.Instagram],
        // "Hoje" no fuso padrão do cliente das fábricas (America/Sao_Paulo): a data em UTC passa à
        // frente entre 00:00 e 03:00 UTC e a edição recusaria a assinatura "depois de hoje".
        signedOn: localDateIn(new Date(), 'America/Sao_Paulo'),
        ...file,
        ...columns,
        clientId,
      })
      .returning(),
    'termo de imagem',
  );
}

/** Liga o termo a uma mídia do mesmo cliente (padrão: uma imagem nova). */
export async function linkImageConsentMedia(
  input: {
    consent: Pick<ImageConsentRow, 'id' | 'clientId'>;
    mediaAsset?: Pick<MediaAssetRow, 'id'>;
    createdBy?: number | null;
  },
  options?: FactoryOptions,
): Promise<ImageConsentMediaRow> {
  const media =
    input.mediaAsset ?? (await createMediaAsset({ clientId: input.consent.clientId }, options));
  return first(
    await database(options)
      .insert(imageConsentMedia)
      .values({
        clientId: input.consent.clientId,
        imageConsentId: input.consent.id,
        mediaAssetId: media.id,
        createdBy: input.createdBy ?? null,
      })
      .returning(),
    'vínculo termo↔mídia',
  );
}

/** Registro de retirada de um post publicado (padrão: um post publicado novo do cliente). */
export async function createImageConsentPostTakedown(
  input: {
    consent: Pick<ImageConsentRow, 'id' | 'clientId'>;
    post?: Pick<PostRow, 'id'>;
    acknowledgedBy?: number | null;
  },
  options?: FactoryOptions,
): Promise<ImageConsentPostTakedownRow> {
  const post =
    input.post ??
    (await createPost({ clientId: input.consent.clientId, state: 'published' }, options));
  return first(
    await database(options)
      .insert(imageConsentPostTakedowns)
      .values({
        clientId: input.consent.clientId,
        imageConsentId: input.consent.id,
        postId: post.id,
        acknowledgedBy: input.acknowledgedBy ?? null,
        acknowledgedByName: 'Gestor de teste',
        acknowledgedAt: new Date(),
      })
      .returning(),
    'retirada de post',
  );
}
