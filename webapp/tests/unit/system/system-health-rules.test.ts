import { describe, expect, it } from 'vitest';
import {
  diskSpaceAlert,
  expiringTokensAlert,
  failedJobsAlert,
  SYSTEM_ALERT_KINDS,
  workerStoppedAlert,
} from '@/server/modules/notifications/system';
import { failedJobErrorExcerpt } from '@/server/modules/system/failed-jobs';
import {
  AUDIT_RETENTION_DAYS,
  BACKUP_FILENAME,
  backupSizeLabel,
  DISK_ALERT_PERCENT,
  DISK_WARN_PERCENT,
  diskTone,
  diskUsageFromStatfs,
  diskUsageHint,
  diskUsedPercent,
  failedJobRef,
  HEARTBEAT_NAME,
  HEARTBEAT_PATTERN,
  isBackupStale,
  isHeartbeatStale,
  lastBackupLabel,
  PUBLISH_LOG_RETENTION_DAYS,
  parseBackupFilename,
  parseFailedJobRef,
  retentionCutoff,
  retryQueuedMessage,
  SYSTEM_HEALTH_TEXT,
  storedZipsLabel,
  stuckProofsLabel,
  tokenDueLabel,
  WORKER_STALE_MINUTES,
} from '@/shared/rules/system-health';

const NOW = new Date('2026-12-01T10:30:00.000Z');
const minutesAgo = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000);

describe('batimento: velho/parado (SystemHeartbeat::isStale)', () => {
  it('nome "scheduler" do Laravel, a cada 5 min, parado acima de 20 min', () => {
    expect(HEARTBEAT_NAME).toBe('scheduler');
    expect(HEARTBEAT_PATTERN).toBe('*/5 * * * *');
    expect(WORKER_STALE_MINUTES).toBe(20);
  });

  it('sem batimento é parado; 20 min exatos ainda não; 20 min e 1 ms já', () => {
    expect(isHeartbeatStale(null, NOW)).toBe(true);
    expect(isHeartbeatStale(minutesAgo(5), NOW)).toBe(false);
    expect(isHeartbeatStale(minutesAgo(20), NOW)).toBe(false);
    expect(isHeartbeatStale(new Date(minutesAgo(20).getTime() - 1), NOW)).toBe(true);
    expect(isHeartbeatStale(minutesAgo(45), NOW)).toBe(true);
    // Outro limite (o parâmetro do isStale).
    expect(isHeartbeatStale(minutesAgo(11), NOW, 10)).toBe(true);
  });
});

describe('cortes de retenção', () => {
  it('90 dias do log de publicação e 365 da auditoria; o corte é o instante exato (a linha do limite fica pelo `<`)', () => {
    expect(PUBLISH_LOG_RETENTION_DAYS).toBe(90);
    expect(AUDIT_RETENTION_DAYS).toBe(365);
    expect(retentionCutoff(NOW, 90).toISOString()).toBe('2026-09-02T10:30:00.000Z');
    expect(retentionCutoff(NOW, 365).toISOString()).toBe('2025-12-01T10:30:00.000Z');
  });
});

describe('backup: allowlist e leitura do nome', () => {
  it('aceita só recjota-AAAAMMDD-HHMMSS.sql.gz com data e hora que existem', () => {
    expect(parseBackupFilename('recjota-20261201-023000.sql.gz')).toEqual({
      name: 'recjota-20261201-023000.sql.gz',
      stampedAt: new Date('2026-12-01T02:30:00.000Z'),
    });
    expect(parseBackupFilename('recjota-20240229-235959.sql.gz')?.stampedAt.toISOString()).toBe(
      '2024-02-29T23:59:59.000Z',
    );
  });

  it.each([
    ['../../.env'],
    ['..%2F..%2F.env'],
    ['recjota-20261201-023000.sql.gz/'],
    ['/recjota-20261201-023000.sql.gz'],
    ['recjota-20261201-023000.sql.gz.partial'],
    ['recjota-20261201-023000.sql'],
    ['banco-2026-12-01-023000.sql.gz'],
    ['recjota-2026121-023000.sql.gz'],
    ['recjota-20261301-023000.sql.gz'],
    ['recjota-20230229-023000.sql.gz'],
    ['recjota-20261201-243000.sql.gz'],
    ['recjota-20261201-026000.sql.gz'],
    ['RECJOTA-20261201-023000.SQL.GZ'],
    [' recjota-20261201-023000.sql.gz'],
    ['recjota-20261201-023000.sql.gz\u0000'],
    ['recjota-20261201-023000\nsql.gz'],
    [''],
  ])('recusa %j', (name) => {
    expect(parseBackupFilename(name)).toBeNull();
    expect(BACKUP_FILENAME.test(name) && parseBackupFilename(name) !== null).toBe(false);
  });

  it('recusa o que não é texto', () => {
    expect(parseBackupFilename(undefined)).toBeNull();
    expect(parseBackupFilename(42)).toBeNull();
    expect(parseBackupFilename(['recjota-20261201-023000.sql.gz'])).toBeNull();
  });

  it('tamanho em KB sem casas e milhar com ponto (number_format do Blade); abaixo de 512 bytes, 0 KB', () => {
    expect(backupSizeLabel(0)).toBe('0 KB');
    expect(backupSizeLabel(511)).toBe('0 KB');
    expect(backupSizeLabel(512)).toBe('1 KB');
    expect(backupSizeLabel(1536)).toBe('2 KB');
    expect(backupSizeLabel(5_242_880)).toBe('5.120 KB');
  });

  it('último backup velho acima de 36 h, com o aviso em vermelho do Blade adaptado ao compose', () => {
    expect(isBackupStale(new Date(NOW.getTime() - 36 * 3_600_000), NOW)).toBe(false);
    expect(isBackupStale(new Date(NOW.getTime() - 36 * 3_600_000 - 1), NOW)).toBe(true);
    expect(lastBackupLabel('01/12/2026 02:30', false)).toBe('Último backup 01/12/2026 02:30.');
    const stale = lastBackupLabel('28/11/2026 02:30', true);
    expect(stale).toContain('Último backup 28/11/2026 02:30 — há mais de um dia;');
    expect(stale).toContain('docker compose ps backup');
  });
});

