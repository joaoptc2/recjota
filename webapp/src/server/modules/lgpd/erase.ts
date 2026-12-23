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
  commercialLeads,
  contracts,
  contractVersions,
  financeChargeLinks,
  financeClientProfiles,
  financeCollectionEvents,
  financeEntries,
  financeFiles,
  financeInvoices,
  financeRecurrences,
  galleries,
  galleryDownloads,
  galleryItems,
  galleryReviewers,
  MorphType,
  mediaAssets,
  mediaFolders,
  NotificationType,
  notifications,
  passwordResetTokens,
  postMedia,
  posts,
  quoteAcceptances,
  quotes,
  quoteVersions,
  reportRequests,
  reports,
  socialAccounts,
  tasks,
  users,
} from '@/server/db/schema';
import { clearQueueEvents, removeQueuedJobs } from '@/server/jobs/purge';
import {
  getRedis,
  JobName,
  QueueName,
  REDIS_COMMAND_TIMEOUT_MS,
  whenRedisReady,
  withTimeout,
} from '@/server/jobs/queues';
import { NotFoundError } from '@/server/lib/errors';
import { type Logger, logger as rootLogger } from '@/server/lib/logger';
import { type ClientMailMarkers, purgeClientMailJobs } from '@/server/mail/purge';
import { forgetClientCloudImports } from '@/server/modules/cloud/import';
import { leadStorageFolder } from '@/server/modules/commercial/actions/erase-lead';
import type { FinanceActor } from '@/server/modules/finance/events';
import { detachClientFinance } from '@/server/modules/finance/lgpd';
import { purgeAccountWebhookJobs } from '@/server/modules/instagram/webhook';
import { cloudPublishTempRelative } from '@/server/modules/media/public-url';
import { forgetClientMetricsSummaries } from '@/server/modules/metrics/summary';
import {
  releaseSystemAlertCooldown,
  SYSTEM_ALERT_KINDS,
  systemAlertCooldownKey,
} from '@/server/modules/notifications/system';
import { reportPathsOfClients } from '@/server/modules/reports/queries';
import { type ClientPushMarkers, purgeClientPushJobs } from '@/server/push/purge';
import { getStorage, resolveStoragePath } from '@/server/storage';
import { FinanceEventSource, MediaSource, UserType } from '@/shared/enums';
import { toLaravelIso8601 } from '@/shared/rules/datetime';
import { LGPD_MESSAGES } from '@/shared/rules/lgpd';
import { accountHandle } from '@/shared/rules/posts';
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
 * outros jobs só levam ids no payload. Saem também o histórico das rotinas que guardam nome de
 * cliente ou @ de conta no resultado (filas `default` e `metrics`), o registro de eventos das filas
 * limpas, os caches do cliente (resumo de métricas, situação das importações da nuvem) e o alerta
 * de tokens vencendo que o cita, com a trava de 12 h dele quando é a desse alerta (revisão E6 e
 * rodadas 1 e 2 dela). Redis fora não desfaz a exclusão: fica a linha no log (ARQUITETURA §30).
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
  for (const value of await commercialPathsOfClient(tx, clientId)) {
    paths.add(value);
  }
  return [...paths];
}

/**
 * Os arquivos do comercial do cliente (Fase 3, ESPEC A.14; passo C9), lidos na transação: os PDFs
 * das versões enviadas, os comprovantes e os anexos do aceite informado, os PDFs das versões do
 * contrato e os assinados. Quase todos ficam em `clients/<id>/comercial/` e saem com a pasta; o
 * orçamento feito ainda como contato guarda o PDF e o anexo em `agencia/contatos/<ulid>/`, e esses
 * saem um a um (e a pasta do contato convertido sai inteira, `convertedLeadFolders`).
 */
