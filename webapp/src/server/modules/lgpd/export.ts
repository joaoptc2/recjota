import 'server-only';
import { Readable } from 'node:stream';
import { ZipArchive } from 'archiver';
import { and, asc, desc, eq, gt, inArray, isNull, type SQL, sql } from 'drizzle-orm';
import type { PgTable } from 'drizzle-orm/pg-core';
import { recordActivity } from '@/server/audit';
import { consumeRateLimit, inspectRateLimit, RATE_LIMITS } from '@/server/auth/rate-limit';
import type { RequestContext } from '@/server/authz/context';
import { clientPolicy } from '@/server/authz/policies';
import { assertCan } from '@/server/authz/policy';
import { tenantScope } from '@/server/authz/tenancy';
import { type Transaction, withTransaction } from '@/server/db/client';
import {
  activityLog,
  approvalLinks,
  approvals,
  briefs,
  calendarEvents,
  campaigns,
  clientSettings,
  clients,
  clientUser,
  cloudConnections,
  comments,
  hashtagSets,
  invitations,
  MorphType,
  mediaAssets,
  mediaFolders,
  metricsAccountDaily,
  metricsPost,
  postMedia,
  posts,
  postVersions,
  publishLogs,
  reports,
  settings,
  socialAccounts,
  tasks,
  users,
} from '@/server/db/schema';
import { DomainError, describeWait, NotFoundError, RateLimitedError } from '@/server/lib/errors';
import { type Logger, logger as rootLogger } from '@/server/lib/logger';
import { findClientByUlid } from '@/server/modules/clients/queries';
import { CLIENT_MESSAGES } from '@/server/modules/clients/rules';
import { getAgencyBranding } from '@/server/modules/settings/agency';
import { getStorage } from '@/server/storage';
import { toLaravelIso8601 } from '@/shared/rules/datetime';
import { LGPD_MESSAGES } from '@/shared/rules/lgpd';
import {
  auditEntry,
  exportFilename,
  exportReadme,
  exportRow,
  jsonArrayChunks,
  prettyJson,
  reportEntryName,
  thumbnailEntryName,
} from './export-rows';
import { clientAuditCondition } from './records';

/**
 * Exportação LGPD do cliente (`ExportClientData` do Laravel; ARQUITETURA §30): um .zip com um
 * JSON por conjunto, o `LEIA-ME.txt`, as miniaturas e os PDFs dos relatórios.
 *
 * **Em stream, na própria requisição (decisão):** o zip é montado enquanto sai para o navegador
 * (archiver), entrada por entrada, e nunca existe no disco nem inteiro na memória — não há
 * arquivo para limpar (CLIENTES-303) nem nome para colidir (CLIENTES-270). As linhas vêm do banco
 * em lotes (paginação pela chave), e o próximo lote só é lido quando o anterior já foi comprimido
 * e enviado (o archiver para de pedir quando a resposta não é lida). Tudo numa transação
 * `REPEATABLE READ READ ONLY`: os arquivos do zip são do mesmo instante, mesmo que alguém edite
 * no meio. Quem fecha a aba cancela a resposta: o zip é abortado, a transação desfeita e a
 * conexão devolvida. O Caddy repassa a resposta em partes sem prazo de leitura (seção 12).
 */

/** Linhas por consulta: limita a memória por lote, qualquer que seja o tamanho do cliente. */
export const EXPORT_BATCH_SIZE = 200;

/** Exportações ao mesmo tempo neste processo: cada uma segura uma conexão do pool. */
export const EXPORT_MAX_CONCURRENT = 3;

/** Uma transação parada além disto (resposta que ninguém lê) é encerrada pelo Postgres. */
const IDLE_IN_TRANSACTION_TIMEOUT = '10min';

let activeExports = 0;

export interface ClientExport {
  filename: string;
  /** O zip em partes (Web Stream da resposta). Cancelar aborta a montagem. */
  stream: ReadableStream<Uint8Array>;
}

type Batches<T> = AsyncIterable<readonly T[]>;

