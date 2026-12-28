import 'server-only';

/**
 * Relatório da importação do Laravel (ARQUITETURA §31): por tabela, quantas linhas foram lidas,
 * importadas e puladas (com o motivo); os avisos (valores corrigidos, arquivos que faltam) e os
 * erros que impedem a gravação. **Só contagens, nomes de tabela e coluna, ids e ULIDs e nomes de
 * classe dos jobs do Laravel**: nada de nome, e-mail, texto, caminho de arquivo, token, hash ou
 * chave — o relatório vai para o terminal e pode ir parar num chamado.
 */

/** Ids listados por aviso; o resto vira "e mais N". */
export const REPORT_MAX_IDS = 20;

export type ImportMode = 'import' | 'simulate' | 'files-only';

/**
 * A fila do Laravel (tabela `jobs`) que não rodou, por tipo: o `displayName` do payload sem o
 * namespace (`PostAwaitingApproval`, `UserInvited`…). O webapp não a importa (o BullMQ não tem
 * equivalente) e o que estava nela nunca sai: o pedido de aprovação com o link, o convite com o
 * link de cadastro (o token em claro só existe no payload; o banco guarda o hash).
 */
export interface LaravelQueueSummary {
  total: number;
  byJob: Map<string, number>;
}

/**
 * O que era cada job do Laravel na fila e o que fazer depois da troca (os rótulos são os da tela;
 * MANUAL.md, seções 9 e 14). Job sem entrada aqui (ou com o payload ilegível): "desconhecido".
 */
export const LARAVEL_QUEUED_JOBS: Readonly<Record<string, string>> = Object.freeze({
  PostAwaitingApproval:
    'pedido de aprovação ao cliente, com o link — não saiu: depois da troca, na página de cada post "Aguardando cliente", use "Reenviar link" na seção "Aprovação" (ou "Reemitir" em "Links enviados")',
  ApprovalDeadlineApproaching:
    'lembrete do prazo ao aprovador — não saiu: se o pedido ainda vale, use "Reemitir" em "Links enviados", na página do post',
  UserInvited:
    'convite com o link de cadastro — não saiu: depois da troca, use "Reenviar" em Configurações › "Convites pendentes" (equipe) e em "Convites pendentes deste cliente", na página do cliente',
  ApprovalDecided: 'aviso à equipe da decisão do cliente — só aviso: a decisão já está no post',
  PostPublished: 'aviso de post publicado — só aviso: o resultado está na página do post',
  PostPublishFailed: 'aviso de falha na publicação — só aviso: o motivo está na página do post',
  PostRescheduledByQuota:
    'aviso de post adiado pela cota do Instagram — só aviso: a data nova está na página do post',
  SocialAccountExpired:
    'aviso de conta do Instagram a reconectar — só aviso: a conta aparece em "Integrações"',
  CloudConnectionExpired:
    'aviso de conexão da nuvem a refazer — só aviso: a conexão aparece na página do cliente',
  MonthlyReportReady:
    'aviso de relatório mensal pronto — só aviso: o PDF está nos relatórios do cliente',
  SystemAlert: 'alerta do sistema ao proprietário — só aviso',
  CreateContainerJob:
    'etapa de publicação — o worker novo retoma o post que ficou "Publicando" ou vencido',
  CheckContainerStatusJob:
    'etapa de publicação — o worker novo retoma o post que ficou "Publicando" ou vencido',
  PublishContainerJob:
    'etapa de publicação — o worker novo retoma o post que ficou "Publicando" ou vencido',
  SyncAccountMetricsJob: 'coleta de métricas — o worker novo coleta de novo na rotina diária',
  SyncPostMetricsJob: 'coleta de métricas — o worker novo coleta de novo na rotina diária',
  GenerateMonthlyReportJob:
    'relatório mensal em PDF que não foi gerado — gere de novo com "Gerar PDF" nos relatórios do cliente',
  ProcessInstagramWebhookJob: 'aviso do Instagram (webhook) — nada a refazer',
});

