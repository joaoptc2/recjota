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
 *  - **cancelado** depois do ponto: no webapp só a CLI cancela, e sempre porque o post já está no
 *    Instagram (`posts:cancel`, `posts:cancel --ja-publicado` e o próprio `posts:after-restore`) →
 *    entra com o publicado e volta "Cancelado" (nunca "Rascunho": a equipe o reenviaria e o
 *    cliente o aprovaria de novo), também quando o banco volta duas vezes ao mesmo ponto;
 *  - **alterado** depois do ponto, sem publicar (excluído, editado, reagendado, aprovado,
 *    falhou…): o banco restaurado tem a versão antiga, que sairia na data antiga ou com o
 *    conteúdo antigo → volta a "Rascunho", para a equipe conferir e reenviar.
 * Nos três casos os links de aprovação do post são revogados e a versão sobe (o pedido pendente
 * da versão antiga não decide nem é lembrado). O cliente excluído de vez (LGPD) depois do ponto
 * volta inteiro no banco restaurado (posts, conta conectada, pessoas): o `posts:after-restore`
 * refaz a exclusão. E os **acessos retirados** depois do ponto voltam a valer com o banco (links de
 * aprovação e convites revogados, contas do Instagram e conexões de nuvem desconectadas, pessoas
 * desativadas, acessos a cliente removidos — `RevokedAccess`), assim como o convite aceito depois
 * dele (a conta criada some, e o convite volta pendente): o `posts:after-restore` os retira de
 * novo, e encerra todas as sessões (as do banco restaurado são as da hora do ponto).
 */

import { PostStatus } from '../enums/post-status';
import { RoleName } from '../enums/role-name';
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
  '--desde precisa ser o nome do backup restaurado (recjota-AAAAMMDD-HHMMSS.sql.gz, também com .gpg no fim), uma data e hora em UTC ("AAAA-MM-DD HH:MM") ou importacao (recomeçar a importação do Laravel).';

/** O `--desde` no futuro (o relógio da VPS está em UTC, seção 2.6 do DEPLOY.md). */
export const RESTORE_POINT_FUTURE = (label: string, now: string) =>
  `O --desde (${label}) está no futuro (agora são ${now}): o ponto é a hora do backup restaurado, em UTC. Confira o nome do arquivo ou a data digitada.`;

export type RestorePointResult =
  | { ok: true; point: RestorePoint }
  | { ok: false; reason: 'format' }
  | { ok: false; reason: 'future'; label: string };

/**
 * Lê o `--desde`: `importacao`; o nome do arquivo do backup (com ou sem `/backups/`, com ou sem o
 * `.gpg` da cópia de fora), cuja data e hora (UTC) são as do começo do `pg_dump`; ou
 * `AAAA-MM-DD HH:MM` (UTC). Recusa o resto e data que não existe (`format`) e ponto no futuro
 * (`future`, com o rótulo do ponto para a mensagem).
 */
export function readRestorePoint(raw: unknown, now: Date): RestorePointResult {
  if (typeof raw !== 'string') {
    return { ok: false, reason: 'format' };
  }
  const value = raw.trim();
  if (value.length === 0 || value.length > 120) {
    return { ok: false, reason: 'format' };
  }
  if (/^importa(?:c|ç)(?:a|ã)o$/i.test(value)) {
    return { ok: true, point: IMPORT_POINT };
  }
  const base = value.slice(value.lastIndexOf('/') + 1).replace(/\.gpg$/i, '');
  const backup = parseBackupFilename(base);
  let at: Date;
  if (backup !== null) {
    at = backup.stampedAt;
  } else {
    const match = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})$/.exec(value);
    if (match === null) {
      return { ok: false, reason: 'format' };
    }
    const [year, month, day, hour, minute] = match.slice(1).map(Number) as [
      number,
      number,
      number,
      number,
      number,
    ];
    at = new Date(Date.UTC(year, month - 1, day, hour, minute));
    if (
      at.getUTCFullYear() !== year ||
      at.getUTCMonth() !== month - 1 ||
      at.getUTCDate() !== day ||
      at.getUTCHours() !== hour ||
      at.getUTCMinutes() !== minute ||
      year < 2000
    ) {
      return { ok: false, reason: 'format' };
    }
  }
  const point = instantPoint(at);
  if (at.getTime() > now.getTime()) {
    return { ok: false, reason: 'future', label: point.label };
  }
  return { ok: true, point };
}

