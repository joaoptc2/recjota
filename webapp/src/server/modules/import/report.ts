import 'server-only';

/**
 * Relatório da importação do Laravel (ARQUITETURA §31): por tabela, quantas linhas foram lidas,
 * importadas e puladas (com o motivo); os avisos (valores corrigidos, arquivos que faltam) e os
 * erros que impedem a gravação. **Só contagens, nomes de tabela e coluna e ids**: nada de nome,
 * e-mail, texto, caminho de arquivo, token, hash ou chave — o relatório vai para o terminal e
 * pode ir parar num chamado.
 */

/** Ids listados por aviso; o resto vira "e mais N". */
export const REPORT_MAX_IDS = 20;

export type ImportMode = 'import' | 'simulate' | 'files-only';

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
  copied: number;
  alreadyPresent: number;
  missing: number;
  refused: number;
  failed: number;
  derivativesQueued: number;
}

export class ImportReport implements IssueSink {
  readonly tables = new Map<string, TableStats>();
  readonly notImported = new Map<string, { rows: number | null; reason: string }>();
  readonly warnings = new Map<string, Issue>();
  readonly errors = new Map<string, Issue>();
  readonly files: FileStats = {
    copied: 0,
    alreadyPresent: 0,
    missing: 0,
    refused: 0,
    failed: 0,
    derivativesQueued: 0,
  };
  readonly fileIssues = new Map<string, Issue>();
  outcome: 'ok' | 'failed' = 'ok';
  /** O que aconteceu e o que fazer (falha). */
  failure: string | null = null;
  /** Linhas finais (o que foi feito com os dados e o próximo passo). */
  readonly notes: string[] = [];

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

function issueLines(issues: Map<string, Issue>): string[] {
  return [...issues.values()].map(
    (issue) => `  - ${issue.table}: ${issue.message} — ${issue.count} linha(s)${idList(issue)}`,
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
  if (report.tables.size > 0) {
    lines.push('');
    lines.push('Tabelas (lidas → importadas; puladas com o motivo):');
    for (const [table, stats] of report.tables) {
      const skipped = [...stats.skipped.entries()]
        .map(([reason, count]) => `${count} ${reason}`)
        .join('; ');
      const verb = report.mode === 'simulate' ? 'importaria' : 'importadas';
      lines.push(
        `  - ${table}: ${stats.read} lida(s), ${stats.imported} ${verb}${skipped === '' ? '' : `, puladas: ${skipped}`}`,
      );
    }
  }
  if (report.notImported.size > 0) {
    lines.push('');
    lines.push('Tabelas do Laravel que não entram no webapp:');
    for (const [table, info] of report.notImported) {
      lines.push(
        `  - ${table}${info.rows === null ? '' : ` (${info.rows} linha(s))`}: ${info.reason}`,
      );
    }
  }
  if (report.mode !== 'simulate' || report.files.missing + report.files.copied > 0) {
    const f = report.files;
    if (f.copied + f.alreadyPresent + f.missing + f.refused + f.failed > 0) {
      lines.push('');
      lines.push(
        `Arquivos: ${f.copied} copiado(s), ${f.alreadyPresent} já presente(s) e iguais, ${f.missing} faltando no Laravel, ${f.refused} recusado(s), ${f.failed} com falha na cópia; ${f.derivativesQueued} miniatura(s) para o worker gerar.`,
      );
    }
  }
  if (report.fileIssues.size > 0) {
    lines.push(...issueLines(report.fileIssues));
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
