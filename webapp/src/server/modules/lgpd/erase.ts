import 'server-only';
import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { and, asc, eq, inArray, isNotNull, ne, notExists, or, sql } from 'drizzle-orm';
import { recordActivity } from '@/server/audit';
import { systemContext } from '@/server/authz/context';
import { tenantScope } from '@/server/authz/tenancy';
import { type DbOrTx, getDb, withTransaction } from '@/server/db/client';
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
  MorphType,
  mediaAssets,
  mediaFolders,
  notifications,
  passwordResetTokens,
  postMedia,
  posts,
  reportRequests,
  reports,
  socialAccounts,
  tasks,
  users,
} from '@/server/db/schema';
import { getRedis, REDIS_COMMAND_TIMEOUT_MS, whenRedisReady } from '@/server/jobs/queues';
import { NotFoundError } from '@/server/lib/errors';
import { type Logger, logger as rootLogger } from '@/server/lib/logger';
import { type ClientMailMarkers, purgeClientMailJobs } from '@/server/mail/purge';
import { purgeAccountWebhookJobs } from '@/server/modules/instagram/webhook';
import { cloudPublishTempRelative } from '@/server/modules/media/public-url';
import { reportPathsOfClients } from '@/server/modules/reports/queries';
import { type ClientPushMarkers, purgeClientPushJobs } from '@/server/push/purge';
import { getStorage, resolveStoragePath } from '@/server/storage';
import { MediaSource, UserType } from '@/shared/enums';
import { LGPD_MESSAGES } from '@/shared/rules/lgpd';
import { clientAuditCondition } from './records';

/**
 * Exclusão definitiva do cliente (`DeleteClientData` do Laravel; ARQUITETURA §30), o núcleo sem
 * autorização (o caso de uso `deleteClientData` autoriza; a CLI do D4 chama este com o cliente
 * que já resolveu).
 *
 * **Ordem (decisão, divergência de CLIENTES-192):** primeiro a transação — trava a linha do
 * cliente (`FOR UPDATE`: duas exclusões ao mesmo tempo viram uma, e a segunda recebe "já
 * excluído"), lê os caminhos dos arquivos, apaga pessoas, notificações e auditoria e o cliente
 * (as chaves estrangeiras levam o resto), grava o `erase` — e **só depois do commit** os
 * arquivos. No Laravel os arquivos saíam antes: uma falha no banco deixava linhas apontando para
 * arquivos apagados. Aqui, uma falha no banco não apaga nada (dá para tentar de novo), e um
 * arquivo que não sai depois do commit (disco, permissão, processo morto no meio) fica numa
 * pasta `clients/{id}` sem cliente, que a varredura de hora em hora (`sweepOrphanClientFolders`)
 * recolhe. Job que grava arquivo do cliente depois da exclusão (miniatura, PDF, importação da
 * nuvem) apaga o que gravou ao ver que o cliente sumiu; a pasta vazia que sobrar, a varredura leva.
 *
 * Também depois do commit, os jobs cujo payload guarda dado do cliente além de ids saem do Redis
 * (`purgeQueuedClientJobs`), esperando, atrasados, priorizados, falhos ou concluídos (o histórico
 * de 24 h; revisão E5): os e-mails (`purgeClientMailJobs`: os que citam o ULID do cliente, de um
 * post ou relatório dele, o anexo dele ou uma pessoa removida, e o pedido de redefinição de senha
 * de uma pessoa removida), os avisos no aparelho (`purgeClientPushJobs`: título com o nome do
 * cliente e começo da legenda) e os eventos do Instagram das contas dele
 * (`purgeAccountWebhookJobs`). Sem isso, o "Tentar de novo" da Saúde do sistema reenviava, até 14
 * dias depois, o e-mail à pessoa apagada com o nome do cliente apagado (revisão E3) e o aviso com o
 * nome e a legenda a quem continua inscrito (revisão E4). O job em andamento (travado pelo worker)
 * não sai: o processador do e-mail e o do aviso o descartam e reduzem os dados dele aos ids. Os
 * outros jobs só levam ids no payload. Redis fora não desfaz a exclusão: fica a linha no log
 * (ARQUITETURA §30).
 */

export interface EraseResult {
  name: string;
  /** Arquivos que existiam e foram apagados (não caminhos tentados, divergência de CLIENTES-035). */
  files: number;
  /** Usuários do portal removidos (só pertenciam a este cliente). */
  people: number;
}