describe('jobs falhados: referência e textos', () => {
  const queues = ['publishing', 'metrics', 'mail', 'default', 'reports', 'system'] as const;

  it('referência {fila}:{id}; id do agendador com ":" é lido inteiro', () => {
    expect(failedJobRef('mail', '57')).toBe('mail:57');
    expect(parseFailedJobRef('mail:57', queues)).toEqual({ queue: 'mail', jobId: '57' });
    expect(parseFailedJobRef('system:repeat:batimento:1764585000000', queues)).toEqual({
      queue: 'system',
      jobId: 'repeat:batimento:1764585000000',
    });
    for (const bad of ['outra:1', 'mail:', ':1', 'mail', 'mail:1 2', 'mail:../x', 'mail:a\u0000']) {
      expect(parseFailedJobRef(bad, queues), bad).toBeNull();
    }
  });

  it('a mensagem de sucesso tem o id (CLIENTES-228) e não fala de cron', () => {
    const text = retryQueuedMessage('create-container', 'publishing', '123');
    expect(text).toContain('123');
    expect(text).toContain('publishing');
    expect(text).not.toMatch(/cron/i);
    expect(SYSTEM_HEALTH_TEXT.retryGone).toBe(
      'Este job já saiu da lista de falhados — talvez outra pessoa o tenha reenfileirado.',
    );
  });

  it('"vence em {n} dia(s)" nunca negativo', () => {
    expect(tokenDueLabel(2)).toBe('vence em 2 dia(s)');
    expect(tokenDueLabel(0)).toBe('vence em 0 dia(s)');
    expect(tokenDueLabel(-3)).toBe('vence em 0 dia(s)');
  });

  it('textos da tela sem hPanel, cron.sh nem /manutencao (adaptados ao worker e ao compose)', () => {
    const all = (Object.values(SYSTEM_HEALTH_TEXT) as unknown[])
      .filter((value): value is string => typeof value === 'string')
      .join('\n');
    expect(all).not.toMatch(/hPanel|cron\.sh|cron\.php|\/manutencao/);
    expect(SYSTEM_HEALTH_TEXT.workerStoppedTitle).toBe('O worker não bate há mais de 20 minutos.');
    expect(SYSTEM_HEALTH_TEXT.backupsEmpty).toContain('o primeiro sai às 02:30 UTC');
    expect(SYSTEM_HEALTH_TEXT.backupsEmpty).toContain('docker compose exec backup backup.sh once');
  });
});

