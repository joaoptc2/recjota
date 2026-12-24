/**
 * Saúde do sistema (Fase D, passo D3a; ARQUITETURA §29): regras puras e textos do batimento,
 * dos jobs falhados, dos backups e da retenção. Código puro (servidor e navegador), sem banco,
 * Redis nem disco: os módulos de `src/server/modules/system` leem e chamam daqui.
 *
 * Equivalentes do Laravel: `SystemHealthcheck` (batimento e alertas), `SystemHeartbeat::isStale`,
 * `AgencySettings` + a view Blade (a seção "Saúde do sistema"), `BackupController` e
 * `BackupDatabase` (nome, lista e retenção) e a retenção de `config/activitylog.php` e do
 * `PublishLog::prunable`.
 */

import { GALLERY_LIMITS } from './galleries';
import { phpNumberFormat } from './metrics';

/**
 * Nome da linha do batimento em `system_heartbeats`: o mesmo do Laravel (`scheduler`). O
 * importador do passo D4 **não** copia a tabela (o batimento é do servidor que está rodando, não
 * dado de negócio): a primeira execução no webapp é "primeira execução", sem alerta.
 */
export const HEARTBEAT_NAME = 'scheduler';

/**
 * Cadência do agendador `batimento` (decisão, §29): a cada 5 min, como a §6 previa (no Laravel,
 * 15 min). O worker é permanente; bater mais vezes deixa o "parado" aparecer mais cedo na tela e
 * no `/api/health` sem mudar o limite.
 */
export const HEARTBEAT_INTERVAL_MINUTES = 5;
export const HEARTBEAT_PATTERN = '*/5 * * * *';

/**
 * Minutos sem batimento a partir dos quais o worker é dado como parado: os 20 do Laravel
 * (`STALE_MINUTES`, `CRON_PARADO_MINUTOS`, `SystemHeartbeat::isStale`). Com o batimento a cada
 * 5 min, cabem três batidas perdidas (fila `default` ocupada, reinício do worker) antes do aviso.
 */
export const WORKER_STALE_MINUTES = 20;

/** Contas do alerta "tokens vencendo": validade em até 3 dias, só `connected` (Laravel). */
export const TOKEN_ALERT_DAYS = 3;
/** Contas da lista "Tokens que vencem em 7 dias" de Configurações (só `connected`, Laravel). */
export const TOKEN_PANEL_DAYS = 7;
/** "Últimos jobs falhados": os 10 mais recentes, de todas as filas (Laravel). */
export const FAILED_JOBS_LIST_LIMIT = 10;
/** Tamanho máximo do resumo do erro na tela (a primeira linha, cortada aqui; §29). */
export const FAILED_JOB_ERROR_MAX = 200;
/** Lista de backups: os 14 mais novos (Laravel; o serviço `backup` guarda 14 dias). */
export const BACKUP_LIST_LIMIT = 14;
/** Último backup com mais de 36 h aparece em vermelho com aviso (Laravel, CLIENTES-066). */
export const BACKUP_STALE_HOURS = 36;
/** Log de publicação (`publish_logs`) com mais de 90 dias sai (`PublishLog::prunable`). */
export const PUBLISH_LOG_RETENTION_DAYS = 90;
/** Auditoria (`activity_log`) com mais de 365 dias sai (`config/activitylog.php`). */
export const AUDIT_RETENTION_DAYS = 365;
/** Pedidos de PDF falhos com mais de 7 dias saem (o expurgo opcional da §28). */
export const FAILED_REPORT_REQUEST_RETENTION_DAYS = 7;
/** Linhas apagadas por comando na retenção: lotes pequenos, sem trava longa nem transação gigante. */
export const RETENTION_BATCH_SIZE = 1_000;
/** Lotes por execução (no máximo 1 milhão de linhas por tabela a cada disparo diário). */
export const RETENTION_MAX_BATCHES = 1_000;

/**
 * Espaço em disco do volume do `STORAGE_PATH` (Fase 2, ESPEC A.17): a linha da Saúde fica amarela
 * a partir de 80% usado e vermelha a partir de 90%; a partir de 90% o batimento manda o alerta
 * `espaco_em_disco` aos owners (com a mesma trava de 12 h dos outros alertas).
 */
export const DISK_WARN_PERCENT = 80;
export const DISK_ALERT_PERCENT = 90;

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;

/**
 * `SystemHeartbeat::isStale`: sem batimento (nulo) ou com o último há mais de `minutes` minutos.
 * Exatamente no limite ainda não está parado (`lessThan`).
 */
export function isHeartbeatStale(
  lastRunAt: Date | null,
  now: Date,
  minutes: number = WORKER_STALE_MINUTES,
): boolean {
  return lastRunAt === null || lastRunAt.getTime() < now.getTime() - minutes * MINUTE_MS;
}

