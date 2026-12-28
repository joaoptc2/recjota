import 'server-only';
import { getTableColumns, getTableName } from 'drizzle-orm';
import type { PgTable } from 'drizzle-orm/pg-core';
import { maskPayloadSecrets } from '@/server/lib/secret-mask';
import { slugify } from '@/server/modules/media/rules';
import { toLaravelIso8601 } from '@/shared/rules/datetime';
import { FINANCE_LGPD_TEXT } from '@/shared/rules/finance-lgpd';

/**
 * Regras puras da exportação LGPD (ARQUITETURA §30): que colunas saem de cada tabela, como os
 * valores são escritos, o nome do .zip, o `LEIA-ME.txt` e o JSON em partes (para o arquivo nunca
 * ir inteiro para a memória).
 *
 * Linhas na forma do Laravel (`getAttributes()`: nomes de coluna em snake_case), com os valores
 * normalizados (decisão, CLIENTES-287): datas em ISO 8601 UTC (`2026-12-01T10:00:00+00:00`, o
 * `toIso8601String()` que o Laravel usava em `pessoas` e `auditoria`), dias como `AAAA-MM-DD`,
 * booleanos `true`/`false` e JSON como objeto (no MySQL saíam crus: texto, 0/1 e o JSON dentro
 * de uma string).
 */

/**
 * Colunas que **nunca** saem, de tabela nenhuma: a lista do Laravel (`access_token`,
 * `refresh_token`, `password`, `remember_token`, `token_hash`, `raw`) e as colunas cifradas ou de
 * segredo que o webapp tem (`two_factor_*`, as chaves e o endereço do Web Push).
 */
export const EXPORT_SECRET_COLUMNS: readonly string[] = Object.freeze([
  'access_token',
  'refresh_token',
  'password',
  'remember_token',
  'token_hash',
  'raw',
  'two_factor_secret',
  'two_factor_recovery_codes',
  'endpoint',
  'p256dh',
  'auth',
]);

/**
 * Colunas que saem só de algumas tabelas:
 * - `token` de `approval_links`, `invitations` e `password_reset_tokens`: o SHA-256 do link (o
 *   Laravel exportava o do link mágico, contra o próprio LEIA-ME, CLIENTES-026/APROVACAO-212);
 * - caminhos internos do armazenamento (`logo_path`, `avatar_path`, `local_*_path`,
 *   `public_temp_*`, `path`, `cover_path`): não servem a quem recebe e mudam de servidor para
 *   servidor (decisão, CLIENTES-304); os arquivos que vão no zip são citados pelo nome da entrada;
 * - colunas internas que o Laravel não tem (`posts.lock_version`, `media_assets.processing_status`);
 * - das galerias, do comercial e do financeiro (só do webapp), o que a tabela A.14 da ESPEC-FASES-2-4
 *   manda omitir.
 */
export const EXPORT_OMITTED_BY_TABLE: Readonly<Record<string, readonly string[]>> = Object.freeze({
  approval_links: ['token'],
  invitations: ['token'],
  password_reset_tokens: ['token'],
  clients: ['logo_path'],
  users: ['avatar_path'],
  media_assets: [
    'local_path',
    'local_thumb_path',
    'local_preview_path',
    'public_temp_path',
    'public_temp_expires_at',
    'processing_status',
  ],
  reports: ['path'],
  post_media: ['cover_path'],
  posts: ['lock_version'],
  // Galerias (ESPEC-FASES-2-4, A.14): PIN cifrado e cópia cifrada do link pessoal nunca saem; o
  // hash da marca d'água, os contadores de versão e os caminhos das provas, da grade e do .zip
  // são internos (o `token_hash` da pessoa já sai por `EXPORT_SECRET_COLUMNS`).
  galleries: [
    'pin_encrypted',
    'watermark_hash',
    'lock_version',
    'selection_version',
    'release_version',
  ],
  gallery_items: ['proof_path', 'grid_path', 'proof_watermark_hash'],
  gallery_reviewers: ['token_encrypted'],
  gallery_downloads: ['path'],
  // Comercial (ESPEC-FASES-2-4, A.14): caminhos dos PDFs e da evidência do aceite informado, o
  // HTML congelado (vai como arquivo `orcamentos/<numero>-v<n>.html` e `contratos/...`) e os
  // contadores de versão. Os hashes da trilha e do aceite são a prova e saem.
  quotes: ['lock_version'],
  quote_versions: ['pdf_path', 'document_html', 'lock_version'],
  quote_acceptances: ['reported_evidence_path', 'receipt_pdf_path'],
  contracts: ['lock_version'],
  contract_versions: ['pdf_path', 'final_pdf_path', 'document_html', 'lock_version'],
  commercial_leads: ['lock_version'],
  // Financeiro (ESPEC-FASES-2-4, A.14 e H.9): contadores de versão, a chave de idempotência do
  // recebimento e o caminho do arquivo no disco (o arquivo vai no zip pelo nome da entrada). O
  // `token_hash` do link de cobrança já sai por `EXPORT_SECRET_COLUMNS`.
  finance_recurrences: ['lock_version'],
  finance_entries: ['lock_version'],
  finance_payments: ['idempotency_key'],
  finance_files: ['path'],
  // Fase 5 (ESPEC-FASE-5, C.7; bloco da trilha F0): o termo de autorização de imagem nunca sai com
  // o nome cifrado nem com o caminho do arquivo. A trilha X1 leva os nomes decifrados em
  // `autorizacoes_imagem.json` (só com `consents.view` de quem exporta) e completa as colunas internas.
  image_consents: ['subject_name_encrypted', 'guardian_name_encrypted', 'file_path'],
});