export function clientFolder(clientId: number): string {
  return `clients/${clientId}`;
}

function insideClientFolder(relative: string, clientId: number): boolean {
  const normalized = path.posix.normalize(relative.replaceAll('\\', '/'));
  return normalized.startsWith(`${clientFolder(clientId)}/`);
}

/** Arquivos do cliente lidos na transação (antes de o banco esquecê-los). */
async function filesOfClient(tx: DbOrTx, clientId: number, logoPath: string | null) {
  const assets = await tx
    .select({
      ulid: mediaAssets.ulid,
      source: mediaAssets.source,
      localPath: mediaAssets.localPath,
      thumb: mediaAssets.localThumbPath,
      preview: mediaAssets.localPreviewPath,
    })
    .from(mediaAssets)
    // Também as mídias na lixeira (soft delete), sem escopo: contexto de sistema explícito.
    .where(
      and(tenantScope(systemContext(), mediaAssets.clientId), eq(mediaAssets.clientId, clientId)),
    );
  const covers = await tx
    .select({ cover: postMedia.coverPath })
    .from(postMedia)
    .innerJoin(posts, eq(posts.id, postMedia.postId))
    .where(and(eq(posts.clientId, clientId), isNotNull(postMedia.coverPath)));
  const paths = new Set<string>();
  for (const asset of assets) {
    for (const value of [asset.localPath, asset.thumb, asset.preview]) {
      if (value) paths.add(value);
    }
    if (asset.source === MediaSource.GoogleDrive || asset.source === MediaSource.OneDrive) {
      // O download da nuvem para publicar (CLIENTES-302): fora de `clients/{id}`.
      paths.add(cloudPublishTempRelative(asset.ulid));
    }
  }
  for (const row of covers) {
    if (row.cover) paths.add(row.cover);
  }
  for (const value of await reportPathsOfClients([clientId], tx)) {
    paths.add(value);
  }
  if (logoPath) paths.add(logoPath);
  return [...paths];
}

/** Apaga os arquivos depois do commit; o que falhar fica para a varredura (só registra). */
export async function eraseClientFiles(
  clientId: number,
  paths: readonly string[],
  log: Logger = rootLogger,
): Promise<number> {
  const storage = getStorage();
  let removed = 0;
  for (const relative of paths) {
    if (insideClientFolder(relative, clientId)) {
      continue; // sai com a pasta inteira, abaixo (contado lá)
    }
    try {
      if (await storage.remove(relative)) removed += 1;
    } catch (error) {
      log.warn(
        { err: error, client_id: clientId },
        'Exclusão LGPD: arquivo não apagado (fica para a limpeza)',
      );
    }
  }
  try {
    removed += await storage.removeTree(clientFolder(clientId));
  } catch (error) {
    log.warn(
      { err: error, client_id: clientId },
      'Exclusão LGPD: pasta do cliente não apagada (a varredura de hora em hora tenta de novo)',
    );
  }
  return removed;
}

/**
 * Linhas do cliente que algum caso de uso trava (`FOR UPDATE`) antes de gravar outra linha que
 * aponta para o cliente — a chave estrangeira pede `FOR KEY SHARE` na linha do cliente —, na
 * ordem dos módulos: o post antes do link e do pedido de aprovação (ARQUITETURA §21) e antes da
 * conta (falha de publicação). A exclusão trava todas elas **antes** do cliente: com o cliente
 * travado primeiro, o envio para aprovação que já segurava o post esperava o cliente para gravar
 * o pedido, e a exclusão esperava o post para apagá-lo — impasse (`40P01`), e o Postgres abortava
 * um dos dois (§30, "Ordem das travas").
 */
const CLIENT_ROWS_LOCK_ORDER = [
  posts,
  approvalLinks,
  approvals,
  socialAccounts,
  cloudConnections,
  mediaFolders,
  mediaAssets,
  tasks,
  briefs,
  campaigns,
  calendarEvents,
  reportRequests,
  clientSettings,
] as const;