async function commercialPathsOfClient(tx: DbOrTx, clientId: number): Promise<string[]> {
  const versionPaths = await tx
    .select({ pdf: quoteVersions.pdfPath })
    .from(quoteVersions)
    .innerJoin(quotes, eq(quotes.id, quoteVersions.quoteId))
    .where(and(eq(quotes.clientId, clientId), isNotNull(quoteVersions.pdfPath)));
  const acceptancePaths = await tx
    .select({
      receipt: quoteAcceptances.receiptPdfPath,
      evidence: quoteAcceptances.reportedEvidencePath,
    })
    .from(quoteAcceptances)
    .innerJoin(quotes, eq(quotes.id, quoteAcceptances.quoteId))
    .where(eq(quotes.clientId, clientId));
  const contractPaths = await tx
    .select({ pdf: contractVersions.pdfPath, final: contractVersions.finalPdfPath })
    .from(contractVersions)
    .innerJoin(contracts, eq(contracts.id, contractVersions.contractId))
    .where(eq(contracts.clientId, clientId));
  const paths: string[] = [];
  for (const row of versionPaths) {
    if (row.pdf) paths.push(row.pdf);
  }
  for (const row of acceptancePaths) {
    if (row.receipt) paths.push(row.receipt);
    if (row.evidence) paths.push(row.evidence);
  }
  for (const row of contractPaths) {
    if (row.pdf) paths.push(row.pdf);
    if (row.final) paths.push(row.final);
  }
  return paths;
}

/** As pastas `agencia/contatos/<ulid>` dos contatos que viraram este cliente (saem inteiras). */
export function convertedLeadFolders(leadUlids: readonly string[]): string[] {
  return leadUlids.map((ulid) => leadStorageFolder(ulid));
}

/** Apaga os arquivos depois do commit; o que falhar fica para a varredura (só registra). */
export async function eraseClientFiles(
  clientId: number,
  paths: readonly string[],
  log: Logger = rootLogger,
  /** Pastas fora de `clients/<id>` que saem inteiras (a do contato convertido, Fase 3). */
  trees: readonly string[] = [],
): Promise<number> {
  const storage = getStorage();
  let removed = 0;
  for (const tree of trees) {
    try {
      removed += await storage.removeTree(tree);
    } catch (error) {
      log.warn(
        { err: error, client_id: clientId },
        'Exclusão LGPD: pasta do contato convertido não apagada (fica para a limpeza)',
      );
    }
  }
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
  // Galerias (Fase 2, ESPEC A.14): a mesma ordem dos casos de uso delas (galeria → itens →
  // pessoas → downloads → pastas e mídia).
  galleries,
  galleryItems,
  galleryReviewers,
  galleryDownloads,
  mediaFolders,
  mediaAssets,
  tasks,
  briefs,
  campaigns,
  calendarEvents,
  reportRequests,
  // Comercial (Fase 3, ESPEC A.14; passo C9): o orçamento antes do contrato, como os casos de uso
  // (quotes → quote_versions → contracts → …); o resto do comercial sai em cascata.
  quotes,
  contracts,
  clientSettings,
  // Financeiro (Fase 4, ESPEC A.14; passo F4-9): fee → título → nota → link → histórico de cobrança
  // → perfil → arquivo. Os recebimentos não têm `client_id`: `detachClientFinance` os trava pelo
  // título (depois deste laço, com os títulos já travados).
  financeRecurrences,
  financeEntries,
  financeInvoices,
  financeChargeLinks,
  financeCollectionEvents,
  financeClientProfiles,
  financeFiles,
] as const;

/** Quem excluiu, no histórico do financeiro (`client_erased`), quando o chamador não diz. */
const DEFAULT_FINANCE_ACTOR: FinanceActor = Object.freeze({
  userUlid: null,
  label: 'Sistema',
  source: FinanceEventSource.Painel,
});

