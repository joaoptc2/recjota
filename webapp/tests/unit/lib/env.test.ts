import { readFileSync } from 'node:fs';
import { parseEnv as parseDotEnv } from 'node:util';
import { describe, expect, it, vi } from 'vitest';
import {
  DEV_APP_KEY,
  ENV_VARIABLES,
  EnvValidationError,
  env,
  getEnv,
  parseEnv,
  productionWarnings,
  resetEnvCache,
} from '@/server/lib/env';

/**
 * Lê o .env com o leitor do próprio Node (o mesmo de `--env-file`; o Next usa
 * o dotenv, que trata `#` e aspas do mesmo jeito).
 */
function readDotEnv(file: string): Record<string, string> {
  return parseDotEnv(readFileSync(file, 'utf8')) as Record<string, string>;
}

/** Atribuições `VAR=valor` com valor escrito (não vazio) no arquivo. */
function writtenAssignments(file: string): string[] {
  return readFileSync(file, 'utf8')
    .split('\n')
    .map((line) => /^([A-Z0-9_]+)=(.+)$/.exec(line.trim())?.[1])
    .filter((name): name is string => name !== undefined);
}

const VALID_KEY = Buffer.alloc(32, 1).toString('base64');

function expectInvalid(
  source: Record<string, string | undefined>,
  variable: string,
): EnvValidationError {
  try {
    parseEnv(source);
  } catch (error) {
    expect(error).toBeInstanceOf(EnvValidationError);
    const failure = error as EnvValidationError;
    expect(failure.issues.map((issue) => issue.variable)).toContain(variable);
    return failure;
  }
  throw new Error(`esperava falha de validação em ${variable}`);
}