/** Lotes de uma tabela pela chave (`id > último`), na ordem do id. */
async function* keyset<T extends { id: number }>(
  load: (afterId: number) => Promise<T[]>,
): AsyncGenerator<T[]> {
  let after = 0;
  for (;;) {
    const rows = await load(after);
    if (rows.length === 0) {
      return;
    }
    yield rows;
    const last = rows[rows.length - 1];
    if (last === undefined || rows.length < EXPORT_BATCH_SIZE) {
      return;
    }
    after = last.id;
  }
}

async function* mapBatches<T, U>(
  source: Batches<T>,
  map: (rows: readonly T[]) => Promise<readonly U[]> | readonly U[],
): AsyncGenerator<readonly U[]> {
  for await (const rows of source) {
    yield await map(rows);
  }
}

/** Uma tabela com `client_id`, pelo escopo de quem exporta e pelo cliente. */
function clientRows<T extends PgTable & { id: unknown; clientId: unknown }>(
  tx: Transaction,
  ctx: RequestContext,
  table: T,
  clientId: number,
  extra: SQL[] = [],
): Batches<Record<string, unknown>> {
  const t = table as unknown as PgTable & {
    id: Parameters<typeof gt>[0];
    clientId: Parameters<typeof eq>[0];
  };
  return mapBatches(
    keyset(
      (after) =>
        tx
          .select()
          .from(t)
          .where(
            and(
              tenantScope(ctx, t.clientId as never),
              eq(t.clientId, clientId),
              gt(t.id, after),
              ...extra,
            ),
          )
          .orderBy(asc(t.id))
          .limit(EXPORT_BATCH_SIZE) as unknown as Promise<
          Array<Record<string, unknown> & { id: number }>
        >,
    ),
    (rows) => rows.map((row) => exportRow(table, row)),
  );
}

function byPost<T extends { postId: number }>(rows: T[]): Map<number, T[]> {
  const map = new Map<number, T[]>();
  for (const row of rows) {
    const list = map.get(row.postId) ?? [];
    list.push(row);
    map.set(row.postId, list);
  }
  return map;
}

/** `posts.json` (CLIENTES-029): todos os posts, também os excluídos, com os filhos. */
function postRows(
  tx: Transaction,
  ctx: RequestContext,
  clientId: number,
): Batches<Record<string, unknown>> {
  return mapBatches(
    keyset((after) =>
      tx
        .select()
        .from(posts)
        .where(
          and(tenantScope(ctx, posts.clientId), eq(posts.clientId, clientId), gt(posts.id, after)),
        )
        .orderBy(asc(posts.id))
        .limit(EXPORT_BATCH_SIZE),
    ),
    async (batch) => {
      const ids = batch.map((post) => post.id);
      // Uma consulta de cada vez (sete por lote): todas usam a mesma conexão da transação, e o
      // `pg` não aceita mais uma consulta enquanto outra está em andamento (aviso hoje, erro no
      // pg@9). A ordem dos filhos é a das relações do `Post` do Laravel (CLIENTES-287): versões da
      // mais nova para a mais velha, mídias pela posição, aprovações e comentários do mais recente
      // para o mais antigo (`latest`), registro técnico por id decrescente; o resto pelo id.
      const versions = await tx
        .select()
        .from(postVersions)
        .where(inArray(postVersions.postId, ids))
        .orderBy(desc(postVersions.version), desc(postVersions.id));
      const media = await tx
        .select()
        .from(postMedia)
        .where(inArray(postMedia.postId, ids))
        .orderBy(asc(postMedia.position), asc(postMedia.id));
      const approvalRows = await tx
        .select()
        .from(approvals)
        .where(inArray(approvals.postId, ids))
        .orderBy(desc(approvals.requestedAt), desc(approvals.id));
      const links = await tx
        .select()
        .from(approvalLinks)
        .where(inArray(approvalLinks.postId, ids))
        .orderBy(asc(approvalLinks.id));
      const commentRows = await tx
        .select()
        .from(comments)
        .where(
          and(eq(comments.commentableType, MorphType.Post), inArray(comments.commentableId, ids)),
        )
        .orderBy(sql`${comments.createdAt} desc nulls last`, desc(comments.id));
      const metrics = await tx
        .select()
        .from(metricsPost)
        .where(inArray(metricsPost.postId, ids))
        .orderBy(asc(metricsPost.id));
      const logs = await tx
        .select()
        .from(publishLogs)
        .where(inArray(publishLogs.postId, ids))
        .orderBy(desc(publishLogs.id));
      const versionsOf = byPost(versions);
      const mediaOf = byPost(media);
      const approvalsOf = byPost(approvalRows);
      const linksOf = byPost(
        links.filter((link): link is typeof link & { postId: number } => link.postId !== null),
      );
      const commentsOf = byPost(commentRows.map((row) => ({ ...row, postId: row.commentableId })));
      const metricsOf = byPost(metrics);
      const logsOf = byPost(logs);
      return batch.map((post) => ({
        ...exportRow(posts, post),
        versoes: (versionsOf.get(post.id) ?? []).map((row) => exportRow(postVersions, row)),
        midias: (mediaOf.get(post.id) ?? []).map((row) => exportRow(postMedia, row)),
        aprovacoes: (approvalsOf.get(post.id) ?? []).map((row) => exportRow(approvals, row)),
        links_de_aprovacao: (linksOf.get(post.id) ?? []).map((row) =>
          exportRow(approvalLinks, row),
        ),
        comentarios: (commentsOf.get(post.id) ?? []).map(({ postId: _p, ...row }) =>
          exportRow(comments, row),
        ),
        metricas: (metricsOf.get(post.id) ?? []).map((row) => exportRow(metricsPost, row)),
        log_de_publicacao: (logsOf.get(post.id) ?? []).map((row) => exportRow(publishLogs, row)),
      }));
    },
  );
}

