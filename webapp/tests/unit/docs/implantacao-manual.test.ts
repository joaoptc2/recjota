import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { transformSync } from 'esbuild';
import { describe, expect, it } from 'vitest';
import { ENV_VARIABLES } from '@/server/lib/env';
import { ARTISAN_GLOBAL_FLAGS, COMMANDS } from '@/server/modules/cli/commands';
import {
  IMPORT_CLI_OPTIONS,
  IMPORT_ENV_VARIABLES,
  parseImportArgs,
} from '@/server/modules/import/command';
import { NEXT_STEP_AFTER_IMPORT, START_OVER } from '@/server/modules/import/importer';
import { VAPID_GENERATE_COMMAND } from '@/server/push/config';

/**
 * Conferência do guia de implantação (docs/DEPLOY.md) e do manual de uso (docs/MANUAL.md)
 * contra o código. Só lê arquivos: nada de Docker, rede ou banco.
 *
 * Checagens (cada uma é uma função pura sobre o texto; os testes rodam todas nos documentos
 * reais, sem nenhum problema, e em texto montado com o defeito, que aparece citado):
 * 1. Variáveis de ambiente: toda variável do .env.example aparece no DEPLOY.md, e toda
 *    variável citada no DEPLOY.md ou no MANUAL.md existe no .env.example, no env do web e do
 *    worker (src/server/lib/env.ts) ou no do importador — fora as poucas de terceiros
 *    (MariaDB, cliente MySQL, psql, o .env do Laravel), listadas com o motivo.
 * 2. Comandos `docker compose`: o subcomando existe e todo serviço citado é um serviço do
 *    docker-compose.yml; volume ou rede `recjota_*` (Docker) existe no compose (projeto
 *    `recjota`).
 * 3. Caminhos dentro da imagem (`/app/…`, `/data/…`, `/backups`): os bundles
 *    `/app/worker/dist/*.js` são entradas do scripts/build-worker.mjs; o resto aparece no
 *    Dockerfile ou no docker-compose.yml.
 * 4. CLI de manutenção (`cli.js <comando> --opção`), importador (`import-laravel.js --opção`)
 *    e `create-owner.js --opção`: comando e opções existem no código.
 * 5. Rotas do webapp citadas (`/api/…`, `/m/…`, `/painel…`, `/portal…`, `/primeiro-acesso`…)
 *    existem em src/app (grupos `(…)` são transparentes; `<token>`, `<ULID>`, `[REDACTED]` e
 *    `…` casam com um segmento dinâmico `[…]`). As rotas antigas do Laravel citadas na troca
 *    (`/oauth/…`, `/webhooks/instagram`) são só as listadas e não existem no webapp.
 * 6. Rótulos de tela: todo texto entre aspas retas do MANUAL.md é texto que a tela mostra
 *    (src/ sem comentários, sem valores de `aria-*` e sem o conteúdo de elementos `sr-only`; o
 *    `title` e o `placeholder` contam), como trecho literal ou como um texto com `${…}` que
 *    começa por texto fixo e o produz.
 * 7. Nenhum valor com cara de segredo nos dois documentos: chave `base64:`, hex longo, blob
 *    com maiúsculas, minúsculas e dígitos, prefixos de token conhecidos, chave privada, senha
 *    em URL, variável secreta com valor que não seja marcador (`<…>`, `$VAR`, `%s`) e
 *    `-e SEGREDO=` numa linha de comando com qualquer valor (inclusive `"$SEGREDO"`).
 * 8. Ordem da troca (seção 6 do DEPLOY.md, ARQUITETURA §31 e §32): parar o Laravel e a trava
 *    vêm antes do primeiro comando do importador; o worker — ligado por up/start/restart/create
 *    (com ou sem `-d`/`--detach`), por `run` sem script avulso ou por `docker start` do container —
 *    só depois do último comando do importador e de outra trava, e ao menos uma vez; nenhum `up`
 *    sem serviços; o ensaio faz a faixa de passos até o simular, e cita "Parar o Laravel", a
 *    importação ou o 6.11 só negando. A trava do 6.11 confere o Laravel parado, a importação com
 *    os arquivos e as datas; a conferência (6.12) troca o monitor `/health` → `/api/health`, vê o
 *    primeiro post agendado sair na hora e uma renovação de token. O "Recomeçar do zero" (6.9)
 *    lista o que o worker já publicou antes do `dropdb`, zera o Redis antes do `web` e só libera o
 *    worker depois do `posts:cancel`, do `posts:due` e de uma trava. O plano de volta religa o cron
 *    do Laravel por último — a primeira menção a recriá-lo, em qualquer passo, vem depois do worker
 *    parado, da lista do que o sistema novo publicou, do DNS, do `down`, do `UPDATE` que cancela
 *    esses posts no Laravel (inclusive os falhos e os "Publicando") e de uma trava. A restauração
 *    (8.4) para o worker antes do `psql`, lista antes dele o publicado desde o backup, zera o Redis
 *    antes do `web`, roda o `posts:due` pelo `run` (nunca `exec worker`), e a trava manda cancelar e
 *    avisa do Story antes do worker. Nenhum `docker compose exec worker` com o worker parado. A
 *    limpeza usa `docker rm -v` no MariaDB, `shred -u` (nunca `rm`) nos segredos e no dump, e
 *    `unset` nas variáveis secretas. Nenhum `docker run` publica porta, usa a rede do host ou roda
 *    privilegiado; as permissões (`chmod 600 .env`, `install -d -m 700` das pastas da troca e dos
 *    backups, o arquivo de segredos 0600, `umask 077` e `chmod 600` no script semanal) estão lá.
 * 9. Proxy: a imagem do Caddy é a mesma, na versão exata (x.y.z), no compose, no CI e no script de
 *    logs (comentários não contam), e conhece as opções do Caddyfile (`write_idle`/`read_body_idle`
 *    a partir do 2.11.5); o Caddyfile não mexe no repasse da resposta (`response_buffers`,
 *    `flush_interval`) nem põe prazo do transporte até o web (`read_timeout`, `write_timeout`), e
 *    no bloco `timeouts` só há `write_idle`, `read_body_idle`, `read_header` e `idle`, com uma
 *    duração só (nada de prazo total nem taxa mínima).
 * 10. No docker-compose.yml só o `caddy` publica portas (`ports`/`expose`), e nenhum serviço usa
 *    `network_mode`/`pid`/`ipc` do host nem roda privilegiado.
 * 11. A conversão do `TIMEDIFF` que o DEPLOY.md ensina passa no importador (antes recusado,
 *    depois aceito), todo exemplo de fuso ("ex.: …") dos parágrafos do `LARAVEL_DB_TIME_ZONE`
 *    (DEPLOY.md e .env.example) o importador aceita, o próximo passo e o recomeçar que o
 *    importador imprime são os comandos do DEPLOY.md, e o gerador do VAPID é o mesmo no
 *    DEPLOY.md, no .env.example e no aviso do start.
 *
 * O script do backup semanal (8.2) roda de verdade, com o disco simulado, em
 * tests/unit/docs/backup-semanal.test.ts.
 */

const root = fileURLToPath(new URL('../../../', import.meta.url));
const read = (relative: string) => readFileSync(path.join(root, relative), 'utf8');

const DEPLOY = 'docs/DEPLOY.md';
const MANUAL = 'docs/MANUAL.md';

type Problem = string;

function lineOf(text: string, index: number): number {
  return text.slice(0, index).split('\n').length;
}

// ---------------------------------------------------------------------------
// 1. Variáveis de ambiente