describe('parseEnv', () => {
  it('tem padrões de desenvolvimento para tudo', () => {
    const parsed = parseEnv({});
    expect(parsed.NODE_ENV).toBe('development');
    expect(parsed.APP_URL).toBe('http://localhost:3000');
    expect(parsed.APP_KEY).toBe(DEV_APP_KEY);
    expect(parsed.DATABASE_URL).toBe('postgres://postgres@127.0.0.1:54329/recjota');
    expect(parsed.REDIS_URL).toBe('redis://127.0.0.1:63799');
    expect(parsed.MAIL_DRIVER).toBe('log');
    expect(parsed.SMTP_PORT).toBe(587);
    expect(parsed.SMTP_SECURE).toBe(false);
    expect(parsed.AGENCY_DEFAULT_TIMEZONE).toBe('America/Sao_Paulo');
    // A tinta da RecJota (Fase 1, ARQUITETURA §34); até ali era o índigo #4F46E5 do Laravel.
    expect(parsed.AGENCY_PRIMARY_COLOR).toBe('#0A0A0A');
    expect(parsed.IG_API_VERSION).toMatch(/^v\d+\.\d+$/);
    expect(parsed.IG_REDIRECT_URI).toBe('http://localhost:3000/api/oauth/instagram/callback');
    expect(parsed.GOOGLE_REDIRECT_URI).toBe('http://localhost:3000/api/oauth/google/callback');
    expect(parsed.MS_REDIRECT_URI).toBe('http://localhost:3000/api/oauth/microsoft/callback');
    expect(parsed.MS_TENANT).toBe('common');
    expect(parsed.PLAYWRIGHT_CHROMIUM_PATH).toBeUndefined();
    expect(parsed.STORAGE_PATH.startsWith('/')).toBe(true);
  });

  it('trata variável vazia como ausente e converte tipos', () => {
    const parsed = parseEnv({
      APP_URL: 'https://app.agencia.com.br/',
      SMTP_PORT: '465',
      SMTP_SECURE: 'true',
      MAIL_DRIVER: '',
      IG_REDIRECT_URI: '',
    });
    expect(parsed.APP_URL).toBe('https://app.agencia.com.br');
    expect(parsed.SMTP_PORT).toBe(465);
    expect(parsed.SMTP_SECURE).toBe(true);
    expect(parsed.MAIL_DRIVER).toBe('log');
    expect(parsed.IG_REDIRECT_URI).toBe('https://app.agencia.com.br/api/oauth/instagram/callback');
  });

  it('aceita APP_KEY em base64 com ou sem o prefixo do Laravel', () => {
    expect(parseEnv({ APP_KEY: VALID_KEY }).APP_KEY).toBe(VALID_KEY);
    expect(parseEnv({ APP_KEY: `base64:${VALID_KEY}` }).APP_KEY).toBe(`base64:${VALID_KEY}`);
  });

  it('exige APP_KEY própria em produção', () => {
    const missing = expectInvalid({ NODE_ENV: 'production' }, 'APP_KEY');
    expect(missing.message).toMatch(/APP_KEY: é obrigatória em produção/);
    expect(missing.message).toMatch(/Como corrigir: gere uma chave/);
    expectInvalid({ NODE_ENV: 'production', APP_KEY: DEV_APP_KEY }, 'APP_KEY');
    expect(parseEnv({ NODE_ENV: 'production', APP_KEY: VALID_KEY }).NODE_ENV).toBe('production');
  });

  it('recusa APP_KEY que não tem 32 bytes', () => {
    const failure = expectInvalid({ APP_KEY: Buffer.alloc(16).toString('base64') }, 'APP_KEY');
    expect(failure.message).toMatch(/16 bytes/);
    expectInvalid({ APP_KEY: 'não é base64!' }, 'APP_KEY');
  });

  it('diz qual variável está errada e como corrigir', () => {
    const failure = expectInvalid(
      {
        DATABASE_URL: 'mysql://localhost/recjota',
        AGENCY_DEFAULT_TIMEZONE: 'Brasil/Brasilia',
        SMTP_PORT: 'abc',
        MAIL_DRIVER: 'sendmail',
        AGENCY_PRIMARY_COLOR: 'azul',
      },
      'DATABASE_URL',
    );
    const variables = failure.issues.map((issue) => issue.variable);
    expect(variables).toEqual(
      expect.arrayContaining([
        'AGENCY_DEFAULT_TIMEZONE',
        'SMTP_PORT',
        'MAIL_DRIVER',
        'AGENCY_PRIMARY_COLOR',
      ]),
    );
    expect(failure.message).toMatch(/^Configuração de ambiente inválida \(\.env\)/);
    expect(failure.message).toMatch(/DATABASE_URL: .*Como corrigir: use o formato postgres:\/\//);
    expect(failure.message).toMatch(/AGENCY_DEFAULT_TIMEZONE: fuso horário desconhecido/);
  });

  it('AGENCY_SUPPORT_EMAIL: vazio = sem rodapé; texto que não é e-mail é recusado com a dica', () => {
    expect(parseEnv({}).AGENCY_SUPPORT_EMAIL).toBe('');
    expect(parseEnv({ AGENCY_SUPPORT_EMAIL: '  ' }).AGENCY_SUPPORT_EMAIL).toBe('');
    expect(
      parseEnv({ AGENCY_SUPPORT_EMAIL: ' contato@agencia.com.br ' }).AGENCY_SUPPORT_EMAIL,
    ).toBe('contato@agencia.com.br');
    for (const value of ['suporte', 'Fale conosco pelo WhatsApp', 'suporte@localhost']) {
      const failure = expectInvalid({ AGENCY_SUPPORT_EMAIL: value }, 'AGENCY_SUPPORT_EMAIL');
      expect(failure.message).toContain(
        'AGENCY_SUPPORT_EMAIL: precisa ser um e-mail válido. Como corrigir: informe um e-mail',
      );
    }
  });

  it('recusa APP_URL sem protocolo http(s)', () => {
    expectInvalid({ APP_URL: 'app.agencia.com.br' }, 'APP_URL');
    expectInvalid({ APP_URL: 'ftp://app.agencia.com.br' }, 'APP_URL');
  });

  it('MAIL_DRIVER: vazio ou ausente vale smtp em produção e log fora dela', () => {
    const production = { NODE_ENV: 'production', APP_KEY: VALID_KEY };
    expect(parseEnv(production).MAIL_DRIVER).toBe('smtp');
    expect(parseEnv({ ...production, MAIL_DRIVER: '' }).MAIL_DRIVER).toBe('smtp');
    expect(parseEnv({ ...production, MAIL_DRIVER: 'log' }).MAIL_DRIVER).toBe('log');
    expect(parseEnv({}).MAIL_DRIVER).toBe('log');
    expect(parseEnv({ NODE_ENV: 'test' }).MAIL_DRIVER).toBe('log');
    const memory = expectInvalid({ ...production, MAIL_DRIVER: 'memory' }, 'MAIL_DRIVER');
    expect(memory.message).toMatch(/MAIL_DRIVER: memory .*não pode ser usado em produção/);
    expect(parseEnv({ MAIL_DRIVER: 'memory' }).MAIL_DRIVER).toBe('memory');
  });

  it('em produção, APP_URL com http só para loopback (e2e); domínio exige https', () => {
    const production = { NODE_ENV: 'production', APP_KEY: VALID_KEY };
    expectInvalid({ ...production, APP_URL: 'http://app.agencia.com.br' }, 'APP_URL');
    expectInvalid({ ...production, APP_URL: 'http://203.0.113.5:3000' }, 'APP_URL');
    for (const url of ['http://localhost:3100', 'http://127.0.0.1:3000', 'http://[::1]:3000']) {
      expect(parseEnv({ ...production, APP_URL: url }).APP_URL).toBe(url);
    }
    expect(parseEnv({ ...production, APP_URL: 'https://app.agencia.com.br' }).APP_URL).toBe(
      'https://app.agencia.com.br',
    );
    // Fora de produção, http em qualquer host continua aceito.
    expect(parseEnv({ APP_URL: 'http://app.agencia.test' }).APP_URL).toBe(
      'http://app.agencia.test',
    );
  });

  it('INTEGRATIONS_FAKE_BASE_URL: produção recusa a troca dos hosts das APIs; fora dela, só loopback', () => {
    const production = { NODE_ENV: 'production', APP_KEY: VALID_KEY };
    const fake = 'http://127.0.0.1:4100';
    // Produção de verdade (domínio com https): os hosts do Instagram, Google e Microsoft são fixos.
    const refused = expectInvalid(
      { ...production, APP_URL: 'https://app.agencia.com.br', INTEGRATIONS_FAKE_BASE_URL: fake },
      'INTEGRATIONS_FAKE_BASE_URL',
    );
    expect(refused.message).toMatch(/INTEGRATIONS_FAKE_BASE_URL: não pode ser usada em produção/);
    // Fora de loopback nunca: as chamadas levam o segredo do app e os tokens.
    for (const url of ['https://api.exemplo.com', 'http://10.0.0.5:4100']) {
      expectInvalid({ INTEGRATIONS_FAKE_BASE_URL: url }, 'INTEGRATIONS_FAKE_BASE_URL');
      expectInvalid(
        { ...production, APP_URL: 'http://127.0.0.1:3100', INTEGRATIONS_FAKE_BASE_URL: url },
        'INTEGRATIONS_FAKE_BASE_URL',
      );
    }
    // O e2e roda o build de produção em loopback com o servidor falso local.
    expect(
      parseEnv({
        ...production,
        APP_URL: 'http://127.0.0.1:3100',
        INTEGRATIONS_FAKE_BASE_URL: fake,
      }).INTEGRATIONS_FAKE_BASE_URL,
    ).toBe(fake);
    expect(parseEnv({ INTEGRATIONS_FAKE_BASE_URL: `${fake}/` }).INTEGRATIONS_FAKE_BASE_URL).toBe(
      fake,
    );
    expect(parseEnv({}).INTEGRATIONS_FAKE_BASE_URL).toBeUndefined();
  });

  it('E2E_GALLERY_ZIP_DISK_RESERVE_BYTES: produção recusa a troca da reserva do .zip; o e2e (build de produção em loopback) e o desenvolvimento aceitam', () => {
    const production = { NODE_ENV: 'production', APP_KEY: VALID_KEY };
    const real = { ...production, APP_URL: 'https://app.agencia.com.br' };
    // Produção de verdade: nem a reserva pequena do e2e nem zero; a recusa é erro de boot.
    for (const value of ['67108864', '0', String(10 * 1024 ** 4)]) {
      const refused = expectInvalid(
        { ...real, E2E_GALLERY_ZIP_DISK_RESERVE_BYTES: value },
        'E2E_GALLERY_ZIP_DISK_RESERVE_BYTES',
      );
      expect(refused.message).toMatch(
        /E2E_GALLERY_ZIP_DISK_RESERVE_BYTES: não pode ser usada em produção: a reserva de disco do \.zip das galerias é fixa em 5 GiB\. Como corrigir: só para testes/,
      );
    }
    // Vazia (como no .env.example) vale em produção: fica de fora e a reserva é a constante.
    expect(parseEnv(real).E2E_GALLERY_ZIP_DISK_RESERVE_BYTES).toBeUndefined();
    expect(
      parseEnv({ ...real, E2E_GALLERY_ZIP_DISK_RESERVE_BYTES: ' ' })
        .E2E_GALLERY_ZIP_DISK_RESERVE_BYTES,
    ).toBeUndefined();
    // O servidor do e2e: build de produção com APP_URL de loopback.
    expect(
      parseEnv({
        ...production,
        APP_URL: 'http://localhost:4410',
        E2E_GALLERY_ZIP_DISK_RESERVE_BYTES: '67108864',
      }).E2E_GALLERY_ZIP_DISK_RESERVE_BYTES,
    ).toBe(64 * 1024 ** 2);
    expect(
      parseEnv({ E2E_GALLERY_ZIP_DISK_RESERVE_BYTES: '0' }).E2E_GALLERY_ZIP_DISK_RESERVE_BYTES,
    ).toBe(0);
    // Só bytes inteiros e não negativos.
    for (const value of ['-1', '1.5', '64MB', 'abc']) {
      expectInvalid(
        { E2E_GALLERY_ZIP_DISK_RESERVE_BYTES: value },
        'E2E_GALLERY_ZIP_DISK_RESERVE_BYTES',
      );
    }
  });

  it('avisa no start de produção sobre APP_URL de loopback e MAIL_DRIVER=log', () => {
    const production = { NODE_ENV: 'production', APP_KEY: VALID_KEY };
    expect(
      productionWarnings(parseEnv({ ...production, APP_URL: 'https://app.agencia.com.br' })),
    ).toEqual([]);
    const warnings = productionWarnings(
      parseEnv({ ...production, APP_URL: 'http://localhost:3000', MAIL_DRIVER: 'log' }),
    );
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toMatch(/^APP_URL aponta para http:\/\/localhost:3000/);
    expect(warnings[1]).toMatch(/^MAIL_DRIVER=log/);
    expect(productionWarnings(parseEnv({ MAIL_DRIVER: 'log' }))).toEqual([]);
  });
});

describe('env (leitura preguiçosa de process.env)', () => {
  it('lê process.env no primeiro acesso e memoiza até resetEnvCache()', () => {
    vi.stubEnv('AGENCY_NAME', 'Agência Teste');
    resetEnvCache();
    expect(env.AGENCY_NAME).toBe('Agência Teste');
    vi.stubEnv('AGENCY_NAME', 'Outra');
    expect(getEnv().AGENCY_NAME).toBe('Agência Teste');
    resetEnvCache();
    expect(env.AGENCY_NAME).toBe('Outra');
  });

  it('usa os valores de teste do vitest.config.ts', () => {
    expect(env.NODE_ENV).toBe('test');
    expect(env.MAIL_DRIVER).toBe('memory');
    expect(env.LOG_LEVEL).toBe('silent');
  });

  it('é somente leitura', () => {
    expect(() => {
      (env as { AGENCY_NAME: string }).AGENCY_NAME = 'x';
    }).toThrow(/somente leitura/);
  });
});

describe('.env.example', () => {
  const file = new URL('../../../.env.example', import.meta.url).pathname;
  const example = readDotEnv(file);

  it('documenta todas as variáveis reconhecidas', () => {
    const missing = ENV_VARIABLES.filter((variable) => !(variable in example));
    expect(missing).toEqual([]);
  });

  it('nenhum valor escrito se perde na leitura (ex.: # sem aspas vira comentário)', () => {
    const lost = writtenAssignments(file).filter((variable) => !example[variable]);
    expect(lost).toEqual([]);
  });

  it('é válido como está (desenvolvimento) e com uma APP_KEY em produção', () => {
    expect(() => parseEnv(example)).not.toThrow();
    expect(() =>
      parseEnv({ ...example, NODE_ENV: 'production', APP_KEY: VALID_KEY }),
    ).not.toThrow();
  });

  it('traz a cor padrão da RecJota entre aspas (sem elas o # viraria comentário)', () => {
    expect(example.AGENCY_PRIMARY_COLOR).toBe('#0A0A0A');
    expect(readFileSync(file, 'utf8')).toContain('AGENCY_PRIMARY_COLOR="#0A0A0A"');
  });

  it('não traz senha do Postgres nem MAIL_DRIVER preenchidos (o compose exige a senha; vazio = smtp)', () => {
    expect(example.POSTGRES_PASSWORD).toBe('');
    expect(example.MAIL_DRIVER).toBe('');
    expect(parseEnv({ ...example, NODE_ENV: 'production', APP_KEY: VALID_KEY }).MAIL_DRIVER).toBe(
      'smtp',
    );
  });
});

describe('URL de conexão com senha que quebra a URL (SEC-01)', () => {
  const base = { NODE_ENV: 'development' };
  const broken = [
    ['barra', 'postgres://app_recjota:Segredo/Barra1@postgres:5432/recjota'],
    ['cerquilha', 'postgres://app_recjota:Segredo#Hash1@postgres:5432/recjota'],
    ['interrogação', 'postgres://app_recjota:Segredo?Q1@postgres:5432/recjota'],
    ['% solto', 'postgres://app_recjota:Segredo%zzPct1@postgres:5432/recjota'],
    ['dígitos e barra (vira host:porta)', 'postgres://app_recjota:1234/abcd@postgres:5432/recjota'],
  ] as const;

  it.each(broken)(
    'DATABASE_URL com %s: recusa com a dica, sem a senha na mensagem',
    (_name, url) => {
      let error: unknown;
      try {
        parseEnv({ ...base, DATABASE_URL: url });
      } catch (caught) {
        error = caught;
      }
      expect(error).toBeInstanceOf(EnvValidationError);
      const message = (error as Error).message;
      expect(message).toContain('DATABASE_URL');
      expect(message).toContain('APP_DB_PASSWORD');
      expect(message).toContain('openssl rand -hex 24');
      for (const secret of ['Segredo', 'Barra1', 'Hash1', 'zzPct1', '1234/abcd']) {
        expect(message).not.toContain(secret);
      }
    },
  );

  it('MIGRATION_DATABASE_URL com senha que quebra a URL também é recusada, com a dica da POSTGRES_PASSWORD', () => {
    expect(() =>
      parseEnv({
        ...base,
        MIGRATION_DATABASE_URL: 'postgres://recjota:Dono/Barra@postgres/recjota',
      }),
    ).toThrow(/MIGRATION_DATABASE_URL[\s\S]*POSTGRES_PASSWORD/);
  });

  it('senha só de letras e números, com @ ou : (a URL ainda se lê) e sem senha passam', () => {
    for (const url of [
      'postgres://app_recjota:abc123DEF@postgres:5432/recjota',
      'postgres://app_recjota:Se@gredo@postgres:5432/recjota',
      'postgres://app_recjota:Se:gredo@postgres:5432/recjota',
      'postgres://postgres@127.0.0.1:54329/recjota',
    ]) {
      expect(parseEnv({ ...base, DATABASE_URL: url }).DATABASE_URL).toBe(url);
    }
  });
});