export async function eraseClient(
  clientId: number,
  options: { causerId: number | null; logger?: Logger },
): Promise<EraseResult> {
  const log = options.logger ?? rootLogger;
  const outcome = await withTransaction(async (tx) => {
    for (const table of CLIENT_ROWS_LOCK_ORDER) {
      await tx.execute(
        sql`select ${table.id} from ${table} where ${table.clientId} = ${clientId} order by ${table.id} for update`,
      );
    }
    const [client] = await tx
      .select({
        id: clients.id,
        ulid: clients.ulid,
        name: clients.name,
        logoPath: clients.logoPath,
      })
      .from(clients)
      .where(eq(clients.id, clientId))
      .for('update')
      .limit(1);
    if (client === undefined) {
      throw new NotFoundError(LGPD_MESSAGES.alreadyDeleted);
    }
    const paths = await filesOfClient(tx, client.id, client.logoPath);
    // O que identifica os e-mails do cliente na fila (as URLs levam estes ULIDs).
    const postUlids = await tx
      .select({ ulid: posts.ulid })
      .from(posts)
      .where(eq(posts.clientId, client.id));
    const reportUlids = await tx
      .select({ ulid: reports.ulid })
      .from(reports)
      .where(eq(reports.clientId, client.id));
    // As contas do Instagram dele (também as desconectadas): os eventos do webhook na fila.
    const accountIds = await tx
      .select({ externalId: socialAccounts.externalId })
      .from(socialAccounts)
      .where(eq(socialAccounts.clientId, client.id));

    // Pessoas: usuário do portal sem vínculo com outro cliente (arquivado conta como vínculo:
    // divergência de CLIENTES-194). Agência e quem tem outro cliente ficam.
    //
    // Primeiro **trava** os candidatos (todos os usuários do portal deste cliente, na ordem do id),
    // e só depois decide quem é exclusivo, numa instrução nova: um vínculo com outro cliente que
    // outra aba gravou e ainda não confirmou segura a linha do usuário (a chave estrangeira de
    // `client_user`), então o `FOR UPDATE` espera esse commit e a contagem seguinte já o enxerga —
    // a pessoa fica. Um vínculo que chegar depois da trava espera a exclusão e falha pela chave
    // estrangeira, em vez de a pessoa sumir com o vínculo novo (sem a trava, a leitura não via o
    // vínculo pendente e o `DELETE` esperava por ele e apagava assim mesmo). Duas exclusões com um
    // usuário em comum também ficam em fila: a segunda vê que o vínculo da primeira saiu e o apaga.
    const candidates = await tx
      .select({ id: users.id })
      .from(users)
      .innerJoin(
        clientUser,
        and(eq(clientUser.userId, users.id), eq(clientUser.clientId, client.id)),
      )
      .where(eq(users.type, UserType.Client))
      .orderBy(asc(users.id))
      .for('update', { of: users });
    const otherLink = tx
      .select({ one: sql`1` })
      .from(clientUser)
      .where(and(eq(clientUser.userId, users.id), ne(clientUser.clientId, client.id)));
    const exclusive =
      candidates.length === 0
        ? []
        : await tx
            .select({ id: users.id, email: users.email, deletedAt: users.deletedAt })
            .from(users)
            .where(
              and(
                inArray(
                  users.id,
                  candidates.map((row) => row.id),
                ),
                notExists(otherLink),
              ),
            );
    const exclusiveIds = exclusive.map((row) => row.id);
    // Quem já estava desativado (soft delete) sai junto — para a LGPD é melhor não deixar o
    // e-mail e o nome para trás —, mas não conta em `pessoas_removidas`: no Laravel
    // `$client->users()` aplica o SoftDeletes e essa pessoa nem aparecia (decisão, CLIENTES-193,
    // AUTH-283). A contagem é de quem ainda entrava no portal.
    const activePeople = exclusive.filter((row) => row.deletedAt === null).length;

    // O pedido de redefinição de senha não tem chave estrangeira (é por e-mail, como no
    // Laravel): sem isto o e-mail da pessoa removida ficava em `password_reset_tokens`.
    if (exclusive.length > 0) {
      await tx.delete(passwordResetTokens).where(
        inArray(
          sql`lower(${passwordResetTokens.email})`,
          exclusive.map((row) => row.email.toLowerCase()),
        ),
      );
    }

    // Notificações: as dos removidos e as de quem fica que apontam para este cliente (o nome e
    // os links para posts e PDFs que deixam de existir; divergência de CLIENTES-271).
    await tx
      .delete(notifications)
      .where(
        or(
          exclusiveIds.length > 0
            ? and(
                eq(notifications.notifiableType, MorphType.User),
                inArray(notifications.notifiableId, exclusiveIds),
              )
            : sql`false`,
          sql`${notifications.data} ->> 'client_ulid' = ${client.ulid}`,
          sql`${notifications.data} ->> 'post_ulid' in (select ${posts.ulid} from ${posts} where ${posts.clientId} = ${client.id})`,
          sql`${notifications.data} ->> 'report_ulid' in (select ${reports.ulid} from ${reports} where ${reports.clientId} = ${client.id})`,
        ),
      );

    // Auditoria: a do cliente e dos registros dele (o mesmo conjunto que a exportação leva) e a
    // dos usuários removidos (CLIENTES-301, MIDIA-404). Fica só o `erase`, gravado abaixo.
    await tx
      .delete(activityLog)
      .where(
        or(
          clientAuditCondition(client.id),
          exclusiveIds.length > 0
            ? and(
                eq(activityLog.subjectType, MorphType.User),
                inArray(activityLog.subjectId, exclusiveIds),
              )
            : sql`false`,
        ),
      );

    // Usuários removidos de vez (decisão, divergência de CLIENTES-193/AUTH-213): sessões e
    // inscrições de push saem em cascata; o e-mail pode ser convidado de novo.
    if (exclusiveIds.length > 0) {
      await tx.delete(users).where(inArray(users.id, exclusiveIds));
    }

    // O cliente: as chaves estrangeiras em cascata levam o resto (CLIENTES-037).
    await tx.delete(clients).where(eq(clients.id, client.id));

    await recordActivity(
      {
        logName: 'Client',
        description: 'Cliente e todos os seus dados excluídos definitivamente (LGPD)',
        event: 'erase',
        subject: null,
        causerId: options.causerId,
        properties: {
          client_id: client.id,
          // O ULID distingue, depois, "já tinha sido excluído" de um endereço que nunca existiu.
          client_ulid: client.ulid,
          nome: client.name,
          pessoas_removidas: activePeople,
        },
      },
      tx,
    );
    const ulids = new Set([
      client.ulid,
      ...postUlids.map((row) => row.ulid),
      ...reportUlids.map((row) => row.ulid),
    ]);
    const markers: ClientQueueMarkers = {
      mail: {
        ulids,
        storagePrefix: `${clientFolder(client.id)}/`,
        emails: new Set(exclusive.map((row) => row.email.toLowerCase())),
      },
      push: { ulids, userIds: new Set(exclusiveIds) },
      accounts: new Set(accountIds.map((row) => row.externalId)),
    };
    return { name: client.name, paths, people: activePeople, markers };
  });

  const files = await eraseClientFiles(clientId, outcome.paths, log);
  const queued = await purgeQueuedClientJobs(clientId, outcome.markers, log);
  log.info(
    {
      client_id: clientId,
      arquivos: files,
      pessoas: outcome.people,
      emails_da_fila: queued.mails,
      avisos_da_fila: queued.pushes,
      eventos_da_fila: queued.webhooks,
    },
    'Exclusão LGPD: cliente excluído definitivamente',
  );
  return { name: outcome.name, files, people: outcome.people };
}