/** Colunas JSON com respostas da API: passam de novo pela máscara de segredos. */
const MASKED_JSON_COLUMNS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  publish_logs: ['request', 'response'],
  posts: ['publish_meta'],
});

function serialize(value: unknown): unknown {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : toLaravelIso8601(value);
  }
  if (value === undefined) {
    return null;
  }
  return value;
}

/** Nomes das colunas (snake_case) que saem de uma tabela. */
export function exportedColumns(table: PgTable): string[] {
  const name = getTableName(table);
  const omitted = new Set([...EXPORT_SECRET_COLUMNS, ...(EXPORT_OMITTED_BY_TABLE[name] ?? [])]);
  return Object.values(getTableColumns(table))
    .map((column) => column.name)
    .filter((column) => !omitted.has(column));
}

/**
 * Uma linha do Drizzle (chaves em camelCase) como o Laravel exportava (snake_case), sem as
 * colunas proibidas e com os valores normalizados.
 */
export function exportRow(table: PgTable, row: Record<string, unknown>): Record<string, unknown> {
  const name = getTableName(table);
  const omitted = new Set([...EXPORT_SECRET_COLUMNS, ...(EXPORT_OMITTED_BY_TABLE[name] ?? [])]);
  const masked = new Set(MASKED_JSON_COLUMNS[name] ?? []);
  const out: Record<string, unknown> = {};
  for (const [key, column] of Object.entries(getTableColumns(table))) {
    if (omitted.has(column.name)) {
      continue;
    }
    const value = serialize(row[key]);
    out[column.name] =
      masked.has(column.name) && value !== null ? maskPayloadSecrets(value, []) : value;
  }
  return out;
}

/** `class_basename` do Laravel para o apelido polimórfico do webapp (`alvo` da auditoria). */
const SUBJECT_CLASS: Readonly<Record<string, string>> = Object.freeze({
  brief: 'Brief',
  client: 'Client',
  client_setting: 'ClientSetting',
  cloud_connection: 'CloudConnection',
  post: 'Post',
  social_account: 'SocialAccount',
  user: 'User',
});

export interface AuditRowLike {
  createdAt: Date;
  event: string | null;
  description: string;
  subjectType: string | null;
  subjectId: number | null;
  causerId: number | null;
  properties: Record<string, unknown> | null;
}

/** Uma linha de `auditoria.json` (CLIENTES-031): `quando`, `evento`, `descricao`, `alvo`, `por`, `propriedades`. */
export function auditEntry(row: AuditRowLike): Record<string, unknown> {
  const subjectClass =
    row.subjectType === null ? '' : (SUBJECT_CLASS[row.subjectType] ?? row.subjectType);
  return {
    quando: toLaravelIso8601(row.createdAt),
    evento: row.event,
    descricao: row.description,
    alvo: `${subjectClass}#${row.subjectId ?? ''}`,
    por: row.causerId,
    propriedades: maskPayloadSecrets(row.properties ?? {}, []),
  };
}