export async function eraseClient(
  clientId: number,
  options: {
    causerId: number | null;
    logger?: Logger;
    /** Quem excluiu, para o histórico do financeiro (painel, CLI ou restauração; Fase 4). */
    financeActor?: FinanceActor;
  },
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
    // As galerias dele: o ULID está nas URLs dos e-mails e dos avisos das galerias (convite,
    // lembrete, escolha recebida, prazo vencido).
    const galleryUlids = await tx
      .select({ ulid: galleries.ulid })
      .from(galleries)
      .where(eq(galleries.clientId, client.id));
    // O comercial dele (Fase 3, passo C9): os e-mails do orçamento e do contrato levam o ULID do
    // documento nos dados, e os do tempo de contato, o do contato (que vira este cliente).
    const quoteUlids = await tx
      .select({ ulid: quotes.ulid })
      .from(quotes)
      .where(eq(quotes.clientId, client.id));
    const contractUlids = await tx
      .select({ ulid: contracts.ulid })
      .from(contracts)
      .where(eq(contracts.clientId, client.id));
    const leadUlids = await tx
      .select({ ulid: commercialLeads.ulid })
      .from(commercialLeads)
      .where(eq(commercialLeads.convertedClientId, client.id));
    // As contas do Instagram dele (também as desconectadas): os eventos do webhook na fila e o @
    // delas no texto do alerta de tokens vencendo.
    const accounts = await tx
      .select({
        externalId: socialAccounts.externalId,
        username: socialAccounts.username,
        displayName: socialAccounts.displayName,
      })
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
    // os links para posts e PDFs que deixam de existir; divergência de CLIENTES-271) — também o
    // alerta de tokens vencendo dos owners que cita o cliente (`expiringTokensAlertCitation`;
    // revisão E6, rodadas 1 e 2, LGPD-ALERTA-TOKENS).
    const citedByAlert = expiringTokensAlertCitation(client, accounts);
    // O instante de cada alerta que o cita: a trava de 12 h só sai se for a de um deles.
    const alertTimes = await tx
      .select({ createdAt: notifications.createdAt })
      .from(notifications)
      .where(citedByAlert);
    await tx.delete(notifications).where(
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
        // Comercial (Fase 3): avisos do orçamento e do contrato, e os do tempo de contato.
        sql`${notifications.data} ->> 'quote_ulid' in (select ${quotes.ulid} from ${quotes} where ${quotes.clientId} = ${client.id})`,
        sql`${notifications.data} ->> 'contract_ulid' in (select ${contracts.ulid} from ${contracts} where ${contracts.clientId} = ${client.id})`,
        sql`${notifications.data} ->> 'lead_ulid' in (select ${commercialLeads.ulid} from ${commercialLeads} where ${commercialLeads.convertedClientId} = ${client.id})`,
        citedByAlert,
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

    // O financeiro (Fase 4, ESPEC H.9; passo F4-9): retenção fiscal antes do `DELETE` (o CHECK
    // `finance_entries_client_check` recusa o título a receber sem cliente e sem `anonymized_at`).
    const finance = await detachClientFinance(tx, {
      clientId: client.id,
      clientUlid: client.ulid,
      actor: options.financeActor ?? DEFAULT_FINANCE_ACTOR,
      logger: log,
    });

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
      ...galleryUlids.map((row) => row.ulid),
      ...quoteUlids.map((row) => row.ulid),
      ...contractUlids.map((row) => row.ulid),
      ...leadUlids.map((row) => row.ulid),
      // O financeiro dele (Fase 4): as URLs dos e-mails de cobrança levam o ULID do título e do fee.
      ...finance.ulids,
    ]);
    const markers: ClientQueueMarkers = {
      mail: {
        ulids,
        storagePrefix: `${clientFolder(client.id)}/`,
        emails: new Set(exclusive.map((row) => row.email.toLowerCase())),
      },
      push: { ulids, userIds: new Set(exclusiveIds) },
      accounts: new Set(accounts.map((row) => row.externalId)),
      expiringTokensAlertAt: new Set(alertTimes.map((row) => toLaravelIso8601(row.createdAt))),
    };
    const trees = convertedLeadFolders(leadUlids.map((row) => row.ulid));
    return {
      name: client.name,
      paths: [...paths, ...finance.paths],
      trees,
      people: activePeople,
      markers,
      finance,
    };
  });

  const files = await eraseClientFiles(clientId, outcome.paths, log, outcome.trees);
  const queued = await purgeQueuedClientJobs(clientId, outcome.markers, log);
  log.info(
    {
      client_id: clientId,
      arquivos: files,
      pessoas: outcome.people,
      emails_da_fila: queued.mails,
      avisos_da_fila: queued.pushes,
      eventos_da_fila: queued.webhooks,
      historico_das_rotinas: queued.routines,
      historico_da_coleta: queued.metricsRoutines,
      caches: queued.caches,
      financeiro_anonimizados: outcome.finance.anonymizedEntries,
      financeiro_apagados: outcome.finance.deletedEntries,
      financeiro_notas_guardadas: outcome.finance.keptInvoices,
      financeiro_arquivos_de_nota_copiados: outcome.finance.copiedInvoiceFiles,
    },
    'Exclusão LGPD: cliente excluído definitivamente',
  );
  return { name: outcome.name, files, people: outcome.people };
}