/**
 * A linha do log quando a conexão com o Redis está fora na hora da limpeza (revisão E5,
 * LOG-REDIS-FORA-TEXTO): diz o que ficou em todas as filas que a limpeza cobre, o que acontece com
 * isso e o que fazer — sem o nome do cliente (só o `client_id` no objeto do log).
 */
export const ERASE_QUEUES_UNREACHABLE_MESSAGE =
  'Exclusão LGPD: os e-mails, os pedidos de nova senha, os avisos no aparelho e os eventos do Instagram do cliente não saíram do Redis (Redis fora). Os e-mails e avisos dele não serão enviados (o worker os descarta e limpa os dados do job); os eventos do Instagram são registrados como de conta desconhecida; os falhos e concluídos saem sozinhos em até 14 dias. Confira em Configurações → Saúde do sistema se a fila voltou a responder (docker compose ps redis); não há mais nada a fazer';

/** O que identifica, no Redis, os jobs com dados do cliente excluído. */
interface ClientQueueMarkers {
  mail: ClientMailMarkers;
  push: ClientPushMarkers;
  /** `external_id` das contas do Instagram do cliente (eventos do webhook). */
  accounts: ReadonlySet<string>;
}

/**
 * Depois do commit, tira do Redis os jobs com dados do cliente (e-mail, pedido de nova senha, aviso
 * no aparelho, evento do Instagram), esperando, falhos ou concluídos. Os outros tipos de job só
 * levam ids e terminam limpos se voltarem (ARQUITETURA §29). Redis fora (ou que cai no meio) não
 * desfaz a exclusão: cada fila que não deu para limpar fica numa linha do log, com a contagem nula
 * (`null`) no resumo; com a conexão fora, uma linha só (`ERASE_QUEUES_UNREACHABLE_MESSAGE`).
 */
