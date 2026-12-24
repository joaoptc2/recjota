import 'server-only';
import path from 'node:path';
import { z } from 'zod';
import { DEFAULT_PRIMARY_COLOR } from '@/shared/rules/color';
import { isValidTimeZone } from './timezone';

/**
 * Variáveis de ambiente da reescrita, validadas com zod.
 *
 * Todas têm padrão de desenvolvimento (aponta para os serviços locais de
 * `npm run services:up`), exceto `APP_KEY` em produção, que é obrigatória.
 * A leitura é preguiçosa: nada é validado até o primeiro acesso, para o
 * `next build` não exigir os segredos de produção.
 */

/** Chave de desenvolvimento ("dev-only-app-key-recjota-32-byte"). Recusada em produção. */
export const DEV_APP_KEY = 'ZGV2LW9ubHktYXBwLWtleS1yZWNqb3RhLTMyLWJ5dGU=';

const APP_KEY_HELP =
  "gere uma chave com: node -e \"console.log(require('node:crypto').randomBytes(32).toString('base64'))\" e coloque em APP_KEY no .env";

/** Dicas de correção mostradas quando a variável é inválida. */
const HINTS: Record<string, string> = {
  NODE_ENV: 'use development, test ou production',
  APP_URL:
    'informe a URL pública com protocolo, ex.: https://app.suaagencia.com.br (no Docker ela vem de APP_DOMAIN)',
  APP_KEY: APP_KEY_HELP,
  DATABASE_URL:
    'use o formato postgres://usuario:senha@host:5432/banco, com a senha só de letras e números (no Docker a senha é a APP_DB_PASSWORD do .env: gere outra com openssl rand -hex 24, troque no .env e rode docker compose up -d)',
  MIGRATION_DATABASE_URL:
    'use o formato postgres://usuario:senha@host:5432/banco, com a senha só de letras e números (o dono das tabelas; no Docker o compose define com a POSTGRES_PASSWORD do .env, DEPLOY.md seção 4)',
  DATABASE_POOL_MAX: 'informe um número inteiro de conexões, ex.: 10',
  REDIS_URL: 'use o formato redis://host:6379 (ou rediss:// com TLS)',
  REDIS_PREFIX: 'use só letras, números, "-" e "_" (ex.: recjota)',
  STORAGE_PATH: 'informe a pasta onde a mídia é gravada, ex.: /data/storage',
  BACKUP_PATH: 'informe a pasta onde o serviço de backup grava os arquivos, ex.: /data/backups',
  LOG_LEVEL: 'use fatal, error, warn, info, debug, trace ou silent',
  MAIL_DRIVER:
    'use smtp (envio real) ou log (só registra); memory é só para os testes automatizados. Vazio = smtp em produção',
  SMTP_PORT: 'informe um número de porta, ex.: 465 ou 587',
  SMTP_SECURE: 'use true (porta 465, TLS direto) ou false (587, STARTTLS)',
  MAIL_FROM: 'use o formato "Nome <email@dominio>" ou só o e-mail',
  AGENCY_PRIMARY_COLOR: 'use uma cor hexadecimal entre aspas, ex.: "#0A0A0A"',
  AGENCY_SUPPORT_EMAIL: 'informe um e-mail, ex.: contato@suaagencia.com.br, ou deixe vazio',
  AGENCY_DEFAULT_TIMEZONE: 'use um fuso IANA, ex.: America/Sao_Paulo',
  IG_REDIRECT_URI:
    'informe a URL completa do callback, ex.: https://app.suaagencia.com.br/api/oauth/instagram/callback',
  IG_API_VERSION: 'use o formato vNN.N, ex.: v23.0',
  GOOGLE_REDIRECT_URI: 'informe a URL completa do callback do Google',
  MS_REDIRECT_URI: 'informe a URL completa do callback da Microsoft',
  VAPID_SUBJECT: 'use mailto:email@dominio ou uma URL https',
  PLAYWRIGHT_CHROMIUM_PATH: 'informe o caminho do executável do Chromium, ex.: /usr/bin/chromium',
  INTEGRATIONS_FAKE_BASE_URL:
    'só para testes: deixe vazio em produção (o sistema fala direto com graph.instagram.com e os demais provedores); fora dela, use um endereço local, ex.: http://127.0.0.1:4100',
  E2E_GALLERY_ZIP_DISK_RESERVE_BYTES:
    'só para testes: deixe vazio em produção (lá a reserva de disco do .zip das galerias é fixa em 5 GiB); fora dela, informe os bytes como número inteiro, ex.: 67108864 (64 MiB)',
};