/**
 * As notificações do alerta de tokens vencendo dos owners (`SystemAlert`, `tokens_vencendo`) que
 * citam o cliente (revisão E6, rodadas 1 e 2, LGPD-ALERTA-TOKENS e LGPD-ALERTA-TOKENS-IMPORTADO;
 * ARQUITETURA §30): a do webapp pelo ULID em `client_ulids`; a que não tem `client_ulids` — a
 * importada do Laravel, cujo `SystemAlert::toArray` só guarda o texto — pelo texto da mensagem, o
 * "(nome do cliente)" ou o "@conta (" de uma conta dele, como o `SystemHealthcheck` do Laravel e o
 * `expiringTokensAlert` escrevem a lista ("A renovação … de: @conta (Cliente), …"). A comparação
 * pelo texto erra só para o lado seguro: um alerta antigo que citava outro cliente de mesmo nome
 * também sai (é histórico, sem tela).
 */
function expiringTokensAlertCitation(
  client: { ulid: string; name: string },
  accounts: ReadonlyArray<{ username: string | null; displayName: string | null }>,
) {
  const handles = accounts
    .filter((account) => (account.username ?? '') !== '' || (account.displayName ?? '') !== '')
    .map((account) => accountHandle(account));
  const needles = [
    `(${client.name})`,
    ...handles.flatMap((handle) => [`: ${handle} (`, `, ${handle} (`]),
  ];
  const message = sql`${notifications.data} ->> 'mensagem'`;
  return and(
    eq(notifications.type, NotificationType.SystemAlert),
    sql`${notifications.data} ->> 'alerta' = ${SYSTEM_ALERT_KINDS.ExpiringTokens}`,
    or(
      sql`${notifications.data} -> 'client_ulids' @> ${JSON.stringify([client.ulid])}::jsonb`,
      and(
        sql`${notifications.data} -> 'client_ulids' is null`,
        or(...needles.map((needle) => sql`strpos(${message}, ${needle}) > 0`)),
      ),
    ),
  );
}

/** O fim comum das linhas do log da limpeza com o Redis fora: o que fazer. */
const ERASE_QUEUE_WHAT_TO_DO =
  'Confira em Configurações → Saúde do sistema se a fila voltou a responder (docker compose ps redis); não há mais nada a fazer';

/**
 * A linha do log quando a conexão com o Redis está fora na hora da limpeza (revisão E5,
 * LOG-REDIS-FORA-TEXTO; revisão E6 e rodada 1 dela): diz o que ficou em todas as filas e caches que
 * a limpeza cobre — também os concluídos, o histórico das rotinas e da coleta de métricas e o
 * registro de eventos das filas —, o que acontece com isso e o que fazer, sem o nome do cliente (só
 * o `client_id` no objeto do log).
 */