/** Variáveis declaradas no .env.example (`NOME=`, comentada ou não). */
function exampleVariables(example: string): Set<string> {
  const names = new Set<string>();
  for (const match of example.matchAll(/^\s*#?\s*([A-Z][A-Z0-9_]*)=/gm)) {
    names.add(match[1] ?? '');
  }
  return names;
}

/**
 * Nomes em maiúsculas com sublinhado que os documentos citam e que não são do webapp, cada um
 * com o motivo. Qualquer outro nome desse formato tem de existir no código ou no .env.example.
 */
const THIRD_PARTY_VARIABLES: Readonly<Record<string, string>> = Object.freeze({
  MARIADB_ROOT_PASSWORD: 'variável da imagem oficial mariadb (o MariaDB temporário da troca)',
  MARIADB_DATABASE: 'variável da imagem oficial mariadb (o banco criado na subida)',
  MYSQL_PWD: 'variável do cliente mariadb: a senha sem aparecer na linha de comando',
  APP_PREVIOUS_KEYS: 'variável do .env do Laravel, copiada para LARAVEL_PREVIOUS_KEYS',
  ON_ERROR_STOP: 'variável do psql (-v ON_ERROR_STOP=1), não de ambiente',
});

/** NOME_COM_SUBLINHADO que não é chamada de função (UTC_TIMESTAMP() é SQL). */
const ENV_LIKE = /\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b(?!\s*\()/g;

function unknownVariableProblems(
  file: string,
  text: string,
  known: ReadonlySet<string>,
): Problem[] {
  const problems: Problem[] = [];
  for (const match of text.matchAll(ENV_LIKE)) {
    const name = match[0];
    if (!known.has(name) && !(name in THIRD_PARTY_VARIABLES)) {
      problems.push(
        `${file}:${lineOf(text, match.index ?? 0)}: ${name} não existe no .env.example, no env.ts nem no importador`,
      );
    }
  }
  return problems;
}

function missingExampleVariableProblems(deploy: string, example: ReadonlySet<string>): Problem[] {
  return [...example]
    .filter((name) => !new RegExp(`\\b${name}\\b`).test(deploy))
    .map((name) => `${DEPLOY}: a variável ${name} do .env.example não é explicada`);
}

// ---------------------------------------------------------------------------
// 2. docker compose

type Compose = { project: string; services: Set<string>; volumes: Set<string> };

/** Lê nome do projeto, serviços e volumes do docker-compose.yml (chaves de 2 espaços). */
function parseCompose(yaml: string): Compose {
  const services = new Set<string>();
  const volumes = new Set<string>();
  let section: 'services' | 'volumes' | null = null;
  let project = '';
  for (const line of yaml.split('\n')) {
    const top = /^([a-z][\w-]*):(.*)$/.exec(line);
    if (top) {
      section = top[1] === 'services' || top[1] === 'volumes' ? top[1] : null;
      if (top[1] === 'name') {
        project = (top[2] ?? '').trim();
      }
      continue;
    }
    const key = /^ {2}([a-z][\w-]*):/.exec(line);
    if (key && section === 'services') {
      services.add(key[1] ?? '');
    } else if (key && section === 'volumes') {
      volumes.add(key[1] ?? '');
    }
  }
  return { project, services, volumes };
}

const COMPOSE_SUBCOMMANDS = new Set([
  'build',
  'config',
  'cp',
  'down',
  'exec',
  'logs',
  'ps',
  'pull',
  'restart',
  'run',
  'start',
  'stop',
  'up',
  'version',
]);
/** Subcomandos cujos argumentos que sobram são todos serviços. */
const SERVICE_LIST = new Set(['build', 'logs', 'ps', 'pull', 'restart', 'start', 'stop', 'up']);
/** Opções que levam valor no argumento seguinte. */
const VALUE_OPTIONS = new Set([
  '-e',
  '--env',
  '-v',
  '--volume',
  '-w',
  '--workdir',
  '--entrypoint',
  '--tail',
  '-u',
  '--user',
  '--name',
]);

/** Fim do comando dentro da linha: fim do código inline, encadeamento, comentário ou travessão. */
const COMMAND_END = /`|\s\|\s|&&|;|\s#|—|\$\(|\)/;

function composeProblems(file: string, text: string, compose: Compose): Problem[] {
  const problems: Problem[] = [];
  const joined = text.replace(/\\\n\s*/g, ' ');
  for (const match of joined.matchAll(/docker compose\b([^\n]*)/g)) {
    const at = `${file}:${lineOf(joined, match.index ?? 0)}`;
    const rest = match[1] ?? '';
    const end = COMMAND_END.exec(rest);
    const tokens = (end ? rest.slice(0, end.index) : rest).split(/\s+/).filter(Boolean);
    const sub = tokens.shift();
    if (sub === undefined) {
      continue;
    }
    const subcommand = sub.replace(/[.,:]+$/, '');
    if (!COMPOSE_SUBCOMMANDS.has(subcommand)) {
      problems.push(`${at}: subcomando "docker compose ${subcommand}" desconhecido`);
      continue;
    }
    const positionals: string[] = [];
    for (let index = 0; index < tokens.length; index += 1) {
      const token = tokens[index] ?? '';
      if (token.startsWith('-')) {
        if (VALUE_OPTIONS.has(token)) {
          index += 1;
        }
        continue;
      }
      positionals.push(token.replace(/^["']|["'.,:]+$/g, ''));
      if (subcommand === 'exec' || subcommand === 'run') {
        break;
      }
    }
    let services: string[] = [];
    if (SERVICE_LIST.has(subcommand) || subcommand === 'exec' || subcommand === 'run') {
      services = positionals;
    } else if (subcommand === 'cp') {
      services = positionals
        .filter((arg) => /^[^/:]+:/.test(arg))
        .map((arg) => arg.slice(0, arg.indexOf(':')));
    }
    for (const service of services) {
      if (!compose.services.has(service)) {
        problems.push(`${at}: o serviço "${service}" não existe no docker-compose.yml`);
      }
    }
  }
  // Volume ou rede do projeto (`docker volume rm recjota_x`, `-v recjota_x:`,
  // `--network recjota_default`). Nome de banco (createdb/dropdb/psql -d) não conta.
  const prefix = `${compose.project}_`;
  for (const match of text.matchAll(
    new RegExp(`(?<!(?:createdb|dropdb|-d) )\\b${prefix}([a-z][a-z0-9_]*)\\b`, 'g'),
  )) {
    const name = match[1] ?? '';
    if (name !== 'default' && !compose.volumes.has(name)) {
      problems.push(
        `${file}:${lineOf(text, match.index ?? 0)}: ${prefix}${name} não é volume nem rede do docker-compose.yml`,
      );
    }
  }
  return problems;
}

// ---------------------------------------------------------------------------
// 3. Caminhos dentro da imagem

function workerEntries(buildScript: string): Set<string> {
  const block = /entryPoints:\s*\{([^}]*)\}/.exec(buildScript)?.[1] ?? '';
  return new Set([...block.matchAll(/'?([\w-]+)'?\s*:/g)].map((match) => match[1] ?? ''));
}

/**
 * As pastas de dados que o compose dá aos serviços (`STORAGE_PATH`, `BACKUP_PATH`,
 * `BACKUP_DIR`): um arquivo citado dentro delas (`/backups/recjota-<data>.sql.gz`) é dado do
 * volume, não da imagem.
 */
function dataDirs(composeYaml: string): string[] {
  return [
    ...composeYaml.matchAll(/^\s*(?:[A-Z_]+_DIR|STORAGE_PATH|BACKUP_PATH):\s*(\/[\w./-]+)\s*$/gm),
  ].map((match) => match[1] ?? '');
}

function imagePathProblems(
  file: string,
  text: string,
  entries: ReadonlySet<string>,
  imageFiles: string,
  volumeDirs: readonly string[],
): Problem[] {
  const problems: Problem[] = [];
  for (const match of text.matchAll(/(?<![\w.~/-])\/(?:app|data|backups)\b[\w./<>-]*/g)) {
    const at = `${file}:${lineOf(text, match.index ?? 0)}`;
    const cited = match[0].replace(/[./]+$/, '');
    const bundle = /^\/app\/worker\/dist\/([\w-]+)\.js$/.exec(cited);
    if (bundle) {
      if (!entries.has(bundle[1] ?? '')) {
        problems.push(`${at}: ${cited} não é um bundle do scripts/build-worker.mjs`);
      }
      continue;
    }
    if (volumeDirs.some((dir) => cited === dir || cited.startsWith(`${dir}/`))) {
      continue;
    }
    if (!new RegExp(`${cited.replace(/[.]/g, '\\.')}(?![\\w.-])`).test(imageFiles)) {
      problems.push(`${at}: ${cited} não aparece no Dockerfile nem no docker-compose.yml`);
    }
  }
  return problems;
}

// ---------------------------------------------------------------------------
// 4. CLI, importador e create-owner

type CliCommandShape = {
  name: string;
  lenient?: boolean;
  aliases?: readonly string[];
  options?: Record<string, unknown>;
  laravelOptions?: Record<string, unknown>;
};

const PLACEHOLDER = /^<[^>]+>$/;
/** Até o fim do comando: código inline, encadeamento ou fim da linha. */
const ARGS_END = /`|\s\|\s|&&|;|$/m;

function argsAfter(text: string, from: number): string[] {
  const rest = text.slice(from);
  const end = ARGS_END.exec(rest);
  return (end ? rest.slice(0, end.index) : rest).split(/\s+/).filter(Boolean);
}

function optionName(token: string): string | null {
  const match = /^--?([a-z][a-z-]*)(?:=.*)?$/.exec(token);
  return match ? (match[1] ?? null) : null;
}

function cliProblems(file: string, text: string, commands: readonly CliCommandShape[]): Problem[] {
  const problems: Problem[] = [];
  for (const match of text.matchAll(/\bcli\.js\b/g)) {
    const at = `${file}:${lineOf(text, match.index ?? 0)}`;
    const [name, ...args] = argsAfter(text, (match.index ?? 0) + match[0].length);
    if (name === undefined || name === '…' || PLACEHOLDER.test(name)) {
      continue;
    }
    if (name === 'ajuda' || name === 'help') {
      continue;
    }
    const command = commands.find(
      (candidate) => candidate.name === name || candidate.aliases?.includes(name),
    );
    if (command === undefined) {
      problems.push(`${at}: o comando "${name}" não existe na CLI`);
      continue;
    }
    const accepted = new Set([
      ...Object.keys(command.options ?? {}),
      ...Object.keys(command.laravelOptions ?? {}),
      'ajuda',
      'help',
    ]);
    for (const token of args) {
      const option = optionName(token);
      if (option !== null && !accepted.has(option) && !ARTISAN_GLOBAL_FLAGS.has(token)) {
        problems.push(`${at}: o comando "${name}" não aceita --${option}`);
      }
    }
  }
  return problems;
}

function scriptOptionProblems(
  file: string,
  text: string,
  script: string,
  accepted: ReadonlySet<string>,
): Problem[] {
  const problems: Problem[] = [];
  for (const match of text.matchAll(new RegExp(`\\b${script.replace('.', '\\.')}\\b`, 'g'))) {
    const at = `${file}:${lineOf(text, match.index ?? 0)}`;
    for (const token of argsAfter(text, (match.index ?? 0) + match[0].length)) {
      const option = optionName(token);
      if (option !== null && !accepted.has(option)) {
        problems.push(`${at}: ${script} não aceita --${option}`);
      }
    }
  }
  return problems;
}

/** As opções de um `parseArgs({ options: { nome: { type… } } })` de um script. */
function parseArgsOptions(source: string): Set<string> {
  return new Set(
    [...source.matchAll(/^\s*'?([a-z][a-z-]*)'?:\s*\{\s*type:/gm)].map((match) => match[1] ?? ''),
  );
}

// ---------------------------------------------------------------------------
// 5. Rotas

const WEBAPP_ROUTE =
  /(?<![\w/.-])\/(?:api|m|painel|portal|primeiro-acesso|aprovar|entrar|convite|redefinir-senha|esqueci-a-senha)(?![\w-])(?:\/[\w.<>[\]…-]*)*/g;
/** Rotas do Laravel citadas na troca (onde ficavam antes): não existem no webapp. */
const LARAVEL_ROUTES = Object.freeze(['/oauth/…', '/webhooks/instagram']);
const LARAVEL_ROUTE = /(?<![\w/.-])\/(?:oauth|webhooks)(?![\w-])(?:\/[\w.<>[\]…-]*)*/g;

const isDynamicDoc = (segment: string) =>
  /^<[^>]+>$/.test(segment) || segment === '[REDACTED]' || segment === '…';

/** O caminho existe em src/app (página, route handler ou pasta, para um prefixo)? */
function routeExists(appDir: string, route: string): boolean {
  const segments = route.split('/').filter(Boolean);
  const walk = (dir: string, rest: readonly string[]): boolean => {
    if (rest.length === 0) {
      return true;
    }
    const [segment, ...tail] = rest;
    const entries = readdirSync(dir).filter((name) => statSync(path.join(dir, name)).isDirectory());
    return entries.some((name) => {
      const next = path.join(dir, name);
      if (/^\(.*\)$/.test(name)) {
        return walk(next, rest);
      }
      if (name === segment) {
        return walk(next, tail);
      }
      if (/^\[.*\]$/.test(name) && segment !== undefined && isDynamicDoc(segment)) {
        return walk(next, tail);
      }
      return false;
    });
  };
  return walk(appDir, segments);
}

function routeProblems(file: string, text: string, appDir: string): Problem[] {
  const problems: Problem[] = [];
  for (const match of text.matchAll(WEBAPP_ROUTE)) {
    const route = match[0].replace(/[.]+$/, '');
    if (!routeExists(appDir, route)) {
      problems.push(
        `${file}:${lineOf(text, match.index ?? 0)}: a rota ${route} não existe em src/app`,
      );
    }
  }
  for (const match of text.matchAll(LARAVEL_ROUTE)) {
    const route = match[0].replace(/[.]+$/, '');
    const at = `${file}:${lineOf(text, match.index ?? 0)}`;
    if (!LARAVEL_ROUTES.includes(route)) {
      problems.push(`${at}: ${route} não é rota do webapp (as dele ficam em /api/…)`);
    } else if (routeExists(appDir, route.replace('/…', ''))) {
      problems.push(`${at}: ${route} foi citada como rota do Laravel, mas existe no webapp`);
    }
  }
  return problems;
}

// ---------------------------------------------------------------------------
// 6. Rótulos de tela

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) {
      return sourceFiles(full);
    }
    return /\.tsx?$/.test(name) ? [full] : [];
  });
}

type LabelCorpus = { text: string; templates: RegExp[] };

/** Comentário de JSX (`{/* … *\/}`), que o esbuild mantém com `jsx: 'preserve'`. */
const JSX_COMMENT = /\{\s*\/\*[\s\S]*?\*\/\s*\}/g;
/** Atributo `aria-*` com valor (texto ou expressão com um nível de chaves): não é texto visível. */
const ARIA_ATTRIBUTE = /\saria-[a-z]+=(?:"[^"]*"|'[^']*'|\{(?:[^{}]|\{[^{}]*\})*\})/g;
/** Elemento com `className` literal que tem `sr-only`: o conteúdo só existe para o leitor de tela. */
const SR_ONLY_ELEMENT =
  /<([A-Za-z][\w.]*)\b[^<>]*\bclassName="(?:[^"]*\s)?sr-only(?:\s[^"]*)?"[^<>]*>[\s\S]*?<\/\1>/g;

/**
 * O que a tela mostra, de um arquivo de src/: o código sem comentários (o esbuild os tira, sem
 * mudar o texto dos literais), sem os valores de `aria-*` e sem o conteúdo de elementos `sr-only`
 * — um rótulo do manual tem de ser texto que se vê, não um comentário de código, um nome
 * acessível de botão de ícone ou um texto só para leitor de tela. Limite conhecido: um texto que
 * vai por prop para um componente que o põe só em `aria-label` conta como visível.
 */
function visibleText(source: string, file = 'x.tsx'): string {
  const code = transformSync(source, {
    loader: file.endsWith('.tsx') ? 'tsx' : 'ts',
    jsx: 'preserve',
    charset: 'utf8',
    legalComments: 'none',
  }).code;
  return withoutMetadata(code)
    .replace(JSX_COMMENT, ' ')
    .replace(ARIA_ATTRIBUTE, ' ')
    .replace(SR_ONLY_ELEMENT, ' ');
}

/**
 * Sem o `metadata` e o `generateMetadata` das páginas: o título da aba do navegador não é texto da
 * tela ("Na tela 'Recuperar senha'" mandaria procurar um texto que a página não mostra).
 */
function withoutMetadata(code: string): string {
  let out = code;
  for (;;) {
    const start = out.search(
      /export\s+(?:const\s+metadata\b|(?:async\s+)?function\s+generateMetadata\b)/,
    );
    if (start < 0) {
      return out;
    }
    const open = out.indexOf(
      '{',
      out.indexOf(/const/.test(out.slice(start, start + 20)) ? '=' : ')', start),
    );
    let depth = 0;
    let end = open;
    for (; end < out.length; end += 1) {
      const char = out[end];
      if (char === '{') {
        depth += 1;
      } else if (char === '}') {
        depth -= 1;
        if (depth === 0) {
          break;
        }
      }
    }
    out = `${out.slice(0, start)} ${out.slice(end + 1)}`;
  }
}

function labelCorpus(sources: ReadonlyArray<{ file: string; text: string }>): LabelCorpus {
  const text = sources.map(({ file, text: source }) => visibleText(source, file)).join('\n');
  // Texto com marcador (`O worker não bate há mais de ${n} minutos.`, `Escolher do ${nome}`):
  // só os que começam por texto fixo — um `${x} aprovação` "produziria" qualquer frase
  // terminada em "aprovação".
  const templates = [...text.matchAll(/`([^`]*\$\{[^`]*)`/g)]
    .map((match) => (match[1] ?? '').split(/\$\{[^}]*\}/))
    .filter((parts) => (parts[0] ?? '').trim().length >= 3)
    .map(
      (parts) =>
        new RegExp(
          `^${parts.map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.+')}$`,
        ),
    );
  // JSX quebra o texto em linhas com recuo: um espaço só, como o navegador mostra.
  return { text: text.replace(/\s+/g, ' '), templates };
}

/**
 * Os textos entre aspas retas, parágrafo a parágrafo (um rótulo pode quebrar de linha no
 * Markdown; uma linha em branco nunca fica dentro dele), com a quebra virando espaço.
 */
function quotedLabels(text: string): Array<{ label: string; line: number }> {
  const found: Array<{ label: string; line: number }> = [];
  let offset = 0;
  for (const paragraph of text.split(/(\n[ \t]*\n)/)) {
    for (const match of paragraph.matchAll(/"([^"]+)"/g)) {
      found.push({
        label: (match[1] ?? '').replace(/\s+/g, ' ').trim(),
        line: lineOf(text, offset + (match.index ?? 0)),
      });
    }
    offset += paragraph.length;
  }
  return found;
}

function labelProblems(file: string, text: string, corpus: LabelCorpus): Problem[] {
  return quotedLabels(text)
    .filter(
      ({ label }) =>
        !corpus.text.includes(label) && !corpus.templates.some((template) => template.test(label)),
    )
    .map(({ label, line }) => `${file}:${line}: o rótulo "${label}" não existe no código`);
}

// ---------------------------------------------------------------------------
// 7. Segredos

const SECRET_VARIABLES = [
  'APP_KEY',
  'LARAVEL_APP_KEY',
  'LARAVEL_DATABASE_URL',
  'LARAVEL_PREVIOUS_KEYS',
  'DATABASE_URL',
  'POSTGRES_PASSWORD',
  'MARIADB_ROOT_PASSWORD',
  'MYSQL_PWD',
  'VAPID_PRIVATE_KEY',
  'VAPID_PUBLIC_KEY',
  'IG_APP_SECRET',
  'IG_WEBHOOK_VERIFY_TOKEN',
  'GOOGLE_CLIENT_SECRET',
  'GOOGLE_API_KEY',
  'MS_CLIENT_SECRET',
  'SMTP_USER',
  'SMTP_PASS',
];

/** Valor que é marcador: vazio, `<…>`, `$VAR`/`${VAR}`/`"$VAR"` ou o `%s` do printf. */
const PLACEHOLDER_VALUE = /^(?:|<[^>]*>?|\$\{?[A-Z_]+\}?|%s)$/;

const SECRET_SHAPES: ReadonlyArray<[RegExp, string]> = [
  [/base64:[A-Za-z0-9+/]{16,}/g, 'chave base64: (APP_KEY do Laravel)'],
  [/\b[0-9a-fA-F]{32,}\b/g, 'hex longo'],
  [/\bAIza[0-9A-Za-z_-]{20,}/g, 'chave de API do Google'],
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]+/g, 'JWT'],
  [/\b(?:IGQV|IGAA|EAA)[A-Za-z0-9_-]{20,}/g, 'token da Meta'],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/g, 'chave privada'],
  [/\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@`'"]+:(?![<$])[^\s/@`'"]+@/g, 'senha em URL'],
];

