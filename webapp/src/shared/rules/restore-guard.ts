/**
 * Proteção contra publicar em dobro (ou publicar o que foi retirado) quando o banco volta para
 * trás: restaurar um backup (DEPLOY.md 8.4, também na volta de versão, 10.3), recomeçar a
 * importação do zero com o worker já tendo rodado (6.9) e o plano de volta ao Laravel (6.14).
 * Regras puras (sem banco nem disco) dos comandos `cli posts:before-restore`,
 * `cli posts:after-restore`, `cli posts:laravel-rollback` e `cli posts:cancel --ja-publicado`
 * (ARQUITETURA §32).
 *
 * O que mudou depois do ponto para o qual o banco volta, e o que fazer com cada post depois:
 *  - **publicado** depois do ponto (já está no Instagram): no banco restaurado ele volta com o
 *    estado da hora do ponto ("Agendado", "Aguardando cliente", "Rascunho"…) e sairia de novo
 *    pelo worker ou por uma nova aprovação → vai para "Cancelado" pelas transições legais;
 *  - **alterado** depois do ponto, sem publicar (cancelado, excluído, editado, reagendado,
 *    aprovado, falhou…): o banco restaurado tem a versão antiga, que sairia na data antiga ou
 *    com o conteúdo antigo → volta a "Rascunho", para a equipe conferir e reenviar.
 * Nos dois casos os links de aprovação do post são revogados e a versão sobe (o pedido pendente
 * da versão antiga não decide nem é lembrado).
 */

import { PostStatus } from '../enums/post-status';
import { parseBackupFilename } from './system-health';

const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/;

export function isPostUlid(value: string): boolean {
  return ULID.test(value);
}

/**
 * O ponto para o qual o banco volta: um instante (UTC) — a hora do backup restaurado — ou a
 * importação do Laravel (recomeçar do zero e plano de volta). Na importação não há hora a
 * anotar: o que o webapp mudou se reconhece pelo `lock_version` (0 em todo post importado, e
 * qualquer UPDATE o soma, ARQUITETURA §18 e §31), sem depender do relógio nem do fuso do MySQL.
 */
interface PointTexts {
  /** O ponto sozinho: "2026-12-05 08:30 UTC" ou "a importação do Laravel". */
  label: string;
  /** "desde 2026-12-05 08:30 UTC" / "desde a importação do Laravel". */
  since: string;
  /** "depois de 2026-12-05 08:30 UTC" / "depois da importação do Laravel". */
  after: string;
}

export type RestorePoint =
  | ({ kind: 'instant'; at: Date; key: string } & PointTexts)
  | ({ kind: 'import'; key: 'importacao' } & PointTexts);

const IMPORT_POINT: RestorePoint = Object.freeze({
  kind: 'import',
  key: 'importacao',
  label: 'a importação do Laravel',
  since: 'desde a importação do Laravel',
  after: 'depois da importação do Laravel',
});