const QUEUED_JOB_HELP = new Map(Object.entries(LARAVEL_QUEUED_JOBS));
const UNKNOWN_QUEUED_JOB = 'job que o importador não reconhece — se era um e-mail, ele não saiu';

/**
 * Post aprovado ou agendado com a aprovação de outra versão (no Laravel, o reagendamento pelo
 * calendário criava versão nova sem levar a aprovação, INSTAGRAM-228): o despachante não o publica
 * até o cliente aprovar a versão atual, e nada na tela avisava.
 */
export const APPROVAL_OTHER_VERSION_WARNING =
  'aprovado ou agendado com a aprovação de outra versão (mudou depois de aprovado, no Laravel): não sai até o cliente aprovar a versão atual. Depois da troca, abra cada um (/painel/posts/<ULID>), ajuste em "Editar post" o que o cliente precisa ver e salve (o post volta para "Aguardando cliente" com a versão nova; salvar sem mudar nada não cria versão) e use "Reenviar link" na seção "Aprovação"; ou cancele o post';

export interface IssueSink {
  warn(table: string, code: string, message: string, id?: number | string | null): void;
  error(table: string, code: string, message: string, id?: number | string | null): void;
}

interface Issue {
  table: string;
  message: string;
  count: number;
  ids: Array<number | string>;
}

interface TableStats {
  read: number;
  imported: number;
  skipped: Map<string, number>;
}

export interface FileStats {
  /** Copiados agora. */
  copied: number;
  /** Já estavam no destino, iguais (retomada). */
  alreadyPresent: number;
  /** `--simular`: existem na pasta do Laravel e podem ser copiados. */
  found: number;
  missing: number;
  refused: number;
  /** Destino com um arquivo diferente (mantido). */
  conflict: number;
  failed: number;
  /** Mídias que ficaram `pending` para o worker gerar a miniatura. */
  pendingDerivatives: number;
  /**
   * Mídias excluídas no Laravel (`deleted_at`) com caminho de arquivo: o `DeleteMediaAsset` do
   * Laravel apaga os arquivos antes do soft delete, então eles não são procurados nem copiados
   * (contá-los como "faltando" esconderia os que faltam de verdade).
   */
  deletedMedia: number;
  /** Temporários (`.importacao.part`) de uma cópia interrompida, apagados antes de copiar de novo. */
  partialsRemoved: number;
}

export class ImportReport implements IssueSink {
  readonly tables = new Map<string, TableStats>();
  readonly notImported = new Map<string, { rows: number | null; reason: string }>();
  readonly warnings = new Map<string, Issue>();
  readonly errors = new Map<string, Issue>();
  readonly files: FileStats = {
    copied: 0,
    alreadyPresent: 0,
    found: 0,
    missing: 0,
    refused: 0,
    conflict: 0,
    failed: 0,
    pendingDerivatives: 0,
    deletedMedia: 0,
    partialsRemoved: 0,
  };
  readonly fileIssues = new Map<string, Issue>();
  outcome: 'ok' | 'failed' = 'ok';
  /** O que aconteceu e o que fazer (falha). */
  failure: string | null = null;
  /** Linhas finais (o que foi feito com os dados e o próximo passo). */
  readonly notes: string[] = [];
  /** Fuso da sessão de leitura do MySQL (`LARAVEL_DB_TIME_ZONE`), para o operador conferir. */
  sourceTimeZone: string | null = null;
  /** A fila do Laravel que não rodou (`null` sem a tabela `jobs` ou sem nada nela). */
  laravelQueue: LaravelQueueSummary | null = null;

  constructor(readonly mode: ImportMode) {}

  private stats(table: string): TableStats {
    let stats = this.tables.get(table);
    if (stats === undefined) {
      stats = { read: 0, imported: 0, skipped: new Map() };
      this.tables.set(table, stats);
    }
    return stats;
  }