/**
 * Tetos dos prazos do SMTP vindos do `.env` (B-15, VS-01). O de conexão e o de silêncio
 * limitam cada espera (o de silêncio vale para cada pausa do servidor, não para a conversa
 * inteira); quem garante o teto do envio é o prazo total (`sendDeadlineMaxMs`), abaixo dos
 * 48 s (`jobsTimeoutMs`) que o encerramento do worker espera cada job: um envio preso por mais
 * que isso seria abandonado e voltaria como travado (e-mail repetido).
 */
export const SMTP_TIMEOUT_LIMITS = Object.freeze({
  connectionMaxMs: 15_000,
  socketMaxMs: 30_000,
  sendDeadlineMaxMs: 40_000,
});

/** Trata `VAR=` (vazio no .env) como ausente, para valer o padrão. */
function fromEnv<T extends z.ZodType>(schema: T) {
  return z.preprocess(
    (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
    schema,
  );
}

const optionalText = () => fromEnv(z.string().default(''));

/**
 * A URL de conexão que o `migrate.js` e o `pg` leem do mesmo jeito (achado SEC-01). No Docker a
 * senha entra crua na URL (o compose não codifica): com `/`, `#` ou `?` a URL termina antes do `@`
 * (ou nem se lê) e com `%` solto a decodificação falha — o erro do Node levava a URL inteira, com a
 * senha, para o log. `null` quando está boa; senão, o problema, sem o valor.
 */
export function connectionUrlProblem(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return 'não é uma URL de conexão válida: a senha ou o usuário tem caractere que quebra a URL (/ # ? % @ : ou espaço)';
  }
  try {
    decodeURIComponent(url.username);
    decodeURIComponent(url.password);
  } catch {
    return 'a senha ou o usuário da URL tem um % que não forma um código válido';
  }
  const afterScheme = value.slice(value.indexOf('://') + 3);
  if (afterScheme.includes('@') && url.username === '') {
    return 'a URL termina antes do usuário e da senha: a senha tem caractere que quebra a URL (/ # ?)';
  }
  if (url.hostname === '') {
    return 'a URL não tem o endereço do servidor (host)';
  }
  return null;
}

const connectionUrl = () =>
  z
    .string()
    .regex(/^postgres(ql)?:\/\//, 'precisa começar com postgres://')
    .superRefine((value, ctx) => {
      const problem = /^postgres(ql)?:\/\//.test(value) ? connectionUrlProblem(value) : null;
      if (problem !== null) {
        ctx.addIssue({ code: 'custom', message: problem, input: undefined });
      }
    });
const optionalUrl = () => fromEnv(z.url().optional());

/** Decodifica APP_KEY (base64, aceita o prefixo "base64:" do Laravel). Lança se não tiver 32 bytes. */
export function decodeAppKey(value: string): Buffer {
  const raw = value.startsWith('base64:') ? value.slice('base64:'.length) : value;
  if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(raw)) {
    throw new Error('APP_KEY não está em base64');
  }
  const bytes = Buffer.from(raw, 'base64');
  if (bytes.length !== 32) {
    throw new Error(`APP_KEY tem ${bytes.length} bytes; precisa ter exatamente 32`);
  }
  return bytes;
}