function instantPoint(at: Date): RestorePoint {
  const iso = at.toISOString();
  const label = `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;
  return {
    kind: 'instant',
    at,
    key: iso,
    label,
    since: `desde ${label}`,
    after: `depois de ${label}`,
  };
}

export const RESTORE_POINT_HELP =
  '--desde precisa ser o nome do backup restaurado (recjota-AAAAMMDD-HHMMSS.sql.gz), uma data e hora em UTC ("AAAA-MM-DD HH:MM") ou importacao (recomeçar a importação do Laravel).';

/**
 * Lê o `--desde`: `importacao`; o nome do arquivo do backup (com ou sem `/backups/`), cuja data e
 * hora (UTC) são as do começo do `pg_dump`; ou `AAAA-MM-DD HH:MM` (UTC). `null` para o resto,
 * para data que não existe e para ponto no futuro (`now`).
 */
export function parseRestorePoint(raw: unknown, now: Date): RestorePoint | null {
  if (typeof raw !== 'string') {
    return null;
  }
  const value = raw.trim();
  if (value.length === 0 || value.length > 120) {
    return null;
  }
  if (/^importa(?:c|ç)(?:a|ã)o$/i.test(value)) {
    return IMPORT_POINT;
  }
  const base = value.slice(value.lastIndexOf('/') + 1);
  const backup = parseBackupFilename(base);
  if (backup !== null) {
    return backup.stampedAt.getTime() > now.getTime() ? null : instantPoint(backup.stampedAt);
  }
  const match = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})$/.exec(value);
  if (match === null) {
    return null;
  }
  const [year, month, day, hour, minute] = match.slice(1).map(Number) as [
    number,
    number,
    number,
    number,
    number,
  ];
  const at = new Date(Date.UTC(year, month - 1, day, hour, minute));
  if (
    at.getUTCFullYear() !== year ||
    at.getUTCMonth() !== month - 1 ||
    at.getUTCDate() !== day ||
    at.getUTCHours() !== hour ||
    at.getUTCMinutes() !== minute ||
    year < 2000 ||
    at.getTime() > now.getTime()
  ) {
    return null;
  }
  return instantPoint(at);
}

export type GuardGroup = 'published' | 'changed';

/** O que o `posts:after-restore` faz com um post da lista, conforme o estado restaurado. */
export type GuardPlan =
  | { kind: 'transition'; steps: readonly PostStatus[]; target: PostStatus }
  | { kind: 'none'; reason: 'published' | 'canceled' | 'draft' | 'rejected' | 'deleted' };

/**
 * Publicado depois do ponto → "Cancelado" (de qualquer situação menos "Publicado" e
 * "Cancelado"); alterado → "Rascunho" (o rascunho e o reprovado o worker não publica nem o
 * cliente decide: ficam). "Publicando" passa por "Falhou" antes (as transições legais). O post
 * excluído o worker não publica nem a tela mostra: fica.
 */
export function guardPlan(
  group: GuardGroup,
  post: { status: PostStatus; deleted: boolean },
): GuardPlan {
  if (post.deleted) {
    return { kind: 'none', reason: 'deleted' };
  }
  if (post.status === PostStatus.Published) {
    return { kind: 'none', reason: 'published' };
  }
  if (post.status === PostStatus.Canceled) {
    return { kind: 'none', reason: 'canceled' };
  }
  const target = group === 'published' ? PostStatus.Canceled : PostStatus.Draft;
  if (group === 'changed' && post.status === PostStatus.Draft) {
    return { kind: 'none', reason: 'draft' };
  }
  if (group === 'changed' && post.status === PostStatus.Rejected) {
    return { kind: 'none', reason: 'rejected' };
  }
  const steps: PostStatus[] =
    post.status === PostStatus.Publishing ? [PostStatus.Failed, target] : [target];
  let from: PostStatus = post.status;
  for (const step of steps) {
    PostStatus.assertCanTransitionTo(from, step);
    from = step;
  }
  return { kind: 'transition', steps, target };
}

export const GUARD_TEXT = Object.freeze({
  versionCanceled:
    'Cancelado: já tinha sido publicado no Instagram depois do ponto para o qual o banco voltou',
  versionCanceledByHand: 'Cancelado pela CLI: já está no Instagram',
  versionDrafted:
    'Voltou a rascunho: foi alterado depois do ponto para o qual o banco voltou (confira e reenvie)',
  reason: {
    published: 'já está "Publicado"',
    canceled: 'já está "Cancelado"',
    draft: 'já é rascunho',
    rejected: 'está "Reprovado"',
    deleted: 'está excluído',
  } as Record<'published' | 'canceled' | 'draft' | 'rejected' | 'deleted', string>,
});

/** Validade da lista do `posts:before-restore`: a restauração vem logo depois dela. */
export const RESTORE_LIST_MAX_AGE_HOURS = 24;

const sqlList = (ulids: readonly string[]) => ulids.map((ulid) => `'${ulid}'`).join(', ');

/**
 * O SQL do plano de volta (DEPLOY.md 6.14), para o phpMyAdmin do Laravel: o que o sistema novo
 * publicou vai para "Cancelado" (de qualquer situação menos "Publicado" e "Cancelado": o
 * "Aguardando cliente" também, senão o link antigo o aprova e o cron o publica); o que ele mudou
 * sem publicar (cancelou, excluiu, editou, reagendou, aprovou…) vai para "Rascunho" (o Laravel
 * tem a versão antiga, que sairia na data antiga); os links de aprovação desses posts são
 * revogados e o pedido pendente não é lembrado (o lembrete do Laravel emitiria um link novo).
 * Só ULIDs válidos entram (o texto é colado no phpMyAdmin). `null` quando não há nada a fazer.
 */
export function laravelRollbackSql(
  published: readonly string[],
  changed: readonly string[],
): { statements: string[]; check: string } | null {
  const pub = published.filter(isPostUlid);
  const chg = changed.filter(isPostUlid).filter((ulid) => !pub.includes(ulid));
  const all = [...pub, ...chg];
  if (all.length === 0) {
    return null;
  }
  const statements: string[] = [];
  const checks: string[] = [];
  if (pub.length > 0) {
    statements.push(
      `UPDATE posts SET status = 'canceled', next_attempt_at = NULL, locked_at = NULL WHERE ulid IN (${sqlList(pub)}) AND status NOT IN ('published', 'canceled');`,
    );
    checks.push(`(ulid IN (${sqlList(pub)}) AND status NOT IN ('published', 'canceled'))`);
  }
  if (chg.length > 0) {
    statements.push(
      `UPDATE posts SET status = 'draft', next_attempt_at = NULL, locked_at = NULL WHERE ulid IN (${sqlList(chg)}) AND status NOT IN ('published', 'canceled', 'draft');`,
    );
    checks.push(`(ulid IN (${sqlList(chg)}) AND status NOT IN ('published', 'canceled', 'draft'))`);
  }
  statements.push(
    `UPDATE approval_links SET revoked_at = UTC_TIMESTAMP() WHERE revoked_at IS NULL AND post_id IN (SELECT id FROM posts WHERE ulid IN (${sqlList(all)}));`,
    `UPDATE approvals SET reminded_at = UTC_TIMESTAMP() WHERE status = 'pending' AND reminded_at IS NULL AND post_id IN (SELECT id FROM posts WHERE ulid IN (${sqlList(all)}));`,
  );
  return {
    statements,
    check: `SELECT ulid, status FROM posts WHERE ${checks.join(' OR ')};`,
  };
}