async function purgeQueuedClientJobs(
  clientId: number,
  markers: ClientQueueMarkers,
  log: Logger,
): Promise<{ mails: number | null; pushes: number | null; webhooks: number | null }> {
  const result = { mails: null, pushes: null, webhooks: null } as {
    mails: number | null;
    pushes: number | null;
    webhooks: number | null;
  };
  try {
    // Uma espera só pela conexão: com o Redis fora, a exclusão não espera 2 s por fila.
    await whenRedisReady(getRedis(), REDIS_COMMAND_TIMEOUT_MS);
  } catch (error) {
    log.warn({ err: error, client_id: clientId }, ERASE_QUEUES_UNREACHABLE_MESSAGE);
    return result;
  }
  const steps = [
    [
      'mails',
      'os e-mails e os pedidos de nova senha',
      () => purgeClientMailJobs(markers.mail, log),
    ],
    ['pushes', 'os avisos no aparelho', () => purgeClientPushJobs(markers.push, log)],
    ['webhooks', 'os eventos do Instagram', () => purgeAccountWebhookJobs(markers.accounts, log)],
  ] as const;
  for (const [key, label, run] of steps) {
    try {
      result[key] = await run();
    } catch (error) {
      log.warn(
        { err: error, client_id: clientId },
        `Exclusão LGPD: ${label} do cliente não saíram da fila (Redis fora); confira os jobs falhados na Saúde do sistema`,
      );
    }
  }
  return result;
}

/** Pastas sem mudança há menos que isto ficam para a próxima varredura (gravação em andamento). */
export const ORPHAN_FOLDER_GRACE_MS = 60 * 60 * 1000;

/**
 * Varredura de pastas `clients/{id}` sem cliente (idempotente; na limpeza de hora em hora,
 * `limpar-temporarios`): recolhe o que a exclusão não conseguiu apagar depois do commit e o que
 * um job gravou depois dela. Só apaga a pasta de um id que **já existiu** (até o último id que a
 * sequência de `clients` entregou) e não existe mais — inclusive arquivado (soft delete) fica — e
 * que não muda há uma hora. Devolve quantas pastas saíram.
 */
export async function sweepOrphanClientFolders(
  options: { now?: Date; logger?: Logger; db?: DbOrTx } = {},
): Promise<number> {
  const now = options.now ?? new Date();
  const log = options.logger ?? rootLogger;
  const db = options.db ?? getDb();
  let entries: string[];
  try {
    entries = await readdir(resolveStoragePath('clients'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return 0;
    }
    throw error;
  }
  const ids = entries.filter((name) => /^[1-9]\d{0,17}$/.test(name)).map(Number);
  if (ids.length === 0) {
    return 0;
  }
  // Maior id já entregue pela sequência (não só o maior que existe: o cliente mais novo pode ter
  // sido o excluído). Antes de a importação do D4 acertar a sequência, ela fica baixa e as pastas
  // copiadas do Laravel não são tocadas.
  const result = await db.execute<{ highest: string | null }>(
    sql`select greatest(coalesce((select max(${clients.id}) from ${clients}), 0), coalesce(pg_sequence_last_value(pg_get_serial_sequence('clients', 'id')::regclass), 0))::text as highest`,
  );
  const highest = Number(result.rows[0]?.highest ?? 0);
  const existing = new Set(
    (await db.select({ id: clients.id }).from(clients).where(inArray(clients.id, ids))).map(
      (row) => row.id,
    ),
  );
  let removed = 0;
  for (const id of ids) {
    if (existing.has(id) || id > highest) {
      continue;
    }
    const relative = clientFolder(id);
    try {
      const info = await stat(resolveStoragePath(relative));
      if (now.getTime() - info.mtime.getTime() < ORPHAN_FOLDER_GRACE_MS) {
        continue;
      }
      const files = await getStorage().removeTree(relative);
      removed += 1;
      log.info(
        { client_id: id, arquivos: files },
        'Pasta de cliente excluído recolhida pela limpeza',
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        log.warn(
          { err: error, client_id: id },
          'Não foi possível recolher a pasta de cliente excluído',
        );
      }
    }
  }
  return removed;
}