export const ERASE_QUEUES_UNREACHABLE_MESSAGE = `Exclusão LGPD: os e-mails, os pedidos de nova senha, os avisos no aparelho, os eventos do Instagram, o histórico das rotinas e da coleta de métricas e os caches que citam o cliente (também os concluídos e o registro de eventos das filas) não saíram do Redis (Redis fora). Os e-mails e avisos dele não serão enviados (o worker os descarta e limpa os dados do job); os eventos do Instagram são registrados como de conta desconhecida; os falhos e concluídos saem sozinhos em até 14 dias, os caches em até 1 hora, e o registro de eventos das filas, pela quantidade ou na próxima exclusão. ${ERASE_QUEUE_WHAT_TO_DO}`;

/** Passos da limpeza do Redis depois do commit: as filas e os caches com dado do cliente. */
export type ErasePurgeStep =
  | typeof QueueName.Mail
  | typeof QueueName.Push
  | typeof QueueName.Default
  | typeof QueueName.Metrics
  | 'caches';

/**
 * A linha do log quando **um** passo falha no meio da limpeza (o Redis caiu ou não respondeu depois
 * da conexão pronta; revisão E6, LOG-REDIS-FORA-POR-FILA): como a
 * `ERASE_QUEUES_UNREACHABLE_MESSAGE`, diz o que ficou naquela fila (também os concluídos e o registro
 * de eventos), o que o worker faz com isso (descarta sem enviar e limpa os dados; o resto sai por
 * idade) e o que fazer — sem o nome do cliente (só o `client_id` no objeto do log). Vale quando os
 * jobs não saíram; quando só o registro de eventos ficou, a linha é a
 * `eraseQueueEventsFailedMessage`.
 */
export const ERASE_QUEUE_FAILED_MESSAGES = {
  [QueueName.Mail]: `Exclusão LGPD: os e-mails e os pedidos de nova senha do cliente (também os concluídos e o registro de eventos da fila mail) não saíram do Redis (Redis fora no meio da limpeza). Os e-mails dele não serão enviados (o worker os descarta e limpa os dados do job), e o pedido de nova senha de quem foi removido não acha a pessoa; os falhos e concluídos saem sozinhos em até 14 dias, e o registro de eventos, pela quantidade ou na próxima exclusão. ${ERASE_QUEUE_WHAT_TO_DO}`,
  [QueueName.Push]: `Exclusão LGPD: os avisos no aparelho do cliente (também os concluídos e o registro de eventos da fila push) não saíram do Redis (Redis fora no meio da limpeza). Os avisos dele não serão enviados (o worker os descarta e limpa os dados do job); os falhos e concluídos saem sozinhos em até 14 dias, e o registro de eventos, pela quantidade ou na próxima exclusão. ${ERASE_QUEUE_WHAT_TO_DO}`,
  [QueueName.Default]: `Exclusão LGPD: os eventos do Instagram do cliente e o histórico das rotinas que o citam (também os concluídos e o registro de eventos da fila default) não saíram do Redis (Redis fora no meio da limpeza). Os eventos do Instagram são registrados como de conta desconhecida; os falhos e concluídos saem sozinhos em até 14 dias (o histórico das rotinas, em 24 h), e o registro de eventos, pela quantidade ou na próxima exclusão. ${ERASE_QUEUE_WHAT_TO_DO}`,
  [QueueName.Metrics]: `Exclusão LGPD: o histórico da coleta diária de métricas, com o @ das contas do cliente (os concluídos da coleta e o registro de eventos da fila metrics), não saiu do Redis (Redis fora no meio da limpeza). Nada é coletado nem enviado com ele; o histórico sai sozinho em até 24 h, e o registro de eventos, pela quantidade ou na próxima exclusão. ${ERASE_QUEUE_WHAT_TO_DO}`,
  caches: `Exclusão LGPD: os caches do cliente no Redis (o resumo de métricas, com a legenda dos melhores posts, e a situação das importações da nuvem, com o nome do arquivo) não saíram (Redis fora no meio da limpeza). Ninguém os lê pelo cliente excluído (as páginas dele não abrem mais), e eles saem sozinhos: o resumo em até 5 minutos, a situação das importações em até 1 hora; o próximo alerta de tokens vencendo sai no prazo normal de 12 horas. ${ERASE_QUEUE_WHAT_TO_DO}`,
} as const satisfies Record<ErasePurgeStep, string>;