describe('limpeza da mensagem de erro do job (sem segredo, sem payload, cortada)', () => {
  it('primeira linha, com o nome do erro quando o stack o traz', () => {
    expect(
      failedJobErrorExcerpt({
        failedReason: 'Boom',
        stacktrace: ['RuntimeError: Boom\n    at x (/app/a.js:1:1)'],
      }),
    ).toBe('RuntimeError: Boom');
    expect(failedJobErrorExcerpt({ failedReason: 'linha 1\nlinha 2' })).toBe('linha 1');
    expect(failedJobErrorExcerpt({ failedReason: '', stacktrace: [] })).toBe('sem mensagem');
    expect(failedJobErrorExcerpt({})).toBe('sem mensagem');
  });

  it('mascara tokens em URL, JSON, Bearer, links do sistema, e-mails e sequências opacas longas', () => {
    const token = `IGAA${'x'.repeat(60)}`;
    const text = failedJobErrorExcerpt({
      failedReason: `GET https://graph.instagram.com/me?access_token=${token}&x=1 falhou para ana.souza@cliente.com.br (Bearer abc.def) /aprovar/tokendolink {"refresh_token":"r123"} hash ${'a'.repeat(64)}`,
    });
    expect(text).not.toContain(token);
    expect(text).not.toContain('ana.souza@cliente.com.br');
    expect(text).not.toContain('abc.def');
    expect(text).not.toContain('tokendolink');
    expect(text).not.toContain('r123');
    expect(text).not.toContain('a'.repeat(64));
    expect(text).toContain('[e-mail]');
    expect(text).toContain('[REDACTED]');
  });

  it('erro do banco: só o SQL com os marcadores, nunca a linha dos parâmetros', () => {
    const text = failedJobErrorExcerpt({
      failedReason:
        'Failed query: insert into "sessions" ("token_hash") values ($1)\nparams: segredo-do-token',
    });
    expect(text).toBe('Failed query: insert into "sessions" ("token_hash") values ($1)');
  });

  it('e-mail com o @ codificado em URL, token curto depois de "token", senha/password em qualquer forma e tudo depois de "params:" saem; palavras comuns ("token expirado") ficam', () => {
    expect(failedJobErrorExcerpt({ failedReason: 'Error: falhou para ana%40cliente.com.br' })).toBe(
      'Error: falhou para [e-mail]',
    );
    expect(failedJobErrorExcerpt({ failedReason: 'Error: token IGAAB123456789 inválido' })).toBe(
      'Error: token [REDACTED] inválido',
    );
    expect(failedJobErrorExcerpt({ failedReason: 'Error: senha=hunter2 recusada' })).toBe(
      'Error: senha=[REDACTED] recusada',
    );
    for (const reason of [
      'Error: password: "hunter2" recusada',
      "Error: Senha: 'hunter2' recusada",
      'Error: api_key=hunter2 recusada',
      'Error: PASSWORD=hunter2',
    ]) {
      expect(failedJobErrorExcerpt({ failedReason: reason })).not.toContain('hunter2');
    }
    expect(
      failedJobErrorExcerpt({
        failedReason: 'DrizzleQueryError: Failed query: select 1 params: ana@x.com,segredo',
      }),
    ).toBe('DrizzleQueryError: Failed query: select 1');
    expect(
      failedJobErrorExcerpt({ failedReason: 'Error: token expirado; reconecte a conta' }),
    ).toBe('Error: token expirado; reconecte a conta');
    expect(
      failedJobErrorExcerpt({
        failedReason: 'Failed query: insert into "sessions" ("token_hash") values ($1)',
      }),
    ).toBe('Failed query: insert into "sessions" ("token_hash") values ($1)');
  });

  it('sem controles nem NUL, cortada em 200 caracteres com reticências', () => {
    const text = failedJobErrorExcerpt({
      failedReason: `a\u0000b\u202ec ${'palavra '.repeat(60)}`,
    });
    expect(text.includes('\u0000')).toBe(false);
    expect(text.includes('\u202e')).toBe(false);
    expect(Array.from(text)).toHaveLength(200);
    expect(text.endsWith('…')).toBe(true);
  });
});