/** `relatorios.json`: as linhas, sem o caminho do disco, com a entrada do PDF no zip. */
function reportRows(
  tx: Transaction,
  ctx: RequestContext,
  clientId: number,
): Batches<Record<string, unknown>> {
  return mapBatches(
    keyset((after) =>
      tx
        .select()
        .from(reports)
        .where(
          and(
            tenantScope(ctx, reports.clientId),
            eq(reports.clientId, clientId),
            gt(reports.id, after),
          ),
        )
        .orderBy(asc(reports.id))
        .limit(EXPORT_BATCH_SIZE),
    ),
    async (batch) =>
      Promise.all(
        batch.map(async (report) => {
          const entry = reportEntryName(report.ulid, report.periodStart);
          const present =
            entry !== null &&
            (await getStorage()
              .stat(report.path)
              .catch(() => null)) !== null;
          return { ...exportRow(reports, report), arquivo: present ? entry : null };
        }),
      ),
  );
}

/**
 * O conteúdo do zip, na ordem do Laravel (`collect`), mais os conjuntos que ele deixava de fora
 * (decisão, CLIENTES-269): comentários de briefings, links de aprovação de lote (sem o hash),
 * pastas da biblioteca, conjuntos de hashtags, convites (sem o hash) e os ajustes do cliente.
 */