/** Corte da retenção: linhas com `created_at` **antes** disto saem (o `<` do Laravel). */
export function retentionCutoff(now: Date, days: number): Date {
  return new Date(now.getTime() - days * DAY_MS);
}

/**
 * Nome do arquivo do serviço `backup` (`docker/backup.sh`): `recjota-AAAAMMDD-HHMMSS.sql.gz`, em
 * UTC. É a allowlist estrita do download (no Laravel, `banco-AAAA-MM-DD-HHMMSS.sql.gz`): nada de
 * barra, ponto a mais, espaço ou caractere fora do formato.
 */
export const BACKUP_FILENAME = /^recjota-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})\.sql\.gz$/;

/**
 * Lê o nome do backup: o instante UTC do nome, ou `null` se não casa a allowlist ou a data não
 * existe (mês 13, 31 de fevereiro, 24 h). Texto que não é string também é `null`.
 */
export function parseBackupFilename(name: unknown): { name: string; stampedAt: Date } | null {
  if (typeof name !== 'string' || name.length > 64) {
    return null;
  }
  const match = BACKUP_FILENAME.exec(name);
  if (match === null) {
    return null;
  }
  const [year, month, day, hour, minute, second] = match.slice(1).map(Number) as [
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  const stampedAt = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (
    stampedAt.getUTCFullYear() !== year ||
    stampedAt.getUTCMonth() !== month - 1 ||
    stampedAt.getUTCDate() !== day ||
    stampedAt.getUTCHours() !== hour ||
    stampedAt.getUTCMinutes() !== minute ||
    stampedAt.getUTCSeconds() !== second
  ) {
    return null;
  }
  return { name, stampedAt };
}

/**
 * Tamanho na lista: `number_format($bytes / 1024, 0, ',', '.')` do Blade + " KB" (sem casas,
 * milhar com ponto; abaixo de 512 bytes aparece "0 KB", como no Laravel, CLIENTES-205).
 */
export function backupSizeLabel(bytes: number): string {
  return `${phpNumberFormat(bytes / 1024, 0)} KB`;
}

/** O último backup passou das 36 h (ou não há horário): aviso em vermelho. */
export function isBackupStale(modifiedAt: Date, now: Date): boolean {
  return modifiedAt.getTime() < now.getTime() - BACKUP_STALE_HOURS * 3_600_000;
}

/** "vence em {n} dia(s)" do Blade: nunca negativo (`max(0, dias)`). */
export function tokenDueLabel(days: number | null): string {
  return `vence em ${Math.max(0, days ?? 0)} dia(s)`;
}

/**
 * Referência de um job falho na tela e no "Tentar de novo": `{fila}:{id do job}`. O id do BullMQ
 * pode ter `:` (jobs dos agendadores, `repeat:…`): só o primeiro `:` separa a fila.
 */
export function failedJobRef(queue: string, jobId: string): string {
  return `${queue}:${jobId}`;
}

export function parseFailedJobRef(
  ref: string,
  queues: readonly string[],
): { queue: string; jobId: string } | null {
  const at = ref.indexOf(':');
  if (at <= 0) {
    return null;
  }
  const queue = ref.slice(0, at);
  const jobId = ref.slice(at + 1);
  if (!queues.includes(queue) || !/^[A-Za-z0-9:_.-]{1,200}$/.test(jobId)) {
    return null;
  }
  return { queue, jobId };
}

/** Textos da seção "Saúde do sistema" (o Blade, adaptado ao worker e ao compose da VPS). */
export const SYSTEM_HEALTH_TEXT = Object.freeze({
  title: 'Saúde do sistema',
  subtitle: 'O que o worker, a fila e as integrações estão fazendo agora.',
  heartbeatLabel: 'Último batimento do worker',
  heartbeatNever: 'nunca',
  heartbeatNeverHint: 'o agendador nunca rodou',
  failedLabel: 'Jobs falhados',
  failedHint: 'na lista de falhados da fila',
  tokensLabel: 'Tokens vencendo',
  tokensHint: `nos próximos ${TOKEN_PANEL_DAYS} dias`,
  queueLabel: 'Fila',
  queueHint: 'jobs aguardando o worker',
  queueUnavailableHint: 'a fila não respondeu agora',
  workerStoppedTitle: `O worker não bate há mais de ${WORKER_STALE_MINUTES} minutos.`,
  workerStoppedText:
    'Sem ele nada é publicado, renovado ou enviado. Confira no servidor se o serviço worker está no ar ("docker compose ps worker") e o que ele registrou ("docker compose logs worker"). Os e-mails de alerta também dependem dele: só saem quando ele volta.',
  /** Nunca bateu (instalação nova, worker ainda subindo): aviso próprio, sem "há mais de 20 minutos". */
  workerNeverTitle: 'O worker ainda não registrou nenhum batimento.',
  workerNeverText:
    'Ele bate assim que sobe e depois a cada 5 minutos. Se este aviso continuar depois de alguns minutos, confira no servidor se o serviço worker está no ar ("docker compose ps worker") e o que ele registrou ("docker compose logs worker"): sem ele nada é publicado, renovado ou enviado.',
  /**
   * A publicação suspensa pela lista do `cli posts:before-restore` (ARQUITETURA §32): pendente (o
   * banco voltou e o `posts:after-restore` não rodou) ou ilegível. Aviso vermelho, com o comando.
   */
  publishingSuspendedTitle: 'A publicação está suspensa: nenhum post sai pelo worker.',
  publishingPendingText: (point: string) =>
    `O banco voltou (restauração ou recomeço da importação) e a lista do posts:before-restore (${point}) ainda não foi aplicada. No servidor, pare o worker ("docker compose stop worker") e rode o comando abaixo; ele diz o que fazer em seguida (DEPLOY.md, 8.4). Só se o banco não voltou, descarte a lista com "posts:before-restore --descartar".`,
  publishingInvalidText:
    'A lista do posts:before-restore guardada no servidor está ilegível: não dá para saber o que ela protege. No servidor, rode o comando abaixo: ele diz o que fazer (DEPLOY.md, 8.4).',
  tokensTitle: `Tokens que vencem em ${TOKEN_PANEL_DAYS} dias`,
  tokensLink: 'Abrir saúde das integrações',
  failedTitle: 'Últimos jobs falhados',
  failedEmpty:
    'Nenhum job falhado. Quando um falhar, o erro aparece aqui com o botão para reenfileirar.',
  failedUnavailable:
    'Não foi possível ler a fila agora (o Redis não respondeu). Confira se o serviço redis está no ar ("docker compose ps redis") e recarregue a página.',
  retry: 'Tentar de novo',
  backupsTitle: 'Backups do banco',
  backupsEmpty:
    'Nenhum backup ainda: o primeiro sai às 02:30 UTC e o sistema guarda os últimos 14 dias. Para gerar um agora, rode no servidor "docker compose exec backup backup.sh once". Baixe uma cópia por semana para fora do servidor.',
  backupsAdvice:
    'Baixe uma cópia por semana para fora do servidor: o backup fica no mesmo disco do sistema.',
  backupsMissing:
    'A pasta dos backups (BACKUP_PATH) não existe neste servidor. Confira se o volume "backups" está montado no serviço web do docker-compose.yml; o serviço backup grava lá todo dia às 02:30 UTC.',
  backupDownload: 'Baixar',
  /** Mensagem do 404 do download (a do `BackupController`). */
  backupNotFound: 'Este backup não existe mais no servidor.',
  backupNotFoundTodo:
    'Volte a Configurações e escolha um backup da lista: o serviço de backup guarda só os últimos 14 dias.',
  /** O "Tentar de novo" num job que já não está falho (o texto do `RetryFailedJob`). */
  retryGone: 'Este job já saiu da lista de falhados — talvez outra pessoa o tenha reenfileirado.',
  retryInvalid: 'Job não encontrado. Recarregue a página para ver a lista atual.',
  retryRateLimited: (wait: string) =>
    `Muitas tentativas de reenfileirar em pouco tempo. Aguarde ${wait} e tente de novo.`,
} as const);

/** "{n} backup(s) guardado(s) no servidor." */
export function backupCountLabel(count: number): string {
  return `${count} backup(s) guardado(s) no servidor.`;
}

/** "Último backup {data}." ou, com mais de 36 h, o aviso em vermelho (Blade, adaptado). */
export function lastBackupLabel(formatted: string, stale: boolean): string {
  return stale
    ? `Último backup ${formatted} — há mais de um dia; confira se o serviço backup está rodando ("docker compose ps backup" e "docker compose logs backup").`
    : `Último backup ${formatted}.`;
}

/** A pasta de backups existe mas não deu para ler (permissão, disco lento, outro erro). */
export function backupsUnreadableLabel(reason: string): string {
  return `Não foi possível ler a pasta dos backups agora (${reason}). Confira a permissão de leitura do volume "backups" no serviço web e recarregue a página.`;
}

/** Sucesso do "Tentar de novo" (o Laravel devolvia a saída do `queue:retry` em inglês). */
export function retryQueuedMessage(name: string, queue: string, jobId: string): string {
  return `Job ${name} (${jobId}) devolvido à fila ${queue}. O worker o processa em instantes; se falhar de novo, ele volta para esta lista.`;
}

/**
 * "Tentar de novo" num PDF mensal cujo pedido já foi resolvido em outro lugar (outro "Gerar PDF",
 * cliente que saiu): o job volta à fila só para sair da lista; não gera de novo.
 */
export function retryReportResolvedMessage(name: string, queue: string, jobId: string): string {
  return `Job ${name} (${jobId}) devolvido à fila ${queue}, mas o PDF desse mês já foi pedido de novo ou não é mais necessário: ele só sai desta lista. Acompanhe o PDF em Relatórios ("Gerar PDF" pede outro).`;
}

/** "Tentar de novo" num .zip de galeria cuja liberação mudou (ou que já tem outro .zip ativo). */
export function retryZipResolvedMessage(name: string, queue: string, jobId: string): string {
  return `Job ${name} (${jobId}) devolvido à fila ${queue}, mas as fotos foram liberadas de novo ou já há outro .zip desta liberação: ele só sai desta lista. O .zip novo sai quando alguém tocar em "Baixar todas" na galeria.`;
}

/** Linha "{data} · fila {fila}" do job falho (Blade). */
export function failedJobMeta(formatted: string, queue: string): string {
  return `${formatted} · fila ${queue}`;
}

/**
 * Uso do volume (o que o `df` mostra): usado = blocos - livres; o total é o usado mais o que
 * ainda cabe para o sistema (`bavail`, sem a reserva do root, que o sistema não usa).
 */
export interface DiskUsage {
  usedBytes: number;
  totalBytes: number;
  freeBytes: number;
}

/** O `statfs` em bytes; `null` se os números não fazem sentido (volume sem blocos). */
export function diskUsageFromStatfs(info: {
  blocks: number | bigint;
  bfree: number | bigint;
  bavail: number | bigint;
  bsize: number | bigint;
}): DiskUsage | null {
  const size = Number(info.bsize);
  const used = (Number(info.blocks) - Number(info.bfree)) * size;
  const free = Number(info.bavail) * size;
  const total = used + free;
  if (!Number.isFinite(total) || total <= 0 || used < 0 || free < 0) {
    return null;
  }
  return { usedBytes: used, totalBytes: total, freeBytes: free };
}

/** Porcentagem usada, arredondada para baixo (o mesmo número decide a cor e aparece na tela). */
export function diskUsedPercent(usage: DiskUsage): number {
  return Math.min(100, Math.floor((usage.usedBytes * 100) / usage.totalBytes));
}

export type DiskTone = 'good' | 'warn' | 'alert';

/** Verde abaixo de 80%, amarelo de 80% a 89%, vermelho a partir de 90%. */
export function diskTone(percent: number): DiskTone {
  return percent >= DISK_ALERT_PERCENT ? 'alert' : percent >= DISK_WARN_PERCENT ? 'warn' : 'good';
}

/** "12,3 GB" (base 1024, uma casa, vírgula decimal). */
export function gigabytesLabel(bytes: number): string {
  return `${phpNumberFormat(bytes / 1_073_741_824, 1)} GB`;
}

/** "412,5 MB" (base 1024, uma casa). */
export function zipMegabytesLabel(bytes: number): string {
  return `${phpNumberFormat(bytes / 1_048_576, 1)} MB`;
}

/** "{usado} usados de {total}" (a dica do cartão "Espaço em disco"). */
export function diskUsageHint(usage: DiskUsage): string {
  return `${gigabytesLabel(usage.usedBytes)} usados de ${gigabytesLabel(usage.totalBytes)}`;
}

/** "Prévias aguardando há mais de 15 min: N" (ESPEC A.17). */
export function stuckProofsLabel(count: number): string {
  return `Prévias aguardando há mais de ${GALLERY_LIMITS.proofStuckMinutes} min: ${count}`;
}

/** "Arquivos .zip guardados: N (X MB)" (ESPEC A.17). */
export function storedZipsLabel(count: number, bytes: number): string {
  return `Arquivos .zip guardados: ${count} (${zipMegabytesLabel(bytes)})`;
}

/** Textos das linhas "Galerias" e "Espaço em disco" (Fase 2, ESPEC A.17). */
export const GALLERY_HEALTH_TEXT = Object.freeze({
  galleriesTitle: 'Galerias',
  galleriesUnavailable:
    'Não foi possível ler as galerias agora (o banco não respondeu a tempo). Recarregue a página em instantes.',
  stuckProofsAdvice:
    'O worker gera as prévias na fila galleries e a rotina das galerias as devolve à fila a cada hora. Se o número não baixar, confira o worker no servidor ("docker compose logs worker").',
  diskLabel: 'Espaço em disco',
  diskUnavailableHint: 'não foi possível ler o volume dos arquivos (STORAGE_PATH) agora',
  diskFullTitle: (percent: number) => `O disco do servidor está ${percent}% cheio.`,
  diskFullText:
    'Com o disco cheio, envios de fotos, prévias das galerias, arquivos .zip e backups falham. No servidor, apague backups antigos que já foram baixados para fora, encerre as galerias já entregues (as prévias saem 90 dias depois do encerramento) ou aumente o disco da VPS.',
} as const);