function secretProblems(file: string, text: string): Problem[] {
  const problems: Problem[] = [];
  const at = (index: number | undefined) => `${file}:${lineOf(text, index ?? 0)}`;
  for (const [shape, label] of SECRET_SHAPES) {
    for (const match of text.matchAll(shape)) {
      problems.push(`${at(match.index)}: valor com cara de segredo (${label})`);
    }
  }
  // Blob sem barra com maiúsculas, minúsculas e dígitos (chave VAPID, segredo OAuth, token).
  for (const match of text.matchAll(/[A-Za-z0-9+_=-]{32,}/g)) {
    const blob = match[0];
    if (/[A-Z]/.test(blob) && /[a-z]/.test(blob) && /\d/.test(blob)) {
      problems.push(
        `${at(match.index)}: valor com cara de segredo (blob de ${blob.length} caracteres)`,
      );
    }
  }
  // `-e NOME=…` de variável secreta numa linha de comando, com qualquer valor (inclusive
  // `"$NOME"`, que o shell expande): o valor iria para o histórico e para o `ps`. O certo é só o
  // nome (`-e NOME`), lido do ambiente carregado do arquivo 0600.
  for (const match of text.matchAll(
    new RegExp(`(?:^|\\s)(?:-e|--env)\\s+["']?(${SECRET_VARIABLES.join('|')})=`, 'gm'),
  )) {
    problems.push(`${at(match.index)}: -e ${match[1]}=… põe o segredo na linha de comando`);
  }
  const assignment = new RegExp(
    `\\b(${SECRET_VARIABLES.join('|')})\\s*[=:]\\s*(?:'([^'\\n]*)'|"([^"\\n]*)"|([^\\s'"\`]*))`,
    'g',
  );
  for (const match of text.matchAll(assignment)) {
    const value = match[2] ?? match[3] ?? match[4] ?? '';
    if (match[1] === 'LARAVEL_DATABASE_URL' && /^[a-z]+:\/\/[^:]+:\$\{[A-Z_]+\}@/.test(value)) {
      continue;
    }
    if (!PLACEHOLDER_VALUE.test(value.trim())) {
      problems.push(`${at(match.index)}: ${match[1]} com valor escrito no documento`);
    }
  }
  return problems;
}

// ---------------------------------------------------------------------------
// 8. Ordem da troca, ensaio, plano de volta, restauração e limpeza

/**
 * A seção que começa no título e vai até o próximo título do mesmo nível ou acima. Linhas dentro de
 * blocos de código (```) não são títulos: o comentário `# …` de um script não corta a seção.
 */
function section(text: string, heading: RegExp): { body: string; offset: number } {
  const start = text.search(heading);
  if (start < 0) {
    return { body: '', offset: 0 };
  }
  const level = /^#+/.exec(text.slice(start))?.[0] ?? '##';
  const headingEnd = text.indexOf('\n', start) < 0 ? text.length : text.indexOf('\n', start);
  const title = new RegExp(`^#{1,${level.length}} `);
  let fenced = false;
  let position = headingEnd + 1;
  for (const line of text.slice(headingEnd + 1).split('\n')) {
    if (/^\s*```/.test(line)) {
      fenced = !fenced;
    } else if (!fenced && title.test(line)) {
      return { body: text.slice(start, position), offset: start };
    }
    position += line.length + 1;
  }
  return { body: text.slice(start), offset: start };
}

/** Scripts da imagem que um `docker compose run … worker` roda no lugar do worker. */
const ONE_OFF_SCRIPT = /\/app\/worker\/dist\/(?:import-laravel|cli|create-owner|migrate)\.js\b/;

/**
 * Comandos que ligam o processo do worker: `up`/`start`/`restart`/`create` com o serviço
 * `worker` ou sem serviço nenhum (todos), em qualquer forma (`-d`, `--detach`, `--build`…), e
 * `run … worker` sem um script avulso da imagem (sem comando, ele roda o worker).
 */
function workerStarts(text: string): Array<{ index: number; bare: boolean; command: string }> {
  const found: Array<{ index: number; bare: boolean; command: string }> = [];
  const joined = text.replace(/\\\n\s*/g, ' ');
  for (const match of joined.matchAll(
    /docker compose\s+(up|start|restart|create|run)\b([^\n]*)/g,
  )) {
    const sub = match[1] ?? '';
    const rest = match[2] ?? '';
    const end = COMMAND_END.exec(rest);
    const args = end ? rest.slice(0, end.index) : rest;
    const tokens = args.split(/\s+/).filter(Boolean);
    const positionals: string[] = [];
    for (let index = 0; index < tokens.length; index += 1) {
      const token = tokens[index] ?? '';
      if (token.startsWith('-')) {
        if (VALUE_OPTIONS.has(token)) {
          index += 1;
        }
        continue;
      }
      positionals.push(token.replace(/^["']|["'.,:]+$/g, ''));
    }
    const command = `docker compose ${sub}${args}`.trim();
    if (sub === 'run') {
      if (
        positionals[0] === 'worker' &&
        !ONE_OFF_SCRIPT.test(args) &&
        !args.includes('--entrypoint')
      ) {
        found.push({ index: match.index ?? 0, bare: false, command });
      }
      continue;
    }
    if (positionals.length === 0 || positionals.includes('worker')) {
      found.push({ index: match.index ?? 0, bare: positionals.length === 0, command });
    }
  }
  // O container do worker ligado direto pelo Docker (`docker start recjota-worker-1`), por fora
  // do compose: liga do mesmo jeito.
  for (const match of joined.matchAll(
    /docker (?:container )?(?:start|restart|unpause)\b[^\n`;&|]*?\b[\w.-]*worker[\w.-]*/g,
  )) {
    found.push({ index: match.index ?? 0, bare: false, command: match[0].trim() });
  }
  return found.sort((a, b) => a.index - b.index);
}