  read(table: string, count = 1): void {
    this.stats(table).read += count;
  }

  imported(table: string, count = 1): void {
    this.stats(table).imported += count;
  }

  skipped(table: string, reason: string, count = 1): void {
    const stats = this.stats(table);
    stats.skipped.set(reason, (stats.skipped.get(reason) ?? 0) + count);
  }

  /** Tabela do Laravel que não entra no webapp (só do framework, recriada ou sem equivalente). */
  notImportedTable(table: string, rows: number | null, reason: string): void {
    this.notImported.set(table, { rows, reason });
  }

  private add(
    target: Map<string, Issue>,
    table: string,
    code: string,
    message: string,
    id?: number | string | null,
  ) {
    const key = `${table}|${code}`;
    let issue = target.get(key);
    if (issue === undefined) {
      issue = { table, message, count: 0, ids: [] };
      target.set(key, issue);
    }
    issue.count += 1;
    if (id !== undefined && id !== null && issue.ids.length < REPORT_MAX_IDS) {
      issue.ids.push(id);
    }
  }

  warn(table: string, code: string, message: string, id?: number | string | null): void {
    this.add(this.warnings, table, code, message, id);
  }

  error(table: string, code: string, message: string, id?: number | string | null): void {
    this.add(this.errors, table, code, message, id);
  }

  fileIssue(code: string, message: string, ref: string): void {
    this.add(this.fileIssues, 'arquivos', code, message, ref);
  }

  hasErrors(): boolean {
    return this.errors.size > 0;
  }

  fail(message: string): void {
    this.outcome = 'failed';
    this.failure = message;
  }
}

function idList(issue: Issue): string {
  if (issue.ids.length === 0) {
    return '';
  }
  const rest = issue.count - issue.ids.length;
  return ` (${issue.ids.map((id) => (typeof id === 'number' ? `#${id}` : id)).join(', ')}${rest > 0 ? ` e mais ${rest}` : ''})`;
}

function issueLines(issues: Map<string, Issue>, unit = 'linha(s)'): string[] {
  return [...issues.values()].map(
    (issue) => `  - ${issue.table}: ${issue.message} — ${issue.count} ${unit}${idList(issue)}`,
  );
}

const MODE_LABEL: Record<ImportMode, string> = {
  import: 'importação (grava no banco do webapp e copia os arquivos)',
  simulate: 'simulação (--simular: lê e confere tudo, não grava nada nem copia arquivo)',
  'files-only': 'só arquivos (--so-arquivos: copia os arquivos de uma importação já gravada)',
};

