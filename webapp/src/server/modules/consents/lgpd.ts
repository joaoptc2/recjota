import 'server-only';
import { asc, eq } from 'drizzle-orm';
import type { DbOrTx } from '@/server/db/client';
import {
  imageConsentMedia,
  imageConsentPostTakedowns,
  imageConsents,
  mediaAssets,
  posts,
} from '@/server/db/schema';
import { ATTACHMENT_FORMATS, attachmentKindOfPath } from '@/server/lib/attachment-formats';
import { exportRow } from '@/server/modules/lgpd/export-rows';
import { CONSENT_STATUS_LABELS } from '@/shared/rules/consents';
import { clientBasicsOf, clientToday, decryptConsentNames, statusOf } from './records';

/**
 * As autorizações de imagem na exportação LGPD (ESPEC-FASE-5, C.7; a trilha X1 põe no .zip, e só
 * quando quem exporta tem `consents.view` — senão o `LEIA-ME.txt` explica):
 *
 * - `autorizacoes_imagem.json`: cada termo em snake_case, com os **nomes decifrados**
 *   (`subject_name`, `guardian_name`) e a situação do dia; **sem** `file_path` nem as colunas
 *   `_encrypted`.
 * - `autorizacoes_midias.json`: os vínculos termo ↔ mídia, com os ULIDs dos dois.
 * - `autorizacoes_retiradas.json`: as retiradas registradas ("Já retirei do ar").
 * - `files`: o arquivo de cada termo, para a pasta `autorizacoes/<ulid>.<ext>` do .zip.
 *
 * Na conexão (ou transação) de quem exporta, sem trava.
 */
export interface ConsentExport {
  consents: Record<string, unknown>[];
  media: Record<string, unknown>[];
  takedowns: Record<string, unknown>[];
  files: Array<{ relativePath: string; archivePath: string }>;
}

const HIDDEN_COLUMNS = ['file_path', 'subject_name_encrypted', 'guardian_name_encrypted'] as const;

export async function exportClientConsents(
  db: DbOrTx,
  clientId: number,
  now: Date = new Date(),
): Promise<ConsentExport> {
  const client = await clientBasicsOf(db, clientId);
  const today = client === null ? now.toISOString().slice(0, 10) : clientToday(client, now);
  const rows = await db
    .select()
    .from(imageConsents)
    .where(eq(imageConsents.clientId, clientId))
    .orderBy(asc(imageConsents.id));
  const ulidById = new Map(rows.map((row) => [row.id, row.ulid]));
  const files: ConsentExport['files'] = [];
  const consents = rows.map((row) => {
    const out = exportRow(imageConsents, row);
    for (const column of HIDDEN_COLUMNS) {
      delete out[column];
    }
    const names = decryptConsentNames(row);
    const status = statusOf(row, today);
    if (row.filePath !== null) {
      const kind = attachmentKindOfPath(row.filePath);
      const extension = kind === null ? 'bin' : ATTACHMENT_FORMATS[kind].extension;
      files.push({
        relativePath: row.filePath,
        archivePath: `autorizacoes/${row.ulid}.${extension}`,
      });
    }
    return {
      ...out,
      subject_name: names.subjectName,
      guardian_name: names.guardianName,
      tem_arquivo: row.filePath !== null,
      situacao: CONSENT_STATUS_LABELS[status],
    };
  });

  const links = await db
    .select({ link: imageConsentMedia, mediaUlid: mediaAssets.ulid })
    .from(imageConsentMedia)
    .innerJoin(mediaAssets, eq(mediaAssets.id, imageConsentMedia.mediaAssetId))
    .where(eq(imageConsentMedia.clientId, clientId))
    .orderBy(asc(imageConsentMedia.id));
  const takedowns = await db
    .select({ takedown: imageConsentPostTakedowns, postUlid: posts.ulid })
    .from(imageConsentPostTakedowns)
    .innerJoin(posts, eq(posts.id, imageConsentPostTakedowns.postId))
    .where(eq(imageConsentPostTakedowns.clientId, clientId))
    .orderBy(asc(imageConsentPostTakedowns.id));

  return {
    consents,
    media: links.map((row) => ({
      ...exportRow(imageConsentMedia, row.link),
      autorizacao_ulid: ulidById.get(row.link.imageConsentId) ?? null,
      midia_ulid: row.mediaUlid,
    })),
    takedowns: takedowns.map((row) => ({
      ...exportRow(imageConsentPostTakedowns, row.takedown),
      autorizacao_ulid: ulidById.get(row.takedown.imageConsentId) ?? null,
      post_ulid: row.postUlid,
    })),
    files,
  };
}