const envShape = {
  NODE_ENV: fromEnv(z.enum(['development', 'test', 'production']).default('development')),
  APP_URL: fromEnv(z.url({ protocol: /^https?$/ }).default('http://localhost:3000')),
  APP_KEY: fromEnv(z.string().optional()),
  DATABASE_URL: fromEnv(connectionUrl().default('postgres://postgres@127.0.0.1:54329/recjota')),
  /**
   * Conexão do dono das tabelas, só para o `migrate.js` (C16): aplica as migrations e garante o
   * papel do DATABASE_URL só com leitura e escrita. Vazia = as migrations usam o DATABASE_URL.
   */
  MIGRATION_DATABASE_URL: fromEnv(connectionUrl().optional()),
  REDIS_URL: fromEnv(
    z
      .string()
      .regex(/^rediss?:\/\//, 'precisa começar com redis:// ou rediss://')
      .default('redis://127.0.0.1:63799'),
  ),
  REDIS_PREFIX: fromEnv(
    z
      .string()
      .regex(/^[A-Za-z0-9_:-]+$/, 'caracteres inválidos')
      .default('recjota'),
  ),
  DATABASE_POOL_MAX: fromEnv(z.coerce.number().int().min(1).max(200).default(10)),
  STORAGE_PATH: fromEnv(z.string().default('storage')),
  BACKUP_PATH: fromEnv(z.string().default('.tmp/backups')),
  LOG_LEVEL: fromEnv(
    z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).optional(),
  ),

  // Sem valor: smtp em produção, log fora dela (ver o transform).
  MAIL_DRIVER: fromEnv(z.enum(['smtp', 'log', 'memory']).optional()),
  SMTP_HOST: fromEnv(z.string().default('localhost')),
  SMTP_PORT: fromEnv(z.coerce.number().int().min(1).max(65535).default(587)),
  SMTP_USER: optionalText(),
  SMTP_PASS: optionalText(),
  SMTP_SECURE: fromEnv(z.stringbool().default(false)),
  // Prazos do SMTP em ms (B-15, VS-01). Vazios = os padrões de `SMTP_TIMEOUTS`
  // (mail/transport.ts): 10 s para conectar (DNS e saudação inclusos), 30 s para cada silêncio
  // do servidor no meio da conversa e 40 s para o envio inteiro. O prazo total fica abaixo dos
  // 48 s que o worker espera um job no encerramento (o `.env` só pode encurtá-lo).
  SMTP_CONNECTION_TIMEOUT_MS: fromEnv(
    z.coerce.number().int().min(100).max(SMTP_TIMEOUT_LIMITS.connectionMaxMs).optional(),
  ),
  SMTP_SOCKET_TIMEOUT_MS: fromEnv(
    z.coerce.number().int().min(100).max(SMTP_TIMEOUT_LIMITS.socketMaxMs).optional(),
  ),
  SMTP_SEND_DEADLINE_MS: fromEnv(
    z.coerce.number().int().min(100).max(SMTP_TIMEOUT_LIMITS.sendDeadlineMaxMs).optional(),
  ),
  MAIL_FROM: fromEnv(z.string().default('Recjota <nao-responda@localhost>')),

  AGENCY_NAME: fromEnv(z.string().default('Recjota')),
  /**
   * Domínios do site público (ARQUITETURA §33), separados por vírgula ou espaço: só a raiz e os
   * arquivos dela respondem ali; o resto vai (308) para o APP_URL (`src/server/lib/site-host.ts`).
   */
  SITE_HOSTS: fromEnv(z.string().default('')),
  // E-mail de suporte de reserva (rodapé das telas públicas e dos e-mails);
  // vale até alguém salvar outro em Configurações. Vazio = sem rodapé.
  // Mesma regra do campo de Configurações (`z.email()`, CLIENTES-309).
  AGENCY_SUPPORT_EMAIL: fromEnv(
    z.string().trim().pipe(z.email('precisa ser um e-mail válido')).default(''),
  ),
  AGENCY_PRIMARY_COLOR: fromEnv(
    z
      .string()
      .regex(/^#(?:[0-9a-fA-F]{3}){1,2}$/, 'precisa ser uma cor hexadecimal')
      .default(DEFAULT_PRIMARY_COLOR),
  ),
  AGENCY_DEFAULT_TIMEZONE: fromEnv(
    z.string().refine(isValidTimeZone, 'fuso horário desconhecido').default('America/Sao_Paulo'),
  ),

  /**
   * Publicação automática no Instagram e tudo que depende dela (despacho, containers,
   * renovação de tokens, coleta de métricas, relatório mensal por e-mail). Desligada por
   * padrão: o sistema é um organizador e a equipe marca o post como publicado
   * (docs/PRODUTO.md, Fase 1; ARQUITETURA §34).
   */
  INSTAGRAM_ENABLED: fromEnv(z.stringbool().default(false)),
  IG_APP_ID: optionalText(),
  IG_APP_SECRET: optionalText(),
  IG_REDIRECT_URI: optionalUrl(),
  IG_API_VERSION: fromEnv(
    z
      .string()
      .regex(/^v\d+\.\d+$/, 'formato inválido')
      .default('v23.0'),
  ),
  IG_WEBHOOK_VERIFY_TOKEN: optionalText(),

  GOOGLE_CLIENT_ID: optionalText(),
  GOOGLE_CLIENT_SECRET: optionalText(),
  GOOGLE_API_KEY: optionalText(),
  GOOGLE_REDIRECT_URI: optionalUrl(),

  MS_CLIENT_ID: optionalText(),
  MS_CLIENT_SECRET: optionalText(),
  MS_TENANT: fromEnv(z.string().default('common')),
  MS_REDIRECT_URI: optionalUrl(),

  VAPID_PUBLIC_KEY: optionalText(),
  VAPID_PRIVATE_KEY: optionalText(),
  VAPID_SUBJECT: fromEnv(
    z
      .string()
      .regex(/^(mailto:|https:\/\/)/, 'precisa começar com mailto: ou https://')
      .default('mailto:nao-responda@localhost'),
  ),

  PLAYWRIGHT_CHROMIUM_PATH: fromEnv(z.string().optional()),

  // Só testes (e2e): troca os hosts das APIs externas (graph.instagram.com, api.instagram.com,
  // oauth2.googleapis.com, graph.microsoft.com...) por um servidor falso local, em
  // `<base>/<host>/<caminho>` (src/server/integrations/endpoints.ts). Recusada em produção de
  // verdade e fora do loopback: quem recebe estas chamadas recebe o client_secret e os tokens.
  INTEGRATIONS_FAKE_BASE_URL: fromEnv(z.url({ protocol: /^https?$/ }).optional()),

  // Só testes (e2e): troca a reserva de disco livre que o .zip das galerias exige além da
  // estimativa (5 GiB, `GALLERY_LIMITS.zipDiskReserveBytes`, decisão D19), para a suíte não
  // depender do disco da máquina (o playwright.config.ts passa 64 MiB). Recusada em produção de
  // verdade, como a de cima: lá a reserva é a constante. Vazia = a reserva de produção.
  E2E_GALLERY_ZIP_DISK_RESERVE_BYTES: fromEnv(
    z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
  ),
};

/** Nomes de todas as variáveis reconhecidas (documentadas no .env.example). */
export const ENV_VARIABLES = Object.keys(envShape) as ReadonlyArray<keyof typeof envShape>;

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

/** `true` para URL de loopback (localhost, 127.0.0.1, ::1). */
export function isLoopbackUrl(url: string): boolean {
  try {
    return LOOPBACK_HOSTS.has(new URL(url).hostname);
  } catch {
    return false;
  }
}

/**
 * Produção de verdade: o build de produção fora do loopback. O e2e roda o mesmo build com
 * `APP_URL` de loopback (o servidor local), e é só ali que os ajustes de teste valem em produção.
 */
export function isRealProduction(value: { NODE_ENV: string; APP_URL: string }): boolean {
  return value.NODE_ENV === 'production' && !isLoopbackUrl(value.APP_URL);
}

/**
 * Por que a troca dos hosts das APIs externas é recusada (ou `null` quando vale). Só um
 * endereço de loopback (o servidor falso do e2e, na mesma máquina) e nunca em produção de
 * verdade: o build de produção só a aceita com `APP_URL` de loopback, que é o servidor local
 * do e2e (em produção o `APP_URL` é o domínio https). Decisão registrada na ARQUITETURA
 * (seção 24).
 */
export function fakeIntegrationsProblem(
  url: string,
  value: { NODE_ENV: string; APP_URL: string },
): string | null {
  if (!isLoopbackUrl(url)) {
    return 'só aceita um endereço local (localhost, 127.0.0.1 ou ::1): as chamadas levam o segredo do app e os tokens';
  }
  if (isRealProduction(value)) {
    return 'não pode ser usada em produção: os provedores (Instagram, Google, Microsoft) têm endereço fixo';
  }
  return null;
}

const envSchema = z
  .object(envShape)
  .superRefine((value, ctx) => {
    if (value.NODE_ENV === 'production') {
      if (value.MAIL_DRIVER === 'memory') {
        ctx.addIssue({
          code: 'custom',
          path: ['MAIL_DRIVER'],
          message: 'memory guarda os e-mails só na memória e não pode ser usado em produção',
        });
      }
      // http só para loopback (e2e e testes locais do build de produção):
      // com http num domínio, o cookie de sessão (Secure) nem seria gravado.
      if (value.APP_URL.startsWith('http://') && !isLoopbackUrl(value.APP_URL)) {
        ctx.addIssue({
          code: 'custom',
          path: ['APP_URL'],
          message: 'precisa usar https em produção',
        });
      }
    }
    if (value.INTEGRATIONS_FAKE_BASE_URL !== undefined) {
      const problem = fakeIntegrationsProblem(value.INTEGRATIONS_FAKE_BASE_URL, value);
      if (problem !== null) {
        ctx.addIssue({ code: 'custom', path: ['INTEGRATIONS_FAKE_BASE_URL'], message: problem });
      }
    }
    if (value.E2E_GALLERY_ZIP_DISK_RESERVE_BYTES !== undefined && isRealProduction(value)) {
      ctx.addIssue({
        code: 'custom',
        path: ['E2E_GALLERY_ZIP_DISK_RESERVE_BYTES'],
        message:
          'não pode ser usada em produção: a reserva de disco do .zip das galerias é fixa em 5 GiB',
      });
    }
    if (value.APP_KEY === undefined) {
      if (value.NODE_ENV === 'production') {
        ctx.addIssue({ code: 'custom', path: ['APP_KEY'], message: 'é obrigatória em produção' });
      }
      return;
    }
    try {
      decodeAppKey(value.APP_KEY);
    } catch (error) {
      ctx.addIssue({ code: 'custom', path: ['APP_KEY'], message: (error as Error).message });
      return;
    }
    if (value.NODE_ENV === 'production' && value.APP_KEY.replace(/^base64:/, '') === DEV_APP_KEY) {
      ctx.addIssue({
        code: 'custom',
        path: ['APP_KEY'],
        message: 'está usando a chave de desenvolvimento, que não pode ir para produção',
      });
    }
  })
  .transform((value) => {
    const appUrl = value.APP_URL.replace(/\/+$/, '');
    return {
      ...value,
      APP_URL: appUrl,
      APP_KEY: value.APP_KEY ?? DEV_APP_KEY,
      STORAGE_PATH: path.resolve(value.STORAGE_PATH),
      BACKUP_PATH: path.resolve(value.BACKUP_PATH),
      LOG_LEVEL: value.LOG_LEVEL ?? (value.NODE_ENV === 'test' ? 'silent' : 'info'),
      MAIL_DRIVER: value.MAIL_DRIVER ?? (value.NODE_ENV === 'production' ? 'smtp' : 'log'),
      IG_REDIRECT_URI: value.IG_REDIRECT_URI ?? `${appUrl}/api/oauth/instagram/callback`,
      GOOGLE_REDIRECT_URI: value.GOOGLE_REDIRECT_URI ?? `${appUrl}/api/oauth/google/callback`,
      MS_REDIRECT_URI: value.MS_REDIRECT_URI ?? `${appUrl}/api/oauth/microsoft/callback`,
      INTEGRATIONS_FAKE_BASE_URL: value.INTEGRATIONS_FAKE_BASE_URL?.replace(/\/+$/, ''),
    };
  });

export type Env = z.output<typeof envSchema>;

/**
 * Avisos de configuração que não impedem a subida, mas quase sempre são
 * engano em produção (APP_URL de loopback, e-mail só no log). Registrados no
 * start do worker e do migrate (web).
 */
export function productionWarnings(value: Env): string[] {
  if (value.NODE_ENV !== 'production') {
    return [];
  }
  const warnings: string[] = [];
  if (isLoopbackUrl(value.APP_URL)) {
    warnings.push(
      `APP_URL aponta para ${value.APP_URL}: os links dos e-mails e os retornos OAuth vão para esta máquina. No Docker, defina APP_DOMAIN no .env.`,
    );
  }
  if (value.MAIL_DRIVER === 'log') {
    warnings.push(
      'MAIL_DRIVER=log: os e-mails (redefinição de senha, convites) só vão para o log e não são enviados. Deixe MAIL_DRIVER vazio (smtp) e configure SMTP_* no .env.',
    );
  }
  return warnings;
}

export interface EnvIssue {
  variable: string;
  message: string;
  hint: string | undefined;
}

export class EnvValidationError extends Error {
  readonly issues: EnvIssue[];

  constructor(issues: EnvIssue[]) {
    const lines = issues.map(
      (issue) =>
        `- ${issue.variable}: ${issue.message}.${issue.hint ? ` Como corrigir: ${issue.hint}.` : ''}`,
    );
    super(
      `Configuração de ambiente inválida (.env). Corrija e reinicie a aplicação:\n${lines.join('\n')}`,
    );
    this.name = 'EnvValidationError';
    this.issues = issues;
  }
}

/** Valida um conjunto de variáveis (ex.: `process.env`). Lança `EnvValidationError`. */
export function parseEnv(source: Record<string, string | undefined>): Env {
  const result = envSchema.safeParse(source);
  if (result.success) {
    return result.data;
  }
  const issues = result.error.issues.map((issue) => {
    const variable = String(issue.path[0] ?? 'ambiente');
    return { variable, message: issue.message, hint: HINTS[variable] };
  });
  throw new EnvValidationError(issues);
}

let cached: Env | undefined;

/** Ambiente validado (memoizado). Primeira chamada valida `process.env`. */
export function getEnv(): Env {
  cached ??= parseEnv(process.env);
  return cached;
}

/** Esquece o ambiente memoizado (testes que alteram `process.env`). */
export function resetEnvCache(): void {
  cached = undefined;
}

/** Acesso direto: `env.APP_URL`. Valida no primeiro acesso, não na importação. */
export const env: Readonly<Env> = new Proxy({} as Env, {
  get(_target, property) {
    return getEnv()[property as keyof Env];
  },
  has(_target, property) {
    return property in getEnv();
  },
  ownKeys() {
    return Reflect.ownKeys(getEnv());
  },
  getOwnPropertyDescriptor(_target, property) {
    const value = getEnv()[property as keyof Env];
    return value === undefined && !(property in getEnv())
      ? undefined
      : { value, enumerable: true, configurable: true, writable: false };
  },
  set() {
    throw new Error('env é somente leitura; altere process.env e chame resetEnvCache().');
  },
});