/**
 * A linha do log quando os jobs que citam o cliente **saíram** da fila, mas o corte do registro de
 * eventos dela falhou (o Redis caiu entre os dois; revisão E6, rodada 1, LOG-REDIS-FORA-POR-FILA):
 * sem ela, a linha da fila dizia que os e-mails não tinham saído, e o resumo da mesma exclusão os
 * contava. Sem o nome do cliente (só o `client_id` no objeto do log).
 */
export function eraseQueueEventsFailedMessage(queue: QueueName): string {
  return `Exclusão LGPD: os jobs que citam o cliente saíram da fila ${queue}, mas o registro de eventos dela (o motivo das falhas e o resultado dos concluídos, que pode citar o cliente) não foi apagado (Redis fora no meio da limpeza); ele sai pela quantidade ou na próxima exclusão. ${ERASE_QUEUE_WHAT_TO_DO}`;
}

/**
 * Rotinas agendadas cujo resultado guardado (o `returnvalue` do job concluído, 24 h pelo
 * `removeOnComplete`, e o evento "completed" no registro da fila) tem nome de cliente, @ de conta
 * ou o e-mail da conta da nuvem, **por fila**: na `default`, as linhas de `refreshInstagramTokens`
 * ("{@conta} ({cliente}): …"), de `refreshCloudTokens` ("{e-mail ou nome da conta} (Google Drive
 * ou OneDrive): …") e de `dispatchMonthlyReports` ("{cliente}: relatório de …"); na `metrics`, as
 * de `dispatchAccountMetrics` ("{@conta}: coleta de … enfileirada"; revisão E6, rodada 1,
 * LGPD-RESTO-METRICS). Nada lê esse resultado (nem a Saúde do sistema, nem o batimento, nem a
 * CLI): é só histórico, e as mesmas linhas vão para o log. A exclusão tira os concluídos delas, de
 * qualquer cliente (revisão E6, LGPD-RESTO-RETURNVALUE; ARQUITETURA §30), e esvazia o registro de
 * eventos da fila. Toda rotina agendada está aqui (e o processador dela passa pelo
 * `withoutLinesIfClientErased`) ou na lista do teste das que só guardam contagens, datas e motivos,
 * que as roda com um cliente marcado e confere que o resultado não o cita (`erase.test.ts`, "toda
 * rotina agendada do worker está classificada…"; revisão E6, rodada 2, CONTRATO-ROTINAS-HEURISTICA).
 */
export const ROUTINES_WITH_CLIENT_TEXT = {
  [QueueName.Default]: [
    JobName.RefreshSocialTokens,
    JobName.RefreshCloudTokens,
    JobName.SendMonthlyReports,
  ],
  [QueueName.Metrics]: [JobName.DispatchAccountMetrics],
} as const satisfies Partial<Record<QueueName, readonly JobName[]>>;

function isRoutineWithClientText(queue: keyof typeof ROUTINES_WITH_CLIENT_TEXT, name: string) {
  return (ROUTINES_WITH_CLIENT_TEXT[queue] as readonly string[]).includes(name);
}

/**
 * Folga antes do início da rotina na busca da exclusão (`activity_log.created_at` é o início da
 * transação da exclusão, que pode ter começado antes da rotina e confirmado no meio dela).
 */
const ERASE_LOOKBACK_MS = 60 * 60 * 1000;

/** A linha que substitui as da rotina no resultado guardado quando um cliente saiu no meio dela. */
export const ROUTINE_LINES_OMITTED =
  'Linhas fora do resultado: um cliente foi excluído de vez (LGPD) enquanto a rotina rodava; elas estão no log do worker.';