function jsonEntries(
  tx: Transaction,
  ctx: RequestContext,
  client: typeof clients.$inferSelect,
): Array<{ name: string; content: () => AsyncIterable<string> | string | Promise<string> }> {
  const clientId = client.id;
  const single = async (value: Promise<unknown>) => prettyJson(await value);
  const list = (batches: Batches<unknown>) => () => jsonArrayChunks(batches);
  return [
    { name: 'cliente.json', content: () => prettyJson(exportRow(clients, client)) },
    {
      name: 'configuracoes.json',
      content: () =>
        single(
          tx
            .select()
            .from(clientSettings)
            .where(
              and(tenantScope(ctx, clientSettings.clientId), eq(clientSettings.clientId, clientId)),
            )
            .limit(1)
            .then(([row]) => (row === undefined ? null : exportRow(clientSettings, row))),
        ),
    },
    {
      name: 'pessoas.json',
      content: list(
        mapBatches(
          keyset((after) =>
            tx
              .select({
                id: clientUser.id,
                name: users.name,
                email: users.email,
                type: users.type,
                role: clientUser.role,
                isActive: users.isActive,
                createdAt: users.createdAt,
              })
              .from(clientUser)
              .innerJoin(users, eq(users.id, clientUser.userId))
              .where(
                and(
                  tenantScope(ctx, clientUser.clientId),
                  eq(clientUser.clientId, clientId),
                  isNull(users.deletedAt),
                  gt(clientUser.id, after),
                ),
              )
              .orderBy(asc(clientUser.id))
              .limit(EXPORT_BATCH_SIZE),
          ),
          (rows) =>
            rows.map((row) => ({
              nome: row.name,
              email: row.email,
              tipo: row.type,
              papel_no_cliente: row.role,
              ativo: row.isActive,
              criado_em: toLaravelIso8601(row.createdAt),
            })),
        ),
      ),
    },
    {
      name: 'contas_sociais.json',
      content: list(
        clientRows(tx, ctx, socialAccounts, clientId, [isNull(socialAccounts.deletedAt)]),
      ),
    },
    { name: 'conexoes_nuvem.json', content: list(clientRows(tx, ctx, cloudConnections, clientId)) },
    { name: 'posts.json', content: list(postRows(tx, ctx, clientId)) },
    {
      name: 'campanhas.json',
      content: list(clientRows(tx, ctx, campaigns, clientId, [isNull(campaigns.deletedAt)])),
    },
    { name: 'midias.json', content: list(clientRows(tx, ctx, mediaAssets, clientId)) },
    {
      name: 'tarefas.json',
      content: list(clientRows(tx, ctx, tasks, clientId, [isNull(tasks.deletedAt)])),
    },
    {
      name: 'briefings.json',
      content: list(clientRows(tx, ctx, briefs, clientId, [isNull(briefs.deletedAt)])),
    },
    {
      name: 'eventos_de_agenda.json',
      content: list(
        clientRows(tx, ctx, calendarEvents, clientId, [isNull(calendarEvents.deletedAt)]),
      ),
    },
    { name: 'relatorios.json', content: list(reportRows(tx, ctx, clientId)) },
    {
      name: 'metricas_da_conta.json',
      content: list(
        mapBatches(
          keyset((after) =>
            tx
              .select({ metric: metricsAccountDaily })
              .from(metricsAccountDaily)
              .innerJoin(socialAccounts, eq(socialAccounts.id, metricsAccountDaily.socialAccountId))
              .where(
                and(
                  tenantScope(ctx, socialAccounts.clientId),
                  eq(socialAccounts.clientId, clientId),
                  isNull(socialAccounts.deletedAt),
                  gt(metricsAccountDaily.id, after),
                ),
              )
              .orderBy(asc(metricsAccountDaily.id))
              .limit(EXPORT_BATCH_SIZE)
              .then((rows) => rows.map((row) => row.metric)),
          ),
          (rows) => rows.map((row) => exportRow(metricsAccountDaily, row)),
        ),
      ),
    },
    {
      name: 'auditoria.json',
      content: list(
        mapBatches(
          keyset((after) =>
            tx
              .select()
              .from(activityLog)
              .where(and(clientAuditCondition(clientId), gt(activityLog.id, after)))
              .orderBy(asc(activityLog.id))
              .limit(EXPORT_BATCH_SIZE),
          ),
          (rows) => rows.map((row) => auditEntry(row)),
        ),
      ),
    },
    {
      name: 'comentarios_de_briefings.json',
      content: list(
        clientRows(tx, ctx, comments, clientId, [eq(comments.commentableType, MorphType.Brief)]),
      ),
    },
    {
      name: 'links_de_aprovacao_em_lote.json',
      content: list(clientRows(tx, ctx, approvalLinks, clientId, [isNull(approvalLinks.postId)])),
    },
    { name: 'pastas_de_midia.json', content: list(clientRows(tx, ctx, mediaFolders, clientId)) },
    {
      name: 'conjuntos_de_hashtags.json',
      content: list(clientRows(tx, ctx, hashtagSets, clientId)),
    },
    { name: 'convites.json', content: list(clientRows(tx, ctx, invitations, clientId)) },
    { name: 'ajustes_do_cliente.json', content: list(clientRows(tx, ctx, settings, clientId)) },
  ];
}

/** O zip foi abortado (aba fechada, conexão caída) antes de terminar. */
class ExportAborted extends Error {
  constructor() {
    super('Exportação abortada antes do fim (a resposta foi cancelada).');
    this.name = 'ExportAborted';
  }
}