/** O relatório em texto (pt-BR), para o terminal. */
export function formatImportReport(report: ImportReport): string {
  const lines: string[] = [];
  lines.push('Importação do Laravel — relatório');
  lines.push(`Modo: ${MODE_LABEL[report.mode]}`);
  if (report.sourceTimeZone !== null) {
    lines.push(
      `Fuso da sessão do MySQL (LARAVEL_DB_TIME_ZONE): ${report.sourceTimeZone} — as datas TIMESTAMP do Laravel são lidas neste fuso; ele tem de ser o fuso das sessões do MySQL de produção (SELECT @@global.time_zone, @@system_time_zone, TIMEDIFF(NOW(), UTC_TIMESTAMP()) no phpMyAdmin do Laravel).`,
    );
  }
  if (report.tables.size > 0) {
    lines.push('');
    lines.push('Tabelas (lidas → importadas; puladas com o motivo):');
    for (const [table, stats] of report.tables) {
      const skipped = [...stats.skipped.entries()]
        .map(([reason, count]) => `${count} ${reason}`)
        .join('; ');
      const verb =
        report.mode === 'simulate'
          ? 'importaria(m)'
          : report.outcome === 'failed'
            ? 'válida(s) (nada gravado)'
            : 'importada(s)';
      lines.push(
        `  - ${table}: ${stats.read} lida(s), ${stats.imported} ${verb}${skipped === '' ? '' : `, puladas: ${skipped}`}`,
      );
    }
  }
  const queue = report.laravelQueue;
  if (report.notImported.size > 0) {
    lines.push('');
    lines.push('Tabelas do Laravel que não entram no webapp:');
    for (const [table, info] of report.notImported) {
      if (table === 'jobs' && queue !== null) {
        lines.push(`  - jobs (${queue.total} linha(s)): fila do Laravel — veja abaixo.`);
        continue;
      }
      lines.push(
        `  - ${table}${info.rows === null ? '' : ` (${info.rows} linha(s))`}: ${info.reason}`,
      );
    }
  }
  if (queue !== null) {
    lines.push('');
    lines.push(
      `Fila do Laravel não processada: ${queue.total} job(s) que nunca rodaram. O webapp não traz a fila do Laravel: os e-mails dela não saíram e não saem.`,
    );
    for (const [job, count] of [...queue.byJob.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      lines.push(`  - ${job}: ${count} — ${QUEUED_JOB_HELP.get(job) ?? UNKNOWN_QUEUED_JOB}.`);
    }
    lines.push(
      '  O certo é esvaziar a fila no Laravel antes de exportar o banco (DEPLOY.md 6.3: "Processar a fila agora" e a trava com SELECT COUNT(*) FROM jobs; dando 0). Se não der mais, refaça depois da troca o que está acima.',
    );
  }
  const f = report.files;
  const fileTotal =
    f.copied + f.alreadyPresent + f.found + f.missing + f.refused + f.conflict + f.failed;
  if (fileTotal > 0) {
    lines.push('');
    lines.push(
      report.mode === 'simulate'
        ? `Arquivos (conferidos na pasta do Laravel): ${f.found} encontrado(s), ${f.missing} faltando, ${f.refused} recusado(s), ${f.failed} ilegível(is).`
        : `Arquivos: ${f.copied} copiado(s), ${f.alreadyPresent} já presente(s) e iguais, ${f.missing} faltando no Laravel, ${f.refused} recusado(s), ${f.conflict} diferente(s) no destino (mantido), ${f.failed} com falha na cópia.`,
    );
  }
  if (f.deletedMedia > 0) {
    lines.push(
      `Mídias excluídas no Laravel: ${f.deletedMedia} (os arquivos não são procurados nem copiados: o Laravel os apaga ao excluir a mídia).`,
    );
  }
  if (f.partialsRemoved > 0) {
    lines.push(
      `Temporários de uma cópia interrompida apagados: ${f.partialsRemoved} (.importacao.part ao lado do destino).`,
    );
  }
  if (f.pendingDerivatives > 0) {
    lines.push(
      `Miniaturas: ${f.pendingDerivatives} mídia(s) ficaram para o worker gerar (depois de ligar o worker: cli media:derivatives).`,
    );
  }
  if (report.fileIssues.size > 0) {
    lines.push(...issueLines(report.fileIssues, 'arquivo(s)'));
  }
  if (report.warnings.size > 0) {
    lines.push('');
    lines.push('Avisos:');
    lines.push(...issueLines(report.warnings));
  }
  if (report.errors.size > 0) {
    lines.push('');
    lines.push('Erros (impedem a gravação):');
    lines.push(...issueLines(report.errors));
  }
  lines.push('');
  if (report.outcome === 'ok') {
    lines.push(
      report.mode === 'simulate'
        ? 'Resultado: simulação sem erros. Nada foi gravado. Rode de novo sem --simular para importar.'
        : 'Resultado: importação concluída.',
    );
  } else {
    lines.push(`Resultado: FALHOU. ${report.failure ?? ''}`.trim());
  }
  lines.push(...report.notes);
  return lines.join('\n');
}