/** Comandos que param o worker: `stop`/`down`/`kill`/`rm -s` com o serviço `worker` ou sem serviço. */
function workerStops(text: string): Array<{ index: number; command: string }> {
  const found: Array<{ index: number; command: string }> = [];
  const joined = text.replace(/\\\n\s*/g, ' ');
  for (const match of joined.matchAll(/docker compose\s+(stop|down|kill)\b([^\n]*)/g)) {
    const rest = match[2] ?? '';
    const end = COMMAND_END.exec(rest);
    const args = end ? rest.slice(0, end.index) : rest;
    const positionals = args
      .split(/\s+/)
      .filter((token) => token !== '' && !token.startsWith('-'))
      .map((token) => token.replace(/^["']|["'.,:]+$/g, ''));
    if (match[1] === 'down' || positionals.length === 0 || positionals.includes('worker')) {
      found.push({ index: match.index ?? 0, command: `docker compose ${match[1]}${args}`.trim() });
    }
  }
  return found;
}

/**
 * `docker compose exec worker …` com o worker parado não roda (o compose diz que o serviço não
 * está rodando): depois de um `stop` do worker, até a próxima subida dele, a CLI vai por
 * `run --rm --no-deps worker`. A seção 6 começa com o worker parado (ele só liga no 6.11); cada
 * subseção fora dela começa com ele ligado.
 */
function stoppedWorkerExecProblems(text: string): Problem[] {
  const problems: Problem[] = [];
  const blocks: Array<{ body: string; offset: number; running: boolean }> = [];
  const six = section(text, /^## 6\. /m);
  if (six.body !== '') {
    blocks.push({ ...six, running: false });
  }
  for (const match of text.matchAll(/^### (?!6\.)\d+\.\d+ /gm)) {
    const sub = section(text.slice(match.index ?? 0), /^### /m);
    blocks.push({ body: sub.body, offset: match.index ?? 0, running: true });
  }
  for (const block of blocks) {
    const events = [
      ...workerStarts(block.body).map(({ index }) => ({ index, kind: 'start' as const })),
      ...workerStops(block.body).map(({ index }) => ({ index, kind: 'stop' as const })),
      ...[
        ...block.body.replace(/\\\n\s*/g, ' ').matchAll(/docker compose exec (?:-T )?worker\b/g),
      ].map((match) => ({ index: match.index ?? 0, kind: 'exec' as const })),
    ].sort((a, b) => a.index - b.index);
    let running = block.running;
    for (const event of events) {
      if (event.kind === 'start') {
        running = true;
      } else if (event.kind === 'stop') {
        running = false;
      } else if (!running) {
        problems.push(
          `${DEPLOY}:${lineOf(text, block.offset + event.index)}: "docker compose exec worker" com o worker parado não roda (use docker compose run --rm --no-deps worker)`,
        );
      }
    }
  }
  return problems;
}

function stepNumber(body: string, title: RegExp): number | null {
  const match = new RegExp(`^### 6\\.(\\d+) ${title.source}`, 'm').exec(body);
  return match ? Number(match[1]) : null;
}

/**
 * A ordem da troca (seção 6). O Laravel para antes de tudo e a trava de três caixas vem antes do
 * primeiro comando do importador; o worker só liga depois do último comando do importador, com
 * uma trava no meio, e liga (senão o sistema fica sem publicar); nenhum `up` sem serviços. O
 * ensaio de uma semana antes faz a faixa de passos que vai até o `--simular` sem o "Parar o
 * Laravel" (que derrubaria a produção uma semana antes), sem a importação e sem o worker.
 */
function cutoverOrderProblems(text: string): Problem[] {
  const { body, offset } = section(text, /^## 6\. /m);
  if (body === '') {
    return [`${DEPLOY}: falta a seção "## 6." (dia da troca)`];
  }
  const problems: Problem[] = [];
  const at = (index: number) => `${DEPLOY}:${lineOf(text, offset + index)}`;
  const stopLaravel = body.search(/^### 6\.\d+ Parar o Laravel/m);
  const imports = [...body.matchAll(/import-laravel\.js/g)].map((match) => match.index ?? 0);
  const travas = [...body.matchAll(/\*\*Trava\b/g)].map((match) => match.index ?? 0);
  const rollback = body.search(/^### 6\.\d+ Plano de volta/m);
  const starts = workerStarts(body).filter(({ index }) => rollback < 0 || index < rollback);
  if (stopLaravel < 0) {
    problems.push(`${DEPLOY}: a seção 6 não tem o passo "Parar o Laravel"`);
  }
  if (imports.length === 0) {
    problems.push(`${DEPLOY}: a seção 6 não roda o importador`);
    return problems;
  }
  const firstImport = Math.min(...imports);
  const lastImport = Math.max(...imports);
  if (stopLaravel >= 0 && stopLaravel > firstImport) {
    problems.push(`${at(firstImport)}: o importador aparece antes de parar o Laravel`);
  }
  if (stopLaravel >= 0 && !travas.some((trava) => trava > stopLaravel && trava < firstImport)) {
    problems.push(`${at(firstImport)}: falta a trava de "Parar o Laravel" antes do importador`);
  }
  for (const start of starts) {
    if (start.bare) {
      problems.push(`${at(start.index)}: "${start.command}" sem serviços na troca sobe o worker`);
    } else if (start.index < lastImport) {
      problems.push(`${at(start.index)}: o worker sobe antes do último comando do importador`);
    }
  }
  const after = starts.filter((start) => !start.bare && start.index > lastImport);
  if (after.length === 0) {
    problems.push(`${DEPLOY}: a seção 6 não liga o worker depois da importação`);
  } else if (!travas.some((trava) => trava > lastImport && trava < (after[0]?.index ?? 0))) {
    problems.push(`${at(after[0]?.index ?? 0)}: falta a trava antes de ligar o worker`);
  }
  problems.push(...rehearsalProblems(body, (index) => at(index)));
  return problems;
}

function rehearsalProblems(body: string, at: (index: number) => string): Problem[] {
  // O item inteiro, até o próximo item ou parágrafo (com a flag m, um `$` solto pararia no fim
  // da primeira linha e o resto do ensaio ficaria sem conferência).
  const match = /^- \[ \] Ensaio\b[\s\S]*?(?=\n- \[|\n\n|$(?![\s\S]))/m.exec(body);
  if (match === null) {
    return [`${DEPLOY}: a seção 6 não tem o ensaio de uma semana antes`];
  }
  const where = at(match.index);
  const text = match[0];
  const stop = stepNumber(body, /Parar o Laravel/);
  const simulate = stepNumber(body, /Simular/);
  const named: Array<[number | null, string]> = [
    [stop, 'Parar o Laravel'],
    [stepNumber(body, /Importar/), 'Importar'],
    [stepNumber(body, /Virar o DNS/), 'Virar o DNS e subir o worker'],
  ];
  const forbidden = named.map(([step]) => step).filter((step): step is number => step !== null);
  const ranges = [...text.matchAll(/6\.(\d+) a 6\.(\d+)/g)].map(
    (range) => [Number(range[1]), Number(range[2])] as const,
  );
  const problems: Problem[] = [];
  if (ranges.length === 0) {
    problems.push(`${where}: o ensaio não diz a faixa de passos (6.X a 6.Y)`);
  }
  for (const [from, to] of ranges) {
    for (const step of forbidden) {
      if (step >= from && step <= to) {
        problems.push(`${where}: o ensaio (6.${from} a 6.${to}) inclui o passo 6.${step}`);
      }
    }
  }
  if (simulate !== null && !ranges.some(([from, to]) => simulate >= from && simulate <= to)) {
    problems.push(`${where}: o ensaio não chega ao passo 6.${simulate} (simular)`);
  }
  // Fora das faixas, o passo proibido só aparece negado ("pule o 6.3", "nunca o 6.9 nem o 6.11"):
  // "faça também o 6.9" mandaria importar com os tokens reais e o Laravel no ar.
  const outsideRanges = text.replace(/6\.\d+ a 6\.\d+/g, ' ');
  for (const [step, name] of named) {
    if (step === null) {
      continue;
    }
    for (const cited of outsideRanges.matchAll(
      new RegExp(`(\\S+\\s+\\S+\\s+)6\\.${step}(?!\\d)`, 'g'),
    )) {
      if (!/\b(?:pule|sem|nunca|nem|não)\b/i.test(cited[1] ?? '')) {
        problems.push(`${where}: o ensaio cita o passo 6.${step} (${name}) sem negá-lo`);
      }
    }
  }
  return problems;
}

/**
 * Plano de volta (6.14): o cron do Laravel é o último passo, depois da volta do DNS, da saída
 * da manutenção (o arquivo `down`), da lista do que o sistema novo publicou, do `UPDATE` que
 * cancela esses posts no Laravel e de uma trava — senão o cron religado publica de novo o que o
 * sistema novo publicou. O `UPDATE` cobre o falho com nova tentativa e o "Publicando", que editar
 * o post no Laravel não tira da fila (só o aprovado e o agendado), e nenhuma tela do Laravel leva
 * a "Cancelado". Vale a **primeira** menção a recriar (ou religar) o cron, em qualquer passo e
 * com qualquer redação — "não recrie" (a trava) não conta.
 */
const RECREATE_CRON =
  /(?<!\bnão\s)\b(?:recri(?:e|ar|ando)|relig(?:ue|ar|ando)|reativ(?:e|ar))\b[^\n]*?\b(?:cron|tarefa)\b|Tarefas Cron/gi;

function rollbackOrderProblems(text: string): Problem[] {
  const { body, offset } = section(text, /^### 6\.\d+ Plano de volta/m);
  if (body === '') {
    return [`${DEPLOY}: falta o "Plano de volta" na seção 6`];
  }
  const cron = [...body.matchAll(RECREATE_CRON)][0]?.index ?? -1;
  if (cron < 0) {
    return [`${DEPLOY}:${lineOf(text, offset)}: o plano de volta não diz quando recriar o cron`];
  }
  const at = `${DEPLOY}:${lineOf(text, offset + cron)}`;
  const before = body.slice(0, cron);
  const problems: Problem[] = [];
  for (const [pattern, what] of [
    [/registro A do DNS/, 'voltar o DNS'],
    [/storage\/framework\/down/, 'apagar o storage/framework/down'],
    [/\*\*Trava\b/, 'a trava'],
    [/docker compose stop worker/, 'parar o worker'],
    [/published_at >= '/, 'listar os posts que o sistema novo publicou'],
    [
      /UPDATE posts SET status = 'canceled'[^;]*'failed'[^;]*'publishing'/,
      'cancelar no Laravel esses posts, inclusive os falhos e os "Publicando"',
    ],
  ] as const) {
    if (!pattern.test(before)) {
      problems.push(`${at}: o cron do Laravel volta antes de ${what}`);
    }
  }
  return problems;
}

/** Primeiro `docker compose up` que sobe o `web` (com ou sem outros serviços) depois de `from`. */
function webUpAfter(body: string, from: number): number {
  for (const match of body.matchAll(/docker compose up\b([^\n`]*)/g)) {
    if ((match.index ?? 0) > from && /(?:^|\s)web(?:\s|$)/.test(match[1] ?? '')) {
      return match.index ?? 0;
    }
  }
  return -1;
}

/**
 * Restauração do banco (8.4): o backup volta "Agendado" o que foi publicado depois dele, e o
 * worker publicaria de novo. Então: o worker parado antes do `psql` (senão ele despacha no meio);
 * com o banco atual ainda legível, a lista exata do publicado desde a hora do backup, tirada com o
 * worker já parado e antes de restaurar; o `FLUSHALL` depois do `psql` e antes de subir o `web`
 * (os jobs guardados levam a chave de cada post); o `posts:due` pelo `run --rm --no-deps` (com o
 * worker parado o `exec` não roda); a trava com o `posts:cancel` e o aviso do Story (some do perfil
 * em 24 h); e o worker só depois dela.
 */
function restoreOrderProblems(text: string): Problem[] {
  const { body, offset } = section(text, /^### 8\.4 /m);
  if (body === '') {
    return [`${DEPLOY}: falta a seção 8.4 (restaurar o banco)`];
  }
  const at = (index: number) => `${DEPLOY}:${lineOf(text, offset + Math.max(index, 0))}`;
  const restore = body.search(/gunzip -c[^\n]*\|\s*psql\b/);
  const stop = workerStops(body)[0]?.index ?? -1;
  const listing = body.search(/published_at >= '/);
  const flush = body.search(/redis-cli FLUSHALL/);
  const webUp = webUpAfter(body, restore);
  const due = body.search(/cli\.js posts:due/);
  const trava = body.search(/\*\*Trava\b/);
  const cancel = body.search(/cli\.js posts:cancel/);
  const problems: Problem[] = [];
  if (restore < 0) {
    return [`${at(0)}: a restauração não tem o psql do dump`];
  }
  if (stop < 0 || stop > restore) {
    problems.push(`${at(restore)}: o psql da restauração roda sem parar o worker antes`);
  }
  if (listing < 0 || stop < 0 || listing < stop || listing > restore) {
    problems.push(
      `${at(restore)}: a restauração não lista, com o worker parado e antes do psql, o que foi publicado desde a hora do backup`,
    );
  }
  if (flush < restore || (webUp >= 0 && flush > webUp)) {
    problems.push(`${at(restore)}: falta o redis-cli FLUSHALL entre o psql e a subida do web`);
  }
  for (const match of body.matchAll(/docker compose exec (?:-T )?worker\b[^\n`]*posts:due/g)) {
    problems.push(
      `${at(match.index ?? 0)}: o posts:due pelo exec worker não roda com o worker parado (use run --rm --no-deps)`,
    );
  }
  const gated = due > restore && trava > due;
  if (!gated) {
    problems.push(`${at(0)}: a restauração não confere o posts:due antes da trava`);
  }
  if (cancel < trava) {
    problems.push(`${at(trava)}: a trava da restauração não manda cancelar (posts:cancel)`);
  }
  if (!/\bStory\b[\s\S]{0,200}\b24 h\b/.test(body.slice(Math.max(trava, 0)))) {
    problems.push(
      `${at(trava)}: a trava da restauração não avisa que o Story some do perfil em 24 h`,
    );
  }
  for (const start of workerStarts(body)) {
    if (start.bare || !gated || start.index < trava) {
      problems.push(
        `${at(start.index)}: "${start.command}" liga o worker antes da trava do posts:due`,
      );
    }
  }
  return problems;
}

/**
 * "Recomeçar do zero" (6.9): se o worker já ligou, o que ele publicou volta "Agendado" na
 * reimportação e sairia de novo. Então: listar o publicado desde a troca (com o worker parado)
 * antes do `dropdb`; o `FLUSHALL` depois de recriar o banco e antes de subir o `web`; depois da
 * reimportação, o `posts:cancel` e o `posts:due`, e uma trava; e o worker não liga dentro dele
 * (liga no 6.11, com a trava de lá).
 */
function startOverProblems(text: string): Problem[] {
  const { body, offset } = section(text, /^#### Recomeçar do zero/m);
  if (body === '') {
    return [`${DEPLOY}: falta o "#### Recomeçar do zero" no 6.9`];
  }
  const at = (index: number) => `${DEPLOY}:${lineOf(text, offset + Math.max(index, 0))}`;
  const stop = workerStops(body)[0]?.index ?? -1;
  const listing = body.search(/published_at >= '/);
  const drop = body.search(/\bdropdb\b/);
  const create = body.search(/\bcreatedb\b/);
  const flush = body.search(/redis-cli FLUSHALL/);
  const webUp = webUpAfter(body, create);
  const cancel = body.search(/cli\.js posts:cancel/);
  const due = body.search(/cli\.js posts:due/);
  const trava = body.search(/\*\*Trava\b/);
  const problems: Problem[] = [];
  if (drop < 0 || create < drop) {
    return [`${at(0)}: o recomeçar não apaga e recria o banco (dropdb e createdb)`];
  }
  if (listing < 0 || listing > drop || stop < 0 || stop > listing) {
    problems.push(
      `${at(drop)}: o recomeçar não lista, com o worker parado e antes do dropdb, o que o worker já publicou`,
    );
  }
  if (flush < create || webUp < 0 || flush > webUp) {
    problems.push(`${at(create)}: falta o redis-cli FLUSHALL entre o createdb e a subida do web`);
  }
  if (cancel < create || due < create) {
    problems.push(
      `${at(create)}: o recomeçar não cancela (posts:cancel) nem confere (posts:due) depois de reimportar`,
    );
  }
  if (trava < Math.max(cancel, due)) {
    problems.push(`${at(due)}: falta a trava depois do posts:cancel e do posts:due`);
  }
  for (const start of workerStarts(body)) {
    problems.push(`${at(start.index)}: "${start.command}" liga o worker dentro do recomeçar`);
  }
  return problems;
}

/** O bloco da trava (do `**Trava` até o próximo bloco de código ou subtítulo). */
function travaBlock(body: string): string {
  const start = body.search(/\*\*Trava\b/);
  if (start < 0) {
    return '';
  }
  const rest = body.slice(start);
  const end = rest.search(/^```|^#{2,4} /m);
  return end < 0 ? rest : rest.slice(0, end);
}

/**
 * A trava de antes do worker (6.11) confere as três coisas: o Laravel parado, a importação com
 * código 0 e a cópia dos arquivos sem falhas, e as datas (um fuso errado desloca todas as datas
 * sem erro, e o worker publicaria nessas horas).
 */
function cutoverTravaProblems(text: string): Problem[] {
  const { body, offset } = section(text, /^### 6\.\d+ Virar o DNS/m);
  const trava = travaBlock(body);
  const problems: Problem[] = [];
  for (const [pattern, what] of [
    [/Laravel continua parado/, 'o Laravel parado'],
    [
      /importação terminou com código 0 e a cópia dos arquivos sem falhas/,
      'a importação com código 0 e a cópia dos arquivos sem falhas',
    ],
    [/datas conferidas/, 'as datas conferidas'],
  ] as const) {
    if (!pattern.test(trava)) {
      problems.push(`${DEPLOY}:${lineOf(text, offset)}: a trava do 6.11 não confere ${what}`);
    }
  }
  return problems;
}

/**
 * A conferência do dia (6.12) tem o que os contratos da §31 pedem e o dia da troca precisa: o
 * monitor externo trocado de `/health` para `/api/health` (o antigo alertaria sem parar), o
 * primeiro post agendado saindo na hora e uma renovação de token com o token importado.
 */
function conferenceProblems(text: string): Problem[] {
  const { body, offset } = section(text, /^### 6\.\d+ Conferência/m);
  const items = body.split(/\n- \[ \] /);
  const problems: Problem[] = [];
  for (const [patterns, what] of [
    [
      [/monitoramento/, /`\/health`/, /\/api\/health/],
      'a troca do monitor de /health para /api/health',
    ],
    [[/post agendado/, /na hora/, /"Publicado"/], 'o primeiro post agendado saindo na hora'],
    [[/renovação de token/, /"Token vence em"/], 'uma renovação de token'],
  ] as const) {
    if (!items.some((item) => patterns.every((pattern) => pattern.test(item)))) {
      problems.push(`${DEPLOY}:${lineOf(text, offset)}: a conferência (6.12) não tem ${what}`);
    }
  }
  return problems;
}

/**
 * Limpeza: o MariaDB temporário sai com o volume (`docker rm -v`: a imagem declara um volume
 * com a cópia do banco), o arquivo de segredos e o dump saem com `shred -u`, nunca `rm`, e as
 * variáveis secretas carregadas no shell saem com `unset`.
 */
const LOADED_SECRETS = [
  'LARAVEL_DATABASE_URL',
  'LARAVEL_APP_KEY',
  'LARAVEL_PREVIOUS_KEYS',
  'LARAVEL_DB_TIME_ZONE',
  'MARIADB_ROOT_PASSWORD',
];

function cleanupProblems(text: string): Problem[] {
  const problems: Problem[] = [];
  for (const match of text.matchAll(/docker (?:container )?rm\b([^\n`;&|]*)/g)) {
    const args = match[1] ?? '';
    if (args.includes('laravel-mysql') && !/(?:^|\s)(?:-[a-z]*v[a-z]*|--volumes)\b/.test(args)) {
      problems.push(
        `${DEPLOY}:${lineOf(text, match.index ?? 0)}: docker rm do laravel-mysql sem -v deixa a cópia do banco num volume`,
      );
    }
  }
  for (const match of text.matchAll(/(?<![\w-])rm\s+(?:-[a-z]+\s+)*([^\n`;&|]*)/g)) {
    if (/importacao\.env|laravel\.sql/.test(match[1] ?? '')) {
      problems.push(
        `${DEPLOY}:${lineOf(text, match.index ?? 0)}: rm no arquivo de segredos ou no dump (use shred -u)`,
      );
    }
  }
  const { body } = section(text, /^### 6\.\d+ Limpar/m);
  if (
    !/shred -u[^\n]*importacao\.env[^\n]*laravel\.sql|shred -u[^\n]*laravel\.sql[^\n]*importacao\.env/.test(
      body,
    )
  ) {
    problems.push(
      `${DEPLOY}: a limpeza (6.13) não passa shred -u no arquivo de segredos e no dump`,
    );
  }
  const unset = body
    .split('\n')
    .filter((line) => /^\s*unset\s/.test(line))
    .join(' ');
  for (const name of LOADED_SECRETS) {
    if (!new RegExp(`\\b${name}\\b`).test(unset)) {
      problems.push(`${DEPLOY}: a limpeza (6.13) não tira ${name} do shell (unset)`);
    }
  }
  return problems;
}

/**
 * Nenhum `docker run` (nem `docker compose run`) do DEPLOY.md publica porta, usa a rede do host
 * ou roda privilegiado: o Docker abre a porta publicada por fora do `ufw` (o MariaDB temporário
 * ficaria com o root exposto na internet).
 */
function dockerRunProblems(text: string): Problem[] {
  const problems: Problem[] = [];
  const joined = text.replace(/\\\n\s*/g, ' ');
  for (const match of joined.matchAll(/docker (?:compose )?run\b([^\n`]*)/g)) {
    const tokens = (match[1] ?? '').split(/\s+/).filter(Boolean);
    for (const [index, token] of tokens.entries()) {
      const next = tokens[index + 1] ?? '';
      const publishes =
        /^(?:-p|--publish(?:=.*)?|-P|--publish-all|--service-ports)$/.test(token) ||
        /^-p\d/.test(token);
      const hostNetwork =
        /^--(?:network|net)=host$/.test(token) ||
        (/^--(?:network|net)$/.test(token) && next === 'host');
      if (publishes || hostNetwork || token === '--privileged') {
        problems.push(
          `${DEPLOY}:${lineOf(joined, match.index ?? 0)}: "${token}${hostNetwork && !token.includes('=') ? ` ${next}` : ''}" num docker run expõe o container (o Docker passa por cima do ufw)`,
        );
      }
    }
  }
  return problems;
}

/**
 * As permissões que guardam os segredos e os dados de todos os clientes: o `.env` 0600, as pastas
 * da troca e dos backups 0700 (criadas já fechadas com `install -d -m 700`, nunca `mkdir`), o
 * arquivo de segredos criado 0600 antes de receber a senha, e o script semanal com `umask 077`,
 * `chmod 600` nos arquivos (o `docker compose cp` e o container não seguem o `umask`) e ele mesmo
 * 0700.
 */
function permissionProblems(text: string): Problem[] {
  const problems: Problem[] = [];
  const script =
    /```bash\n(#!\/bin\/sh\n[\s\S]*?)```/.exec(section(text, /^### 8\.2 /m).body)?.[1] ?? '';
  for (const [where, pattern, what] of [
    [text, /^chmod 600 \.env$/m, 'chmod 600 .env'],
    [text, /^install -d -m 700 ~\/troca$/m, 'install -d -m 700 ~/troca'],
    [text, /^install -d -m 700 \/root\/troca\b/m, 'install -d -m 700 /root/troca'],
    [
      text,
      /^install -m 600 \/dev\/null \/root\/troca\/importacao\.env$/m,
      'install -m 600 /dev/null /root/troca/importacao.env',
    ],
    [
      text,
      /^sudo install -d -m 700 \/srv\/recjota-backups$/m,
      'sudo install -d -m 700 /srv/recjota-backups',
    ],
    [
      text,
      /^sudo chmod 700 \/usr\/local\/sbin\/recjota-backup-semanal\.sh$/m,
      'sudo chmod 700 /usr/local/sbin/recjota-backup-semanal.sh',
    ],
    [script, /^umask 077$/m, 'umask 077 no script semanal'],
    [script, /^chmod 600 "\$destino"\/\*$/m, 'chmod 600 "$destino"/* no script semanal'],
  ] as const) {
    if (!pattern.test(where)) {
      problems.push(`${DEPLOY}: falta ${what}`);
    }
  }
  for (const match of text.matchAll(
    /\bmkdir\b[^\n`]*(?:\/srv\/recjota-backups|~\/troca|\/root\/troca|\/home\/deploy\/troca)/g,
  )) {
    problems.push(
      `${DEPLOY}:${lineOf(text, match.index ?? 0)}: mkdir numa pasta de segredos ou backups (use install -d -m 700)`,
    );
  }
  return problems;
}

/**
 * Todo exemplo de fuso ("ex.: …") num parágrafo que fala do `LARAVEL_DB_TIME_ZONE` ou do
 * `TIMEDIFF` é um valor que o importador aceita (o `TIMEDIFF` cru, `-03:00:00`, ele recusa).
 */
function timeZoneExampleProblems(
  file: string,
  text: string,
  accepts: (value: string) => boolean,
): Problem[] {
  const problems: Problem[] = [];
  let offset = 0;
  for (const paragraph of text.split(/(\n[ \t]*\n)/)) {
    if (/LARAVEL_DB_TIME_ZONE|TIMEDIFF/.test(paragraph)) {
      for (const match of paragraph.matchAll(/ex\.:\s*`?([^\s,;)'"`>]+)/g)) {
        const value = match[1] ?? '';
        if (!accepts(value)) {
          problems.push(
            `${file}:${lineOf(text, offset + (match.index ?? 0))}: o exemplo de fuso "${value}" o importador recusa`,
          );
        }
      }
    }
    offset += paragraph.length;
  }
  return problems;
}

/**
 * No compose, só o `caddy` publica portas (`ports`/`expose`): o Docker abre as publicadas por fora
 * do `ufw`. E nenhum serviço usa a rede, o PID ou o IPC do host nem roda privilegiado — com
 * `network_mode: host` o Redis e o Postgres escutariam direto nas interfaces da VPS.
 */
function publishedPortsProblems(yaml: string): Problem[] {
  const problems: Problem[] = [];
  let section: string | null = null;
  let service: string | null = null;
  for (const [index, line] of yaml.split('\n').entries()) {
    const top = /^([a-z][\w-]*):/.exec(line);
    if (top) {
      section = top[1] ?? null;
      service = null;
      continue;
    }
    const key = /^ {2}([a-z][\w-]*):/.exec(line);
    if (key && section === 'services') {
      service = key[1] ?? null;
      continue;
    }
    if (section !== 'services') {
      continue;
    }
    const at = `docker-compose.yml:${index + 1}`;
    if (service !== 'caddy' && /^ {4}(?:ports|expose):/.test(line)) {
      problems.push(`${at}: o serviço "${service}" publica portas (só o caddy pode)`);
    }
    if (/^ {4}(?:network_mode|pid|ipc):\s*["']?host\b/.test(line)) {
      problems.push(`${at}: o serviço "${service}" usa o host direto (${line.trim()})`);
    }
    if (/^ {4}privileged:\s*true\b/.test(line)) {
      problems.push(`${at}: o serviço "${service}" roda privilegiado`);
    }
  }
  return problems;
}

// ---------------------------------------------------------------------------
// 9. Proxy (Caddy)

/**
 * A partir de que versão o Caddy conhece cada opção que o Caddyfile usa (conferido no
 * `caddyconfig/httpcaddyfile/serveroptions.go` de cada tag: da v2.11.0 à v2.11.4 o bloco
 * `timeouts` só aceita `read_body`, `read_header`, `write` e `idle`, e o resto derruba o Caddy com
 * "unrecognized timeouts option").
 */
const CADDY_OPTION_SINCE: Readonly<Record<string, readonly [number, number, number]>> = {
  write_idle: [2, 11, 5],
  read_body_idle: [2, 11, 5],
};
/** No bloco `timeouts`, só estes, cada um com uma duração só (o 2º valor seria a taxa mínima). */
const CADDY_TIMEOUTS_ALLOWED = new Set(['write_idle', 'read_body_idle', 'read_header', 'idle']);

function caddyProblems(files: Readonly<Record<string, string>>): Problem[] {
  const problems: Problem[] = [];
  const images = new Map<string, string[]>();
  for (const [name, text] of Object.entries(files)) {
    if (name.endsWith('Caddyfile')) {
      continue;
    }
    // Comentários de YAML e de shell não contam (um comentário pode citar a tag antiga).
    const code = text.replace(/(^|\s)#.*$/gm, '$1');
    for (const match of code.matchAll(/\bcaddy:([\w.-]+)/g)) {
      const tag = match[1] ?? '';
      images.set(tag, [...(images.get(tag) ?? []), name]);
    }
  }
  if (images.size !== 1) {
    problems.push(
      `a imagem do Caddy tem de ser uma só (fixada) no compose, no CI e no script: ${[...images.keys()].join(', ') || 'nenhuma'}`,
    );
  }
  const caddyfile = Object.entries(files).find(([name]) => name.endsWith('Caddyfile'))?.[1] ?? '';
  const directives = caddyfile
    .split('\n')
    .map((line) => line.replace(/#.*$/, '').trim())
    .filter(Boolean);
  const used = Object.keys(CADDY_OPTION_SINCE).filter((option) =>
    directives.some((line) => line.startsWith(`${option} `)),
  );
  for (const tag of images.keys()) {
    const version = /^(\d+)\.(\d+)\.(\d+)$/.exec(tag);
    if (version === null) {
      problems.push(
        `a imagem caddy:${tag} não está fixada numa versão exata (x.y.z, ex.: 2.11.9): uma tag flutuante em cache pode ser uma versão sem as opções do Caddyfile`,
      );
      continue;
    }
    const [major, minor, patch] = version.slice(1).map(Number) as [number, number, number];
    for (const option of used) {
      const [needMajor, needMinor, needPatch] = CADDY_OPTION_SINCE[option] ?? [0, 0, 0];
      const older =
        major < needMajor ||
        (major === needMajor && (minor < needMinor || (minor === needMinor && patch < needPatch)));
      if (older) {
        problems.push(
          `a imagem caddy:${tag} não conhece "${option}" do Caddyfile (existe a partir do ${needMajor}.${needMinor}.${needPatch}): o Caddy não sobe`,
        );
      }
    }
  }
  let depth = 0;
  let timeoutsDepth: number | null = null;
  for (const line of directives) {
    if (timeoutsDepth !== null && depth === timeoutsDepth + 1 && line !== '}') {
      const [name = '', ...args] = line.split(/\s+/);
      if (!CADDY_TIMEOUTS_ALLOWED.has(name) || args.length !== 1) {
        problems.push(
          `Caddyfile: "${line}" no bloco timeouts (só write_idle, read_body_idle, read_header e idle, com uma duração só: prazo total ou taxa mínima corta a exportação longa ou lenta)`,
        );
      }
    }
    if (/^timeouts\s*\{$/.test(line)) {
      timeoutsDepth = depth;
    }
    depth += (line.match(/\{/g) ?? []).length - (line.match(/\}/g) ?? []).length;
    if (timeoutsDepth !== null && depth <= timeoutsDepth) {
      timeoutsDepth = null;
    }
    if (/^(?:response_buffers|flush_interval|buffer_responses)\b/.test(line)) {
      problems.push(
        `Caddyfile: "${line}" mexe no repasse da resposta (o Caddy já repassa sem buffer; a exportação .zip e /m/ não podem esperar)`,
      );
    }
    if (/^(?:read_timeout|write_timeout)\s+\S/.test(line)) {
      problems.push(
        `Caddyfile: "${line}" põe prazo no transporte até o web (corta a exportação longa nas pausas)`,
      );
    }
  }
  return problems;
}

// ---------------------------------------------------------------------------
// Dados reais

const deployText = read(DEPLOY);
const manualText = read(MANUAL);
const exampleText = read('.env.example');
const example = exampleVariables(exampleText);
const knownVariables = new Set<string>([...example, ...ENV_VARIABLES, ...IMPORT_ENV_VARIABLES]);
const compose = parseCompose(read('docker-compose.yml'));
const imageFiles = `${read('Dockerfile')}\n${read('docker-compose.yml')}`;
const volumeDirs = dataDirs(read('docker-compose.yml'));
const entries = workerEntries(read('scripts/build-worker.mjs'));
const appDir = path.join(root, 'src', 'app');
const importOptions = new Set(Object.keys(IMPORT_CLI_OPTIONS));
const createOwnerOptions = parseArgsOptions(read('scripts/create-owner.ts'));
const corpus = labelCorpus(
  sourceFiles(path.join(root, 'src')).map((file) => ({ file, text: readFileSync(file, 'utf8') })),
);
const workflow = path.join(root, '..', '.github', 'workflows', 'webapp.yml');
const proxyFiles: Record<string, string> = {
  'docker-compose.yml': read('docker-compose.yml'),
  'scripts/check-caddy-logs.sh': read('scripts/check-caddy-logs.sh'),
  'docker/Caddyfile': read('docker/Caddyfile'),
  ...(existsSync(workflow)
    ? { '.github/workflows/webapp.yml': readFileSync(workflow, 'utf8') }
    : {}),
};

describe('DEPLOY.md e MANUAL.md conferem com o código', () => {
  it('toda variável do .env.example é explicada no DEPLOY.md, e toda variável citada existe no .env.example, no env.ts ou no importador', () => {
    expect(example.size).toBeGreaterThan(40);
    expect([
      ...missingExampleVariableProblems(deployText, example),
      ...unknownVariableProblems(DEPLOY, deployText, knownVariables),
      ...unknownVariableProblems(MANUAL, manualText, knownVariables),
    ]).toEqual([]);
  });

  it('todo serviço citado num comando docker compose existe no docker-compose.yml, e todo volume ou rede recjota_* também', () => {
    expect(compose.project).toBe('recjota');
    expect(compose.services).toEqual(
      new Set(['caddy', 'web', 'worker', 'postgres', 'redis', 'backup']),
    );
    expect(composeProblems(DEPLOY, deployText, compose)).toEqual([]);
    expect(composeProblems(MANUAL, manualText, compose)).toEqual([]);
  });

  it('todo caminho dentro da imagem confere com o Dockerfile, o compose e os bundles do build-worker', () => {
    expect(entries).toEqual(
      new Set(['worker', 'migrate', 'create-owner', 'import-laravel', 'cli']),
    );
    expect(volumeDirs).toEqual(['/data/storage', '/data/backups', '/backups']);
    expect(imagePathProblems(DEPLOY, deployText, entries, imageFiles, volumeDirs)).toEqual([]);
  });

  it('todo comando da CLI, opção do importador e do create-owner citados existem no código', () => {
    expect(importOptions).toEqual(new Set(['simular', 'so-arquivos', 'arquivos', 'ajuda', 'help']));
    expect(createOwnerOptions.has('link')).toBe(true);
    expect([
      ...cliProblems(DEPLOY, deployText, COMMANDS),
      ...scriptOptionProblems(DEPLOY, deployText, 'import-laravel.js', importOptions),
      ...scriptOptionProblems(DEPLOY, deployText, 'create-owner.js', createOwnerOptions),
    ]).toEqual([]);
    // A tabela da seção 10 cita todo comando da CLI que faz algo (os sem equivalente só explicam).
    const cited = new Set(
      [...deployText.matchAll(/cli\.js ([a-z][\w:-]*)/g)].map((match) => match[1]),
    );
    const working = COMMANDS.filter((command: CliCommandShape) => command.lenient !== true);
    expect(working.length).toBeGreaterThan(8);
    expect(working.map((command) => command.name).filter((name) => !cited.has(name))).toEqual([]);
  });

  it('toda rota citada existe em src/app (/api/health, /api/health/live, callbacks, webhook, /m/), e as do Laravel são só as listadas', () => {
    for (const route of [
      '/api/health',
      '/api/health/live',
      '/api/oauth/instagram/callback',
      '/api/oauth/google/callback',
      '/api/oauth/microsoft/callback',
      '/api/webhooks/instagram',
      '/m/<token>',
    ]) {
      expect(deployText, route).toContain(route);
    }
    expect(routeProblems(DEPLOY, deployText, appDir)).toEqual([]);
    expect(routeProblems(MANUAL, manualText, appDir)).toEqual([]);
  });

  it('todo rótulo de tela entre aspas no MANUAL.md existe no código', () => {
    expect(quotedLabels(manualText).length).toBeGreaterThan(250);
    expect(labelProblems(MANUAL, manualText, corpus)).toEqual([]);
  });

  it('nenhum valor com cara de segredo no DEPLOY.md nem no MANUAL.md', () => {
    expect([...secretProblems(DEPLOY, deployText), ...secretProblems(MANUAL, manualText)]).toEqual(
      [],
    );
  });

  it('na troca, o Laravel para antes do importador e o worker só sobe depois do último comando do importador', () => {
    expect(cutoverOrderProblems(deployText)).toEqual([]);
  });

  it('o ensaio não para o Laravel, o plano de volta religa o cron por último, a restauração confere o posts:due antes do worker e a limpeza apaga o volume do MariaDB e passa shred', () => {
    expect([
      ...rollbackOrderProblems(deployText),
      ...restoreOrderProblems(deployText),
      ...cleanupProblems(deployText),
    ]).toEqual([]);
  });

  it('o recomeçar do zero lista o que o worker já publicou antes do dropdb, zera o Redis e só libera o worker depois do posts:cancel, do posts:due e de uma trava', () => {
    expect(startOverProblems(deployText)).toEqual([]);
  });

  it('a trava do 6.11 confere o Laravel parado, a importação com os arquivos e as datas; a conferência do 6.12 troca o monitor, vê o primeiro post agendado sair na hora e uma renovação de token', () => {
    expect([...cutoverTravaProblems(deployText), ...conferenceProblems(deployText)]).toEqual([]);
  });

  it('nenhum docker compose exec worker com o worker parado, nenhum docker run publica porta ou usa a rede do host, e as permissões dos segredos e dos backups estão no guia', () => {
    expect([
      ...stoppedWorkerExecProblems(deployText),
      ...dockerRunProblems(deployText),
      ...permissionProblems(deployText),
    ]).toEqual([]);
  });

  it('o próximo passo e o recomeçar que o importador imprime são os comandos do DEPLOY.md (6.9 e 6.11), e todo exemplo de fuso do LARAVEL_DB_TIME_ZONE o importador aceita', () => {
    const cutover = section(deployText, /^### 6\.\d+ Virar o DNS/m).body;
    for (const command of [
      'docker compose up -d caddy worker backup',
      'docker compose exec worker node /app/worker/dist/cli.js media:derivatives',
    ]) {
      expect(NEXT_STEP_AFTER_IMPORT, command).toContain(command);
      expect(cutover, command).toContain(command);
    }
    const startOver = section(deployText, /^#### Recomeçar do zero/m).body;
    const commands = [...START_OVER.matchAll(/docker compose [^;—]+/g)].map((match) =>
      (match[0] ?? '').trim(),
    );
    expect(commands.length).toBe(5);
    for (const command of commands) {
      expect(startOver, command).toContain(command);
    }
    const accepts = (value: string) =>
      parseImportArgs(
        [],
        {
          LARAVEL_DATABASE_URL: 'mysql://usuario@laravel-mysql:3306/laravel',
          LARAVEL_APP_KEY: 'x',
          LARAVEL_DB_TIME_ZONE: value,
        },
        () => 'postgres://x@y/z',
      ).ok;
    expect([...deployText.matchAll(/LARAVEL_DB_TIME_ZONE='[^']*ex\.:/g)].length).toBe(1);
    expect([
      ...timeZoneExampleProblems(DEPLOY, deployText, accepts),
      ...timeZoneExampleProblems('.env.example', exampleText, accepts),
    ]).toEqual([]);
  });

  it('no docker-compose.yml só o caddy publica portas, e nenhum serviço usa a rede do host nem roda privilegiado', () => {
    expect(publishedPortsProblems(read('docker-compose.yml'))).toEqual([]);
  });

  it('o DEPLOY.md ensina a converter o TIMEDIFF do MySQL: o valor à esquerda de "vira" o importador recusa, o da direita ele aceita', () => {
    const pairs = [...deployText.matchAll(/`([+-]?\d\d:\d\d:\d\d)` vira `([+-]\d\d:\d\d)`/g)];
    expect(pairs.length).toBeGreaterThanOrEqual(2);
    const env = {
      LARAVEL_DATABASE_URL: 'mysql://usuario@laravel-mysql:3306/laravel',
      LARAVEL_APP_KEY: 'x',
    };
    const accepts = (value: string) =>
      parseImportArgs([], { ...env, LARAVEL_DB_TIME_ZONE: value }, () => 'postgres://x@y/z').ok;
    for (const [, raw = '', converted = ''] of pairs) {
      expect(accepts(raw), raw).toBe(false);
      expect(accepts(converted), converted).toBe(true);
    }
  });

  it('o gerador das chaves VAPID é o mesmo no DEPLOY.md, no .env.example e no aviso do start', () => {
    expect(deployText).toContain(VAPID_GENERATE_COMMAND);
    expect(exampleText).toContain(VAPID_GENERATE_COMMAND.replace(/\\'/g, "'"));
    expect(exampleText).not.toContain('/root/importacao.env');
  });

  it('a imagem do Caddy é a mesma versão fixada no compose, no CI e no script, e o Caddyfile não liga buffer nem prazo total', () => {
    expect(caddyProblems(proxyFiles)).toEqual([]);
    // A versão exata, que conhece write_idle e read_body_idle (2.11.5 ou mais nova).
    expect(proxyFiles['docker-compose.yml']).toContain('image: caddy:2.11.9');
  });
});

describe('as checagens pegam o defeito (texto montado)', () => {
  it('variável: a inventada é citada com a linha; a do .env.example que sumiu do DEPLOY também; a de terceiros listada passa', () => {
    const text =
      'Linha 1\nDefina APP_KEY e STORAGE_PATHH.\nMYSQL_PWD fica no shell; UTC_TIMESTAMP() é SQL.';
    expect(unknownVariableProblems('x.md', text, knownVariables)).toEqual([
      'x.md:2: STORAGE_PATHH não existe no .env.example, no env.ts nem no importador',
    ]);
    expect(
      missingExampleVariableProblems(deployText.replace(/\bSMTP_SECURE\b/g, 'SMTP'), example),
    ).toEqual([`${DEPLOY}: a variável SMTP_SECURE do .env.example não é explicada`]);
  });

  it('docker compose: serviço inexistente em exec, run, logs e cp, subcomando inventado e volume que não existe são citados', () => {
    const text = [
      'docker compose exec wrker node /app/worker/dist/cli.js ajuda',
      'docker compose run --rm --no-deps -e LARAVEL_APP_KEY -v /a:/b:ro importer node x.js',
      '`docker compose logs --tail=100 web caddi`',
      'docker compose cp bkp:/backups/x.sql.gz /srv/',
      'docker compose restar worker',
      'docker volume rm recjota_pgdados',
      'createdb recjota_teste',
      '`docker compose ps`, `docker compose up -d web worker`',
    ].join('\n');
    expect(composeProblems('x.md', text, compose)).toEqual([
      'x.md:1: o serviço "wrker" não existe no docker-compose.yml',
      'x.md:2: o serviço "importer" não existe no docker-compose.yml',
      'x.md:3: o serviço "caddi" não existe no docker-compose.yml',
      'x.md:4: o serviço "bkp" não existe no docker-compose.yml',
      'x.md:5: subcomando "docker compose restar" desconhecido',
      'x.md:6: recjota_pgdados não é volume nem rede do docker-compose.yml',
    ]);
  });

  it('caminho da imagem: bundle que o build-worker não gera e pasta que não existe são citados; arquivo dentro do volume e storage/app/… do Laravel não contam', () => {
    const text =
      'node /app/worker/dist/importer.js\nCopie para /data/midia.\nNo Laravel: storage/app/private.\nnode /app/worker/dist/cli.js e /backups/recjota-<data>.sql.gz';
    expect(imagePathProblems('x.md', text, entries, imageFiles, volumeDirs)).toEqual([
      'x.md:1: /app/worker/dist/importer.js não é um bundle do scripts/build-worker.mjs',
      'x.md:2: /data/midia não aparece no Dockerfile nem no docker-compose.yml',
    ]);
  });

  it('CLI: comando inexistente e opção que o comando não aceita são citados; apelido do Laravel, global do Artisan e marcador passam', () => {
    const text = [
      '`docker compose exec worker node /app/worker/dist/cli.js queue:flush`',
      'cli.js reports:monthly --mes=<AAAA-MM> --sem-email',
      'cli.js model:prune --model=App -q',
      'cli.js <comando>',
      'node /app/worker/dist/import-laravel.js --simular --dry-run --arquivos=/import/laravel',
      'node /app/worker/dist/create-owner.js --linkk',
    ].join('\n');
    expect(cliProblems('x.md', text, COMMANDS)).toEqual([
      'x.md:1: o comando "queue:flush" não existe na CLI',
      'x.md:2: o comando "reports:monthly" não aceita --sem-email',
    ]);
    expect(scriptOptionProblems('x.md', text, 'import-laravel.js', importOptions)).toEqual([
      'x.md:5: import-laravel.js não aceita --dry-run',
    ]);
    expect(scriptOptionProblems('x.md', text, 'create-owner.js', createOwnerOptions)).toEqual([
      'x.md:6: create-owner.js não aceita --linkk',
    ]);
  });

  it('rota: a que não existe em src/app é citada; grupo (…) e segmento dinâmico casam; rota velha fora da lista ou que existe no webapp é citada', () => {
    const text = [
      'Cadastre https://<seu-domínio>/api/healthz no monitor.',
      'Callback: https://<seu-domínio>/api/oauth/instagram/callback.',
      'Link: /primeiro-acesso e /m/<token> e /painel/clientes/<ULID>.',
      'No Laravel: /webhooks/instagram e /oauth/…; antes ficava /webhooks/meta.',
    ].join('\n');
    expect(routeProblems('x.md', text, appDir)).toEqual([
      'x.md:1: a rota /api/healthz não existe em src/app',
      'x.md:4: /webhooks/meta não é rota do webapp (as dele ficam em /api/…)',
    ]);
  });

  it('rótulo: o que está só num comentário, num aria-label ou num texto sr-only não conta como tela; o texto visível, o title e o placeholder contam', () => {
    const source = [
      '/** O puxador: arrastar muda a coluna. */',
      'export function A({ n }: { n: number }) {',
      '  // Botão "Salvar tudo agora"',
      '  return (',
      '    <div>',
      '      {/* "Pular para o rodapé" */}',
      '      <section aria-label="Tipo e conta">',
      '        <label htmlFor="busca" className="sr-only">Buscar na biblioteca</label>',
      '        <span className="peer sr-only">Escondido</span>',
      // `$` e `{n}` separados: o texto montado é código-fonte com marcador, não um template daqui.
      '        <button type="button" title="Mover para a esquerda" aria-label={`Mover $' +
        '{n}`}>←</button>',
      '        <input placeholder="Escreva a legenda" />',
      '        <h2>Escolher da biblioteca</h2>',
      '        <p>{`Escolher do $' + '{n}`}</p>',
      '        <p>{`$' + '{n} aprovação`}</p>',
      '      </section>',
      '    </div>',
      '  );',
      '}',
    ].join('\n');
    const own = labelCorpus([{ file: 'a.tsx', text: source }]);
    const manual = [
      '"arrastar muda a coluna", "Salvar tudo agora", "Pular para o rodapé", "Tipo e conta",',
      '"Buscar na biblioteca", "Escondido", "Mover 3", "Regras de aprovação",',
      '"Mover para a esquerda", "Escreva a legenda", "Escolher da biblioteca", "Escolher do Google Drive".',
    ].join('\n');
    expect(labelProblems('m.md', manual, own).map((problem) => problem.split('"')[1])).toEqual([
      'arrastar muda a coluna',
      'Salvar tudo agora',
      'Pular para o rodapé',
      'Tipo e conta',
      'Buscar na biblioteca',
      'Escondido',
      'Mover 3',
      'Regras de aprovação',
    ]);
  });

  it('rótulo: o título da aba (metadata e generateMetadata da página) não conta como texto da tela; o texto da página conta', () => {
    const source = [
      "import type { Metadata } from 'next';",
      "export const metadata: Metadata = { title: 'Recuperar senha' };",
      'export async function generateMetadata({ params }: { params: Promise<{ t: string }> }) {',
      '  const { t } = await params;',
      "  return { title: t === '' ? 'Aceitar convite' : 'Convite', robots: { index: false } };",
      '}',
      'export default function Page() {',
      '  return <p>Enviaremos um link para você criar uma nova senha</p>;',
      '}',
    ].join('\n');
    const own = labelCorpus([{ file: 'page.tsx', text: source }]);
    expect(
      labelProblems(
        'm.md',
        '"Recuperar senha", "Aceitar convite" e "Enviaremos um link para você criar uma nova senha".',
        own,
      ).map((problem) => problem.split('"')[1]),
    ).toEqual(['Recuperar senha', 'Aceitar convite']);
  });

  it('rótulo: texto entre aspas que não existe no código é citado; o quebrado em duas linhas e o produzido por um texto com marcador do código passam', () => {
    const text =
      'Clique em "Salvar\n  rascunho".\n\nDepois em "Salvar rascunho agora".\nAparece "O worker não bate há mais de 20 minutos.".';
    expect(labelProblems('x.md', text, corpus)).toEqual([
      'x.md:4: o rótulo "Salvar rascunho agora" não existe no código',
    ]);
    // Aspas desemparelhadas num parágrafo não emparelham com as do parágrafo seguinte.
    expect(quotedLabels('Um "Entrar.\n\nDois "Sair".').map(({ label }) => label)).toEqual(['Sair']);
  });

  it('segredo: chave base64, hex, blob, token, chave privada, senha em URL e variável secreta com valor são citados; marcadores passam', () => {
    const fakeKey = ['base64:', 'Zm9vYmFyYmF6cXV4cXV1eHF1dXhxdXV4cXV1eA=='].join('');
    const fakeVapid = ['BEl62iUYgUivxIkv69yViEuiBIa', '40HI0F5w8ZQK1lBpR5DtRu9xJfL8sGlRzAmPd'].join(
      '',
    );
    const fakeHex = ['3f2a9c', '0b7d4e1a8f6c2b9d0e3a7f1c5b8d2e4a'].join('');
    const text = [
      `LARAVEL_APP_KEY='${fakeKey}'`,
      `chave: ${fakeHex}`,
      `VAPID: ${fakeVapid}`,
      '-----BEGIN PRIVATE KEY-----',
      'LARAVEL_DATABASE_URL="mysql://root:segredo123@laravel-mysql:3306/laravel"',
      'docker compose run -e SMTP_PASS=hunter2 worker',
      "LARAVEL_APP_KEY='<APP_KEY do .env do Laravel, base64:…>'",
      `LARAVEL_DATABASE_URL="mysql://root:${'$'}{MARIADB_ROOT_PASSWORD}@laravel-mysql:3306/laravel"`,
      'MYSQL_PWD="$MARIADB_ROOT_PASSWORD" mariadb -uroot',
      'printf "MARIADB_ROOT_PASSWORD=\'%s\'\\n"',
      'postgres://recjota:<senha>@postgres:5432/recjota',
      'docker compose run -e LARAVEL_APP_KEY="$LARAVEL_APP_KEY" -e LARAVEL_DB_TIME_ZONE -e MARIADB_DATABASE=laravel worker',
    ].join('\n');
    const found = secretProblems('x.md', text);
    expect(found).toEqual([
      'x.md:1: valor com cara de segredo (chave base64: (APP_KEY do Laravel))',
      'x.md:2: valor com cara de segredo (hex longo)',
      'x.md:4: valor com cara de segredo (chave privada)',
      'x.md:5: valor com cara de segredo (senha em URL)',
      'x.md:1: valor com cara de segredo (blob de 40 caracteres)',
      'x.md:3: valor com cara de segredo (blob de 64 caracteres)',
      'x.md:6: -e SMTP_PASS=… põe o segredo na linha de comando',
      'x.md:12: -e LARAVEL_APP_KEY=… põe o segredo na linha de comando',
      'x.md:1: LARAVEL_APP_KEY com valor escrito no documento',
      'x.md:5: LARAVEL_DATABASE_URL com valor escrito no documento',
      'x.md:6: SMTP_PASS com valor escrito no documento',
    ]);
  });

  it('ordem da troca: worker antes do importador em qualquer forma (up --detach, start, restart, run sem script), "up" sem serviços, worker que nunca liga, importador antes de parar o Laravel e trava faltando são citados', () => {
    const base = [
      '## 6. Dia da troca',
      '### 6.1 Antes do dia',
      '- [ ] Ensaio, com o Laravel no ar: faça os passos 6.4 a 6.8; pule o 6.3 inteiro.',
      '',
      '### 6.3 Parar o Laravel (antes de qualquer outra coisa)',
      '**Trava — não siga sem conferir as três coisas:**',
      '### 6.7 Subir',
      'docker compose up -d postgres redis web',
      '### 6.8 Simular',
      'docker compose run --rm --no-deps worker node /app/worker/dist/import-laravel.js --simular',
      '### 6.9 Importar',
      'docker compose run --rm --no-deps worker node /app/worker/dist/import-laravel.js --arquivos=/import/laravel',
      '### 6.11 Virar o DNS e subir o resto',
      '**Trava — antes de ligar o worker, confira:**',
      'docker compose up -d caddy worker backup',
      'docker compose exec worker node /app/worker/dist/cli.js media:derivatives',
      '### 6.14 Plano de volta',
      'docker compose stop worker',
      '## 7. HTTPS',
      'docker compose up -d',
    ].join('\n');
    expect(cutoverOrderProblems(base)).toEqual([]);
    const variant = (from: string, to: string) => {
      expect(base).toContain(from);
      return cutoverOrderProblems(base.replace(from, to));
    };
    const up = 'docker compose up -d postgres redis web';
    expect(variant(up, 'docker compose up -d postgres redis web worker')).toEqual([
      `${DEPLOY}:8: o worker sobe antes do último comando do importador`,
    ]);
    expect(variant(up, `${up}\ndocker compose up --detach worker`)).toEqual([
      `${DEPLOY}:9: o worker sobe antes do último comando do importador`,
    ]);
    expect(variant(up, `${up}\ndocker compose start worker`)).toEqual([
      `${DEPLOY}:9: o worker sobe antes do último comando do importador`,
    ]);
    expect(variant(up, `${up}\ndocker compose restart worker`)).toEqual([
      `${DEPLOY}:9: o worker sobe antes do último comando do importador`,
    ]);
    expect(variant(up, `${up}\ndocker compose run -d worker`)).toEqual([
      `${DEPLOY}:9: o worker sobe antes do último comando do importador`,
    ]);
    expect(variant('docker compose up -d caddy worker backup', 'docker compose up -d')).toEqual([
      `${DEPLOY}:15: "docker compose up -d" sem serviços na troca sobe o worker`,
      `${DEPLOY}: a seção 6 não liga o worker depois da importação`,
    ]);
    expect(
      variant('docker compose up -d caddy worker backup', 'docker compose up -d caddy backup'),
    ).toEqual([`${DEPLOY}: a seção 6 não liga o worker depois da importação`]);
    expect(variant('**Trava — antes de ligar o worker, confira:**', 'Confira:')).toEqual([
      `${DEPLOY}:15: falta a trava antes de ligar o worker`,
    ]);
    expect(
      variant('**Trava — não siga sem conferir as três coisas:**', 'Confira as três coisas.'),
    ).toEqual([`${DEPLOY}:10: falta a trava de "Parar o Laravel" antes do importador`]);
    const importFirst = [
      '## 6. Dia da troca',
      'docker compose run --rm --no-deps worker node /app/worker/dist/import-laravel.js --simular',
      '### 6.3 Parar o Laravel',
      '**Trava**',
      '**Trava**',
      'docker compose up -d caddy worker backup',
    ].join('\n');
    expect(cutoverOrderProblems(importFirst)).toEqual([
      `${DEPLOY}:2: o importador aparece antes de parar o Laravel`,
      `${DEPLOY}:2: falta a trava de "Parar o Laravel" antes do importador`,
      `${DEPLOY}: a seção 6 não tem o ensaio de uma semana antes`,
    ]);
  });

  it('ensaio: a faixa que inclui "Parar o Laravel", a importação ou o worker, que não chega ao simular, ou que cita o passo de parar o Laravel, de importar ou de ligar o worker sem negá-lo é citada', () => {
    const doc = (rehearsal: string) =>
      [
        '## 6. Dia da troca',
        '### 6.1 Antes do dia',
        rehearsal,
        '',
        '### 6.3 Parar o Laravel',
        '**Trava**',
        '### 6.8 Simular',
        'node /app/worker/dist/import-laravel.js --simular',
        '### 6.9 Importar',
        'node /app/worker/dist/import-laravel.js',
        '### 6.11 Virar o DNS e subir o resto',
        '**Trava**',
        'docker compose up -d caddy worker backup',
      ].join('\n');
    expect(
      cutoverOrderProblems(
        doc(
          '- [ ] Ensaio: faça os passos 6.4 a 6.8 (pule o 6.3); rode só o --simular — nunca o 6.9 nem o 6.11.',
        ),
      ),
    ).toEqual([]);
    expect(
      cutoverOrderProblems(doc('- [ ] Ensaio: faça os passos 6.3 a 6.7, rodando só o --simular.')),
    ).toEqual([
      `${DEPLOY}:3: o ensaio (6.3 a 6.7) inclui o passo 6.3`,
      `${DEPLOY}:3: o ensaio não chega ao passo 6.8 (simular)`,
    ]);
    expect(
      cutoverOrderProblems(doc('- [ ] Ensaio: faça os passos 6.3 a 6.9 (inclusive a importação).')),
    ).toEqual([
      `${DEPLOY}:3: o ensaio (6.3 a 6.9) inclui o passo 6.3`,
      `${DEPLOY}:3: o ensaio (6.3 a 6.9) inclui o passo 6.9`,
    ]);
    expect(cutoverOrderProblems(doc('- [ ] Ensaio: faça o 6.3 e os passos 6.4 a 6.8.'))).toEqual([
      `${DEPLOY}:3: o ensaio cita o passo 6.3 (Parar o Laravel) sem negá-lo`,
    ]);
    // A faixa certa, mas "rode também o 6.9": importaria com os tokens reais e o Laravel no ar.
    expect(
      cutoverOrderProblems(
        doc('- [ ] Ensaio: faça os passos 6.4 a 6.8 (pule o 6.3) e depois o 6.9 (importar).'),
      ),
    ).toEqual([`${DEPLOY}:3: o ensaio cita o passo 6.9 (Importar) sem negá-lo`]);
    expect(
      cutoverOrderProblems(doc('- [ ] Ensaio: faça os passos 6.4 a 6.8 e confira o 6.11 inteiro.')),
    ).toEqual([
      `${DEPLOY}:3: o ensaio cita o passo 6.11 (Virar o DNS e subir o worker) sem negá-lo`,
    ]);
    expect(cutoverOrderProblems(doc('- [ ] Ensaio: simule com um dump do dia.'))).toEqual([
      `${DEPLOY}:3: o ensaio não diz a faixa de passos (6.X a 6.Y)`,
      `${DEPLOY}:3: o ensaio não chega ao passo 6.8 (simular)`,
    ]);
  });

  it('plano de volta: cron religado antes da trava, do DNS, da lista, do UPDATE ou do down — inclusive quando um passo do meio manda recriar a tarefa — é citado; "não recrie" não conta', () => {
    const rollback = (steps: string) =>
      ['### 6.14 Plano de volta', steps, '### 6.15 Fim'].join('\n');
    const good = [
      '1. docker compose stop worker',
      `2. docker compose exec backup psql -c "select p.ulid from posts p where p.published_at >= '<dia>'"`,
      '3. Volte o registro A do DNS para a Hostinger.',
      '4. Apague só o storage/framework/down. O cron continua desligado.',
      "5. UPDATE posts SET status = 'canceled', next_attempt_at = NULL, locked_at = NULL",
      "   WHERE ulid IN ('<ulid-1>') AND status IN ('approved', 'scheduled', 'failed', 'publishing');",
      '**Trava — não recrie o cron sem conferir:**',
      '6. Recrie a tarefa no hPanel › Tarefas Cron.',
    ].join('\n');
    expect(rollbackOrderProblems(rollback(good))).toEqual([]);
    const old = [
      '1. docker compose stop worker',
      '2. Antes de religar o cron do Laravel, tire os posts do agendamento.',
      '3. Volte o registro A do DNS para a Hostinger.',
      '4. Recrie a tarefa no hPanel; depois apague o storage/framework/down.',
    ].join('\n');
    expect(rollbackOrderProblems(rollback(old))).toEqual([
      `${DEPLOY}:3: o cron do Laravel volta antes de voltar o DNS`,
      `${DEPLOY}:3: o cron do Laravel volta antes de apagar o storage/framework/down`,
      `${DEPLOY}:3: o cron do Laravel volta antes de a trava`,
      `${DEPLOY}:3: o cron do Laravel volta antes de listar os posts que o sistema novo publicou`,
      `${DEPLOY}:3: o cron do Laravel volta antes de cancelar no Laravel esses posts, inclusive os falhos e os "Publicando"`,
    ]);
    // O passo 4 manda recriar a tarefa (o passo 6 continua lá): o cron volta antes do UPDATE.
    const early = good.replace(
      '4. Apague só o storage/framework/down. O cron continua desligado.',
      '4. Apague só o storage/framework/down e recrie a tarefa do cron.',
    );
    expect(rollbackOrderProblems(rollback(early))).toEqual([
      `${DEPLOY}:5: o cron do Laravel volta antes de a trava`,
      `${DEPLOY}:5: o cron do Laravel volta antes de cancelar no Laravel esses posts, inclusive os falhos e os "Publicando"`,
    ]);
    // Editar o post no Laravel tira da fila só o aprovado e o agendado: o UPDATE que esquece o
    // falho com nova tentativa ou o "Publicando" deixa o cron publicar de novo.
    const onlyScheduled = good.replace(", 'failed', 'publishing'", '');
    expect(rollbackOrderProblems(rollback(onlyScheduled))).toEqual([
      `${DEPLOY}:9: o cron do Laravel volta antes de cancelar no Laravel esses posts, inclusive os falhos e os "Publicando"`,
    ]);
  });

  it('restauração (8.4): sem parar o worker antes do psql, sem a lista do publicado desde o backup, sem o FLUSHALL antes do web, posts:due pelo exec, sem posts:cancel ou aviso do Story, e o worker ligado (também por docker start) antes da trava são citados', () => {
    const restore = (body: string) =>
      ['### 8.4 Restaurar o banco', body, '### 8.5 Outro'].join('\n');
    const good = [
      'docker compose stop web worker',
      `docker compose exec backup psql -c "select ulid from posts where published_at >= '<hora>+00'"`,
      "docker compose exec backup sh -c 'gunzip -c /backups/recjota-<data>.sql.gz | psql -v ON_ERROR_STOP=1'",
      'docker compose exec redis redis-cli FLUSHALL',
      'docker compose up -d web',
      'docker compose run --rm --no-deps worker node /app/worker/dist/cli.js posts:due',
      '**Trava — antes de ligar o worker:**',
      '1. docker compose run --rm --no-deps worker node /app/worker/dist/cli.js posts:cancel <ULID>',
      '2. um Story some do perfil 24 h depois de publicado.',
      'docker compose up -d worker',
    ];
    expect(restoreOrderProblems(restore(good.join('\n')))).toEqual([]);
    const without = (line: string, replacement?: string) => {
      const index = good.indexOf(line);
      expect(index, line).toBeGreaterThanOrEqual(0);
      const copy = [...good];
      copy.splice(index, 1, ...(replacement === undefined ? [] : [replacement]));
      return restoreOrderProblems(restore(copy.join('\n')));
    };
    // Sem parar o worker: ele despacharia no meio do psql (e a lista seria tirada com ele ligado).
    expect(without('docker compose stop web worker', 'docker compose stop web')).toEqual([
      `${DEPLOY}:4: o psql da restauração roda sem parar o worker antes`,
      `${DEPLOY}:4: a restauração não lista, com o worker parado e antes do psql, o que foi publicado desde a hora do backup`,
    ]);
    expect(without(good[1] ?? '')).toEqual([
      `${DEPLOY}:3: a restauração não lista, com o worker parado e antes do psql, o que foi publicado desde a hora do backup`,
    ]);
    expect(without('docker compose exec redis redis-cli FLUSHALL')).toEqual([
      `${DEPLOY}:4: falta o redis-cli FLUSHALL entre o psql e a subida do web`,
    ]);
    expect(
      without(
        'docker compose run --rm --no-deps worker node /app/worker/dist/cli.js posts:due',
        'docker compose exec worker node /app/worker/dist/cli.js posts:due',
      ),
    ).toEqual([
      `${DEPLOY}:7: o posts:due pelo exec worker não roda com o worker parado (use run --rm --no-deps)`,
    ]);
    expect(
      without(
        '1. docker compose run --rm --no-deps worker node /app/worker/dist/cli.js posts:cancel <ULID>',
      ),
    ).toEqual([`${DEPLOY}:8: a trava da restauração não manda cancelar (posts:cancel)`]);
    expect(without('2. um Story some do perfil 24 h depois de publicado.')).toEqual([
      `${DEPLOY}:8: a trava da restauração não avisa que o Story some do perfil em 24 h`,
    ]);
    expect(
      without(
        'docker compose up -d web',
        'docker compose up -d web\ndocker start recjota-worker-1',
      ),
    ).toEqual([
      `${DEPLOY}:7: "docker start recjota-worker-1" liga o worker antes da trava do posts:due`,
    ]);
    expect(
      restoreOrderProblems(
        restore('docker compose stop web worker\ndocker compose up -d web worker'),
      ),
    ).toEqual([`${DEPLOY}:1: a restauração não tem o psql do dump`]);
  });

  it('recomeçar do zero: sem a lista antes do dropdb (com o worker parado), sem o FLUSHALL antes do web, sem posts:cancel e posts:due depois de reimportar, sem trava, ou com o worker ligado dentro dele é citado', () => {
    const startOver = (body: string) =>
      ['### 6.9 Importar', '#### Recomeçar do zero', body, '### 6.10 Outro'].join('\n');
    const good = [
      '1. docker compose stop worker',
      `docker compose exec postgres psql -U recjota recjota -c "select ulid from posts where published_at >= '<dia>'"`,
      '2. docker compose stop web worker',
      'docker compose exec postgres dropdb -U recjota recjota',
      'docker compose exec postgres createdb -U recjota recjota',
      'docker compose exec redis redis-cli FLUSHALL',
      'docker compose up -d web',
      '3. Importe de novo.',
      '4. docker compose run --rm --no-deps worker node /app/worker/dist/cli.js posts:cancel <ULID>',
      'docker compose run --rm --no-deps worker node /app/worker/dist/cli.js posts:due',
      '**Trava — antes de ligar o worker de novo**',
    ];
    expect(startOverProblems(startOver(good.join('\n')))).toEqual([]);
    const variant = (from: string, to: string | null) => {
      const index = good.indexOf(from);
      expect(index, from).toBeGreaterThanOrEqual(0);
      const copy = [...good];
      copy.splice(index, 1, ...(to === null ? [] : [to]));
      return startOverProblems(startOver(copy.join('\n')));
    };
    expect(variant(good[1] ?? '', null)).toEqual([
      `${DEPLOY}:5: o recomeçar não lista, com o worker parado e antes do dropdb, o que o worker já publicou`,
    ]);
    expect(variant('1. docker compose stop worker', '1. Liste os publicados.')).toEqual([
      `${DEPLOY}:6: o recomeçar não lista, com o worker parado e antes do dropdb, o que o worker já publicou`,
    ]);
    expect(variant('docker compose exec redis redis-cli FLUSHALL', null)).toEqual([
      `${DEPLOY}:7: falta o redis-cli FLUSHALL entre o createdb e a subida do web`,
    ]);
    expect(
      variant(
        '4. docker compose run --rm --no-deps worker node /app/worker/dist/cli.js posts:cancel <ULID>',
        null,
      ),
    ).toEqual([
      `${DEPLOY}:7: o recomeçar não cancela (posts:cancel) nem confere (posts:due) depois de reimportar`,
    ]);
    expect(variant('**Trava — antes de ligar o worker de novo**', null)).toEqual([
      `${DEPLOY}:12: falta a trava depois do posts:cancel e do posts:due`,
    ]);
    expect(variant('docker compose up -d web', 'docker compose up -d web worker')).toEqual([
      `${DEPLOY}:9: "docker compose up -d web worker" liga o worker dentro do recomeçar`,
    ]);
    expect(startOverProblems('### 6.9 Importar\nsem recomeçar\n')).toEqual([
      `${DEPLOY}: falta o "#### Recomeçar do zero" no 6.9`,
    ]);
  });

  it('trava do 6.11 sem as datas ou sem os arquivos, e conferência sem a troca do monitor, sem o post agendado na hora ou sem a renovação de token são citadas', () => {
    const cutover = (trava: string) =>
      [
        '### 6.11 Virar o DNS e subir o resto',
        '**Trava — antes de ligar o worker:**',
        trava,
        '```bash',
        'docker compose up -d caddy worker backup',
        '```',
      ].join('\n');
    const goodTrava = [
      '- [ ] O Laravel continua parado.',
      '- [ ] A importação terminou com código 0 e a cópia dos arquivos sem falhas.',
      '- [ ] As datas conferidas no fim do 6.9.',
    ].join('\n');
    expect(cutoverTravaProblems(cutover(goodTrava))).toEqual([]);
    expect(
      cutoverTravaProblems(
        cutover('- [ ] O Laravel continua parado.\n- [ ] A importação terminou com código 0.'),
      ),
    ).toEqual([
      `${DEPLOY}:1: a trava do 6.11 não confere a importação com código 0 e a cópia dos arquivos sem falhas`,
      `${DEPLOY}:1: a trava do 6.11 não confere as datas conferidas`,
    ]);
    const conference = (items: string[]) =>
      ['### 6.12 Conferência', ...items.map((item) => `- [ ] ${item}`), '### 6.13 Limpar'].join(
        '\n',
      );
    const goodItems = [
      'No serviço de monitoramento externo, troque o endereço `/health` por `https://<seu-domínio>/api/health`.',
      'O primeiro post agendado depois da troca saiu na hora: virou "Publicado".',
      'Uma renovação de token: o "Token vence em" passou a perto de 60.',
    ];
    expect(conferenceProblems(conference(goodItems))).toEqual([]);
    expect(conferenceProblems(conference(['`/api/health` → 200.']))).toEqual([
      `${DEPLOY}:1: a conferência (6.12) não tem a troca do monitor de /health para /api/health`,
      `${DEPLOY}:1: a conferência (6.12) não tem o primeiro post agendado saindo na hora`,
      `${DEPLOY}:1: a conferência (6.12) não tem uma renovação de token`,
    ]);
  });

  it('exec worker com o worker parado (na troca antes do 6.11, ou depois de um stop), docker run com porta publicada ou rede do host, mkdir no lugar do install -d -m 700 e falta de chmod/umask são citados', () => {
    const stopped = [
      '## 6. Dia da troca',
      '### 6.7 Subir',
      'docker compose up -d postgres redis web',
      'docker compose exec worker node /app/worker/dist/cli.js posts:due',
      '### 6.11 Virar o DNS',
      'docker compose up -d caddy worker backup',
      'docker compose exec worker node /app/worker/dist/cli.js media:derivatives',
      '## 8. Backups',
      '### 8.4 Restaurar o banco',
      'docker compose stop web worker',
      'docker compose exec worker node /app/worker/dist/cli.js posts:due',
      'docker compose up -d worker',
      'docker compose exec worker node /app/worker/dist/cli.js queue:failed',
      '### 10.2 A CLI',
      'docker compose exec worker node /app/worker/dist/cli.js ajuda',
    ].join('\n');
    expect(stoppedWorkerExecProblems(stopped)).toEqual([
      `${DEPLOY}:4: "docker compose exec worker" com o worker parado não roda (use docker compose run --rm --no-deps worker)`,
      `${DEPLOY}:11: "docker compose exec worker" com o worker parado não roda (use docker compose run --rm --no-deps worker)`,
    ]);

    expect(
      dockerRunProblems(
        [
          'docker run -d --name laravel-mysql --network recjota_default -e MARIADB_ROOT_PASSWORD mariadb:10.11',
          'docker run -d --name laravel-mysql -p 3306:3306 -e MARIADB_ROOT_PASSWORD mariadb:10.11',
          'docker run -d --network host mariadb:10.11',
          'docker run --rm --privileged alpine:3 true',
          'docker compose run --rm --service-ports worker node x.js',
          'docker run --rm -v recjota_storage:/dados:ro alpine:3 du -sk /dados',
        ].join('\n'),
      ),
    ).toEqual([
      `${DEPLOY}:2: "-p" num docker run expõe o container (o Docker passa por cima do ufw)`,
      `${DEPLOY}:3: "--network host" num docker run expõe o container (o Docker passa por cima do ufw)`,
      `${DEPLOY}:4: "--privileged" num docker run expõe o container (o Docker passa por cima do ufw)`,
      `${DEPLOY}:5: "--service-ports" num docker run expõe o container (o Docker passa por cima do ufw)`,
    ]);

    const permissions = deployText
      .replace('sudo install -d -m 700 /srv/recjota-backups', 'sudo mkdir -p /srv/recjota-backups')
      .replace(/^chmod 600 \.env\n/m, '')
      .replace(/^chmod 600 "\$destino"\/\*\n/m, '')
      .replace(/^umask 077\n/m, '');
    expect(
      permissionProblems(permissions).map((problem) => problem.replace(/:\d+:/, ':N:')),
    ).toEqual([
      `${DEPLOY}: falta chmod 600 .env`,
      `${DEPLOY}: falta sudo install -d -m 700 /srv/recjota-backups`,
      `${DEPLOY}: falta umask 077 no script semanal`,
      `${DEPLOY}: falta chmod 600 "$destino"/* no script semanal`,
      `${DEPLOY}:N: mkdir numa pasta de segredos ou backups (use install -d -m 700)`,
    ]);
  });

  it('limpeza: docker rm sem -v, rm no lugar do shred e as variáveis secretas que ficam no shell (sem unset) são citados; exemplo de fuso que o importador recusa também', () => {
    const cleanup = (body: string) => ['### 6.13 Limpar', body, '### 6.14 Fim'].join('\n');
    const unset =
      'unset LARAVEL_DATABASE_URL LARAVEL_APP_KEY LARAVEL_PREVIOUS_KEYS LARAVEL_DB_TIME_ZONE MARIADB_ROOT_PASSWORD';
    expect(
      cleanupProblems(
        cleanup(
          `docker rm -fv laravel-mysql\nshred -u /root/troca/importacao.env /root/troca/laravel.sql\n${unset}`,
        ),
      ),
    ).toEqual([]);
    expect(
      cleanupProblems(
        cleanup(
          'docker rm -f laravel-mysql\nrm -f /root/troca/importacao.env /root/troca/laravel.sql\n`docker container rm --volumes laravel-mysql`\nunset LARAVEL_DB_TIME_ZONE',
        ),
      ),
    ).toEqual([
      `${DEPLOY}:2: docker rm do laravel-mysql sem -v deixa a cópia do banco num volume`,
      `${DEPLOY}:3: rm no arquivo de segredos ou no dump (use shred -u)`,
      `${DEPLOY}: a limpeza (6.13) não passa shred -u no arquivo de segredos e no dump`,
      `${DEPLOY}: a limpeza (6.13) não tira LARAVEL_DATABASE_URL do shell (unset)`,
      `${DEPLOY}: a limpeza (6.13) não tira LARAVEL_APP_KEY do shell (unset)`,
      `${DEPLOY}: a limpeza (6.13) não tira LARAVEL_PREVIOUS_KEYS do shell (unset)`,
      `${DEPLOY}: a limpeza (6.13) não tira MARIADB_ROOT_PASSWORD do shell (unset)`,
    ]);
    const accepts = (value: string) =>
      parseImportArgs(
        [],
        {
          LARAVEL_DATABASE_URL: 'mysql://usuario@laravel-mysql:3306/laravel',
          LARAVEL_APP_KEY: 'x',
          LARAVEL_DB_TIME_ZONE: value,
        },
        () => 'postgres://x@y/z',
      ).ok;
    expect(
      timeZoneExampleProblems(
        'x.md',
        [
          "LARAVEL_DB_TIME_ZONE='<o fuso anotado no 6.4, ex.: -03:00:00>'",
          '',
          'O TIMEDIFF sem os segundos (ex.: `-03:00`) ou o nome (ex.: `America/Sao_Paulo`).',
          '',
          'Outra coisa (ex.: -03:00:00) sem falar de fuso.',
        ].join('\n'),
        accepts,
      ),
    ).toEqual(['x.md:1: o exemplo de fuso "-03:00:00" o importador recusa']);
  });

  it('compose: serviço que não é o caddy com ports ou expose, network_mode/pid/ipc host e privileged são citados', () => {
    const yaml = [
      'name: recjota',
      'services:',
      '  caddy:',
      '    ports:',
      '      - "80:80"',
      '  redis:',
      '    image: redis:7',
      '    ports:',
      '      - "6379:6379"',
      '  postgres:',
      '    network_mode: host',
      '    privileged: true',
      'volumes:',
      '  pgdata:',
    ].join('\n');
    expect(publishedPortsProblems(yaml)).toEqual([
      'docker-compose.yml:8: o serviço "redis" publica portas (só o caddy pode)',
      'docker-compose.yml:11: o serviço "postgres" usa o host direto (network_mode: host)',
      'docker-compose.yml:12: o serviço "postgres" roda privilegiado',
    ]);
  });

  it('Caddy: tag diferente entre os arquivos, tag sem a versão exata, versão sem write_idle/read_body_idle, mudança no repasse, prazo total ou taxa mínima no bloco timeouts e prazo do transporte são citados; comentário não conta', () => {
    const caddyfile = (timeouts: string[]) =>
      [
        '# não ponha response_buffers aqui',
        '{',
        '  servers {',
        '    timeouts {',
        ...timeouts.map((line) => `      ${line}`),
        '    }',
        '  }',
        '}',
        'site {',
        '  reverse_proxy web:3000 {',
        '    header_up X-Forwarded-Proto {scheme}',
        '  }',
        '}',
      ].join('\n');
    const good = caddyfile(['write_idle 1m', 'read_body_idle 1m']);
    expect(
      caddyProblems({
        'docker-compose.yml': '# antes era caddy:2.11 (flutuante)\nimage: caddy:2.11.9',
        ci: 'docker run caddy:2.11.9 caddy validate',
        Caddyfile: good,
      }),
    ).toEqual([]);
    expect(
      caddyProblems({
        'docker-compose.yml': 'image: caddy:2.11',
        ci: 'docker run caddy:2.11.4',
        Caddyfile: good,
      }),
    ).toEqual([
      'a imagem do Caddy tem de ser uma só (fixada) no compose, no CI e no script: 2.11, 2.11.4',
      'a imagem caddy:2.11 não está fixada numa versão exata (x.y.z, ex.: 2.11.9): uma tag flutuante em cache pode ser uma versão sem as opções do Caddyfile',
      'a imagem caddy:2.11.4 não conhece "write_idle" do Caddyfile (existe a partir do 2.11.5): o Caddy não sobe',
      'a imagem caddy:2.11.4 não conhece "read_body_idle" do Caddyfile (existe a partir do 2.11.5): o Caddy não sobe',
    ]);
    expect(
      caddyProblems({
        'docker-compose.yml': 'image: caddy:2.11.9',
        Caddyfile: [
          caddyfile(['write_idle 1m 1000', 'read_body_idle 1m', 'write 30s', 'read_body 30s']),
          'other {',
          '  reverse_proxy web:3000 {',
          '    flush_interval -1',
          '    transport http {',
          '      read_timeout 30s',
          '      write_timeout 30s',
          '    }',
          '  }',
          '}',
        ].join('\n'),
      }),
    ).toEqual([
      'Caddyfile: "write_idle 1m 1000" no bloco timeouts (só write_idle, read_body_idle, read_header e idle, com uma duração só: prazo total ou taxa mínima corta a exportação longa ou lenta)',
      'Caddyfile: "write 30s" no bloco timeouts (só write_idle, read_body_idle, read_header e idle, com uma duração só: prazo total ou taxa mínima corta a exportação longa ou lenta)',
      'Caddyfile: "read_body 30s" no bloco timeouts (só write_idle, read_body_idle, read_header e idle, com uma duração só: prazo total ou taxa mínima corta a exportação longa ou lenta)',
      'Caddyfile: "flush_interval -1" mexe no repasse da resposta (o Caddy já repassa sem buffer; a exportação .zip e /m/ não podem esperar)',
      'Caddyfile: "read_timeout 30s" põe prazo no transporte até o web (corta a exportação longa nas pausas)',
      'Caddyfile: "write_timeout 30s" põe prazo no transporte até o web (corta a exportação longa nas pausas)',
    ]);
  });
});
