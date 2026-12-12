import 'server-only';
import path from 'node:path';
import { LARAVEL_MORPH_CLASSES, LARAVEL_NOTIFICATION_CLASSES } from '@/server/db/schema';
import { isSensitiveKey } from '@/server/lib/logger';
import { maskSecret } from '@/server/lib/secret-mask';
import { RoleName } from '@/shared/enums';
import { PostStatus } from '@/shared/enums/post-status';

/**
 * Regras puras do importador do Laravel (ARQUITETURA §31): migrations esperadas, papel principal,
 * pedido de aprovação pendente que fica, marca `publish_unconfirmed`, caminhos de arquivo,
 * classes polimórficas e as propriedades da auditoria.
 */

/**
 * As migrations do Laravel que este importador conhece (`../database/migrations`, na ordem). O
 * banco de origem precisa ter exatamente estas: faltando uma, o schema é mais velho; sobrando,
 * mais novo que o importador (`tests/unit/import/rules.test.ts` confere contra a pasta).
 */
export const EXPECTED_LARAVEL_MIGRATIONS: readonly string[] = Object.freeze([
  '0001_01_01_000000_create_users_table',
  '0001_01_01_000001_create_cache_table',
  '0001_01_01_000002_create_jobs_table',
  '2026_09_14_180443_create_permission_tables',
  '2026_09_14_180444_create_activity_log_table',
  '2026_09_14_180445_add_event_column_to_activity_log_table',
  '2026_09_14_180446_add_batch_uuid_column_to_activity_log_table',
  '2026_09_14_190000_create_clients_table',
  '2026_09_14_190100_create_campaigns_table',
  '2026_09_14_190200_create_social_accounts_table',
  '2026_09_14_190300_create_media_tables',
  '2026_09_14_190400_create_posts_table',
  '2026_09_14_190500_create_approvals_table',
  '2026_09_14_190600_create_comments_table',
  '2026_09_14_190700_create_operations_tables',
  '2026_09_14_190800_create_metrics_tables',
  '2026_09_14_190900_create_settings_table',
  '2026_09_14_191000_create_invitations_table',
  '2026_09_18_120000_create_hashtag_sets_table',
  '2026_09_19_154600_create_notifications_table',
  '2026_09_21_100000_add_token_lifecycle_to_social_accounts_table',
  '2026_09_21_130000_create_publish_logs_and_container_tracking',
  '2026_09_22_100000_add_identity_and_consent_to_cloud_connections_table',
  '2026_09_22_110000_create_reports_table',
  '2026_09_22_120000_add_phase7_indexes',
]);

export function compareMigrations(found: readonly string[]): {
  missing: string[];
  unknown: string[];
} {
  const expected = new Set(EXPECTED_LARAVEL_MIGRATIONS);
  const present = new Set(found);
  return {
    missing: EXPECTED_LARAVEL_MIGRATIONS.filter((name) => !present.has(name)),
    unknown: [...present].filter((name) => !expected.has(name)),
  };
}

/**
 * Papel global do webapp a partir dos papéis do spatie (`model_has_roles`), na ordem do id do
 * papel — a ordem em que o MySQL os devolvia ao `primaryRole()` do Laravel (`roles->first()`, com
 * os papéis criados na ordem de `RoleName::cases()`). Nomes que não são papel do sistema ficam de
 * fora, como o `tryFrom` do Laravel.
 */
export function pickPrimaryRole(namesInRoleIdOrder: readonly string[]): {
  role: RoleName | null;
  ignored: string[];
  multiple: boolean;
} {
  const valid = namesInRoleIdOrder.filter((name): name is RoleName =>
    (RoleName.values as readonly string[]).includes(name),
  );
  return {
    role: valid[0] ?? null,
    ignored: namesInRoleIdOrder.filter((name) => !valid.includes(name as RoleName)),
    multiple: valid.length > 1,
  };
}

export interface PendingApprovalRow {
  id: number;
  postId: number;
  postVersion: number;
  status: string;
  requestedAt: Date | null;
}

/**
 * Pedidos pendentes de uma mesma versão de post (a corrida do Laravel, APROVACAO-307): só o
 * mais recente fica (`requested_at`, depois `id`; data inválida conta como a mais antiga). Os
 * outros não entram — o índice único parcial da migration 0003 recusaria, nenhum tem decisão e
 * nenhuma tabela aponta para `approvals.id` (ARQUITETURA §21). Devolve os ids que ficam de fora.
 */