/**
 * O resultado de uma rotina de `ROUTINES_WITH_CLIENT_TEXT`, para guardar no job: se alguma exclusão
 * definitiva aconteceu desde pouco antes do início dela, as linhas (com nome de cliente, @ de conta
 * ou e-mail da conta da nuvem) saem e fica `ROUTINE_LINES_OMITTED` (revisão E6, rodada 1,
 * LGPD-ROTINA-EM-VOO). A limpeza da exclusão não alcança o job em andamento: sem isto, a rotina que
 * rodava quando a exclusão confirmou gravava, depois da limpeza, o nome do cliente excluído no
 * resultado (24 h) e no registro de eventos da fila. As contagens e o resumo ficam; as linhas
 * continuam no log do worker. A conferência erra só para o lado seguro (uma exclusão de outro
 * cliente também tira as linhas).
 */
export async function withoutLinesIfClientErased<T extends { lines: string[] }>(
  startedAt: Date,
  result: T,
  db: DbOrTx = getDb(),
): Promise<T> {
  const [erased] = await db
    .select({ id: activityLog.id })
    .from(activityLog)
    .where(
      and(
        eq(activityLog.event, 'erase'),
        eq(activityLog.logName, 'Client'),
        sql`${activityLog.createdAt} >= ${new Date(startedAt.getTime() - ERASE_LOOKBACK_MS)}`,
      ),
    )
    .limit(1);
  return erased === undefined ? result : { ...result, lines: [ROUTINE_LINES_OMITTED] };
}

/** O que identifica, no Redis, os jobs com dados do cliente excluído. */
interface ClientQueueMarkers {
  mail: ClientMailMarkers;
  push: ClientPushMarkers;
  /** `external_id` das contas do Instagram do cliente (eventos do webhook). */
  accounts: ReadonlySet<string>;
  /**
   * O instante (`toLaravelIso8601`) de cada alerta de tokens vencendo que citava o cliente (as
   * notificações saíram): a trava de 12 h sai só se o valor dela for de um deles.
   */
  expiringTokensAlertAt: ReadonlySet<string>;
}

interface QueuedClientJobsPurge {
  mails: number | null;
  pushes: number | null;
  webhooks: number | null;
  routines: number | null;
  metricsRoutines: number | null;
  caches: number | null;
}

/**
 * Depois do commit, tira do Redis os jobs com dados do cliente (e-mail, pedido de nova senha, aviso
 * no aparelho, evento do Instagram), esperando, falhos ou concluídos, o histórico concluído das
 * rotinas que guardam nome de cliente ou @ de conta no resultado (`ROUTINES_WITH_CLIENT_TEXT`, nas
 * filas `default` e `metrics`), esvazia o stream de eventos de cada fila limpa (`clearQueueEvents`:
 * o `failedReason` e o `returnvalue` ficavam lá depois de o job sair; revisão E6) e, por fim, apaga
 * os caches do cliente (o resumo de métricas, com a legenda dos melhores posts, e a situação das
 * importações da nuvem, com o nome do arquivo; revisão E6, rodada 1, LGPD-RESTO-CACHE). Os outros
 * tipos de job só levam ids e terminam limpos se voltarem (ARQUITETURA §29). Redis fora (ou que cai
 * no meio) não desfaz a exclusão: cada passo que não deu fica numa linha do log
 * (`ERASE_QUEUE_FAILED_MESSAGES`; só o registro de eventos, `eraseQueueEventsFailedMessage`), com a
 * contagem nula (`null`) no resumo quando os jobs não saíram; com a conexão fora, uma linha só
 * (`ERASE_QUEUES_UNREACHABLE_MESSAGE`).
 */