/**
 * Acrescenta uma entrada e espera o archiver gravá-la (uma de cada vez: o próximo lote só é lido
 * depois). Se a resposta for cancelada no meio, o archiver é destruído sem erro — sem esperar o
 * `close`, a espera nunca terminaria e a transação ficaria aberta.
 */
async function appendAndWait(
  archive: ZipArchive,
  source: Readable | string,
  entry: { name: string; store?: boolean },
): Promise<void> {
  if (archive.destroyed) {
    throw new ExportAborted();
  }
  await new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      archive.off('entry', onEntry);
      archive.off('error', onError);
      archive.off('close', onClose);
    };
    const onEntry = () => {
      cleanup();
      resolve();
    };
    const onError = (error: Error) => {
      cleanup();
      if (typeof source !== 'string') source.destroy();
      reject(error);
    };
    const onClose = () => {
      cleanup();
      // A entrada em andamento (um arquivo aberto) é fechada junto.
      if (typeof source !== 'string') source.destroy();
      reject(new ExportAborted());
    };
    archive.on('entry', onEntry);
    archive.on('error', onError);
    archive.on('close', onClose);
    archive.append(source, entry);
  });
}

/** Miniaturas (CLIENTES-032) e PDFs, lidos sem seguir link simbólico, um arquivo de cada vez. */
async function appendStoredFile(archive: ZipArchive, relative: string, name: string, log: Logger) {
  let opened: Awaited<ReturnType<ReturnType<typeof getStorage>['openForRead']>>;
  try {
    opened = await getStorage().openForRead(relative);
  } catch (error) {
    log.warn({ err: error, entrada: name }, 'Exportação LGPD: arquivo ilegível ficou de fora');
    return;
  }
  if (opened === null) {
    return;
  }
  await appendAndWait(archive, opened.handle.createReadStream(), { name, store: true });
}

async function writeArchive(
  archive: ZipArchive,
  tx: Transaction,
  ctx: RequestContext,
  client: typeof clients.$inferSelect,
  now: Date,
  log: Logger,
): Promise<void> {
  for (const entry of jsonEntries(tx, ctx, client)) {
    const content = await entry.content();
    const source = typeof content === 'string' ? content : Readable.from(content);
    await appendAndWait(archive, source, { name: entry.name });
  }
  const branding = await getAgencyBranding();
  await appendAndWait(archive, exportReadme(client.name, branding.name, now), {
    name: 'LEIA-ME.txt',
  });

  for await (const batch of keyset((after) =>
    tx
      .select({ id: mediaAssets.id, ulid: mediaAssets.ulid, thumb: mediaAssets.localThumbPath })
      .from(mediaAssets)
      .where(
        and(
          tenantScope(ctx, mediaAssets.clientId),
          eq(mediaAssets.clientId, client.id),
          gt(mediaAssets.id, after),
        ),
      )
      .orderBy(asc(mediaAssets.id))
      .limit(EXPORT_BATCH_SIZE),
  )) {
    for (const asset of batch) {
      const name = thumbnailEntryName(asset.ulid);
      if (asset.thumb !== null && name !== null) {
        await appendStoredFile(archive, asset.thumb, name, log);
      }
    }
  }
  for await (const batch of keyset((after) =>
    tx
      .select({
        id: reports.id,
        ulid: reports.ulid,
        path: reports.path,
        periodStart: reports.periodStart,
      })
      .from(reports)
      .where(
        and(
          tenantScope(ctx, reports.clientId),
          eq(reports.clientId, client.id),
          gt(reports.id, after),
        ),
      )
      .orderBy(asc(reports.id))
      .limit(EXPORT_BATCH_SIZE),
  )) {
    for (const report of batch) {
      const name = reportEntryName(report.ulid, report.periodStart);
      if (name !== null) {
        await appendStoredFile(archive, report.path, name, log);
      }
    }
  }
  if (archive.destroyed) {
    throw new ExportAborted();
  }
  // O `finalize` só resolve quando o zip termina de sair; cancelado no meio, nunca resolveria.
  await new Promise<void>((resolve, reject) => {
    const onClose = () => reject(new ExportAborted());
    archive.once('close', onClose);
    archive.finalize().then(
      () => {
        archive.off('close', onClose);
        resolve();
      },
      (error: unknown) => {
        archive.off('close', onClose);
        reject(error);
      },
    );
  });
}