export function supersededPendingApprovals(rows: readonly PendingApprovalRow[]): Set<number> {
  const latest = new Map<string, PendingApprovalRow>();
  for (const row of rows) {
    if (row.status !== 'pending') {
      continue;
    }
    const key = `${row.postId}:${row.postVersion}`;
    const current = latest.get(key);
    const time = row.requestedAt?.getTime() ?? Number.NEGATIVE_INFINITY;
    const currentTime = current?.requestedAt?.getTime() ?? Number.NEGATIVE_INFINITY;
    if (
      current === undefined ||
      time > currentTime ||
      (time === currentTime && row.id > current.id)
    ) {
      latest.set(key, row);
    }
  }
  const keep = new Set([...latest.values()].map((row) => row.id));
  return new Set(
    rows.filter((row) => row.status === 'pending' && !keep.has(row.id)).map((row) => row.id),
  );
}

export interface SettingRow {
  id: number;
  key: string;
  clientId: number | null;
}

/**
 * Ajustes da agência repetidos (`settings` com a mesma `key` e `client_id` nulo). O único
 * (`key`, `client_id`) do MySQL aceita várias linhas com `client_id` nulo, e o `Settings::set` do
 * Laravel faz `updateOrCreate` sem trava — dois salvamentos ao mesmo tempo gravam duas linhas. O
 * índice do webapp é `NULLS NOT DISTINCT` (ARQUITETURA §3.1) e recusaria a segunda. Fica a de
 * **maior id**: é o valor que o Laravel mostrava (o `Settings::all()` faz `pluck('value', 'key')`,
 * que fica com a última linha lida, na ordem do índice (`key`, `client_id`, `id`)). Os ajustes de
 * cliente (`client_id` preenchido) não repetem: o único do MySQL vale para eles. Devolve os ids que
 * ficam de fora.
 */
export function supersededAgencySettings(rows: readonly SettingRow[]): Set<number> {
  const latest = new Map<string, number>();
  for (const row of rows) {
    if (row.clientId !== null) {
      continue;
    }
    const current = latest.get(row.key);
    if (current === undefined || row.id > current) {
      latest.set(row.key, row.id);
    }
  }
  const keep = new Set(latest.values());
  return new Set(
    rows.filter((row) => row.clientId === null && !keep.has(row.id)).map((row) => row.id),
  );
}

export interface PublishLogView {
  stage: string;
  succeeded: boolean;
  response: unknown;
}

/** Recusa da Meta registrada pelo `PublishLogger` do Laravel: HTTP 4xx com código ≠ 1 e 2. */
export function isMetaRefusal(response: unknown): boolean {
  const error = (response as { error?: unknown } | null)?.error as
    | { http_status?: unknown; code?: unknown }
    | undefined;
  if (error === undefined || error === null || typeof error !== 'object') {
    return false;
  }
  const status = Number(error.http_status);
  const code = error.code === undefined || error.code === null ? null : Number(error.code);
  return (
    Number.isInteger(status) &&
    status >= 400 &&
    status < 500 &&
    code !== null &&
    Number.isInteger(code) &&
    code !== 1 &&
    code !== 2
  );
}

/**
 * A marca `publish_meta.publish_unconfirmed` (ARQUITETURA §25; PENDENCIAS, casos a e b) para um
 * post com container e sem id de mídia:
 * (a) "Falhou": a última falha da etapa `publish` no `publish_logs` não é recusa da Meta (a regra
 *     de `mediaPublishUnanswered`: 4xx com código ≠ 1 e 2 é recusa), ou não há falha de
 *     `publish` que decida — no Laravel o container só ficava depois de uma falha transitória no
 *     `media_publish`;
 * (b) "Publicando" (o Laravel parado no meio): a última linha do `publish_logs` do post é a
 *     checagem de status com `status_code` FINISHED (o `PublishContainerJob` vem logo depois, e a
 *     chamada só vai para o log quando volta). Ainda processando (IN_PROGRESS, só o container),
 *     sem marca.
 */
export function shouldMarkPublishUnconfirmed(
  post: { status: string; externalContainerId: string | null; externalPostId: string | null },
  logs: { lastPublishFailure: PublishLogView | null; lastLog: PublishLogView | null },
): boolean {
  if (post.externalContainerId === null || post.externalContainerId === '') {
    return false;
  }
  if (post.externalPostId !== null && post.externalPostId !== '') {
    return false;
  }
  if (post.status === PostStatus.Failed) {
    return logs.lastPublishFailure === null || !isMetaRefusal(logs.lastPublishFailure.response);
  }
  if (post.status === PostStatus.Publishing) {
    const last = logs.lastLog;
    const statusCode = (last?.response as { status_code?: unknown } | null)?.status_code;
    return last !== null && last.stage === 'status' && last.succeeded && statusCode === 'FINISHED';
  }
  return false;
}

