import 'server-only';
import { auditWebappChange } from '@/server/audit/webapp';
import { type RequestContext, requireContextUser } from '@/server/authz/context';
import { clientPolicy, galleryPolicy } from '@/server/authz/policies';
import { assertCan } from '@/server/authz/policy';
import { withTransaction } from '@/server/db/client';
import { galleries } from '@/server/db/schema';
import { parseInput } from '@/server/lib/validation';
import { findClientByUlid } from '@/server/modules/clients/queries';
import { ensureRootFolderInTx, insertFolderInTx } from '@/server/modules/media/actions/folders';
import { getAgencyBranding } from '@/server/modules/settings/agency';
import { GalleryStatus } from '@/shared/enums';
import {
  defaultWatermark,
  GALLERY_MESSAGES,
  galleryDatesProblems,
  galleryProofHash,
  type WatermarkConfig,
} from '@/shared/rules/galleries';
import { MEDIA_FOLDER_NAME_MAX } from '@/shared/rules/media';
import { galleryCreateSchema } from '@/shared/schemas/galleries';
import { freezeGalleryPackage } from '../package';
import { assertClientActive, type GalleryRow } from '../records';
import { readAgencyWatermarkDefault, watermarkLogoAvailable } from '../watermark-settings';
import {
  clientTimeZone,
  datesProblemsToFields,
  dueAtFromLocal,
  expiresAtFromDay,
  fieldsError,
} from './shared';

/** Pasta-mãe das galerias na biblioteca do cliente. */
export const GALLERIES_ROOT_FOLDER = 'Galerias';

/** Nome da pasta da galeria: o título, cortado no limite das pastas (o " (2)" vem depois). */
export function galleryFolderName(title: string): string {
  const name = Array.from(title.replace(/\s+/g, ' ').trim())
    .slice(0, MEDIA_FOLDER_NAME_MAX)
    .join('')
    .trim();
  return name === '' ? 'Galeria' : name;
}

/**
 * A marca d'água da galeria nova: a padrão da agência. Padrão com logo que sumiu do disco cai
 * para o texto padrão (a galeria nasce usável; a agência troca na aba Configurações).
 */
async function initialWatermark(): Promise<WatermarkConfig> {
  const configured = await readAgencyWatermarkDefault();
  if (configured.kind === 'logo' && !(await watermarkLogoAvailable(configured))) {
    return defaultWatermark((await getAgencyBranding()).name);
  }
  return configured;
}

/**
 * "Nova galeria" (ESPEC-FASES-2-4, F.2.1-A e F.5.1):
 *
 * - autoriza `galleries.manage` (create), confere o cliente (inexistente ou arquivado → 404; fora
 *   do alcance → 403) e `update` no cliente;
 * - datas no fuso do cliente: prazo (`datetime-local`) e "Disponível até" (o fim do dia);
 *   `galleryDatesProblems` (prazo no futuro, validade depois do prazo, paciente com validade de
 *   no máximo 90 dias) → 422 por campo;
 * - numa transação: a pasta "Galerias" (se faltar) e "Galerias › {título}" (título repetido ganha
 *   " (2)") pelo mesmo caminho da "Nova pasta" (`insertFolderInTx`), a galeria em rascunho com a
 *   cópia da marca padrão e o hash dela, e a auditoria `created`;
 * - o "Pacote" (ESPEC-FASE-5, G5-D3) é relido no servidor e congelado (origem, nome e valor):
 *   pacote do catálogo arquivado no meio → 409; os números continuam vindo dos campos.
 */
export async function createGallery(
  ctx: RequestContext,
  input: unknown,
  now: Date = new Date(),
): Promise<{ gallery: GalleryRow; message: string }> {
  assertCan(ctx, galleryPolicy, 'create');
  const actor = requireContextUser(ctx);
  const data = parseInput(galleryCreateSchema, input);
  const client = await findClientByUlid(data.clientUlid);
  assertCan(ctx, clientPolicy, 'view', client);
  assertCan(ctx, galleryPolicy, 'update', {
    clientId: client.id,
    status: GalleryStatus.Draft,
    containsPatients: data.containsPatients,
  });

  const timeZone = clientTimeZone(client);
  const selectionDueAt = dueAtFromLocal(data.dueLocal, timeZone);
  const expiresAt = expiresAtFromDay(data.expiresOn, timeZone);
  const problems = galleryDatesProblems({
    now,
    mode: data.mode,
    selectionDueAt,
    expiresAt,
    containsPatients: data.containsPatients,
    timeZone,
  });
  if (Object.keys(problems).length > 0) {
    throw fieldsError(datesProblemsToFields(problems));
  }
  const watermark = await initialWatermark();
  const hash = galleryProofHash(watermark, false);

  const gallery = await withTransaction(async (tx) => {
    const root = await ensureRootFolderInTx(tx, client.id, GALLERIES_ROOT_FOLDER);
    const folder = await insertFolderInTx(tx, {
      clientId: client.id,
      parent: root,
      name: galleryFolderName(data.title),
      onTaken: 'suffix',
    });
    // O cliente (FOR KEY SHARE): arquivado no meio do caminho → 404.
    await assertClientActive(tx, client.id);
    // G5-D3: relê o pacote (catálogo FOR SHARE; contrato do mesmo cliente) e congela a cópia.
    const frozen = await freezeGalleryPackage(tx, ctx, client.id, data.package);
    const [created] = await tx
      .insert(galleries)
      .values({
        clientId: client.id,
        title: data.title,
        message: data.message,
        sessionDate: data.sessionDate,
        mode: data.mode,
        status: GalleryStatus.Draft,
        mediaFolderId: folder.id,
        includedCount: data.includedCount,
        allowExtras: data.allowExtras,
        extraPriceCents: data.extraPrice,
        selectionDueAt,
        expiresAt,
        ...frozen,
        containsPatients: data.containsPatients,
        watermark,
        watermarkHash: hash,
        watermarkOnGrid: false,
        createdBy: actor.id,
      })
      .returning();
    if (created === undefined) {
      throw new Error('Não foi possível gravar a galeria.');
    }
    await auditWebappChange(tx, {
      model: 'Gallery',
      event: 'created',
      subjectId: created.id,
      clientId: created.clientId,
      after: created,
      causer: ctx,
    });
    return created;
  });
  return { gallery, message: GALLERY_MESSAGES.created };
}
