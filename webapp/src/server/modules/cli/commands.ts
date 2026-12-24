import 'server-only';
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';
import { and, asc, eq, gt, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { toAuthUser } from '@/server/auth/auth-user';
import { endAllSessions } from '@/server/auth/session-cleanup';
import { buildRequestContext, systemContext } from '@/server/authz/context';
import { tenantScope } from '@/server/authz/tenancy';
import {
  appAccessMessage,
  DATABASE_ACCESS_TEXT,
  databaseAccessProblem,
  databaseErrorCode,
  MIGRATE_COMMAND,
} from '@/server/db/access-errors';
import { getDb, getPool } from '@/server/db/client';
import { runtimeGrantsInPlace } from '@/server/db/runtime-role';
import { mediaAssets, users } from '@/server/db/schema';
import { enqueue, enqueueMany, JobName, jobIdFor } from '@/server/jobs/queues';
import { EnvValidationError, getEnv } from '@/server/lib/env';
import { DomainError, ServiceUnavailableError, ValidationError } from '@/server/lib/errors';
import { INSTAGRAM_ROUTINE_DISABLED_LOG, instagramEnabled } from '@/server/lib/features';
import type { Logger } from '@/server/lib/logger';
import {
  type AppliedCommercialRestore,
  type CommercialRestoreSnapshot,
  countCommercialDocuments,
  listCommercialRestore,
} from '@/server/modules/commercial/restore';
import { checkFinanceIntegrity, FINANCE_CHECK_DETAIL_LIMIT } from '@/server/modules/finance/check';
import { runFinanceDaily } from '@/server/modules/finance/daily';
import { exportFinanceCsv } from '@/server/modules/finance/export';
import {
  type AppliedFinanceRestore,
  countFinanceForRollback,
  type FinanceRestoreSnapshot,
  listFinanceRestore,
} from '@/server/modules/finance/restore';
import { deleteClientData } from '@/server/modules/lgpd/actions/delete-client-data';
import { clientWasErased } from '@/server/modules/lgpd/records';
import { cleanupTemporaryMedia } from '@/server/modules/media/jobs';
import { dispatchAccountMetrics, dispatchPostMetrics } from '@/server/modules/metrics/collection';
import {
  CANCEL_DUE_MESSAGES,
  cancelDuePost,
} from '@/server/modules/publishing/actions/cancel-due-post';
import {
  type DuePost,
  listPostsDueForPublishing,
  listPostsThatMayStillGoOut,
} from '@/server/modules/publishing/queries';
import {
  applyRestoreList,
  CLI_RUN,
  type ClientGuardResult,
  countGalleries,
  currentDatabaseIsEmpty,
  databaseFailure,
  describeRoleChanges,
  discardRestoreList,
  type ErasedClient,
  type GuardCandidate,
  type GuardResult,
  importMark,
  listErasedClients,
  listGuardCandidates,
  listRevokedAccess,
  ownersAmong,
  protectPost,
  type RevocationResult,
  readRestoreList,
  recentWorkerHeartbeat,
  restoreInvalidMessage,
  restoreListArg,
  restoreListState,
  restorePendingMessage,
  type StoredRestoreList,
  saveRestoreList,
  shellArg,
} from '@/server/modules/publishing/restore-guard';
import { dispatchMonthlyReports } from '@/server/modules/reports/monthly';
import {
  FailedJobGoneError,
  retryFailedJob,
} from '@/server/modules/system/actions/retry-failed-job';
import { readQueueHealth } from '@/server/modules/system/failed-jobs';
import { runLogRetention } from '@/server/modules/system/retention';
import {
  FinanceEventSource,
  MediaProcessingStatus,
  PostStatus,
  PostType,
  RoleName,
  UserType,
} from '@/shared/enums';
import { SIGNED_CONTRACTS_FIELD } from '@/shared/rules/commercial/lgpd';
import {
  COMMERCIAL_RESTORE_TEXT,
  missingAfterRestoreLine,
  resendOrCheckLine,
  sequencesSkippedLine,
} from '@/shared/rules/commercial/restore';
import { FINANCE_DAILY_TEXT, financeCheckLine } from '@/shared/rules/finance-daily';
import {
  createdBeforeLine,
  FINANCE_RESTORE_TEXT,
  financeEntryLabel,
  settledBeforeLine,
  voidedLine,
} from '@/shared/rules/finance-restore';
import { CONFIRMATION_MAX, clientErasedMessage, LGPD_MESSAGES } from '@/shared/rules/lgpd';
import { utcDay } from '@/shared/rules/metrics';
import {
  GUARD_TEXT,
  isRoleDemotion,
  laravelRevokedCounts,
  laravelRollbackSql,
  parseRestorePoint,
  RESTORE_LIST_MAX_AGE_HOURS,
  RESTORE_POINT_FUTURE,
  RESTORE_POINT_HELP,
  type RestorePoint,
  type RevokedAccess,
  readRestorePoint,
  revokedAccessCount,
  revokedAccessCounts,
  revokedAccessSummary,
  roleChangeCounts,
} from '@/shared/rules/restore-guard';
import { SYSTEM_HEALTH_TEXT, WORKER_STALE_MINUTES } from '@/shared/rules/system-health';
import { financeExportQuerySchema } from '@/shared/schemas/finance';

/**
 * A CLI de manutenção no container (`scripts/cli.ts` → `dist/cli.js`; ARQUITETURA §31): o
 * equivalente ao console `/manutencao` e aos comandos Artisan do Laravel, com os mesmos nomes e
 * opções. Cada comando valida os argumentos com Zod **antes** de enfileirar ou mexer no banco,
 * age com `systemContext()` (o "Tentar de novo" pede um owner, como a tela) e devolve o código de
 * saída. Nada de segredo na saída: só nomes de job, ids, contagens e as mensagens das telas.
 *
 * Códigos de saída: 0 feito; 1 falhou (a mensagem diz o que fazer); 2 uso errado (comando ou
 * opção inválida); 3 o comando do Laravel não tem equivalente aqui (a mensagem diz o que usar).
 */

export const EXIT = Object.freeze({ ok: 0, failed: 1, usage: 2, noEquivalent: 3 });

/** `finance:export` sem período ou tipo válidos (passo F4-7). */
export const CLI_FINANCE_EXPORT_USAGE =
  'Informe o período e o tipo do CSV: cli finance:export --de=AAAA-MM-DD --ate=AAAA-MM-DD --tipo=movimentos (ou --tipo=titulos). O período vai até 5 anos, com --de no mesmo dia ou antes de --ate.';

export interface CliIo {
  out: (text: string) => void;
  err: (text: string) => void;
  /** Pergunta no terminal (confirmação da exclusão); `null` fora de um terminal. */
  ask?: ((question: string) => Promise<string>) | null;
}

export interface CliDeps {
  now: () => Date;
  logger: Logger;
  /** Valida o ambiente antes do comando (padrão: `getEnv`); os testes passam um inválido. */
  env?: () => unknown;
}

type Values = Record<string, string | boolean | undefined>;

interface CliCommand {
  name: string;
  aliases?: readonly string[];
  usage: string;
  summary: string;
  options?: Record<string, { type: 'string' | 'boolean' }>;
  positionals?: boolean;
  /** Aceita (e ignora) qualquer opção ou argumento: os comandos sem equivalente explicam e saem. */
  lenient?: boolean;
  /**
   * Opções reais do comando do Laravel que aqui não mudam nada (`model:prune --model=…`,
   * `activitylog:clean --days=365 --force`): aceitas, ignoradas e avisadas.
   */
  laravelOptions?: Record<string, { type: 'string' | 'boolean'; multiple?: boolean }>;
  /** O aviso quando alguma das `laravelOptions` vem. */
  laravelOptionsNote?: string;
  run(values: Values, positionals: string[], io: CliIo, deps: CliDeps): Promise<number>;
}

function issues(error: z.ZodError): string {
  return error.issues.map((issue) => issue.message).join(' ');
}

const MONTH = /^(\d{4})-(0[1-9]|1[0-2])$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** Anos aceitos em --mes e --dia: fora disso o Postgres recusa a data ou não há dado nenhum. */
export const CLI_YEAR_MIN = 2000;
export const CLI_YEAR_MAX = 2100;

function yearInRange(value: string): boolean {
  const year = Number(value.slice(0, 4));
  return year >= CLI_YEAR_MIN && year <= CLI_YEAR_MAX;
}

function validDay(value: string): boolean {
  if (!DAY.test(value)) {
    return false;
  }
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/**
 * Texto que vai para o terminal sem os controles que ele interpretaria: ESC (sequências que
 * limpam a tela, mudam o título ou escrevem no clipboard), CR (que reescreveria a linha), os C1 e
 * os de direção do Unicode viram `\x1B`, `\u202E`… visíveis. Ficam a quebra de linha e a
 * tabulação. Os dados impressos (nome de cliente, @usuário, erro de job) vêm do banco — inclusive
 * do importado do Laravel.
 */
export function terminalSafe(text: string): string {
  return text.replace(
    // biome-ignore lint/suspicious/noControlCharactersInRegex: é exatamente o que se escapa
    /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g,
    (char) => {
      const code = char.charCodeAt(0);
      return code <= 0xff
        ? `\\x${code.toString(16).toUpperCase().padStart(2, '0')}`
        : `\\u${code.toString(16).toUpperCase().padStart(4, '0')}`;
    },
  );
}

/**
 * Uma linha da lista de `posts:due`: ULID, cliente, conta, formato (um Story some do perfil em
 * 24 h: conferir pelo perfil não serve), situação, data (UTC) e legenda.
 */
function duePostLine(post: DuePost): string {
  const when =
    post.scheduledAt === null
      ? 'sem data'
      : `${post.scheduledAt.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
  const caption = (post.caption ?? '').replace(/\s+/g, ' ').trim();
  const excerpt = caption.length > 60 ? `${caption.slice(0, 59)}…` : caption;
  const account = post.accountUsername === null ? 'sem conta' : `@${post.accountUsername}`;
  return `${post.ulid}  ${post.clientName}  ${account}  ${PostType.label(post.type)}  ${PostStatus.label(post.status)}  ${when}  "${excerpt}"`;
}

const utcMinute = (date: Date) => `${date.toISOString().slice(0, 16).replace('T', ' ')} UTC`;

/** Uma linha da lista do `posts:before-restore`. */
function candidateLine(candidate: GuardCandidate): string {
  const client = candidate.clientName ?? 'cliente excluído';
  const now = `situação agora: ${PostStatus.label(candidate.status)}${candidate.deleted ? ', excluído' : ''}`;
  if (candidate.group === 'published' && candidate.status === PostStatus.Canceled) {
    return `${candidate.ulid}  ${client}  cancelado em ${utcMinute(candidate.updatedAt)} (volta "Cancelado"${candidate.deleted ? '; excluído' : ''})`;
  }
  return candidate.group === 'published' && candidate.publishedAt !== null
    ? `${candidate.ulid}  ${client}  publicado em ${utcMinute(candidate.publishedAt)} (${now})`
    : `${candidate.ulid}  ${client}  alterado em ${utcMinute(candidate.updatedAt)} (${now})`;
}

/** Uma linha do cliente excluído (LGPD) na lista do `posts:before-restore`. */
function erasedClientLine(client: ErasedClient): string {
  return `${client.ulid}  ${client.name ?? 'cliente'}  excluído definitivamente (LGPD) em ${utcMinute(client.erasedAt)}: o posts:after-restore refaz a exclusão.`;
}

/** Uma linha do `posts:after-restore`. */
function guardResultLine(result: GuardResult, point: RestorePoint): string {
  if (result.kind === 'missing') {
    return `${result.ulid}  não existe no banco restaurado (criado ${point.after}): nada a fazer.`;
  }
  const head = `${result.ulid}  ${result.clientName ?? 'cliente excluído'}`;
  switch (result.kind) {
    case 'canceled':
      return `${head}  publicado ou cancelado ${point.after}: estava "${PostStatus.label(result.previousStatus)}", agora "Cancelado" (links de aprovação revogados).`;
    case 'drafted':
      return `${head}  alterado ${point.after}: estava "${PostStatus.label(result.previousStatus)}", voltou a "Rascunho" (links de aprovação revogados) — a equipe confere e reenvia pela tela.`;
    case 'unchanged':
      return `${head}  ${GUARD_TEXT.reason[result.reason]}: nada a fazer.`;
    case 'locked':
      return `${head}  o worker está publicando este post agora: pare o worker (docker compose stop worker) e rode de novo daqui a 15 minutos.`;
  }
}

/** Uma linha do cliente na aplicação da lista (`posts:after-restore`). */
function clientResultLine(result: ClientGuardResult, point: RestorePoint): string {
  return result.kind === 'missing'
    ? `${result.ulid}  cliente excluído ${point.after}: não existe no banco restaurado; nada a fazer.`
    : `${result.ulid}  ${result.name}  excluído definitivamente (LGPD) ${point.after}: voltou com o banco e foi excluído de novo (${result.files} arquivo(s) e ${result.people} pessoa(s) do portal removidos).`;
}

/** A linha dos acessos retirados na lista do `posts:before-restore` (`null` sem nenhum). */
function revokedLine(revoked: RevokedAccess, point: RestorePoint): string | null {
  if (revokedAccessCount(revoked) === 0) {
    return null;
  }
  return `Acessos retirados ${point.since}, que voltariam a valer com o banco: ${revokedAccessSummary(revokedAccessCounts(revoked))}. O posts:after-restore os retira de novo.`;
}

/** A linha dos acessos retirados de novo e das sessões no `posts:after-restore`. */
function revocationLine(result: RevocationResult, point: RestorePoint): string {
  const owners =
    result.keptOwners > 0
      ? ` ${result.keptOwners} proprietário(s) da lista continua(m) ativo(s): seria(m) o(s) último(s) ativo(s) — desative pela tela (Configurações › "Usuários da agência") depois de cadastrar outro.`
      : '';
  const accepted =
    result.acceptedInvitations > 0 || result.missingPeople > 0
      ? ` Quem entrou por convite ${point.after} saiu com o banco (a conta foi criada depois) e o convite foi revogado: convide de novo quem ainda deve entrar (a equipe em Configurações › "Usuários da agência"; o cliente em "Convidar pessoa", na página do cliente).`
      : '';
  const missing =
    result.missing > 0
      ? ` ${result.missing} item(ns) da lista não existe(m) no banco restaurado (criados ${point.after}${result.missingPeople > 0 ? `, entre eles ${result.missingPeople} pessoa(s)` : ''}): nada a retirar neles.`
      : '';
  return `Acessos retirados ${point.after}, retirados de novo: ${revokedAccessSummary(result)}. ${result.sessions} sessão(ões) encerrada(s): todos entram de novo.${owners}${missing}${accepted}`;
}

/**
 * Onde se muda o papel pela tela: o da equipe em Configurações › "Usuários da agência" (só lista a
 * equipe); o da pessoa do cliente no "Mudar papel" da página do cliente, em "Pessoas com acesso".
 */
function roleScreen(role: RoleName): string {
  return RoleName.userType(role) === UserType.Client
    ? 'na página do cliente, em "Pessoas com acesso" › "Mudar papel"'
    : 'em Configurações › "Usuários da agência" › "Mudar papel"';
}

/** Uma linha por papel da lista que não foi reaplicado (`posts:after-restore`): refazer pela tela. */
function roleToRedoLine(
  role: RevocationResult['rolesToRedo'][number],
  point: RestorePoint,
): string {
  const now = RoleName.label(role.current);
  const wanted = RoleName.label(role.wanted);
  // O último proprietário ativo é sempre da equipe.
  return role.reason === 'lastOwner'
    ? `${role.ulid}  ${role.name}  continua ${now}: ${point.after} passou a ${wanted}, mas seria o último proprietário ativo — mude o papel pela tela (${roleScreen(role.current)}) depois de cadastrar outro proprietário.`
    : `${role.ulid}  ${role.name}  voltou a ${now} com o banco (${point.after} passou a ${wanted}, um papel maior): se ainda deve ser ${wanted}, mude o papel pela tela (${roleScreen(role.wanted)}).`;
}

/** Uma linha por papel mudado na lista do `posts:before-restore`. */
function roleChangeLine(
  change: { ulid: string; name: string | null; from: RoleName; to: RoleName },
  point: RestorePoint,
): string {
  const atPoint = RoleName.label(change.from);
  // O after-restore nunca rebaixa o último proprietário ativo do banco restaurado (com os outros
  // donos também rebaixados, o último da fila fica): a promessa diz a condição, como o SQL do
  // Laravel (`posts:laravel-rollback`).
  const after = !isRoleDemotion(change.from, change.to)
    ? `Com o banco, volta a ${atPoint} (menos acesso): o posts:after-restore mostra para você refazer pela tela.`
    : change.from === RoleName.Owner
      ? `Com o banco, voltaria a ser ${atPoint}: o posts:after-restore o rebaixa de novo se outro proprietário continuar ativo no banco restaurado (se não, ele mostra para você mudar pela tela depois de cadastrar outro).`
      : `Com o banco, voltaria a ser ${atPoint}: o posts:after-restore o rebaixa de novo.`;
  return `${change.ulid}  ${change.name ?? 'pessoa'}  papel mudado ${point.since}: ${atPoint} → ${RoleName.label(change.to)}. ${after}`;
}

/** Resumo de uma lista (descartada, somada). */
function listSize(list: StoredRestoreList): string {
  return `${list.published.length + list.changed.length} post(s), ${list.erasedClients.length} cliente(s) e ${revokedAccessCount(list.revoked)} acesso(s) retirado(s)`;
}

/** As linhas do comercial na lista do `posts:before-restore` (Fase 3, passo C9). */
function commercialBeforeLines(snapshot: CommercialRestoreSnapshot): string[] {
  const lines: string[] = [];
  const doc = (d: { ulid: string; number: string | null; party: string | null }) =>
    `${d.ulid}  ${d.number ?? 'sem número'}${d.party ? `  ${d.party}` : ''}`;
  if (snapshot.acceptedQuotes.length > 0) {
    lines.push(
      `${COMMERCIAL_RESTORE_TEXT.beforeHeading} ${COMMERCIAL_RESTORE_TEXT.acceptedQuotes(snapshot.acceptedQuotes.length)}`,
    );
    lines.push(...snapshot.acceptedQuotes.map(doc));
  }
  if (snapshot.signedContracts.length > 0) {
    lines.push(
      `${COMMERCIAL_RESTORE_TEXT.beforeHeading} ${COMMERCIAL_RESTORE_TEXT.signedContracts(snapshot.signedContracts.length)}`,
    );
    lines.push(...snapshot.signedContracts.map(doc));
  }
  const used = snapshot.sequences.filter((row) => row.last > 0).length;
  if (used > 0) {
    lines.push(
      `${COMMERCIAL_RESTORE_TEXT.beforeHeading} ${COMMERCIAL_RESTORE_TEXT.sequences(used)}`,
    );
  }
  return lines;
}

/** As linhas do comercial no `posts:after-restore` (Fase 3, passo C9). */
function commercialAfterLines(applied: AppliedCommercialRestore): string[] {
  const lines = applied.sequencesRaised.map((row) =>
    sequencesSkippedLine(row.scope, row.year, row.from, row.to),
  );
  if (applied.linksRevoked > 0) {
    lines.push(COMMERCIAL_RESTORE_TEXT.linksRevoked(applied.linksRevoked));
  }
  if (applied.marked.length > 0) {
    lines.push(COMMERCIAL_RESTORE_TEXT.marked(applied.marked.length));
    lines.push(...applied.marked.map((doc) => resendOrCheckLine(doc.number, doc.party, doc.ulid)));
  }
  lines.push(...applied.missing.map(missingAfterRestoreLine));
  return lines;
}

/** As linhas do financeiro na lista do `posts:before-restore` (Fase 4, passo F4-9). */
function financeBeforeLines(snapshot: FinanceRestoreSnapshot): string[] {
  const lines: string[] = [];
  if (snapshot.settled.length > 0) {
    lines.push(
      `${FINANCE_RESTORE_TEXT.beforeHeading} ${FINANCE_RESTORE_TEXT.settled(snapshot.settled.length)}`,
    );
    lines.push(...snapshot.settled.map(settledBeforeLine));
  }
  if (snapshot.created.length > 0) {
    lines.push(
      `${FINANCE_RESTORE_TEXT.beforeHeading} ${FINANCE_RESTORE_TEXT.created(snapshot.created.length)}`,
    );
    lines.push(...snapshot.created.map(createdBeforeLine));
  }
  if (snapshot.voided.length > 0) {
    lines.push(
      `${FINANCE_RESTORE_TEXT.beforeHeading} ${FINANCE_RESTORE_TEXT.voided(snapshot.voided.length)}`,
    );
    lines.push(...snapshot.voided.map((payment) => voidedLine(payment, payment.entry)));
  }
  return lines;
}

/** As linhas do financeiro no `posts:after-restore` (Fase 4, passo F4-9). */
function financeAfterLines(applied: AppliedFinanceRestore): string[] {
  const lines: string[] = [];
  if (applied.settled.length > 0) {
    lines.push(FINANCE_RESTORE_TEXT.afterSettled);
    lines.push(...applied.settled.map((entry) => `${entry.ulid}  ${financeEntryLabel(entry)}`));
  }
  if (applied.linksRevoked > 0) {
    lines.push(FINANCE_RESTORE_TEXT.linksRevoked(applied.linksRevoked));
  }
  if (applied.missing.length > 0) {
    lines.push(FINANCE_RESTORE_TEXT.afterCreated);
    lines.push(...applied.missing);
  }
  if (applied.voided.length > 0) {
    lines.push(FINANCE_RESTORE_TEXT.afterVoided);
    lines.push(...applied.voided.map((payment) => voidedLine(payment, payment.entry)));
  }
  return lines;
}

/** Lê o `--desde` do posts:before-restore e do posts:after-restore. */
function restorePointOption(values: Values, io: CliIo, now: Date): RestorePoint | null {
  const raw = values.desde;
  if (typeof raw !== 'string') {
    io.err(`Informe o ponto para o qual o banco volta: ${RESTORE_POINT_HELP}`);
    return null;
  }
  const result = readRestorePoint(raw, now);
  if (!result.ok) {
    io.err(
      result.reason === 'future'
        ? RESTORE_POINT_FUTURE(result.label, utcMinute(now))
        : RESTORE_POINT_HELP,
    );
    return null;
  }
  return result.point;
}

/** `AAAA-MM-DD HH:MM UTC` arredondado para o minuto seguinte (o horário a partir do qual vale). */
const ceilMinute = (date: Date) => utcMinute(new Date(Math.ceil(date.getTime() / 60_000) * 60_000));

/**
 * Recusa com o worker batendo há pouco (a mesma regra do importador): ligado, ele publica e muda
 * posts enquanto a lista é feita, aplicada ou levada ao Laravel. `true` quando recusou.
 */
async function refuseWithWorkerRunning(io: CliIo, now: Date, what: string): Promise<boolean> {
  const blocked = await recentWorkerHeartbeat(now);
  if (blocked === null) {
    return false;
  }
  io.err(
    `${CLI_TEXT.workerRunning} (último batimento em ${utcMinute(blocked.last)}, há menos de ${WORKER_STALE_MINUTES} min): ligado, ele publicaria e mudaria posts ${what}. Desligue-o (docker compose stop worker) e rode de novo a partir de ${ceilMinute(blocked.retryAt)} (${WORKER_STALE_MINUTES} min depois do último batimento; se o worker continuar ligado, ele bate de novo a cada 5 min e esse horário avança).`,
  );
  return true;
}

/** O caminho sem a lista (o banco antigo se perdeu): o que conferir antes de ligar o worker. */
const WITHOUT_LIST =
  'antes de ligar o worker, rode cli posts:due --sem-lista e confira no perfil do cliente no Instagram cada post que ele mostra (também os que aguardam aprovação, os sem data e os rascunhos); o que já está lá, cancele com posts:cancel --ja-publicado <ULID>; exclua de novo (clients:erase) os clientes excluídos definitivamente depois do backup; encerre todas as sessões com cli sessions:end-all (as do banco restaurado são as da hora do backup: a de quem saiu ou foi desativado depois voltaria a valer); e refaça pela tela o que a agência retirou depois dele (contas desconectadas, pessoas desativadas, acessos removidos, papéis rebaixados, links e convites revogados), que voltou a valer — os convites aceitos depois do backup voltam pendentes, com o link do e-mail valendo: revogue-os em "Convites pendentes" e convide de novo quem ainda deve entrar (DEPLOY.md, 8.4)';

const intOption = (name: string, max: number) =>
  z
    .string()
    .regex(/^\d+$/, `${name} precisa ser um número inteiro (ex.: ${name}=30).`)
    .transform(Number)
    .refine((value) => value >= 1 && value <= max, `${name} vai de 1 a ${max}.`)
    .optional();

/** Explica o equivalente de um comando do Laravel que não existe aqui (código 3). */
function equivalent(
  name: string,
  aliases: readonly string[],
  summary: string,
  explanation: string,
): CliCommand {
  return {
    name,
    aliases,
    usage: name,
    summary,
    // As opções de sempre do Laravel (`--reter=14`, `--limite=20`, `--horas=24`…) não mudam a
    // resposta: a explicação sai com o código 3, nunca "opção inválida".
    lenient: true,
    async run(_values, _positionals, io) {
      io.out(explanation);
      return EXIT.noEquivalent;
    },
  };
}

async function firstActiveOwner() {
  const [row] = await getDb()
    .select()
    .from(users)
    .where(and(eq(users.role, RoleName.Owner), eq(users.isActive, true), isNull(users.deletedAt)))
    .orderBy(asc(users.id))
    .limit(1);
  return row === undefined ? null : toAuthUser(row);
}

/** Lê a confirmação do terminal (sem ela, fora de um terminal, a exclusão não roda). */
export function terminalAsk(): ((question: string) => Promise<string>) | null {
  if (!process.stdin.isTTY) {
    return null;
  }
  return (question) =>
    new Promise((resolve) => {
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      rl.question(question, (answer) => {
        rl.close();
        resolve(answer);
      });
    });
}

/** Textos da CLI no lugar dos da tela ("Recarregue a página…", "desta lista"). */
export const CLI_TEXT = Object.freeze({
  retryInvalid: 'Job não encontrado: veja a lista com cli queue:failed (a referência é fila:id).',
  retryGone:
    'Este job já saiu da lista de falhados — talvez outra pessoa o tenha reenfileirado. Veja a lista com cli queue:failed.',
  retryQueued: (name: string, queue: string, jobId: string) =>
    `Job ${name} (${jobId}) devolvido à fila ${queue}. O worker o processa em instantes; se falhar de novo, ele volta para a lista (veja com cli queue:failed).`,
  retryReportResolved: (name: string, queue: string, jobId: string) =>
    `Job ${name} (${jobId}) devolvido à fila ${queue}, mas o PDF desse mês já foi pedido de novo ou não é mais necessário: ele só sai da lista de falhados (veja com cli queue:failed).`,
  envInvalid:
    'A CLI usa o ambiente do webapp (DATABASE_URL, REDIS_URL, APP_KEY…): rode-a pelo container do worker (docker compose exec worker node /app/worker/dist/cli.js …), que já tem o .env.',
  duePostsFooter: (count: number) =>
    `${count} post(s) sairiam assim que o worker ligar. Confira cada um no perfil do cliente no Instagram: o que já está lá, cancele antes de ligar o worker (cli posts:cancel <ULID>); o que não está sai normalmente. Um Story some do perfil depois de 24 h: não o confira pelo perfil (DEPLOY.md, 8.4).`,
  postNotFound:
    'Post não encontrado: confira o ULID (a lista de cli posts:due, ou o código do endereço /painel/posts/<ULID>).',
  /** O começo da última linha do posts:after-restore que deu certo (a trava do DEPLOY.md cita). */
  restoreDone: 'Pronto: nenhum post da lista volta a sair pelo worker',
  /** O começo da última linha do posts:before-restore que guardou a lista (a trava do 8.4 cita). */
  listSaved: 'Lista guardada',
  /**
   * O posts:before-restore com o banco antigo perdido (não abre, sem as tabelas ou vazio): só neste
   * caso a restauração segue sem a lista (o DEPLOY.md, 8.4, cita).
   */
  noList: 'não há como guardar a lista',
  eraseSignedContracts:
    'Este cliente tem contrato assinado: a exclusão apaga também os contratos e as evidências de assinatura. Baixe antes os PDFs assinados (Comercial → Contratos) e rode de novo com --contratos-baixados. Nada foi apagado.',
  /** O começo da recusa com o worker batendo há pouco. */
  workerRunning: 'O worker está ligado ou foi desligado há pouco',
  /** O posts:before-restore com o Postgres parado (o banco pode estar inteiro: nunca seguir sem a lista). */
  databaseDown:
    'O banco atual não respondeu (o Postgres está parado, ainda subindo ou fora da rede). Suba-o (docker compose up -d postgres), espere o docker compose ps mostrar o postgres (healthy) e rode de novo: a lista sai deste banco, antes de apagar ou restaurar qualquer coisa.',
  /** O começo da recusa do posts:due (e do aviso do despachante) com a lista não aplicada. */
  restorePending: 'Há uma lista do posts:before-restore',
  /** O posts:laravel-rollback sem nada a fazer (o DEPLOY.md, 6.14, cita). */
  rollbackNothing: 'Nada a fazer no Laravel',
  /** O cliente excluído (LGPD) na lista do posts:laravel-rollback (a trava do 6.14 cita). */
  rollbackErased: 'excluído definitivamente (LGPD)',
  mayStillGoOutFooter: (count: number) =>
    `${count} post(s) ainda podem sair — pelo worker (agendado, com retry, publicando) ou por uma aprovação do cliente (aguardando, em revisão, com ajustes pedidos, reprovado ou rascunho reenviado; sem data, sai assim que aprovado). Sem a lista do posts:before-restore, confira cada um no perfil do cliente no Instagram: o que já está lá, cancele antes de ligar o worker com cli posts:cancel --ja-publicado <ULID> (vale para qualquer situação). Um Story some do perfil depois de 24 h: não o confira pelo perfil (DEPLOY.md, 8.4).`,
  artisanOptions: (flags: readonly string[]) =>
    `${flags.join(', ')}: opções do Artisan que não mudam nada aqui (a CLI sempre responde em texto, sem perguntas além da confirmação da exclusão).`,
});

/** A mensagem da recusa do "Tentar de novo", com a lista da CLI no lugar da tela. */
function cliRetryError(error: DomainError): string {
  if (error instanceof FailedJobGoneError) {
    return CLI_TEXT.retryGone;
  }
  if (error.message === SYSTEM_HEALTH_TEXT.retryInvalid) {
    return CLI_TEXT.retryInvalid;
  }
  return error.message;
}

/**
 * Opções globais do Artisan (`-q`, `-v`, `-n`, `--ansi`…), que quem vem do Laravel digita por
 * hábito: aceitas, ignoradas e avisadas, em qualquer comando.
 */
export const ARTISAN_GLOBAL_FLAGS: ReadonlySet<string> = new Set([
  '-q',
  '--quiet',
  '-v',
  '-vv',
  '-vvv',
  '--verbose',
  '-n',
  '--no-interaction',
  '--ansi',
  '--no-ansi',
]);

export const COMMANDS: readonly CliCommand[] = [
  {
    name: 'system:healthcheck',
    aliases: ['healthcheck'],
    usage: 'system:healthcheck',
    summary:
      'Enfileira o batimento na fila system: confirma que o worker está vivo e grava no banco.',
    async run(_values, _positionals, io, deps) {
      const minute = Math.floor(deps.now().getTime() / 60_000);
      await enqueue(JobName.Heartbeat, {}, { jobId: jobIdFor(JobName.Heartbeat, 'cli', minute) });
      io.out(
        'Batimento enfileirado na fila system. O worker grava em instantes: confira em Configurações → Saúde do sistema (ou em /api/health). Se não aparecer em um minuto, o worker está parado: docker compose logs worker.',
      );
      return EXIT.ok;
    },
  },
  {
    name: 'reports:monthly',
    usage: 'reports:monthly [--mes=AAAA-MM] [--sem-envio]',
    summary:
      'Gera e envia o relatório mensal em PDF de cada cliente (ativo, com conta; padrão: o mês anterior; --sem-envio só gera).',
    options: { mes: { type: 'string' }, 'sem-envio': { type: 'boolean' } },
    async run(values, _positionals, io, deps) {
      const parsed = z
        .object({
          mes: z
            .string()
            .regex(MONTH, '--mes precisa estar no formato AAAA-MM (ex.: --mes=2026-11).')
            .refine(yearInRange, `--mes precisa ter o ano entre ${CLI_YEAR_MIN} e ${CLI_YEAR_MAX}.`)
            .optional(),
          'sem-envio': z.boolean().optional(),
        })
        .safeParse(values);
      if (!parsed.success) {
        io.err(issues(parsed.error));
        return EXIT.usage;
      }
      const result = await dispatchMonthlyReports({
        now: deps.now(),
        logger: deps.logger,
        ...(parsed.data.mes === undefined ? {} : { month: parsed.data.mes }),
        send: parsed.data['sem-envio'] !== true,
      });
      for (const line of result.lines) io.out(line);
      io.out(result.summary);
      return EXIT.ok;
    },
  },
  {
    name: 'metrics:sync-accounts',
    usage: 'metrics:sync-accounts [--dia=AAAA-MM-DD]',
    summary:
      'Enfileira a coleta das métricas diárias de cada conta do Instagram conectada (dia em UTC; padrão: ontem, o único já fechado).',
    options: { dia: { type: 'string' } },
    async run(values, _positionals, io, deps) {
      // Sem a publicação automática não há coleta (Fase 1, ARQUITETURA §34): o job enfileirado
      // seria recusado no worker; a recusa vem aqui, com o porquê.
      if (!instagramEnabled()) {
        io.err(INSTAGRAM_ROUTINE_DISABLED_LOG);
        return EXIT.failed;
      }
      const now = deps.now();
      const parsed = z
        .object({
          dia: z
            .string()
            .refine(validDay, '--dia precisa ser uma data válida no formato AAAA-MM-DD (UTC).')
            .refine(yearInRange, `--dia precisa ter o ano entre ${CLI_YEAR_MIN} e ${CLI_YEAR_MAX}.`)
            .refine(
              (day) => day < utcDay(now),
              '--dia precisa ser um dia que já terminou (ontem ou antes, em UTC).',
            )
            .optional(),
        })
        .safeParse(values);
      if (!parsed.success) {
        io.err(issues(parsed.error));
        return EXIT.usage;
      }
      const result = await dispatchAccountMetrics({
        now,
        logger: deps.logger,
        ...(parsed.data.dia === undefined ? {} : { day: parsed.data.dia }),
      });
      for (const line of result.lines) io.out(line);
      io.out(result.summary);
      return EXIT.ok;
    },
  },
  {
    name: 'metrics:sync-posts',
    usage: 'metrics:sync-posts [--dias=30] [--limite=200]',
    summary:
      'Enfileira a coleta das métricas dos posts publicados recentemente (até o limite, que protege a cota horária da API).',
    options: { dias: { type: 'string' }, limite: { type: 'string' } },
    async run(values, _positionals, io, deps) {
      if (!instagramEnabled()) {
        io.err(INSTAGRAM_ROUTINE_DISABLED_LOG);
        return EXIT.failed;
      }
      const parsed = z
        .object({ dias: intOption('--dias', 365), limite: intOption('--limite', 5000) })
        .safeParse(values);
      if (!parsed.success) {
        io.err(issues(parsed.error));
        return EXIT.usage;
      }
      const result = await dispatchPostMetrics({
        now: deps.now(),
        logger: deps.logger,
        ...(parsed.data.dias === undefined ? {} : { days: parsed.data.dias }),
        ...(parsed.data.limite === undefined ? {} : { limit: parsed.data.limite }),
      });
      io.out(result.summary);
      return EXIT.ok;
    },
  },
  {
    name: 'logs:cleanup',
    aliases: ['activitylog:clean', 'model:prune'],
    usage: 'logs:cleanup',
    // As opções com que o Laravel chamava estes comandos (o agendador e o console).
    laravelOptions: {
      model: { type: 'string', multiple: true },
      days: { type: 'string' },
      force: { type: 'boolean' },
    },
    laravelOptionsNote:
      '--model, --days e --force (do Laravel) não mudam nada aqui: a limpeza sempre apaga o log de publicação com mais de 90 dias e a auditoria com mais de 365.',
    summary:
      'Apaga o log de publicação com mais de 90 dias, a auditoria com mais de 365 e os pedidos de PDF falhos com mais de 7 (o mesmo do limpar-logs das 02:50).',
    async run(_values, _positionals, io, deps) {
      const result = await runLogRetention({ now: deps.now(), logger: deps.logger });
      io.out(
        `Limpeza feita: ${result.publishLogs} linha(s) do log de publicação, ${result.auditLog} da auditoria, ${result.failedReportRequests} pedido(s) de PDF falho(s) , ${result.expiredPasswordResets} pedido(s) de redefinição de senha vencido(s) e ${result.commercialOtpChallenges} desafio(s) de código do comercial com mais de 30 dias.`,
      );
      if (result.incomplete.length > 0) {
        io.out(
          `O teto desta execução foi atingido em ${result.incomplete.join(', ')}: rode de novo (ou espere o limpar-logs de amanhã) para tirar o resto.`,
        );
      }
      return EXIT.ok;
    },
  },
  {
    name: 'queue:failed',
    usage: 'queue:failed',
    summary: 'Lista os jobs falhados mais recentes (a mesma lista de Configurações → Saúde).',
    async run(_values, _positionals, io) {
      const health = await readQueueHealth({ limit: 50 });
      if (health.status !== 'ok') {
        io.err(
          'Não foi possível ler a fila: o Redis não respondeu. Confira com docker compose ps (o serviço redis precisa estar "healthy") e tente de novo.',
        );
        return EXIT.failed;
      }
      if (health.failed.length === 0) {
        io.out('Nenhum job falhado. Nada a fazer.');
        return EXIT.ok;
      }
      for (const job of health.failed) {
        io.out(`${job.ref}  ${job.name}  ${job.failedAt.toISOString()}  ${job.error}`);
      }
      io.out(
        `${health.failedTotal} job(s) falhado(s) no total. Para tentar de novo: cli queue:retry <fila:id>.`,
      );
      return EXIT.ok;
    },
  },
  {
    name: 'queue:retry',
    usage: 'queue:retry <fila:id> [<fila:id> …]',
    summary:
      'Devolve à fila um ou mais jobs falhados (o "Tentar de novo" da tela, em nome do primeiro owner ativo).',
    positionals: true,
    async run(_values, positionals, io) {
      if (positionals.length === 0) {
        io.err(
          'Informe o job: cli queue:retry <fila:id> (a lista sai em cli queue:failed). Exemplo: cli queue:retry default:12',
        );
        return EXIT.usage;
      }
      const owner = await firstActiveOwner();
      if (owner === null) {
        io.err(
          'Não há proprietário ativo para registrar o "Tentar de novo". Crie ou reative um proprietário e tente de novo.',
        );
        return EXIT.failed;
      }
      const ctx = await buildRequestContext(owner);
      let code: number = EXIT.ok;
      for (const ref of positionals) {
        try {
          const result = await retryFailedJob(ctx, { ref });
          // O texto da tela fala "desta lista"; aqui a lista é a do queue:failed.
          io.out(
            result.reportResolved
              ? CLI_TEXT.retryReportResolved(result.name, result.queue, result.jobId)
              : CLI_TEXT.retryQueued(result.name, result.queue, result.jobId),
          );
        } catch (error) {
          if (error instanceof DomainError) {
            io.err(`${ref}: ${cliRetryError(error)}`);
            code = EXIT.failed;
            continue;
          }
          throw error;
        }
      }
      return code;
    },
  },
  {
    name: 'clients:erase',
    usage:
      'clients:erase <ULID do cliente> [--confirmar="Nome exato do cliente"] [--contratos-baixados]',
    summary:
      'Exclusão definitiva LGPD de um cliente (também arquivado): dados, arquivos e as pessoas do portal só dele. Pede o nome digitado, como na tela; com contrato assinado, também --contratos-baixados (a caixa da tela).',
    options: { confirmar: { type: 'string' }, 'contratos-baixados': { type: 'boolean' } },
    positionals: true,
    async run(values, positionals, io, deps) {
      const parsed = z
        .object({
          ulid: z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/i, {
            error:
              'Informe o ULID do cliente (o código de 26 letras e números do endereço da página dele): cli clients:erase 01K… --confirmar="Nome".',
          }),
          confirmar: z.string().max(CONFIRMATION_MAX, LGPD_MESSAGES.confirmMismatch).optional(),
        })
        .safeParse({ ulid: positionals[0] ?? '', confirmar: values.confirmar });
      if (!parsed.success || positionals.length > 1) {
        io.err(
          parsed.success
            ? 'Informe um cliente por vez: cli clients:erase <ULID> --confirmar="Nome".'
            : issues(parsed.error),
        );
        return EXIT.usage;
      }
      const ulid = parsed.data.ulid.toUpperCase();
      let typed = parsed.data.confirmar;
      if (typed === undefined) {
        if (!io.ask) {
          io.err(
            'Confirme com o nome exato do cliente: --confirmar="Nome do cliente" (ou rode num terminal para digitar). Isto não pode ser desfeito.',
          );
          return EXIT.usage;
        }
        typed = await io.ask(
          'Isto apaga de vez os dados, os arquivos e as pessoas do portal só deste cliente. Digite o nome do cliente para confirmar: ',
        );
      }
      try {
        const result = await deleteClientData(
          systemContext(),
          ulid,
          { confirmacao: typed, contratosBaixados: values['contratos-baixados'] === true },
          { logger: deps.logger, source: FinanceEventSource.Cli },
        );
        io.out(clientErasedMessage(result.name, result.files, result.people));
        return EXIT.ok;
      } catch (error) {
        if (error instanceof ValidationError) {
          // A caixa "Já baixei os PDFs assinados" da tela, pela CLI (achados AUD-07 e OPS-01).
          const contracts = error.fieldErrors[SIGNED_CONTRACTS_FIELD];
          if (contracts !== undefined && contracts.length > 0) {
            io.err(CLI_TEXT.eraseSignedContracts);
            return EXIT.failed;
          }
          io.err(Object.values(error.fieldErrors).flat().join(' '));
          return EXIT.failed;
        }
        if (error instanceof DomainError && error.status === 404) {
          io.err(
            (await clientWasErased(ulid))
              ? LGPD_MESSAGES.alreadyDeleted
              : 'Cliente não encontrado: confira o ULID (o código do endereço da página do cliente).',
          );
          return EXIT.failed;
        }
        throw error;
      }
    },
  },
  {
    name: 'media:cleanup-temp',
    usage: 'media:cleanup-temp [--orfaos]',
    summary:
      'Limpeza dos temporários, miniaturas pendentes e pastas de cliente excluído (o limpar-temporarios de hora em hora; as órfãs sempre saem, com ou sem --orfaos).',
    options: { orfaos: { type: 'boolean' } },
    async run(values, _positionals, io, deps) {
      const result = await cleanupTemporaryMedia(deps.now(), deps.logger);
      if (values.orfaos === true) {
        io.out(
          '--orfaos não muda nada aqui: as pastas órfãs (de cliente excluído) sempre são recolhidas.',
        );
      }
      io.out(
        `${result.removedTemporary} temporário(s) removido(s); ${result.requeued} mídia(s) reenfileirada(s) para gerar a miniatura; ${result.orphanFolders} pasta(s) de cliente excluído recolhida(s).`,
      );
      return EXIT.ok;
    },
  },
  {
    name: 'media:derivatives',
    usage: 'media:derivatives [--limite=N]',
    summary:
      'Enfileira a geração das miniaturas de toda mídia pendente (depois da importação do Laravel: vídeos e imagens sem miniatura).',
    options: { limite: { type: 'string' } },
    async run(values, _positionals, io, deps) {
      const parsed = z.object({ limite: intOption('--limite', 1_000_000) }).safeParse(values);
      if (!parsed.success) {
        io.err(issues(parsed.error));
        return EXIT.usage;
      }
      const limit = parsed.data.limite ?? Number.MAX_SAFE_INTEGER;
      const bucket = `cli${Math.floor(deps.now().getTime() / 60_000)}`;
      let after = 0;
      let queued = 0;
      while (queued < limit) {
        const rows = await getDb()
          .select({ id: mediaAssets.id })
          .from(mediaAssets)
          .where(
            and(
              tenantScope(systemContext(), mediaAssets.clientId),
              eq(mediaAssets.processingStatus, MediaProcessingStatus.Pending),
              isNull(mediaAssets.deletedAt),
              gt(mediaAssets.id, after),
            ),
          )
          .orderBy(asc(mediaAssets.id))
          .limit(Math.min(500, limit - queued));
        if (rows.length === 0) {
          break;
        }
        await enqueueMany(
          rows.map((row) => ({
            name: JobName.GenerateMediaDerivatives,
            payload: { assetId: row.id },
            options: { jobId: jobIdFor(JobName.GenerateMediaDerivatives, row.id, bucket) },
          })),
        );
        queued += rows.length;
        after = rows[rows.length - 1]?.id ?? after;
      }
      io.out(
        queued === 0
          ? 'Nenhuma mídia com miniatura pendente. Nada a fazer.'
          : `${queued} mídia(s) enfileirada(s) para gerar a miniatura. O worker processa em segundo plano (acompanhe a biblioteca: "Processando…" some quando termina).`,
      );
      return EXIT.ok;
    },
  },
  {
    name: 'posts:due',
    usage: 'posts:due [--limite=N] [--sem-lista]',
    summary:
      'Lista os posts que o worker publicaria assim que ligar (vencidos, retry vencido ou presos em Publicando). Use antes de ligar o worker depois de restaurar um backup do banco. Com --sem-lista (o banco antigo se perdeu e não há a lista do posts:before-restore), lista tudo o que ainda pode sair: também o agendado para depois e o que sairia por uma aprovação do cliente.',
    options: { limite: { type: 'string' }, 'sem-lista': { type: 'boolean' } },
    async run(values, _positionals, io, deps) {
      const parsed = z.object({ limite: intOption('--limite', 5000) }).safeParse({
        limite: values.limite,
      });
      if (!parsed.success) {
        io.err(issues(parsed.error));
        return EXIT.usage;
      }
      const limit = parsed.data.limite ?? 500;
      const withoutList = values['sem-lista'] === true;
      // O banco voltou e a lista não foi aplicada (ou existe e não se lê): nada de "o worker pode
      // ser ligado". Com a ilegível, o --sem-lista roda (é o caminho sem a lista) e lembra dela.
      const state = await restoreListState();
      if (state.kind === 'pending') {
        io.err(restorePendingMessage(state.list));
        return EXIT.failed;
      }
      if (state.kind === 'invalid' && !withoutList) {
        io.err(restoreInvalidMessage());
        return EXIT.failed;
      }
      const invalidReminder =
        state.kind === 'invalid'
          ? `A lista ilegível do posts:before-restore continua no volume storage, e o worker não publica nada enquanto ela estiver lá: depois de conferir (e cancelar o que já está no Instagram), descarte-a com ${CLI_RUN} posts:before-restore --descartar.`
          : null;
      const { posts, truncated } = withoutList
        ? await listPostsThatMayStillGoOut(systemContext(), limit)
        : await listPostsDueForPublishing(systemContext(), deps.now(), limit);
      if (posts.length === 0) {
        io.out(
          withoutList
            ? `Nenhum post pode sair: nada está agendado, aguardando aprovação, em revisão nem como rascunho.${invalidReminder === null ? ' O worker pode ser ligado.' : ''}`
            : 'Nenhum post seria publicado agora: o worker pode ser ligado.',
        );
        if (invalidReminder !== null) {
          io.out(invalidReminder);
        }
        return EXIT.ok;
      }
      for (const post of posts) {
        io.out(terminalSafe(duePostLine(post)));
      }
      io.out(
        withoutList
          ? CLI_TEXT.mayStillGoOutFooter(posts.length)
          : CLI_TEXT.duePostsFooter(posts.length),
      );
      if (truncated) {
        io.out(`Há mais de ${limit}: rode de novo com --limite maior para ver todos.`);
      }
      if (invalidReminder !== null) {
        io.out(invalidReminder);
      }
      return EXIT.ok;
    },
  },
  {
    name: 'posts:before-restore',
    usage:
      'posts:before-restore --desde=<recjota-AAAAMMDD-HHMMSS.sql.gz | "AAAA-MM-DD HH:MM" | importacao> | posts:before-restore --descartar',
    summary:
      'Antes de restaurar um backup do banco ou de recomeçar a importação (com o banco ainda atual e o worker parado): lista e guarda os posts publicados, cancelados ou alterados, os clientes excluídos (LGPD) e os acessos retirados (links e convites revogados, contas desconectadas, pessoas desativadas, acessos removidos) desde o ponto para o qual o banco volta, para o posts:after-restore protegê-los. Soma-se a uma lista ainda não aplicada. Com --descartar, apaga a lista não aplicada (só se você desistiu de restaurar).',
    options: { desde: { type: 'string' }, descartar: { type: 'boolean' } },
    async run(values, _positionals, io, deps) {
      const now = deps.now();
      if (values.descartar === true) {
        if (values.desde !== undefined) {
          io.err(
            'O --descartar não leva --desde: ele apaga a lista guardada que não foi aplicada, de qualquer ponto.',
          );
          return EXIT.usage;
        }
        const discarded = await discardRestoreList();
        io.out(
          discarded.kind === 'none'
            ? 'Nenhuma lista pendente: nada a descartar.'
            : discarded.kind === 'invalid'
              ? 'Lista ilegível descartada. O worker volta a publicar. Isto só vale se o banco não voltou ou se você já conferiu sem a lista (a última caixa da trava da 8.4 do DEPLOY.md).'
              : `Lista descartada: a de ${discarded.list.pointLabel}, feita em ${utcMinute(new Date(discarded.list.createdAt))} (${listSize(discarded.list)}). O worker volta a publicar. Isto só vale se você desistiu de restaurar ou de recomeçar: com o banco já restaurado ou reimportado, a lista era o que impedia publicar em dobro — guarde-a de novo com o banco antigo, se ele ainda existir, e aplique-a com o posts:after-restore.`,
        );
        return EXIT.ok;
      }
      const point = restorePointOption(values, io, now);
      if (point === null) {
        return EXIT.usage;
      }
      const desde = String(values.desde).trim();
      const lost = (why: string) =>
        `${why} Se o banco antigo se perdeu (servidor perdido, volume apagado), ${CLI_TEXT.noList}: siga a restauração sem ela — ${WITHOUT_LIST}.`;
      let candidates: GuardCandidate[];
      let erased: ErasedClient[];
      let revoked: RevokedAccess;
      let commercial: CommercialRestoreSnapshot;
      let finance: FinanceRestoreSnapshot;
      // A lista que existe e não se lê não é sobrescrita: o banco pode já ter voltado, e ela era o
      // que guardava o publicado (a mensagem diz quando descartá-la).
      if ((await restoreListState()).kind === 'invalid') {
        io.err(restoreInvalidMessage());
        return EXIT.failed;
      }
      try {
        if (await refuseWithWorkerRunning(io, now, 'enquanto a lista é feita')) {
          return EXIT.failed;
        }
        if (point.kind === 'instant' && (await currentDatabaseIsEmpty(systemContext()))) {
          io.err(
            lost(
              `O banco atual não tem nenhum cliente nem post: não é o banco que esteve no ar depois de ${point.label} (servidor novo? volume recriado?), e a lista sairia vazia.`,
            ),
          );
          return EXIT.failed;
        }
        candidates = await listGuardCandidates(systemContext(), point);
        erased = await listErasedClients(point);
        revoked = await listRevokedAccess(systemContext(), point);
        const since = point.kind === 'instant' ? point.at : await importMark();
        commercial = await listCommercialRestore(systemContext(), since);
        finance = await listFinanceRestore(systemContext(), since);
      } catch (error) {
        const failure = databaseFailure(error);
        if (failure === 'down') {
          io.err(CLI_TEXT.databaseDown);
          return EXIT.failed;
        }
        if (failure === 'missing') {
          io.err(
            lost(
              'O banco atual não existe ou não tem as tabelas do webapp (banco apagado, volume recriado).',
            ),
          );
          return EXIT.failed;
        }
        // Num Postgres novo (servidor perdido, volume recriado) o papel do app ainda não existe:
        // quem cria é o migrate do passo 3 da restauração (achado UPG-02).
        const access = databaseAccessProblem(error);
        if (access === 'role') {
          io.err(
            `${lost('O banco recusou o papel do app (no Docker, app_recjota): num Postgres novo ele ainda não existe.')} Se o banco antigo continua no ar, a senha não confere com a APP_DB_PASSWORD do .env: rode ${MIGRATE_COMMAND} (acerta a senha) e rode este comando de novo.`,
          );
          return EXIT.failed;
        }
        if (access === 'permission') {
          io.err(
            appAccessMessage(error, {
              grantsInPlace: await runtimeGrantsInPlace(getPool()),
              command: 'posts:before-restore',
            }) ?? DATABASE_ACCESS_TEXT.appPermission,
          );
          return EXIT.failed;
        }
        throw error;
      }
      for (const candidate of candidates) {
        io.out(candidateLine(candidate));
      }
      for (const client of erased) {
        io.out(erasedClientLine(client));
      }
      const revokedText = revokedLine(revoked, point);
      if (revokedText !== null) {
        io.out(revokedText);
      }
      for (const change of await describeRoleChanges(revoked.roleChanges)) {
        io.out(terminalSafe(roleChangeLine(change, point)));
      }
      for (const line of commercialBeforeLines(commercial)) {
        io.out(terminalSafe(line));
      }
      for (const line of financeBeforeLines(finance)) {
        io.out(terminalSafe(line));
      }
      const saved = await saveRestoreList(
        point,
        desde,
        {
          published: candidates.filter((c) => c.group === 'published').map((c) => c.ulid),
          changed: candidates.filter((c) => c.group === 'changed').map((c) => c.ulid),
          erasedClients: erased.map((client) => client.ulid),
          revoked,
          sequences: commercial.sequences
            .filter((row) => row.last > 0)
            .map(({ scope, year, last }) => ({ scope, year, last })),
          commercial: {
            acceptedQuotes: commercial.acceptedQuotes.map((doc) => doc.ulid),
            signedContracts: commercial.signedContracts.map((doc) => doc.ulid),
          },
          finance: {
            settled: finance.settled.map((entry) => entry.ulid),
            created: finance.created.map((entry) => entry.ulid),
            voided: finance.voided.map((payment) => payment.ulid),
          },
        },
        now,
      );
      const previous = saved.mergedWith;
      if (previous !== null) {
        io.out(
          previous.point === point.key
            ? `A lista anterior de ${point.label} (feita em ${utcMinute(new Date(previous.createdAt))}) ainda não tinha sido aplicada: o que estava nela continua na lista (o banco já tinha voltado uma vez).`
            : `A lista anterior, de outro ponto (${previous.pointLabel}, feita em ${utcMinute(new Date(previous.createdAt))}), ainda não tinha sido aplicada: o que estava nela continua na lista, somado ao de agora (o banco já tinha voltado uma vez).`,
        );
      }
      const { list } = saved;
      const next = `${CLI_RUN} posts:after-restore --desde=${shellArg(desde)}`;
      const revokedCount = revokedAccessCount(list.revoked);
      // A promoção não é acesso retirado: o banco a desfaz (papel menor) e o after-restore só a
      // lista para refazer pela tela.
      const { promotions } = roleChangeCounts(list.revoked);
      const revokedPart =
        promotions > 0
          ? `, ${revokedCount} acesso(s) retirado(s) e ${promotions} papel(is) promovido(s) a refazer pela tela`
          : ` e ${revokedCount} acesso(s) retirado(s)`;
      io.out(
        list.published.length +
          list.changed.length +
          list.erasedClients.length +
          revokedCount +
          promotions ===
          0
          ? `${CLI_TEXT.listSaved} (vazia): nenhum post foi publicado nem alterado, nenhum cliente foi excluído e nenhum acesso foi retirado ${point.since}. Depois de restaurar, antes de ligar o worker, rode mesmo assim: ${next}`
          : `${CLI_TEXT.listSaved}: ${list.published.length} post(s) publicado(s) ou cancelado(s), ${list.changed.length} alterado(s), ${list.erasedClients.length} cliente(s) excluído(s)${revokedPart} ${point.since}. Depois de restaurar, antes de ligar o worker, rode: ${next}`,
      );
      return EXIT.ok;
    },
  },
  {
    name: 'posts:after-restore',
    usage: 'posts:after-restore --desde=<o mesmo do posts:before-restore>',
    summary:
      'Depois de restaurar (ou de reimportar), antes de ligar o worker: aplica a lista do posts:before-restore — o publicado ou cancelado depois do ponto fica "Cancelado", o alterado volta a "Rascunho", os links de aprovação deles são revogados, os clientes excluídos (LGPD) depois do ponto são excluídos de novo, os acessos retirados depois dele são retirados de novo e todas as sessões são encerradas.',
    options: { desde: { type: 'string' } },
    async run(values, _positionals, io, deps) {
      const now = deps.now();
      const point = restorePointOption(values, io, now);
      if (point === null) {
        return EXIT.usage;
      }
      if (await refuseWithWorkerRunning(io, now, 'antes de a lista ser aplicada')) {
        return EXIT.failed;
      }
      const desde = String(values.desde).trim();
      const before = `${CLI_RUN} posts:before-restore --desde=${shellArg(desde)}`;
      const read = await readRestoreList(point, now);
      if (read.kind === 'other_point') {
        // Nunca mandar o before-restore aqui: o banco já pode estar restaurado, e a lista tirada
        // dele sairia sem o que foi publicado depois do ponto da lista guardada.
        const stored = read.list;
        const storedCommand = `${CLI_RUN} posts:after-restore --desde=${shellArg(restoreListArg(stored))}`;
        io.err(
          `A lista guardada é de outro ponto (${stored.pointLabel}); o --desde pediu ${point.label}. A lista guardada vale para o banco restaurado de qualquer backup: aplique-a com o ponto dela — ${storedCommand} (não rode o posts:before-restore no banco já restaurado: a lista tirada dele sairia sem o que foi publicado). Se você restaurou o backup de ${point.label} porque o de ${stored.pointLabel} estava danificado, o que mudou entre os dois não está na lista: depois do after-restore, confira no Instagram, como na última caixa da trava da 8.4 do DEPLOY.md.`,
        );
        return EXIT.failed;
      }
      if (read.kind === 'invalid') {
        io.err(restoreInvalidMessage());
        return EXIT.failed;
      }
      if (read.kind !== 'ok') {
        // Sem lista para este ponto (nunca guardada, ou a aplicada de antes): a lista sai do banco
        // antigo, antes de restaurar — com o banco já restaurado, não há mais de onde tirá-la.
        const why =
          read.kind === 'expired'
            ? `A lista guardada (de ${read.list.pointLabel}, feita em ${utcMinute(new Date(read.list.createdAt))}) já foi aplicada, há mais de ${RESTORE_LIST_MAX_AGE_HOURS} horas: ela não cobre uma restauração nova.`
            : `Nenhuma lista guardada para ${point.label}.`;
        io.err(
          `${why} Se você ainda não restaurou, rode antes, com o banco antigo: ${before}. Se já restaurou sem ela (ou o banco antigo não existe mais), não há lista: ${WITHOUT_LIST}.`,
        );
        return EXIT.failed;
      }
      const applied = await applyRestoreList(systemContext(), read.list, now, deps.logger);
      for (const result of applied.posts) {
        io.out(guardResultLine(result, point));
      }
      for (const result of applied.clients) {
        io.out(terminalSafe(clientResultLine(result, point)));
      }
      const locked = applied.posts.filter((result) => result.kind === 'locked').length;
      if (locked > 0 || applied.revocations === null) {
        io.err(
          `${locked} post(s) travado(s) pelo worker: não ligue o worker. Pare-o (docker compose stop worker) e rode este comando de novo daqui a 15 minutos.`,
        );
        return EXIT.failed;
      }
      const revocations = applied.revocations;
      if (revokedAccessCount(read.list.revoked) > 0 || revocations.sessions > 0) {
        io.out(revocationLine(revocations, point));
      }
      for (const role of revocations.rolesToRedo) {
        io.out(terminalSafe(roleToRedoLine(role, point)));
      }
      if (applied.commercial !== null) {
        for (const line of commercialAfterLines(applied.commercial)) {
          io.out(terminalSafe(line));
        }
      }
      if (applied.finance !== null) {
        for (const line of financeAfterLines(applied.finance)) {
          io.out(terminalSafe(line));
        }
      }
      const count = (kind: GuardResult['kind']) =>
        applied.posts.filter((result) => result.kind === kind).length;
      const reErased = applied.clients.filter((result) => result.kind === 'erased').length;
      const reRevoked =
        revocations.approvalLinks +
        revocations.invitations +
        revocations.acceptedInvitations +
        revocations.instagramAccounts +
        revocations.cloudConnections +
        revocations.people +
        revocations.memberships +
        revocations.roleChanges +
        revocations.galleryLinks +
        revocations.closedGalleries +
        revocations.financeChargeLinks;
      io.out(
        `${CLI_TEXT.restoreDone}. ${count('canceled')} cancelado(s), ${count('drafted')} de volta a rascunho, ${count('unchanged') + count('missing')} sem mudança, ${reErased} cliente(s) excluído(s) de novo, ${reRevoked} acesso(s) retirado(s) de novo e ${revocations.sessions} sessão(ões) encerrada(s). Agora confira o posts:due antes de ligar o worker.`,
      );
      return EXIT.ok;
    },
  },
  {
    name: 'posts:laravel-rollback',
    usage: 'posts:laravel-rollback [--aceito-perder-financeiro]',
    summary:
      'Plano de volta ao Laravel (com o web e o worker parados): lista o que o sistema novo publicou, cancelou ou mudou, os clientes que ele excluiu (LGPD) e os acessos que ele retirou desde a importação, e imprime o SQL que, no phpMyAdmin do Laravel, cancela o publicado e os posts dos clientes excluídos, devolve o resto a rascunho, sobe a versão (o pedido de aprovação antigo não decide mais), revoga os links de aprovação deles e retira de novo os acessos (links e convites, contas, pessoas, acessos a cliente) — antes de tirar o Laravel da manutenção e de recriar o cron dele.',
    options: { 'aceito-perder-financeiro': { type: 'boolean' } },
    async run(values, _positionals, io, deps) {
      if (
        await refuseWithWorkerRunning(io, deps.now(), 'depois de a lista do Laravel ser gerada')
      ) {
        return EXIT.failed;
      }
      // O financeiro só existe no sistema novo (ESPEC A.15, passo F4-9): a volta o tira do ar, e
      // isso só segue com a confirmação explícita — antes de gerar qualquer lista ou SQL.
      const finance = await countFinanceForRollback();
      if (finance.entries + finance.other > 0) {
        if (values['aceito-perder-financeiro'] !== true) {
          io.err(FINANCE_RESTORE_TEXT.rollbackRefused(finance.entries, finance.payments, CLI_RUN));
          return EXIT.failed;
        }
        io.out(FINANCE_RESTORE_TEXT.rollbackAccepted(finance.entries, finance.payments));
      }
      const point = parseRestorePoint('importacao', deps.now()) as RestorePoint;
      const candidates = await listGuardCandidates(systemContext(), point);
      const erased = await listErasedClients(point);
      const revoked = await listRevokedAccess(systemContext(), point);
      const published = candidates.filter((c) => c.group === 'published');
      const changed = candidates.filter((c) => c.group === 'changed');
      const sqlText = laravelRollbackSql(
        published.map((c) => c.ulid),
        changed.map((c) => c.ulid),
        erased.map((client) => client.ulid),
        revoked,
      );
      // As galerias só existem no sistema novo (ESPEC A.15): o SQL não as cita, e a volta tira
      // todas do ar — os links e o portal param de abrir; as fotos continuam na biblioteca dele.
      const galleryCount = await countGalleries(systemContext());
      if (galleryCount > 0) {
        io.out(
          `${galleryCount} galeria(s) só existem no sistema novo: com a volta ao Laravel, as galerias saem do ar (os links e o portal deixam de abrir as fotos e ninguém mais escolhe nem baixa por elas). Avise os clientes antes e combine outro jeito de entregar o que falta.`,
        );
      }
      // O comercial também só existe no sistema novo (ESPEC A.15, passo C9): o aviso, sem SQL.
      const commercialCount = await countCommercialDocuments(systemContext());
      if (commercialCount.quotes + commercialCount.contracts > 0) {
        io.out(
          COMMERCIAL_RESTORE_TEXT.laravelRollback(
            commercialCount.quotes,
            commercialCount.contracts,
          ),
        );
      }
      if (sqlText === null) {
        io.out(
          `${CLI_TEXT.rollbackNothing}: o sistema novo não publicou nem mudou nenhum post, não excluiu nenhum cliente e não retirou nenhum acesso, desde a importação.`,
        );
        return EXIT.ok;
      }
      io.out(
        `O que o sistema novo publicou, cancelou ou mudou desde a importação (${candidates.length}):`,
      );
      for (const candidate of candidates) {
        const client = candidate.clientName ?? 'cliente excluído';
        if (candidate.group === 'published' && candidate.status === PostStatus.Canceled) {
          io.out(
            `${candidate.ulid}  ${client}  cancelado no sistema novo em ${utcMinute(candidate.updatedAt)} (já está no Instagram) → no Laravel fica "Cancelado"`,
          );
          continue;
        }
        io.out(
          candidate.group === 'published' && candidate.publishedAt !== null
            ? `${candidate.ulid}  ${client}  publicado pelo sistema novo em ${utcMinute(candidate.publishedAt)} → no Laravel fica "Cancelado"`
            : `${candidate.ulid}  ${client}  mudou no sistema novo (agora: ${PostStatus.label(candidate.status)}${candidate.deleted ? ', excluído' : ''}; agendamento: ${candidate.scheduledAt === null ? 'sem data' : utcMinute(candidate.scheduledAt)}) → no Laravel volta a "Rascunho": reagende lá o que ainda deve sair`,
        );
      }
      for (const client of erased) {
        io.out(
          `${client.ulid}  ${client.name ?? 'cliente'}  ${CLI_TEXT.rollbackErased} no sistema novo em ${utcMinute(client.erasedAt)} → no Laravel os posts dele ficam "Cancelado"; refaça a exclusão lá (página do cliente › Excluir definitivamente) antes de recriar o cron`,
        );
      }
      const laravelCounts = laravelRevokedCounts(revoked);
      if (Object.values(laravelCounts).some((total) => total > 0)) {
        io.out(
          `Acessos que o sistema novo retirou desde a importação e que no Laravel ainda valem: ${revokedAccessSummary(laravelCounts)} → o SQL os retira no Laravel também.`,
        );
      }
      for (const change of await describeRoleChanges(revoked.roleChanges)) {
        const name = change.name ?? 'pessoa';
        io.out(
          terminalSafe(
            isRoleDemotion(change.from, change.to)
              ? `${change.ulid}  ${name}  rebaixado(a) no sistema novo: ${RoleName.label(change.from)} → ${RoleName.label(change.to)} → o SQL rebaixa no Laravel também${change.from === RoleName.Owner ? ' (o proprietário só se outro, fora da lista, continua proprietário ativo lá; se não, a conferência não o acusa: mude-o depois de cadastrar outro)' : ''}`
              : `${change.ulid}  ${name}  promovido(a) no sistema novo: ${RoleName.label(change.from)} → ${RoleName.label(change.to)} → no Laravel continua ${RoleName.label(change.from)} (menos acesso; o Laravel não muda papel pela tela)`,
          ),
        );
      }
      const owners = await ownersAmong(revoked.people);
      if (owners > 0) {
        io.out(
          `${owners} proprietário(s) entre as pessoas desativadas: o SQL não desativa no Laravel o último proprietário ativo de lá (o passo 6 do plano de volta precisa de um), e a conferência não o acusa. Se ele ficar ativo sem dever, desative-o pela tela do Laravel depois de cadastrar outro proprietário.`,
        );
      }
      io.out('Cole no phpMyAdmin do Laravel (aba SQL) e execute todos os comandos:');
      for (const statement of sqlText.statements) {
        io.out(statement);
      }
      io.out('Depois rode esta conferência: ela não pode devolver nenhuma linha.');
      io.out(sqlText.check);
      return EXIT.ok;
    },
  },
  {
    name: 'sessions:end-all',
    usage: 'sessions:end-all',
    summary:
      'Encerra todas as sessões: todo mundo (equipe e clientes) entra de novo, com a mesma senha. Use depois de restaurar um backup sem a lista do posts:before-restore (DEPLOY.md, 8.4): as sessões do banco restaurado são as da hora do backup, e a de quem saiu ou foi desativado depois voltaria a valer. Rodar de novo só encerra as sessões abertas desde então.',
    async run(_values, _positionals, io, deps) {
      const ended = await endAllSessions();
      deps.logger.info({ ended }, 'Todas as sessões encerradas pela CLI');
      io.out(
        `${ended} sessão(ões) encerrada(s): todos (equipe e clientes) entram de novo, com a mesma senha. Os avisos neste aparelho de cada um voltam a ser ligados depois de entrar.`,
      );
      return EXIT.ok;
    },
  },
  {
    name: 'posts:cancel',
    usage: 'posts:cancel <ULID do post> [--ja-publicado]',
    summary:
      'Tira da fila um post que o worker publicaria (agora, como os da lista de posts:due, ou na data marcada) e que já está no Instagram: ele fica "Cancelado" e o worker não o publica de novo. Com --ja-publicado, cancela de qualquer situação (também "Aguardando cliente" ou rascunho) e revoga os links de aprovação.',
    options: { 'ja-publicado': { type: 'boolean' } },
    positionals: true,
    async run(values, positionals, io, deps) {
      const parsed = z
        .string()
        .regex(/^[0-9A-HJKMNP-TV-Z]{26}$/i, {
          error:
            'Informe o ULID do post (o código de 26 letras e números da lista de cli posts:due): cli posts:cancel 01K….',
        })
        .safeParse(positionals[0] ?? '');
      if (!parsed.success || positionals.length > 1) {
        io.err(
          parsed.success
            ? 'Informe um post por vez: cli posts:cancel <ULID>.'
            : issues(parsed.error),
        );
        return EXIT.usage;
      }
      const ulid = parsed.data.toUpperCase();
      if (values['ja-publicado'] === true) {
        const result = await protectPost(
          systemContext(),
          { postUlid: ulid, group: 'published', manual: true },
          deps.now(),
        );
        switch (result.kind) {
          case 'missing':
            io.err(CLI_TEXT.postNotFound);
            return EXIT.failed;
          case 'locked':
            io.err(CANCEL_DUE_MESSAGES.locked);
            return EXIT.failed;
          case 'unchanged':
            io.out(
              `Post ${result.ulid} (${result.clientName ?? 'cliente excluído'}) ${GUARD_TEXT.reason[result.reason]}: o worker não o publica; nada a fazer.`,
            );
            return EXIT.ok;
          default:
            io.out(
              `Post ${result.ulid} (${result.clientName ?? 'cliente excluído'}) cancelado: estava "${PostStatus.label(result.previousStatus)}"; agora fica "Cancelado" (não volta pela tela) e os links de aprovação dele foram revogados. O worker não o publica, e o cliente não o aprova de novo.`,
            );
            return EXIT.ok;
        }
      }
      try {
        const result = await cancelDuePost(systemContext(), { postUlid: ulid }, deps.now());
        io.out(
          terminalSafe(
            `Post ${result.ulid} (${result.clientName}) cancelado: o worker não o publica. Estava "${PostStatus.label(result.previousStatus)}"; agora fica "Cancelado" (não volta pela tela).`,
          ),
        );
        return EXIT.ok;
      } catch (error) {
        if (error instanceof DomainError && error.status === 404) {
          io.err(CLI_TEXT.postNotFound);
          return EXIT.failed;
        }
        if (error instanceof DomainError) {
          io.err(error.message);
          return EXIT.failed;
        }
        throw error;
      }
    },
  },
  // Financeiro (ESPEC-FASES-2-4, H.8; passo F4-5): a rotina diária e a conferência.
  {
    name: 'finance:daily',
    usage: 'finance:daily',
    summary:
      'Roda agora a rotina diária do financeiro (parcelas dos fees do mês, avisos de reajuste e de fim, conferência e batimento), com a mesma trava do worker: se ela já estiver rodando, sai sem fazer nada.',
    async run(_values, _positionals, io, deps) {
      const result = await runFinanceDaily({
        now: deps.now(),
        logger: deps.logger,
        source: FinanceEventSource.Cli,
      });
      if (!result.ran) {
        if ('busy' in result) {
          io.err(FINANCE_DAILY_TEXT.busy);
          return EXIT.failed;
        }
        const state = await restoreListState();
        io.err(
          state.kind === 'pending' ? restorePendingMessage(state.list) : restoreInvalidMessage(),
        );
        return EXIT.failed;
      }
      io.out(result.summary);
      return EXIT.ok;
    },
  },
  {
    name: 'finance:check',
    usage: 'finance:check',
    summary:
      'Confere o financeiro (recebimentos × valor recebido dos títulos, situações e numeração das cobranças) e lista as divergências; sai com o código 1 se houver alguma. Não corrige nada.',
    async run(_values, _positionals, io) {
      const result = await checkFinanceIntegrity(getDb());
      if (result.ok) {
        io.out(FINANCE_DAILY_TEXT.checkOk);
        return EXIT.ok;
      }
      for (const issue of result.issues) {
        io.out(financeCheckLine(issue));
      }
      if (result.total > result.issues.length) {
        io.out(
          `… e mais ${result.total - result.issues.length} (a lista mostra até ${FINANCE_CHECK_DETAIL_LIMIT} de cada tipo).`,
        );
      }
      io.out(FINANCE_DAILY_TEXT.checkFooter(result.total));
      return EXIT.failed;
    },
  },
  // Financeiro (ESPEC-FASES-2-4, H.8; passo F4-7): o CSV para o contador.
  {
    name: 'finance:export',
    usage: 'finance:export --de=AAAA-MM-DD --ate=AAAA-MM-DD --tipo=movimentos|titulos',
    summary:
      'Gera o CSV para o contador (o mesmo de Financeiro → Exportar): movimentos (recebimentos e pagamentos pela data do crédito) ou títulos (pela competência) de um período de até 5 anos. A saída do comando é o próprio CSV: redirecione para um arquivo (> financeiro.csv); o resumo sai no stderr.',
    options: { de: { type: 'string' }, ate: { type: 'string' }, tipo: { type: 'string' } },
    async run(values, _positionals, io) {
      const parsed = financeExportQuerySchema.safeParse({
        de: values.de,
        ate: values.ate,
        tipo: values.tipo,
      });
      if (!parsed.success) {
        io.err(CLI_FINANCE_EXPORT_USAGE);
        return EXIT.usage;
      }
      const file = await exportFinanceCsv(systemContext(), parsed.data);
      io.out(file.content.endsWith('\n') ? file.content.slice(0, -1) : file.content);
      io.err(
        `CSV de ${parsed.data.tipo === 'movimentos' ? 'movimentos' : 'títulos'} de ${parsed.data.de} a ${parsed.data.ate}: ${file.rows} linha(s), sem contar o cabeçalho.`,
      );
      return EXIT.ok;
    },
  },
  equivalent(
    'queue-drain',
    ['queue:work'],
    'Processar a fila agora (Laravel).',
    'Sem equivalente: aqui o worker é permanente e processa a fila sem parar. Para conferir se está vivo: cli system:healthcheck; para ver o que falhou: cli queue:failed; para ver o log: docker compose logs worker.',
  ),
  equivalent(
    'cache-clear',
    ['optimize:clear'],
    'Limpar os caches (Laravel).',
    'Sem equivalente: o webapp não guarda configuração, rotas nem views em cache. Mudou o .env? Recrie os containers: docker compose up -d (web e worker leem o ambiente ao subir).',
  ),
  equivalent(
    'cache-build',
    ['optimize'],
    'Reconstruir os caches (Laravel).',
    'Sem equivalente: o build do Next já sai otimizado na imagem (docker compose up -d --build).',
  ),
  equivalent(
    'schedule-run',
    ['schedule:run'],
    'Rodar o agendador uma vez (Laravel).',
    'Sem equivalente: os agendadores rodam dentro do worker (BullMQ), sem cron. Para um disparo à mão use o comando da rotina (ex.: cli reports:monthly, cli metrics:sync-accounts, cli logs:cleanup, cli media:cleanup-temp) ou cli system:healthcheck.',
  ),
  equivalent(
    'backup',
    ['backup:database'],
    'Backup do banco agora (Laravel).',
    'Sem equivalente na CLI: o backup é o serviço backup do compose. Para um backup na hora: docker compose exec backup backup.sh once (o arquivo aparece em Configurações → Saúde do sistema → Backups).',
  ),
  equivalent(
    'migrate',
    [],
    'Atualizar o banco (Laravel).',
    'Sem equivalente na CLI: o serviço migrate aplica as migrations a cada docker compose up -d. À mão, sem subir o site: docker compose run --rm --no-deps migrate.',
  ),
  equivalent(
    'sync-roles',
    ['db:seed'],
    'Sincronizar papéis e permissões (Laravel).',
    'Sem equivalente: papéis e permissões vivem no código do webapp (não há tabela para sincronizar).',
  ),
  equivalent(
    'posts:dispatch-due',
    ['instagram:check-containers', 'approvals:remind', 'tokens:refresh', 'cloud:refresh-tokens'],
    'Rotinas do agendador do Laravel.',
    'Sem equivalente na CLI: estas rotinas rodam sozinhas no worker (despachar-publicacoes e checar-containers a cada minuto, lembrar-aprovacoes de hora em hora, renovar-tokens às 03:00 e renovar-tokens-nuvem às 03:20 UTC). Confira se o worker está vivo com cli system:healthcheck.',
  ),
];

export const CLI_HELP = (() => {
  const lines = [
    'CLI de manutenção do Recjota (o console /manutencao do Laravel)',
    '',
    'Uso: node /app/worker/dist/cli.js <comando> [opções]   (fora do Docker: npm run cli -- <comando>)',
    '',
    'Comandos:',
  ];
  for (const command of COMMANDS) {
    const aliases = command.aliases?.length ? ` (também: ${command.aliases.join(', ')})` : '';
    lines.push(`  ${command.usage}${aliases}`);
    lines.push(`      ${command.summary}`);
  }
  lines.push(
    '',
    'As opções globais do Artisan (-q, -v, -n, --ansi…) são aceitas e não mudam nada.',
    'Códigos de saída: 0 feito; 1 falhou (a mensagem diz o que fazer); 2 uso errado; 3 sem equivalente aqui (a mensagem diz o que usar).',
  );
  return lines.join('\n');
})();

function findCommand(name: string): CliCommand | undefined {
  return COMMANDS.find((command) => command.name === name || command.aliases?.includes(name));
}

const HELP_FLAGS = new Set(['--ajuda', '--help', '-h']);

/** A CLI como função: argv (sem `node` e o script) → código de saída. */
export async function runCli(
  argv: readonly string[],
  rawIo: CliIo,
  deps: CliDeps,
): Promise<number> {
  const io: CliIo = {
    ...rawIo,
    out: (text) => rawIo.out(terminalSafe(text)),
    err: (text) => rawIo.err(terminalSafe(text)),
  };
  const [name, ...rest] = argv;
  if (
    name === undefined ||
    name === 'ajuda' ||
    name === 'help' ||
    name === '--ajuda' ||
    name === '--help'
  ) {
    io.out(CLI_HELP);
    return name === undefined ? EXIT.usage : EXIT.ok;
  }
  const command = findCommand(name);
  if (command === undefined) {
    io.err(`Comando desconhecido: ${name.slice(0, 60)}. Veja a lista com: cli ajuda`);
    return EXIT.usage;
  }
  // O nome como foi digitado (o apelido do Laravel, inclusive) aparece nas mensagens.
  const typed = name;
  const sameAs = typed === command.name ? '' : ` (${typed} é o ${command.name} daqui)`;
  if (!command.lenient && rest.some((arg) => HELP_FLAGS.has(arg))) {
    io.out(`${typed}: ${command.summary}\nUso: ${command.usage}${sameAs}`);
    return EXIT.ok;
  }
  // As opções globais do Artisan saem antes da leitura: aceitas em qualquer comando, sem efeito.
  const artisanFlags = command.lenient ? [] : rest.filter((arg) => ARTISAN_GLOBAL_FLAGS.has(arg));
  const args = command.lenient ? [...rest] : rest.filter((arg) => !ARTISAN_GLOBAL_FLAGS.has(arg));
  const laravelOptions = command.laravelOptions ?? {};
  let parsed: { values: Values; positionals: string[] };
  try {
    parsed = parseArgs({
      args,
      options: { ...laravelOptions, ...(command.options ?? {}) },
      strict: command.lenient !== true,
      allowPositionals: command.positionals === true || command.lenient === true,
    }) as { values: Values; positionals: string[] };
  } catch {
    io.err(`Opção inválida para ${typed}. Uso: ${command.usage}${sameAs}`);
    return EXIT.usage;
  }
  const ignored = Object.keys(laravelOptions).filter((name) => parsed.values[name] !== undefined);
  for (const name of ignored) {
    delete parsed.values[name];
  }
  if (!command.lenient) {
    // O comando lê o banco ou o Redis: com o ambiente inválido, a mensagem que diz qual variável
    // corrigir (como o importador), não "o Redis não respondeu".
    try {
      (deps.env ?? getEnv)();
    } catch (error) {
      if (error instanceof EnvValidationError) {
        io.err(`${error.message}\n${CLI_TEXT.envInvalid}`);
        return EXIT.failed;
      }
      throw error;
    }
  }
  if (artisanFlags.length > 0) {
    io.out(CLI_TEXT.artisanOptions(artisanFlags));
  }
  if (ignored.length > 0 && command.laravelOptionsNote !== undefined) {
    io.out(command.laravelOptionsNote);
  }
  try {
    return await command.run(parsed.values, parsed.positionals, io, deps);
  } catch (error) {
    if (error instanceof EnvValidationError) {
      io.err(`${error.message}\n${CLI_TEXT.envInvalid}`);
      return EXIT.failed;
    }
    if (error instanceof ServiceUnavailableError) {
      io.err(
        'O Redis não respondeu: nada foi enfileirado. Confira com docker compose ps (redis "healthy") e tente de novo.',
      );
      return EXIT.failed;
    }
    if (error instanceof DomainError) {
      io.err(error.message);
      return EXIT.failed;
    }
    // O papel do app recusado (28000/28P01) ou sem permissão (42501, backup restaurado antes do
    // migrate): o que fazer, em vez do "erro inesperado" (achados AUD-06 e UPG-03). Com 42501 e as
    // permissões em dia, o migrate não resolve: é erro do sistema e a mensagem pede o chamado
    // (achado VER-01).
    const grantsInPlace =
      databaseAccessProblem(error) === 'permission' ? await runtimeGrantsInPlace(getPool()) : null;
    const access = appAccessMessage(error, { grantsInPlace, command: command.name });
    if (access !== null) {
      io.err(access);
      if (grantsInPlace === true) {
        deps.logger.error(
          { err: error, code: databaseErrorCode(error), command: command.name },
          'CLI: o banco recusou uma operação do papel do app com as permissões em dia (erro do sistema)',
        );
      } else {
        deps.logger.warn(
          { code: databaseErrorCode(error), command: command.name },
          'CLI: o banco recusou o papel do app',
        );
      }
      return EXIT.failed;
    }
    io.err(
      'O comando falhou por um erro inesperado (detalhes no log do container, sem dados sensíveis). Confira se o banco e o Redis estão no ar (docker compose ps) e tente de novo.',
    );
    deps.logger.error({ err: error, command: command.name }, 'CLI: comando falhou');
    return EXIT.failed;
  }
}