/**
 * Pré-checagem do botão (download nativo, Fase E, §30): as mesmas recusas de
 * `startClientExport` — cliente inexistente ou arquivado (404), sem `update` (403), vaga do
 * processo ocupada e limite por pessoa esgotado (429) — **sem consumir nada**: nem a vaga, nem uma
 * das 5 exportações, nem auditoria. Passou, a página envia o formulário de verdade; a exportação
 * confere tudo de novo (uma corrida entre as duas leva à página de erro do envio sem JavaScript).
 */
export async function precheckClientExport(ctx: RequestContext, clientUlid: string): Promise<void> {
  const client = await findClientByUlid(clientUlid);
  assertCan(ctx, clientPolicy, 'update', client);
  if (activeExports >= EXPORT_MAX_CONCURRENT) {
    throw new DomainError(LGPD_MESSAGES.exportBusy, { code: 'export_busy', status: 429 });
  }
  const limit = await inspectRateLimit(
    RATE_LIMITS.clientExport,
    `user:${ctx.user?.id ?? 'sistema'}`,
  );
  if (limit.limited) {
    throw new RateLimitedError(
      limit.retryAfterSeconds,
      LGPD_MESSAGES.exportRateLimited(
        describeWait(Math.max(1, Math.ceil(limit.retryAfterSeconds))),
      ),
    );
  }
}

/**
 * Começa a exportação (CLIENTES-023): `update` no cliente (gestor só do vinculado; criador e
 * cliente alheio → 403; arquivado ou inexistente → 404, como o route binding do Laravel), limite
 * por usuário (5 a cada 10 min) e por processo (3 ao mesmo tempo), auditoria `export` com o nome
 * do arquivo (gravada antes do primeiro byte: toda exportação que mandou dados fica registrada,
 * mesmo a interrompida) e o stream. Quem cancela o stream aborta tudo.
 */