async function purgeQueuedClientJobs(
  clientId: number,
  markers: ClientQueueMarkers,
  log: Logger,
): Promise<QueuedClientJobsPurge> {
  const result: QueuedClientJobsPurge = {
    mails: null,
    pushes: null,
    webhooks: null,
    routines: null,
    metricsRoutines: null,
    caches: null,
  };
  try {
    // Uma espera só pela conexão: com o Redis fora, a exclusão não espera 2 s por fila.
    await whenRedisReady(getRedis(), REDIS_COMMAND_TIMEOUT_MS);
  } catch (error) {
    log.warn({ err: error, client_id: clientId }, ERASE_QUEUES_UNREACHABLE_MESSAGE);
    return result;
  }
  // Só os concluídos das rotinas: o próximo disparo agendado (atrasado) e os falhos (o "Tentar de
  // novo") ficam.
  const routineHistory = (queue: keyof typeof ROUTINES_WITH_CLIENT_TEXT) =>
    removeQueuedJobs(
      queue,
      (job) => isRoutineWithClientText(queue, job.name),
      log,
      'Exclusão LGPD: o histórico de uma rotina não saiu da fila',
      ['completed'],
    );
  const queueSteps = [
    [
      QueueName.Mail,
      async () => {
        result.mails = await purgeClientMailJobs(markers.mail, log);
      },
    ],
    [
      QueueName.Push,
      async () => {
        result.pushes = await purgeClientPushJobs(markers.push, log);
      },
    ],
    [
      QueueName.Default,
      async () => {
        result.webhooks = await purgeAccountWebhookJobs(markers.accounts, log);
        result.routines = await routineHistory(QueueName.Default);
      },
    ],
    [
      QueueName.Metrics,
      async () => {
        result.metricsRoutines = await routineHistory(QueueName.Metrics);
      },
    ],
  ] as const;
  for (const [queue, run] of queueSteps) {
    try {
      await run();
    } catch (error) {
      log.warn({ err: error, client_id: clientId }, ERASE_QUEUE_FAILED_MESSAGES[queue]);
      continue;
    }
    try {
      // Depois dos jobs: a remoção deles também grava eventos ("removed") no stream.
      await clearQueueEvents(queue);
    } catch (error) {
      // Os jobs saíram (e entram na contagem do resumo); só o registro de eventos ficou.
      log.warn({ err: error, client_id: clientId }, eraseQueueEventsFailedMessage(queue));
    }
  }
  try {
    result.caches =
      (await forgetClientMetricsSummaries(clientId)) + (await forgetClientCloudImports(clientId));
    if (markers.expiringTokensAlertAt.size > 0) {
      result.caches += await releaseExpiringTokensCooldown(markers.expiringTokensAlertAt);
    }
  } catch (error) {
    log.warn({ err: error, client_id: clientId }, ERASE_QUEUE_FAILED_MESSAGES.caches);
  }
  return result;
}

/**
 * Solta a trava de 12 h do alerta de tokens vencendo **só** se ela for a do alerta que citava o
 * cliente excluído (revisão E6, rodada 2, LGPD-ALERTA-TRAVA-DUPLICA; ARQUITETURA §30): o valor da
 * trava começa pelo instante do alerta que a pegou, o mesmo `created_at` da notificação dele. O
 * alerta saiu (a notificação e o e-mail), e o batimento seguinte avisa das outras contas que vencem;
 * a trava de um alerta mais novo que não cita o cliente fica (senão os owners recebiam de novo, nas
 * 12 h, o mesmo alerta). Compare-and-delete: nunca apaga a trava que outro alerta pegou no meio.
 * Devolve 1 se soltou; Redis fora lança.
 */
async function releaseExpiringTokensCooldown(alertTimes: ReadonlySet<string>): Promise<number> {
  const kind = SYSTEM_ALERT_KINDS.ExpiringTokens;
  const redis = getRedis();
  await whenRedisReady(redis, REDIS_COMMAND_TIMEOUT_MS);
  const value = await withTimeout(
    redis.get(systemAlertCooldownKey(kind)),
    REDIS_COMMAND_TIMEOUT_MS,
  );
  if (value === null || !alertTimes.has(value.split(' ')[0] ?? '')) {
    return 0;
  }
  return (await releaseSystemAlertCooldown(kind, value)) ? 1 : 0;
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