/** `readRestorePoint` sem o motivo: `null` para o que ele recusa. */
export function parseRestorePoint(raw: unknown, now: Date): RestorePoint | null {
  const result = readRestorePoint(raw, now);
  return result.ok ? result.point : null;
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

/**
 * A linha de `system_heartbeats` que o importador grava na transação da importação, com a hora (o
 * relógio do webapp) em que ela começou: o ponto `importacao` dos acessos retirados (o que o
 * sistema novo revogou, desconectou ou desativou tem data do relógio do webapp, sempre depois
 * dela; o que veio do Laravel, antes). Sem a linha, conta tudo o que está retirado.
 */
export const IMPORT_MARK_NAME = 'laravel_import';

/**
 * Acessos retirados depois do ponto, que voltam a valer com o banco restaurado (ou reimportado) e
 * o `posts:after-restore` retira de novo. Só ULIDs (o acesso a um cliente é `pessoa:cliente`).
 */
export interface RevokedAccess {
  /** Links de aprovação revogados: o cliente com o link aprovaria o post. */
  approvalLinks: readonly string[];
  /** Convites revogados: quem os recebeu entraria com o acesso. */
  invitations: readonly string[];
  /**
   * Convites aceitos depois do ponto: a conta criada sai com o banco, e o convite volta pendente
   * (sem `accepted_at`, dentro da validade) — quem o recebeu entraria de novo, mesmo desativado
   * ou sem o acesso depois. São revogados todos; quem ainda deve entrar recebe um convite novo.
   */
  acceptedInvitations: readonly string[];
  /** Contas do Instagram desconectadas: voltariam com o token, e os posts delas sairiam. */
  instagramAccounts: readonly string[];
  /** Conexões de nuvem desfeitas: voltariam com o token. */
  cloudConnections: readonly string[];
  /** Pessoas desativadas: entrariam de novo. */
  people: readonly string[];
  /** Acessos a um cliente removidos ("Remover acesso"), como `ULID da pessoa:ULID do cliente`. */
  memberships: readonly string[];
  /**
   * Papéis mudados ("Mudar papel", `role_changed` da auditoria), um por pessoa, como
   * `ULID:papel no ponto:papel atual` (`roleChangeKey`). Com o banco de volta, a pessoa volta ao
   * papel do ponto: o rebaixado depois dele teria de novo o papel maior. O `posts:after-restore`
   * reaplica o rebaixamento (nunca tirando o último proprietário ativo) e imprime o resto.
   */
  roleChanges: readonly string[];
  /**
   * Links de galeria (Fase 2, ESPEC A.15), pelo ULID da pessoa da galeria: desativados ou
   * reemitidos depois do ponto (o link velho voltaria a abrir com o banco) e todos os links das
   * galerias cujo PIN mudou depois do ponto (o PIN velho voltaria a valer). O
   * `posts:after-restore` desativa o link de novo (a pessoa recebe outro pela tela).
   */
  galleryLinks: readonly string[];
  /** Galerias encerradas depois do ponto, pelo ULID: voltariam ao ar com o banco. */
  closedGalleries: readonly string[];
  /**
   * Links de cobrança `/pagar/<token>` (Fase 4, ESPEC A.15 e H.9), pelo ULID: emitidos ou revogados
   * depois do ponto. O revogado voltaria a abrir com o banco (e o Pix de um título que pode já estar
   * pago); o emitido não existe no banco restaurado. O `posts:after-restore` revoga de novo
   * (`restore`). Opcional: a lista guardada antes da Fase 4, e as que os testes das outras fases
   * escrevem, não têm o campo — nenhum.
   */
  financeChargeLinks?: readonly string[];
}

export const REVOKED_KINDS = [
  'approvalLinks',
  'invitations',
  'acceptedInvitations',
  'instagramAccounts',
  'cloudConnections',
  'people',
  'memberships',
  'roleChanges',
  'galleryLinks',
  'closedGalleries',
  // Fase 4 (financeiro).
  'financeChargeLinks',
] as const satisfies ReadonlyArray<keyof RevokedAccess>;

/** Os ULIDs de um tipo da lista (o campo opcional ausente é lista vazia). */
export function revokedOf(revoked: RevokedAccess, kind: keyof RevokedAccess): readonly string[] {
  return revoked[kind] ?? [];
}

/**
 * Os tipos que só existem no webapp (as tabelas não existem no Laravel): o SQL do
 * `posts:laravel-rollback` não os cita, e a volta ao Laravel tira as galerias do ar (ESPEC A.15).
 */
export const WEBAPP_ONLY_REVOKED_KINDS = [
  'galleryLinks',
  'closedGalleries',
  // Fase 4: o link de cobrança não existe no Laravel (a volta tira o financeiro do ar).
  'financeChargeLinks',
] as const satisfies ReadonlyArray<keyof RevokedAccess>;

export const NO_REVOKED_ACCESS: RevokedAccess = Object.freeze({
  approvalLinks: [],
  invitations: [],
  acceptedInvitations: [],
  instagramAccounts: [],
  cloudConnections: [],
  people: [],
  memberships: [],
  roleChanges: [],
  galleryLinks: [],
  closedGalleries: [],
  financeChargeLinks: [],
});

const MEMBERSHIP = /^([0-9A-HJKMNP-TV-Z]{26}):([0-9A-HJKMNP-TV-Z]{26})$/;

export function membershipKey(userUlid: string, clientUlid: string): string {
  return `${userUlid.toUpperCase()}:${clientUlid.toUpperCase()}`;
}

export function isMembershipKey(value: string): boolean {
  return MEMBERSHIP.test(value);
}

export function parseMembershipKey(value: string): { user: string; client: string } | null {
  const match = MEMBERSHIP.exec(value);
  return match === null ? null : { user: match[1] ?? '', client: match[2] ?? '' };
}

const ROLE_CHANGE = new RegExp(
  `^([0-9A-HJKMNP-TV-Z]{26}):(${RoleName.values.join('|')}):(${RoleName.values.join('|')})$`,
);

export function roleChangeKey(userUlid: string, from: RoleName, to: RoleName): string {
  return `${userUlid.toUpperCase()}:${from}:${to}`;
}

export function isRoleChangeKey(value: string): boolean {
  return ROLE_CHANGE.test(value);
}

export function parseRoleChangeKey(
  value: string,
): { user: string; from: RoleName; to: RoleName } | null {
  const match = ROLE_CHANGE.exec(value);
  if (match === null) {
    return null;
  }
  return { user: match[1] ?? '', from: match[2] as RoleName, to: match[3] as RoleName };
}

/**
 * Ordem dos papéis de cada tipo (o que cada um pode, `Permission::forRole()`): proprietário >
 * administrador > gestor > criador; aprovador > visualizador. Rebaixar é ir para um papel menor do
 * mesmo tipo.
 */
const ROLE_RANK: Readonly<Record<RoleName, number>> = {
  owner: 4,
  admin: 3,
  gestor: 2,
  criador: 1,
  client_admin: 2,
  client_viewer: 1,
};

export function isRoleDemotion(from: RoleName, to: RoleName): boolean {
  return RoleName.userType(from) === RoleName.userType(to) && ROLE_RANK[to] < ROLE_RANK[from];
}

/**
 * Um registro por pessoa: o papel no ponto vem da lista mais antiga, o atual da mais nova (a
 * pessoa mudada de novo entre as duas voltas).
 */
function mergeRoleChanges(a: readonly string[], b: readonly string[]): string[] {
  const byUser = new Map<string, { from: RoleName; to: RoleName }>();
  for (const key of [...a, ...b]) {
    const change = parseRoleChangeKey(key);
    if (change === null) {
      continue;
    }
    const known = byUser.get(change.user);
    byUser.set(change.user, { from: known?.from ?? change.from, to: change.to });
  }
  return [...byUser.entries()]
    .filter(([, change]) => change.from !== change.to)
    .map(([user, change]) => roleChangeKey(user, change.from, change.to));
}

/** Os dois conjuntos somados, sem repetir (a lista que volta duas vezes). */
export function mergeRevokedAccess(a: RevokedAccess, b: RevokedAccess): RevokedAccess {
  const merged = {} as Record<keyof RevokedAccess, string[]>;
  for (const kind of REVOKED_KINDS) {
    merged[kind] =
      kind === 'roleChanges'
        ? mergeRoleChanges(a[kind], b[kind])
        : [...new Set([...revokedOf(a, kind), ...revokedOf(b, kind)])];
  }
  return merged;
}

/**
 * Acessos retirados da lista: o que o `posts:after-restore` retira de novo (e o SQL do
 * `posts:laravel-rollback` retira no Laravel). Dos papéis mudados, só os rebaixamentos: a promoção
 * não volta a valer com o banco (a pessoa volta ao papel menor) e só é listada para refazer pela
 * tela (`roleChangeCounts`).
 */
export function revokedAccessCount(revoked: RevokedAccess): number {
  const counts = revokedAccessCounts(revoked);
  return REVOKED_KINDS.reduce((total, kind) => total + counts[kind], 0);
}

/** Papéis mudados da lista: rebaixamentos (reaplicados) e promoções (só listadas). */
export function roleChangeCounts(revoked: RevokedAccess): {
  demotions: number;
  promotions: number;
} {
  let demotions = 0;
  let promotions = 0;
  for (const key of revoked.roleChanges) {
    const change = parseRoleChangeKey(key);
    if (change === null || change.from === change.to) {
      continue;
    }
    if (isRoleDemotion(change.from, change.to)) {
      demotions += 1;
    } else {
      promotions += 1;
    }
  }
  return { demotions, promotions };
}

const REVOKED_LABEL: Record<keyof RevokedAccess, string> = {
  approvalLinks: 'link(s) de aprovação revogado(s)',
  invitations: 'convite(s) revogado(s)',
  acceptedInvitations: 'convite(s) aceito(s) (a conta criada sai com o banco)',
  instagramAccounts: 'conta(s) do Instagram desconectada(s)',
  cloudConnections: 'conexão(ões) de nuvem desfeita(s)',
  people: 'pessoa(s) desativada(s)',
  memberships: 'acesso(s) a cliente removido(s)',
  roleChanges: 'papel(is) rebaixado(s)',
  galleryLinks: 'link(s) de galeria desativado(s)',
  closedGalleries: 'galeria(s) encerrada(s)',
  financeChargeLinks: 'link(s) de cobrança desativado(s)',
};

/** "2 link(s) de aprovação revogado(s) e 1 pessoa(s) desativada(s)": só os tipos que há. */
export function revokedAccessSummary(
  counts: Readonly<Record<keyof RevokedAccess, number>>,
): string {
  const parts = REVOKED_KINDS.filter((kind) => counts[kind] > 0).map(
    (kind) => `${counts[kind]} ${REVOKED_LABEL[kind]}`,
  );
  if (parts.length <= 1) {
    return parts[0] ?? 'nenhum acesso retirado';
  }
  return `${parts.slice(0, -1).join(', ')} e ${parts.at(-1)}`;
}

/** Contagem por tipo dos acessos retirados (dos papéis, só os rebaixamentos: `revokedAccessCount`). */
export function revokedAccessCounts(revoked: RevokedAccess): Record<keyof RevokedAccess, number> {
  const counts = {} as Record<keyof RevokedAccess, number>;
  for (const kind of REVOKED_KINDS) {
    counts[kind] =
      kind === 'roleChanges'
        ? roleChangeCounts(revoked).demotions
        : revokedOf(revoked, kind).length;
  }
  return counts;
}

/**
 * A contagem por tipo do que o SQL do `posts:laravel-rollback` retira no Laravel: os tipos só do
 * webapp (galerias) ficam em zero.
 */
export function laravelRevokedCounts(revoked: RevokedAccess): Record<keyof RevokedAccess, number> {
  const counts = revokedAccessCounts(revoked);
  for (const kind of WEBAPP_ONLY_REVOKED_KINDS) {
    counts[kind] = 0;
  }
  return counts;
}

/**
 * Por quanto tempo a lista **já aplicada** se confirma de novo (o `posts:after-restore` rodado
 * outra vez logo depois). A lista pendente não vence: o banco voltou e ela não foi aplicada, de
 * qualquer idade (o `posts:before-restore` também a soma de qualquer idade).
 */
export const RESTORE_LIST_MAX_AGE_HOURS = 24;

const sqlList = (ulids: readonly string[]) => ulids.map((ulid) => `'${ulid}'`).join(', ');

/**
 * O SQL do plano de volta (DEPLOY.md 6.14), para o phpMyAdmin do Laravel (que funciona com o site
 * em manutenção):
 *  - o que o sistema novo publicou ou cancelou vai para "Cancelado" (de qualquer situação menos
 *    "Publicado" e "Cancelado": o "Aguardando cliente" também, senão o link antigo o aprova e o
 *    cron o publica);
 *  - o que ele mudou sem publicar (excluiu, editou, reagendou, aprovou…) vai para "Rascunho" (o
 *    Laravel tem a versão antiga, que sairia na data antiga);
 *  - os posts dos clientes que ele excluiu de vez (LGPD) vão para "Cancelado" (no Laravel o cliente
 *    continua lá, com os posts agendados e a conta conectada; a exclusão é refeita pela tela dele);
 *  - a versão atual de todos esses posts sobe 1: o pedido de aprovação pendente da versão antiga
 *    deixa de ser "o pedido da versão atual", e nem o portal (`ApprovalQueue::decide`) nem o link
 *    (`MagicLinkController`, `DecideApproval`) o decidem mais — um rascunho aprovado iria para
 *    "Agendado" e sairia pelo cron; e o despachante do Laravel pula a versão que não é a aprovada;
 *  - os links de aprovação desses posts são revogados e o pedido pendente não é lembrado (o
 *    lembrete do Laravel emitiria um link novo);
 *  - os acessos que o sistema novo retirou (`RevokedAccess`) são retirados de novo no Laravel: os
 *    links e os convites revogados (e os aceitos no sistema novo, que no Laravel estão pendentes),
 *    as contas do Instagram desconectadas (`deleted_at` e o token apagado: o cron não as usa), as
 *    conexões de nuvem desfeitas, as pessoas desativadas (`is_active = 0`, que o
 *    `EnsureUserIsActive` confere a cada requisição; nunca o último proprietário ativo do
 *    Laravel) e os acessos a um cliente removidos (a linha de `client_user`, o único `DELETE`).
 * Só ULIDs válidos entram (o texto é colado no phpMyAdmin). `null` quando não há nada a fazer.
 * A conferência é um `SELECT` só (as partes unidas por `UNION ALL`) que não pode devolver linha.
 */
export function laravelRollbackSql(
  published: readonly string[],
  changed: readonly string[],
  erasedClients: readonly string[] = [],
  revoked: RevokedAccess = NO_REVOKED_ACCESS,
): { statements: string[]; check: string } | null {
  const pub = published.filter(isPostUlid);
  const chg = changed.filter(isPostUlid).filter((ulid) => !pub.includes(ulid));
  const erased = [...new Set(erasedClients.filter(isPostUlid))];
  const valid = (list: readonly string[]) => [...new Set(list.filter(isPostUlid))];
  const links = valid(revoked.approvalLinks);
  // O aceito depois da importação está pendente no Laravel: revogado junto com o revogado.
  const invitations = valid([...revoked.invitations, ...revoked.acceptedInvitations]);
  const accounts = valid(revoked.instagramAccounts);
  const cloud = valid(revoked.cloudConnections);
  const people = valid(revoked.people);
  const memberships = [...new Set(revoked.memberships.filter(isMembershipKey))].map(
    (key) => parseMembershipKey(key) as { user: string; client: string },
  );
  const all = [...pub, ...chg];
  const statements: string[] = [];
  const checks: string[] = [];
  if (all.length > 0 || erased.length > 0) {
    const ofErased = `client_id IN (SELECT id FROM clients WHERE ulid IN (${sqlList(erased)}))`;
    const targets = [
      ...(all.length > 0 ? [`ulid IN (${sqlList(all)})`] : []),
      ...(erased.length > 0 ? [ofErased] : []),
    ].join(' OR ');
    const postChecks: string[] = [];
    if (pub.length > 0) {
      statements.push(
        `UPDATE posts SET status = 'canceled', next_attempt_at = NULL, locked_at = NULL WHERE ulid IN (${sqlList(pub)}) AND status NOT IN ('published', 'canceled');`,
      );
      postChecks.push(`(ulid IN (${sqlList(pub)}) AND status NOT IN ('published', 'canceled'))`);
    }
    if (chg.length > 0) {
      statements.push(
        `UPDATE posts SET status = 'draft', next_attempt_at = NULL, locked_at = NULL WHERE ulid IN (${sqlList(chg)}) AND status NOT IN ('published', 'canceled', 'draft');`,
      );
      postChecks.push(
        `(ulid IN (${sqlList(chg)}) AND status NOT IN ('published', 'canceled', 'draft'))`,
      );
    }
    if (erased.length > 0) {
      statements.push(
        `UPDATE posts SET status = 'canceled', next_attempt_at = NULL, locked_at = NULL WHERE ${ofErased} AND status NOT IN ('published', 'canceled');`,
      );
      postChecks.push(`(${ofErased} AND status NOT IN ('published', 'canceled'))`);
    }
    statements.push(
      `UPDATE posts SET current_version = current_version + 1 WHERE (${targets}) AND status <> 'published';`,
      `UPDATE approval_links SET revoked_at = UTC_TIMESTAMP() WHERE revoked_at IS NULL AND post_id IN (SELECT id FROM posts WHERE ${targets});`,
      `UPDATE approvals SET reminded_at = UTC_TIMESTAMP() WHERE status = 'pending' AND reminded_at IS NULL AND post_id IN (SELECT id FROM posts WHERE ${targets});`,
    );
    postChecks.push(
      `((${targets}) AND status <> 'published' AND EXISTS (SELECT 1 FROM approvals WHERE approvals.post_id = posts.id AND approvals.status = 'pending' AND approvals.post_version = posts.current_version))`,
    );
    checks.push(`SELECT ulid, status FROM posts WHERE ${postChecks.join(' OR ')}`);
  }
  if (links.length > 0) {
    statements.push(
      `UPDATE approval_links SET revoked_at = UTC_TIMESTAMP() WHERE revoked_at IS NULL AND ulid IN (${sqlList(links)});`,
    );
    checks.push(
      `SELECT ulid, 'link de aprovação valendo' FROM approval_links WHERE revoked_at IS NULL AND ulid IN (${sqlList(links)})`,
    );
  }
  if (invitations.length > 0) {
    statements.push(
      `UPDATE invitations SET revoked_at = UTC_TIMESTAMP() WHERE revoked_at IS NULL AND ulid IN (${sqlList(invitations)});`,
    );
    checks.push(
      `SELECT ulid, 'convite valendo' FROM invitations WHERE revoked_at IS NULL AND ulid IN (${sqlList(invitations)})`,
    );
  }
  if (accounts.length > 0) {
    statements.push(
      `UPDATE social_accounts SET deleted_at = COALESCE(deleted_at, UTC_TIMESTAMP()), access_token = NULL, refresh_token = NULL WHERE ulid IN (${sqlList(accounts)});`,
    );
    checks.push(
      `SELECT ulid, 'conta do Instagram conectada' FROM social_accounts WHERE (deleted_at IS NULL OR access_token IS NOT NULL OR refresh_token IS NOT NULL) AND ulid IN (${sqlList(accounts)})`,
    );
  }
  if (cloud.length > 0) {
    statements.push(
      `UPDATE cloud_connections SET access_token = NULL, refresh_token = NULL, token_expires_at = NULL, status = 'revoked' WHERE ulid IN (${sqlList(cloud)});`,
    );
    checks.push(
      `SELECT ulid, 'conexão de nuvem ativa' FROM cloud_connections WHERE (status <> 'revoked' OR access_token IS NOT NULL OR refresh_token IS NOT NULL) AND ulid IN (${sqlList(cloud)})`,
    );
  }
  if (people.length > 0) {
    // Nunca o último proprietário ativo do Laravel (a regra do "Desativar" e do after-restore): o
    // proprietário da lista só sai se outro, fora dela, continua ativo — quem o desativou pode ser
    // alguém que só existe no sistema novo. A contagem vem de uma tabela derivada com agregação
    // (materializada: o MySQL recusa ler no UPDATE a própria tabela atualizada, erro 1093).
    const owners = `SELECT mhr.model_id FROM model_has_roles mhr JOIN roles r ON r.id = mhr.role_id WHERE r.name = 'owner' AND mhr.model_type = 'App\\\\Models\\\\User'`;
    const otherOwners = (alias: string) =>
      `SELECT COUNT(*) AS n FROM users ${alias} WHERE ${alias}.is_active = 1 AND ${alias}.deleted_at IS NULL AND ${alias}.ulid NOT IN (${sqlList(people)}) AND ${alias}.id IN (${owners})`;
    const removable = (count: string) => `(id NOT IN (${owners}) OR ${count} > 0)`;
    statements.push(
      `UPDATE users SET is_active = 0 WHERE ulid IN (${sqlList(people)}) AND ${removable(`(SELECT n FROM (${otherOwners('u')}) AS outros_donos)`)};`,
    );
    checks.push(
      `SELECT ulid, 'pessoa ativa' FROM users WHERE is_active <> 0 AND ulid IN (${sqlList(people)}) AND ${removable(`(${otherOwners('u2')})`)}`,
    );
  }
  // Os rebaixamentos de papel (o Laravel não muda papel pela tela, AUTH-312: o papel de lá é o da
  // importação). O papel de lá fica em `model_has_roles` (Spatie, às vezes com mais de um) e no
  // `client_user.role`: troca os dois. O proprietário rebaixado só perde o papel se outro, fora da
  // lista (nem desativado nem rebaixado), continua proprietário ativo lá — como o "Desativar".
  const demotions = revoked.roleChanges.flatMap((key) => {
    const change = parseRoleChangeKey(key);
    return change !== null && isRoleDemotion(change.from, change.to) ? [change] : [];
  });
  if (demotions.length > 0) {
    const userType = "'App\\\\Models\\\\User'";
    const ownerRoles = `SELECT mhr.model_id FROM model_has_roles mhr JOIN roles r ON r.id = mhr.role_id WHERE r.name = 'owner' AND mhr.model_type = ${userType}`;
    const leaving = valid([
      ...people,
      ...demotions.filter((change) => change.from === RoleName.Owner).map((change) => change.user),
    ]);
    const otherOwners = (alias: string) =>
      `SELECT COUNT(*) AS n FROM users ${alias} WHERE ${alias}.is_active = 1 AND ${alias}.deleted_at IS NULL AND ${alias}.ulid NOT IN (${sqlList(leaving)}) AND ${alias}.id IN (${ownerRoles})`;
    for (const change of demotions) {
      const guard =
        change.from === RoleName.Owner
          ? ` AND (SELECT n FROM (${otherOwners('u')}) AS outros_donos) > 0`
          : '';
      const person = `SELECT id FROM users WHERE ulid = '${change.user}'`;
      statements.push(
        `DELETE FROM model_has_roles WHERE model_type = ${userType} AND model_id IN (${person})${guard};`,
        `INSERT INTO model_has_roles (role_id, model_type, model_id) SELECT r.id, ${userType}, p.id FROM roles r, users p WHERE r.name = '${change.to}' AND r.guard_name = 'web' AND p.ulid = '${change.user}'${guard} AND NOT EXISTS (SELECT 1 FROM model_has_roles x WHERE x.model_type = ${userType} AND x.model_id = p.id AND x.role_id = r.id);`,
        `UPDATE client_user SET role = '${change.to}' WHERE user_id IN (${person})${guard};`,
      );
      const checkGuard = change.from === RoleName.Owner ? ` AND (${otherOwners('u2')}) > 0` : '';
      checks.push(
        `SELECT p.ulid, 'papel antigo' FROM users p WHERE p.ulid = '${change.user}' AND (EXISTS (SELECT 1 FROM model_has_roles mhr JOIN roles r ON r.id = mhr.role_id WHERE mhr.model_type = ${userType} AND mhr.model_id = p.id AND r.name <> '${change.to}') OR EXISTS (SELECT 1 FROM client_user cu WHERE cu.user_id = p.id AND cu.role <> '${change.to}'))${checkGuard}`,
      );
    }
  }
  if (memberships.length > 0) {
    const pairs = memberships.map(({ user, client }) => `('${user}', '${client}')`).join(', ');
    const ids = `SELECT u.id, c.id FROM users u, clients c WHERE (u.ulid, c.ulid) IN (${pairs})`;
    statements.push(`DELETE FROM client_user WHERE (user_id, client_id) IN (${ids});`);
    checks.push(
      `SELECT u.ulid, 'acesso ao cliente' FROM client_user cu JOIN users u ON u.id = cu.user_id JOIN clients c ON c.id = cu.client_id WHERE (u.ulid, c.ulid) IN (${pairs})`,
    );
  }
  if (statements.length === 0) {
    return null;
  }
  return { statements, check: `${checks.join(' UNION ALL ')};` };
}