export async function startClientExport(
  ctx: RequestContext,
  clientUlid: string,
  options: { now?: Date; logger?: Logger } = {},
): Promise<ClientExport> {
  const now = options.now ?? new Date();
  const log = options.logger ?? rootLogger;
  const client = await findClientByUlid(clientUlid);
  assertCan(ctx, clientPolicy, 'update', client);
  const actorId = ctx.user?.id ?? null;
  // A vaga do processo é conferida e reservada **antes** do limite por pessoa: a recusa "Há
  // outras exportações sendo geradas agora" não gasta uma das 5 exportações dos 10 minutos.
  if (activeExports >= EXPORT_MAX_CONCURRENT) {
    throw new DomainError(LGPD_MESSAGES.exportBusy, { code: 'export_busy', status: 429 });
  }
  activeExports += 1;
  let released = false;
  const release = () => {
    if (!released) {
      released = true;
      activeExports -= 1;
    }
  };
  try {
    const limit = await consumeRateLimit(RATE_LIMITS.clientExport, `user:${actorId ?? 'sistema'}`);
    if (limit.limited) {
      throw new RateLimitedError(
        limit.retryAfterSeconds,
        LGPD_MESSAGES.exportRateLimited(
          describeWait(Math.max(1, Math.ceil(limit.retryAfterSeconds))),
        ),
      );
    }
    const filename = exportFilename(client.name, now);
    // Auditoria `export` numa transação curta que trava o cliente (`FOR KEY SHARE`, só o que
    // não foi arquivado nem excluído): a exclusão definitiva (`FOR UPDATE`) espera este commit
    // e leva a linha junto com a auditoria do cliente; se a exclusão chegou antes, o cliente
    // sumiu e a resposta é 404 — nenhum registro sobra de um cliente apagado.
    await withTransaction(async (tx) => {
      const [locked] = await tx
        .select({ id: clients.id })
        .from(clients)
        .where(and(eq(clients.id, client.id), isNull(clients.deletedAt)))
        .for('key share');
      if (locked === undefined) {
        throw new NotFoundError(CLIENT_MESSAGES.clientNotFound);
      }
      await recordActivity(
        {
          logName: 'Client',
          description: 'Dados do cliente exportados (LGPD)',
          event: 'export',
          subject: { type: MorphType.Client, id: client.id },
          causerId: actorId,
          properties: { arquivo: filename },
        },
        tx,
      );
    });

    const archive = new ZipArchive({ zlib: { level: 6 } });
    archive.on('warning', (warning) => log.warn({ err: warning }, 'Exportação LGPD: aviso do zip'));
    let snapshotReady: (exists: boolean) => void = () => undefined;
    const ready = new Promise<boolean>((resolve) => {
      snapshotReady = resolve;
    });
    const work = withTransaction(
      async (tx) => {
        // Valor fixo do código (não vem de fora): SET não aceita parâmetro.
        await tx.execute(
          sql.raw(
            `set local idle_in_transaction_session_timeout = '${IDLE_IN_TRANSACTION_TIMEOUT}'`,
          ),
        );
        // A primeira leitura abre a fotografia (REPEATABLE READ) e confere, nela, que o cliente
        // ainda existe: excluído entre a auditoria e aqui, a resposta é 404 antes do 1º byte.
        const [still] = await tx
          .select({ id: clients.id })
          .from(clients)
          .where(and(eq(clients.id, client.id), isNull(clients.deletedAt)));
        snapshotReady(still !== undefined);
        if (still === undefined) {
          return false;
        }
        await writeArchive(archive, tx, ctx, client, now, log);
        return true;
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
    work
      .then((produced) => {
        if (produced) {
          log.info({ client_id: client.id, bytes: archive.pointer() }, 'Exportação LGPD gerada');
        }
      })
      .catch((error: unknown) => {
        if (!archive.destroyed) {
          archive.destroy(error instanceof Error ? error : new Error(String(error)));
        }
        log.warn(
          { err: error, client_id: client.id },
          'Exportação LGPD interrompida (aba fechada, conexão caída ou erro): o zip saiu incompleto',
        );
      })
      .finally(release);
    archive.once('close', release);
    archive.once('error', () => {
      // O erro já fez a transação ser desfeita (o `once` de cada entrada rejeita); só registra.
    });
    // Erro antes da fotografia (o banco recusou): a resposta é o erro, não um zip vazio.
    const exists = await Promise.race([ready, work.then(() => false)]);
    if (!exists) {
      if (!archive.destroyed) archive.destroy();
      throw new NotFoundError(CLIENT_MESSAGES.clientNotFound);
    }
    return { filename, stream: zipResponseStream(archive) };
  } catch (error) {
    release();
    throw error;
  }
}

/**
 * O zip como Web Stream da resposta, **sem** `Readable.toWeb`: o archiver 8 é um Transform do
 * `readable-stream` da comunidade, que ainda emite um `data` agendado (um `resume` de antes) depois
 * de destruído; o `toWeb` do Node chamava `controller.enqueue` nesse evento, já com a resposta
 * cancelada, e a exceção (`ERR_INVALID_STATE`) escapava solta no processo a cada aba fechada no meio
 * do download. Aqui cada parte é pedida pelo `pull` (uma por vez: a contrapressão continua — sem
 * leitura, o archiver para), nada é enfileirado depois do cancelamento, e o `cancel` destrói o
 * archiver (que aborta a montagem e desfaz a transação, `appendAndWait`).
 */
export function zipResponseStream(archive: Readable | ZipArchive): ReadableStream<Uint8Array> {
  const source = archive as unknown as AsyncIterable<Buffer | Uint8Array | string> & {
    destroy(error?: Error): void;
    destroyed: boolean;
  };
  const iterator = source[Symbol.asyncIterator]();
  let cancelled = false;
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        let next: IteratorResult<Buffer | Uint8Array | string>;
        try {
          next = await iterator.next();
        } catch (error) {
          if (!cancelled) controller.error(error);
          return;
        }
        if (cancelled) {
          return;
        }
        if (next.done) {
          controller.close();
          return;
        }
        const chunk = next.value;
        controller.enqueue(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
      },
      async cancel() {
        cancelled = true;
        if (!source.destroyed) source.destroy();
        await iterator.return?.().catch(() => undefined);
      },
    },
    { highWaterMark: 0 },
  );
}

/** Quantas exportações estão em andamento neste processo (para os testes). */
export function activeExportCount(): number {
  return activeExports;
}