describe('montagem dos alertas (textos da VPS)', () => {
  it('worker parado com o intervalo em ISO 8601; "sempre" sem batimento anterior', () => {
    const alert = workerStoppedAlert(minutesAgo(45), NOW);
    expect(alert.kind).toBe('cron_parado');
    expect(alert.message).toBe(
      'O agendador não bateu entre 2026-12-01T09:45:00+00:00 e 2026-12-01T10:30:00+00:00 (UTC). Nesse intervalo, publicações, renovações de token e e-mails podem ter ficado parados.',
    );
    expect(alert.action).toContain('docker compose ps');
    expect(workerStoppedAlert(null, NOW).message).toContain('entre sempre e');
  });

  it('e-mails com link que não saíram: texto próprio (reenviar pela tela de origem), sozinhos ou junto dos jobs falhos', () => {
    const only = failedJobsAlert(0, 2);
    expect(only.kind).toBe('jobs_falhados');
    expect(only.title).toBe('2 e-mail(s) com link não saíram');
    expect(only.message).toBe(
      '2 e-mail(s) com link (convite, redefinição de senha ou aprovação) não saíram desde o último batimento. Quem esperava o link não o recebeu.',
    );
    expect(only.action).toContain('Convites pendentes');
    expect(only.action).toContain('reemita o link de aprovação na página do post');
    expect(only.action).toContain('Esqueci a senha');
    expect(only.action).not.toContain('Tentar de novo');

    const both = failedJobsAlert(3, 1);
    expect(both.title).toBe('3 job(s) da fila falharam e 1 e-mail(s) com link não saíram');
    expect(both.message).toContain('3 job(s) falharam na fila e 1 e-mail(s) com link');
    expect(both.action).toMatch(/^Abra Configurações → Saúde do sistema .*"Tentar de novo"\. /);
    expect(both.action).toContain('Esqueci a senha');

    // Só jobs: o texto de sempre, sem a parte dos e-mails.
    expect(failedJobsAlert(3, 0)).toEqual(failedJobsAlert(3));
    expect(failedJobsAlert(3).action).not.toContain('Esqueci a senha');
  });

  it('jobs falhados com a contagem; tokens com @ e cliente (ou "sem cliente")', () => {
    expect(failedJobsAlert(3).title).toBe('3 job(s) da fila falharam');
    const tokens = expiringTokensAlert([
      { handle: '@acme', clientName: 'Acme' },
      { handle: 'conta', clientName: null },
    ]);
    expect(tokens.kind).toBe('tokens_vencendo');
    expect(tokens.title).toBe('2 conta(s) do Instagram param de publicar em breve');
    expect(tokens.message).toContain('@acme (Acme), conta (sem cliente)');
  });
});

describe('espaço em disco e galerias na Saúde (Fase 2, ESPEC A.17)', () => {
  const GB = 1_073_741_824;
  it('statfs vira uso como o df: usado = blocos - livres; total = usado + disponível (sem a reserva do root)', () => {
    const usage = diskUsageFromStatfs({ blocks: 100, bfree: 30, bavail: 20, bsize: GB });
    expect(usage).toEqual({ usedBytes: 70 * GB, totalBytes: 90 * GB, freeBytes: 20 * GB });
    expect(diskUsedPercent(usage as NonNullable<typeof usage>)).toBe(77);
    expect(diskUsageHint(usage as NonNullable<typeof usage>)).toBe('70,0 GB usados de 90,0 GB');
    // bigint (o statfs com { bigint: true }) também serve; volume sem blocos não tem número.
    expect(
      diskUsageFromStatfs({ blocks: 10n, bfree: 5n, bavail: 5n, bsize: 4096n })?.totalBytes,
    ).toBe(40_960);
    expect(diskUsageFromStatfs({ blocks: 0, bfree: 0, bavail: 0, bsize: 4096 })).toBeNull();
  });

  it('cor: verde abaixo de 80%, amarelo de 80% a 89%, vermelho a partir de 90% (arredondado para baixo)', () => {
    expect(DISK_WARN_PERCENT).toBe(80);
    expect(DISK_ALERT_PERCENT).toBe(90);
    expect(diskTone(79)).toBe('good');
    expect(diskTone(80)).toBe('warn');
    expect(diskTone(89)).toBe('warn');
    expect(diskTone(90)).toBe('alert');
    // 89,9% ainda é 89 (amarelo): a mesma conta decide a cor e o número da tela.
    expect(diskUsedPercent({ usedBytes: 899, totalBytes: 1000, freeBytes: 101 })).toBe(89);
    expect(diskUsedPercent({ usedBytes: 1000, totalBytes: 1000, freeBytes: 0 })).toBe(100);
  });

  it('textos da linha "Galerias": prévias presas há mais de 15 min e os .zip guardados em MB', () => {
    expect(stuckProofsLabel(0)).toBe('Prévias aguardando há mais de 15 min: 0');
    expect(stuckProofsLabel(3)).toBe('Prévias aguardando há mais de 15 min: 3');
    expect(storedZipsLabel(2, 432_537_600)).toBe('Arquivos .zip guardados: 2 (412,5 MB)');
    expect(storedZipsLabel(0, 0)).toBe('Arquivos .zip guardados: 0 (0,0 MB)');
  });

  it('alerta espaco_em_disco: porcentagem, usado, total e livre, sem cliente no texto', () => {
    const alert = diskSpaceAlert(
      { usedBytes: 92 * GB, totalBytes: 100 * GB, freeBytes: 8 * GB },
      92,
    );
    expect(alert.kind).toBe(SYSTEM_ALERT_KINDS.DiskSpace);
    expect(alert.kind).toBe('espaco_em_disco');
    expect(alert.title).toBe('O disco do servidor está 92% cheio');
    expect(alert.message).toContain('92,0 GB usados de 100,0 GB; restam 8,0 GB');
    expect(alert.action).toContain('Saúde do sistema');
    expect(alert.clientUlids).toBeUndefined();
  });
});