function compactTimestamp(now: Date): string {
  const iso = now.toISOString();
  return `${iso.slice(0, 4)}${iso.slice(5, 7)}${iso.slice(8, 10)}-${iso.slice(11, 13)}${iso.slice(14, 16)}${iso.slice(17, 19)}`;
}

/**
 * Nome do download (CLIENTES-024, CLIENTES-270): `dados-{slug do nome}-{AAAAMMDD-HHMMSS}.zip`, hora
 * UTC, slug do `Str::slug` do Laravel ("@" vira "at"; nome sem letra nem número dá slug vazio:
 * `dados--…zip`, como lá). Nada é gravado no servidor com esse nome (o zip sai em stream), então
 * duas exportações no mesmo segundo não se sobrescrevem.
 */
export function exportFilename(clientName: string, now: Date): string {
  return `dados-${slugify(clientName)}-${compactTimestamp(now)}.zip`;
}

/**
 * `LEIA-ME.txt` (CLIENTES-098): o texto do Laravel, mais a linha dos PDFs (divergência, §30), a das
 * galerias (Fase 2) e a do financeiro (Fase 4), com o aviso de que as notas ficaram de fora quando
 * quem exportou não as vê (`financeWithoutInvoices`, o gestor).
 */
export function exportReadme(
  clientName: string,
  agencyName: string,
  now: Date,
  options: { financeWithoutInvoices?: boolean } = {},
): string {
  const when = `${now.toISOString().slice(0, 10)} ${now.toISOString().slice(11, 19)}`;
  return [
    `Exportação de dados do cliente "${clientName}" — ${when} (UTC)`,
    '',
    'Cada arquivo .json corresponde a uma tabela do sistema. Datas estão em UTC.',
    'Tokens de acesso a redes sociais e nuvens, senhas e hashes de links não são exportados.',
    'A pasta miniaturas/ traz as miniaturas dos arquivos da biblioteca; os originais',
    'vindos de Google Drive/OneDrive continuam na nuvem do cliente.',
    'A pasta relatorios/ traz os PDFs dos relatórios mensais (o nome leva o mês e o ulid de relatorios.json).',
    'As galerias saem nos arquivos galerias*.json (escolhas, comentários, envios e atividade); as',
    "prévias com marca d'água e os arquivos .zip não entram: as fotos são as da biblioteca (midias.json).",
    ...FINANCE_LGPD_TEXT.readme,
    ...(options.financeWithoutInvoices === true ? [FINANCE_LGPD_TEXT.readmeWithoutInvoices] : []),
    '',
    `Gerado por ${agencyName}.`,
  ].join('\n');
}

/** Entrada da miniatura no zip (só o ULID, conferido: nada do nome do arquivo entra). */
export function thumbnailEntryName(assetUlid: string): string | null {
  return /^[0-9A-HJKMNP-TV-Z]{26}$/.test(assetUlid) ? `miniaturas/${assetUlid}.webp` : null;
}

/** Entrada do PDF no zip: `relatorios/relatorio-AAAA-MM-{ulid}.pdf`. */
export function reportEntryName(reportUlid: string, periodStart: string): string | null {
  if (!/^[0-9A-HJKMNP-TV-Z]{26}$/.test(reportUlid) || !/^\d{4}-\d{2}-\d{2}$/.test(periodStart)) {
    return null;
  }
  return `relatorios/relatorio-${periodStart.slice(0, 7)}-${reportUlid}.pdf`;
}

/** JSON indentado com 4 espaços, sem escapar Unicode nem barras (o `JSON_PRETTY_PRINT` do PHP). */
export function prettyJson(value: unknown): string {
  return JSON.stringify(value, null, 4);
}

/**
 * Uma lista JSON em partes, sem montar a lista inteira: `[`, cada item indentado como o
 * `prettyJson` da lista faria, `]`. Lista vazia → `[]`.
 */
export async function* jsonArrayChunks(
  batches: AsyncIterable<readonly unknown[]>,
): AsyncGenerator<string> {
  let first = true;
  for await (const batch of batches) {
    for (const item of batch) {
      const body = prettyJson(item)
        .split('\n')
        .map((line) => `    ${line}`)
        .join('\n');
      yield `${first ? '[\n' : ',\n'}${body}`;
      first = false;
    }
  }
  yield first ? '[]' : '\n]';
}