export type PathCheck = { ok: true; path: string } | { ok: false; reason: string };

/**
 * Caminho de arquivo vindo do banco do Laravel (relativo ao disco `local`,
 * `storage/app/private`). Só aceita o caminho relativo, com `/`, sem `.`/`..`, sem segmento
 * vazio, sem NUL nem barra invertida, dentro da pasta do dono (`clients/{id}/`): um valor de
 * outra pasta faria a tela de um cliente servir o arquivo de outro. A resolução no disco
 * (realpath, link simbólico) fica na cópia (`files.ts`).
 */
export function checkLaravelPath(raw: string, clientId: number): PathCheck {
  if (raw === '') {
    return { ok: false, reason: 'caminho vazio' };
  }
  if (raw.length > 1024) {
    return { ok: false, reason: 'caminho longo demais' };
  }
  // biome-ignore lint/suspicious/noControlCharactersInRegex: recusa controles no caminho vindo do banco
  if (/[\u0000-\u001f\u007f\\]/.test(raw)) {
    return { ok: false, reason: 'caminho com caractere de controle ou barra invertida' };
  }
  if (raw.startsWith('/') || /^[A-Za-z]:/.test(raw) || path.posix.isAbsolute(raw)) {
    return { ok: false, reason: 'caminho absoluto' };
  }
  const segments = raw.split('/');
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
    return { ok: false, reason: 'caminho com "..", "." ou segmento vazio' };
  }
  if (segments[0] !== 'clients' || segments[1] !== String(clientId) || segments.length < 3) {
    return { ok: false, reason: 'caminho fora da pasta do cliente dono do registro' };
  }
  return { ok: true, path: segments.join('/') };
}

/** Classe PHP de uma relação polimórfica → apelido do webapp (`LARAVEL_MORPH_CLASSES`). */
export function mapMorphClass(value: string): { type: string; known: boolean } {
  const known = LARAVEL_MORPH_CLASSES[value];
  if (known !== undefined) {
    return { type: known, known: true };
  }
  // Classe que o webapp não conhece: o nome curto em snake_case (`App\Models\MediaAsset` →
  // `media_asset`), com aviso. A coluna da auditoria não tem check.
  const base = value.split('\\').pop() ?? value;
  return {
    type: base
      .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
      .toLowerCase()
      .replace(/[^a-z0-9_]/g, ''),
    known: false,
  };
}

/** Classe da notificação do Laravel → nome curto (`LARAVEL_NOTIFICATION_CLASSES`). */
export function mapNotificationType(value: string): { type: string; known: boolean } {
  const known = LARAVEL_NOTIFICATION_CLASSES[value];
  if (known !== undefined) {
    return { type: known, known: true };
  }
  return { type: value.split('\\').pop() ?? value, known: false };
}

const TOKEN_PARAM = /\b(access_token|refresh_token|client_secret|token)=([^&\s"'#]+)/gi;

/** Mascara `access_token=…` (e afins) dentro de URLs e textos, em qualquer profundidade. */
export function scrubTokenParams(value: unknown): unknown {
  if (typeof value === 'string') {
    return value.replace(TOKEN_PARAM, (_match, key: string, secret: string) => {
      return `${key}=${maskSecret(decodeURIComponentSafe(secret))}`;
    });
  }
  if (Array.isArray(value)) {
    return value.map(scrubTokenParams);
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      out[key] = scrubTokenParams(item);
    }
    return out;
  }
  return value;
}

function decodeURIComponentSafe(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * Propriedades da auditoria do Laravel: a chave `token` (o token mascarado do consentimento do
 * Instagram e da nuvem, MIDIA-066) vira `token_mascarado`, com a máscara aplicada de novo
 * (idempotente: "abcd…wxyz" fica igual); as demais chaves sensíveis saem, como no
 * `recordActivity` do webapp. Texto em URL com `access_token=` também é mascarado.
 */
export function mapAuditProperties(value: unknown, depth = 0): unknown {
  if (depth > 10 || value === null || typeof value !== 'object') {
    return depth === 0 ? value : scrubTokenParams(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => mapAuditProperties(item, depth + 1));
  }
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (key === 'token') {
      out.token_mascarado = typeof item === 'string' ? maskSecret(item) : null;
      continue;
    }
    if (isSensitiveKey(key)) {
      continue;
    }
    out[key] = mapAuditProperties(item, depth + 1);
  }
  return out;
}
