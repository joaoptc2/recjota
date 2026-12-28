import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { transformSync } from 'esbuild';
import { describe, expect, it } from 'vitest';
import { ENV_VARIABLES } from '@/server/lib/env';
import { ARTISAN_GLOBAL_FLAGS, CLI_TEXT, COMMANDS } from '@/server/modules/cli/commands';
import {
  IMPORT_CLI_OPTIONS,
  IMPORT_ENV_VARIABLES,
  parseImportArgs,
} from '@/server/modules/import/command';
import {
  NEXT_STEP_AFTER_IMPORT,
  nextStepAfterReimport,
  START_OVER,
} from '@/server/modules/import/importer';
import { VAPID_GENERATE_COMMAND } from '@/server/push/config';
import { SYSTEM_HEALTH_TEXT } from '@/shared/rules/system-health';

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
 *    primeiro post agendado sair na hora e uma renovação de token. A conferência das datas vai de
 *    ponta a ponta: anotar no 6.2, o `psql` do `agendamento_utc` no fim do 6.9 e a trava do 6.11. O
 *    "Recomeçar do zero" (6.9) guarda a lista do `posts:before-restore --desde=importacao` com o
 *    worker parado antes do `dropdb` (dizendo que ele termina com "Lista guardada" e, depois da
 *    limpeza do 6.13, que é preciso refazer o 6.4 a 6.7), zera o Redis antes do `web` e só libera o
 *    worker depois do `posts:after-restore`, do `posts:due` e de uma trava com a linha "Pronto" e a
 *    caixa do `posts:due`. O plano de volta religa o cron do Laravel por último — a primeira menção a
 *    recriá-lo, em qualquer passo, vem depois do web e do worker parados, do
 *    `posts:laravel-rollback`, do DNS, do `down`, dos `UPDATE` que ele imprimiu, da nova exclusão dos
 *    clientes excluídos (LGPD) e de uma trava com o web e o worker parados e o `SELECT` de
 *    conferência vazio —; a lista sai depois de parar o web e o worker, e o SQL e a trava vêm antes
 *    de apagar o `down`; nenhum `UPDATE` escrito à mão no guia. A restauração (8.4) para o worker,
 *    guarda a lista do `posts:before-restore` (seguir sem ela só com "não há como guardar a lista"),
 *    tem uma trava que exige uma das duas mensagens antes do `dropdb`, apaga e recria o banco antes
 *    do `psql` (com `ON_ERROR_STOP=1`), zera o Redis antes do `web`, aplica a lista com o mesmo
 *    `--desde` e roda o `posts:due` pelo `run` (nunca `exec worker`), e a trava do fim exige a linha
 *    "Pronto", o `posts:due`, manda cancelar, avisa do Story e tem a caixa do banco antigo perdido
 *    (`posts:due --sem-lista`, `--ja-publicado`, `clients:erase`) antes do worker; toda restauração
 *    do banco de produção fica na 8.4, e a volta de versão manda seguir o 8.4 inteiro (nunca "passo
 *    N do 8.4" nem `up -d` no ramo com migration). Nenhuma trava aceita "não seria publicado pelo
 *    worker". Nenhum
 *    `docker compose exec worker` com o worker parado. A limpeza usa `docker rm -v` no MariaDB,
 *    `shred -u` (nunca `rm`) nos segredos e no dump, e `unset` nas variáveis secretas. Nenhum
 *    `docker run` publica porta, usa a rede do host ou roda privilegiado; as permissões e o servidor
 *    (`PasswordAuthentication no`, `ufw enable`, `chmod 600 .env`, `install -d -m 700` das pastas da
 *    troca e dos backups, o arquivo de segredos 0600 e nenhum `chmod`/`chown` que alargue a pasta da
 *    troca, `umask 077` e `chmod 600` no script semanal, o `daemon.json` do 2.5), a cópia para fora
 *    só cifrada (`gpg --symmetric` antes do `scp`) e com prazo (as últimas 4 semanas), `docker
 *    compose config` só com `-q`, a trava de três caixas do 6.3 e o ensaio que apaga os volumes.
 * 9. Proxy: a imagem do Caddy é a mesma, na versão exata (x.y.z), no compose, no CI e no script de
 *    logs (comentários não contam), e conhece as opções do Caddyfile (`write_idle`/`read_body_idle`
 *    a partir do 2.11.5); a API de administração (`admin`) fica no padrão (localhost) ou desligada;
 *    o Caddyfile não mexe no repasse da resposta (`response_buffers`,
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
 * 12. Domínio do site (ARQUITETURA §33): o `caddy` do compose sobe pelo `docker/caddy-start.sh`
 *    (entrypoint, `command: ["run"]` e o volume só leitura) e recebe `SITE_HOSTS`; o Caddyfile
 *    põe `{$CADDY_SITE_HOSTS}` no endereço do bloco do `APP_DOMAIN`; o DEPLOY.md manda recriar
 *    `caddy web` (`docker compose up -d caddy web`) depois de mudar `SITE_HOSTS`, nunca cita
 *    `caddy reload` (o processo do `exec` não tem a lista montada pelo script) e não manda
 *    `restart` num parágrafo de `SITE_HOSTS` (o restart não relê o `.env`).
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
  NODE_OPTIONS:
    'variável do Node: o Dockerfile a usa para carregar o docker/http-timeouts.cjs (requestTimeout desligado no web)',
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
  // `--network recjota_default`). Nome de banco (createdb/dropdb [--if-exists]/psql -d) não conta.
  const prefix = `${compose.project}_`;
  for (const match of text.matchAll(
    new RegExp(`(?<!(?:createdb|dropdb|--if-exists|-d) )\\b${prefix}([a-z][a-z0-9_]*)\\b`, 'g'),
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
/**
 * Atributo `aria-*` com valor (texto ou expressão com um nível de chaves): não é texto visível.
 * Sem exigir espaço antes: com `minifyWhitespace` o esbuild cola o atributo no anterior
 * (`title="…"aria-label={…}`).
 */
const ARIA_ATTRIBUTE = /(?<![\w-])aria-[a-z]+=(?:"[^"]*"|'[^']*'|\{(?:[^{}]|\{[^{}]*\})*\})/g;
/** Elemento com `className` literal que tem `sr-only`: o conteúdo só existe para o leitor de tela. */
const SR_ONLY_ELEMENT =
  /<([A-Za-z][\w.]*)\b[^<>]*\bclassName="(?:[^"]*\s)?sr-only(?:\s[^"]*)?"[^<>]*>[\s\S]*?<\/\1>/g;

/**
 * O que a tela mostra, de um arquivo de src/: o código sem comentários (o esbuild os tira com
 * `minifyWhitespace`, sem mudar o texto dos literais), sem os valores de `aria-*` e sem o conteúdo de elementos `sr-only`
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
    // Sem isto o esbuild mantém o comentário que fica dentro de uma expressão (objeto, lista,
    // argumento): "Marcar extras como pagas" num comentário de src/shared/rules/galleries.ts
    // passava por rótulo da tela (LENTE-05 da revisão das ondas 1 a 4 da Fase 5). Os literais não
    // mudam; o texto de JSX já é comparado com os espaços juntados.
    minifyWhitespace: true,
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

/**
 * O botão que conclui cada formulário (`submitLabel="…"` em src/) aparece entre aspas no
 * MANUAL.md: quem segue o passo a passo precisa saber em que clicar no fim ("Cadastrar cliente",
 * "Criar campanha", "Salvar dados do cliente"…). Quebra de linha no meio do rótulo vale.
 */
function submitLabelProblems(
  file: string,
  text: string,
  sources: ReadonlyArray<{ file: string; text: string }>,
): Problem[] {
  const flat = text.replace(/\s+/g, ' ');
  const labels = new Set<string>();
  for (const source of sources) {
    for (const match of source.text.matchAll(/\bsubmitLabel="([^"]+)"/g)) {
      labels.add(match[1] ?? '');
    }
  }
  return [...labels]
    .filter((label) => !flat.includes(`"${label}"`))
    .sort()
    .map((label) => `${file}: o botão "${label}" (submitLabel) não aparece no manual`);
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
 * Comandos que põem o site no ar: `up`/`start`/`restart`/`create` com o `web`, o `caddy` ou o
 * `worker` (os dois dependem do `web`, e o compose o sobe junto) ou sem serviço nenhum; o `run` de
 * um serviço sem `--no-deps` (sobe as dependências, o `web` entre elas); e o container ligado
 * direto pelo Docker (`docker start recjota-web-1`).
 */
function siteUps(text: string): Array<{ index: number; command: string }> {
  const found: Array<{ index: number; command: string }> = [];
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
    const service = sub === 'run' ? positionals.slice(0, 1) : positionals;
    const exposes =
      sub === 'run'
        ? !/(?:^|\s)--no-deps\b/.test(args) && service.length > 0
        : service.length === 0 || service.some((name) => ['web', 'caddy', 'worker'].includes(name));
    if (exposes) {
      found.push({ index: match.index ?? 0, command });
    }
  }
  for (const match of joined.matchAll(
    /docker (?:container )?(?:start|restart|unpause)\b[^\n`;&|]*?\b[\w.-]*(?:web|caddy|worker)[\w.-]*/g,
  )) {
    found.push({ index: match.index ?? 0, command: match[0].trim() });
  }
  return found.sort((a, b) => a.index - b.index);
}

/**
 * O serviço `migrate` pelo `run --rm --no-deps`: as migrations (e as permissões do papel do app,
 * que o backup não leva) sem subir o site. O `worker` não tem a conexão do dono das tabelas.
 */
const MIGRATE_WITHOUT_SITE = /docker compose run --rm --no-deps migrate\b/;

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
  // A trava vale na própria subseção do primeiro start: a de outro passo (a do "Recomeçar do
  // zero", no 6.9) não confere o Laravel parado, as datas nem a lista pendente do 6.11.
  const first = after[0]?.index ?? 0;
  const ownStart = Math.max(
    0,
    ...[...body.matchAll(/^#{3,4} /gm)]
      .map((match) => match.index ?? 0)
      .filter((index) => index <= first),
  );
  if (after.length === 0) {
    problems.push(`${DEPLOY}: a seção 6 não liga o worker depois da importação`);
  } else if (!travas.some((trava) => trava > Math.max(lastImport, ownStart) && trava < first)) {
    problems.push(`${at(first)}: falta a trava antes de ligar o worker`);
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
  const problems: Problem[] = [];
  const volumes = /docker volume rm ((?:recjota_\w+ ?)+)/.exec(text)?.[1]?.split(/\s+/) ?? [];
  for (const volume of [
    'recjota_pgdata',
    'recjota_redisdata',
    'recjota_storage',
    'recjota_backups',
  ]) {
    if (!/docker compose down/.test(text) || !volumes.includes(volume)) {
      problems.push(
        `${where}: o ensaio não apaga os dados do webapp (docker compose down e docker volume rm ${volume})`,
      );
    }
  }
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
 * Plano de volta (6.14): o cron do Laravel é o último passo, depois de parar o web e o worker, da
 * lista e do SQL que o `cli posts:laravel-rollback` imprime (o publicado ou cancelado pelo sistema
 * novo fica "Cancelado" de qualquer situação, também "Aguardando cliente"; o que ele mudou volta a
 * rascunho; os posts dos clientes que ele excluiu ficam "Cancelado"; a versão sobe e os links são
 * revogados — testado contra o MariaDB do Laravel), da volta do DNS, da saída da manutenção (o
 * arquivo `down`), da nova exclusão dos clientes excluídos (LGPD) e de uma trava que exige o web e
 * o worker parados e o `SELECT` de conferência sem nenhuma linha. Vale a **primeira** menção a
 * recriar (ou religar) o cron, em qualquer passo e com qualquer redação — "não recrie" não conta.
 * A lista sai com o `web` e o `worker` já parados (o que a equipe mudar no sistema novo depois dela
 * não entra no SQL); o SQL e a trava vêm antes de tirar o Laravel da manutenção (uma tela do portal
 * aberta antes do SQL decidiria o pedido antigo). O DEPLOY.md não traz `UPDATE` escrito à mão: o
 * filtro antigo (`status IN ('approved', …)`) deixava o "Aguardando cliente" para o link antigo
 * aprovar.
 */
const RECREATE_CRON =
  /(?<!\bnão\s)\b(?:recri(?:e|ar|ando)|relig(?:ue|ar|ando)|reativ(?:e|ar))\b[^\n]*?\b(?:cron|tarefa)\b|Tarefas Cron/gi;

const STOP_WEB_AND_WORKER = /docker compose stop (?:web worker|worker web)\b/;

/** O passo que roda no phpMyAdmin o que o `posts:laravel-rollback` imprimiu (`UPDATE` e `DELETE`). */
const ROLLBACK_PASTE = /cole e execute os comandos que o passo \d+ imprimiu/;

/**
 * Qualquer menção ao arquivo da manutenção do Laravel, com qualquer redação e caixa: o caminho
 * inteiro, ou o arquivo `down` perto de "arquivo", "manutenção" ou `storage/framework` (na mesma
 * linha, antes ou depois).
 */
const LARAVEL_DOWN =
  /storage\/framework\/down|\b(?:arquivo|manuten[cç][aã]o|storage\/framework)\b[^\n]{0,80}?`?\bdown\b|`?\bdown\b`?[^\n]{0,80}?\b(?:arquivo|manuten[cç][aã]o|storage\/framework)\b/gi;

/**
 * A saída da manutenção do Laravel em qualquer redação (E1): além do arquivo `down` (acima), o
 * `` `down` `` sozinho, "tire (o Laravel) da manutenção" / "sair do modo de manutenção" (não
 * negado: a trava diz "não tire … sem conferir"), "desfaça o 6.3" (o passo que pôs o Laravel em
 * manutenção) e o `php artisan up`.
 */
const MAINTENANCE_EXIT = [
  LARAVEL_DOWN,
  /`down`/g,
  /(?<!\b(?:não|nunca)\s)\b(?:tir(?:e|ar|ando|a)|sa(?:ia|ir|indo|i))\b[^\n.]{0,40}?\bmanuten[cç][aã]o\b/gi,
  /\bdesfa(?:ça|zer|zendo|z)\b[^\n.]{0,20}?\b6\.3\b/gi,
  /\bartisan\s+up\b/gi,
];

/**
 * A regra invertida perto da saída da manutenção: tirar o Laravel dela "antes do SQL" (do passo
 * 3, da trava, da conferência), "sem conferir", ou o SQL "depois de tirar".
 */
const INVERTED_EXIT_RULE =
  /\bantes\s+d[eoa]s?\s+(?:rodar\s+|colar\s+|executar\s+)?(?:o\s+|a\s+)?(?:SQL|passo\s+[23]\b|trava|confer|`?SELECT)|(?<!\b(?:não|nunca)\b[^\n]{0,60})\bsem\s+conferir\b|\b(?:SQL|SELECT|passo\s+3)\b[^\n.]{0,60}?\bdepois\s+d[eoa]\s+(?:tirar|sair|apagar|remover)\b/i;

function maintenanceExits(body: string, from: number): number[] {
  const found = new Set<number>();
  for (const pattern of MAINTENANCE_EXIT) {
    for (const match of body.matchAll(pattern)) {
      const index = match.index ?? 0;
      if (from >= 0 && index > from) {
        found.add(index);
      }
    }
  }
  return [...found].sort((a, b) => a - b);
}

function rollbackOrderProblems(text: string): Problem[] {
  const { body, offset } = section(text, /^### 6\.\d+ Plano de volta/m);
  if (body === '') {
    return [`${DEPLOY}: falta o "Plano de volta" na seção 6`];
  }
  const problems: Problem[] = [];
  for (const match of text.matchAll(/\bUPDATE\s+posts\b/gi)) {
    problems.push(
      `${DEPLOY}:${lineOf(text, match.index ?? 0)}: UPDATE escrito à mão no guia (o SQL do plano de volta sai do posts:laravel-rollback)`,
    );
  }
  const at = (index: number) => `${DEPLOY}:${lineOf(text, offset + Math.max(index, 0))}`;
  const stop = body.search(STOP_WEB_AND_WORKER);
  const listing = body.search(/cli\.js posts:laravel-rollback\b/);
  const sql = body.search(ROLLBACK_PASTE);
  const trava = body.search(/\*\*Trava\b/);
  // Toda menção ao `storage/framework/down` nos passos (o parágrafo de abertura só diz "arquivo
  // `down` no lugar"), com qualquer verbo e caixa: apagar ou remover o arquivo antes do SQL ou da
  // trava tira o Laravel da manutenção antes da hora.
  const stepsStart = body.search(/^1\. /m);
  // Uma linha por saída (o arquivo e a frase na mesma linha contam uma vez).
  const downs: number[] = [];
  for (const index of maintenanceExits(body, stepsStart)) {
    const lineStart = body.lastIndexOf('\n', index);
    if (!downs.some((seen) => body.lastIndexOf('\n', seen) === lineStart)) {
      downs.push(index);
    }
  }
  // A regra invertida no parágrafo da saída: "tire da manutenção antes do SQL", "sem conferir",
  // "o SQL depois de tirar".
  for (const down of downs) {
    const start = Math.max(body.lastIndexOf('\n\n', down), down - 200, 0);
    const endBlank = body.indexOf('\n\n', down);
    const end = Math.min(endBlank < 0 ? body.length : endBlank, down + 200);
    if (INVERTED_EXIT_RULE.test(body.slice(start, end))) {
      problems.push(
        `${at(down)}: o plano de volta manda tirar o Laravel da manutenção antes do SQL do posts:laravel-rollback ou sem a conferência da trava (regra invertida)`,
      );
    }
  }
  if (listing >= 0 && (stop < 0 || stop > listing)) {
    problems.push(
      `${at(listing)}: a lista do posts:laravel-rollback sai antes de parar o web e o worker (o que mudar no sistema novo depois dela não entra no SQL)`,
    );
  }
  for (const down of downs) {
    if (sql < 0 || sql > down) {
      problems.push(
        `${at(down)}: o Laravel sai da manutenção (storage/framework/down) antes do SQL do posts:laravel-rollback (uma tela aberta antes decidiria o pedido antigo)`,
      );
    }
    if (trava < 0 || trava > down) {
      problems.push(`${at(down)}: o Laravel sai da manutenção antes da trava do plano de volta`);
    }
  }
  const cron = [...body.matchAll(RECREATE_CRON)][0]?.index ?? -1;
  if (cron < 0) {
    return [...problems, `${at(0)}: o plano de volta não diz quando recriar o cron`];
  }
  const before = body.slice(0, cron);
  for (const [pattern, what] of [
    [/registro A do DNS/, 'voltar o DNS'],
    [/storage\/framework\/down/i, 'apagar o storage/framework/down'],
    [/\*\*Trava\b/, 'a trava'],
    [STOP_WEB_AND_WORKER, 'parar o web e o worker'],
    [
      /cli\.js posts:laravel-rollback\b/,
      'gerar a lista e o SQL do Laravel (posts:laravel-rollback)',
    ],
    [
      ROLLBACK_PASTE,
      'rodar no phpMyAdmin os comandos (UPDATE e DELETE) que o posts:laravel-rollback imprimiu',
    ],
    [
      new RegExp(
        `\`${CLI_TEXT.rollbackErased.replace(/[()]/g, '\\$&')}\`[\\s\\S]*"Excluir definitivamente"`,
      ),
      'excluir de novo no Laravel os clientes excluídos (LGPD) que o posts:laravel-rollback listou',
    ],
  ] as const) {
    if (!pattern.test(before)) {
      problems.push(`${at(cron)}: o cron do Laravel volta antes de ${what}`);
    }
  }
  const block = travaBlock(body);
  if (
    !/`SELECT` de conferência[\s\S]*não devolve nenhuma\s+linha/.test(block) ||
    !block.includes(`\`${CLI_TEXT.rollbackNothing}\``)
  ) {
    problems.push(
      `${at(cron)}: a trava do plano de volta não exige o SELECT de conferência sem nenhuma linha (ou "${CLI_TEXT.rollbackNothing}")`,
    );
  }
  if (!/`web` e o `worker` da VPS estão parados/.test(block)) {
    problems.push(`${at(trava)}: a trava do plano de volta não exige o web e o worker parados`);
  }
  // O passo 1 baixa o TTL do registro A: com o TTL alto da troca, a volta do DNS (passo 4) leva
  // horas, e o sistema novo parado responde ao cliente nesse tempo.
  const stepTwo = body.search(/^2\. /m);
  const stepOne = stepsStart < 0 ? '' : body.slice(stepsStart, stepTwo < 0 ? undefined : stepTwo);
  if (![/\bTTL\b/, /\bbaix[ae]\b/i, /\b300 segundos\b/].every((part) => part.test(stepOne))) {
    problems.push(
      `${at(stepsStart)}: o passo 1 do plano de volta não manda baixar o TTL do registro A para 300 segundos`,
    );
  }
  return problems;
}

/** `gunzip … | psql` contra o banco de produção (o teste mensal, no `recjota_teste`, não conta). */
const PROD_RESTORE = /gunzip -c[^\n]*\|\s*psql\b(?![^\n]*recjota_teste)[^\n]*/g;

/**
 * Restauração do banco (8.4): o backup volta o que foi publicado depois dele ("Agendado",
 * "Aguardando cliente", rascunho), o que foi cancelado ou editado depois e o cliente excluído (LGPD)
 * depois. Então: o worker parado antes de tudo; com o banco atual, a lista do `cli
 * posts:before-restore --desde=<o backup>`, que termina com "Lista guardada" — e só a mensagem de
 * banco antigo perdido ("não há como guardar a lista") deixa seguir sem ela; uma trava que exige uma
 * das duas antes do `dropdb`; o banco apagado e recriado (`dropdb` e `createdb`) antes do `psql` —
 * por cima, as tabelas de uma versão nova fazem o `psql` parar no meio —, que roda com
 * `ON_ERROR_STOP=1`; o `FLUSHALL` depois do `psql` e antes de subir o `web`; o `cli
 * posts:after-restore` com o **mesmo** `--desde` e o `posts:due` pelo `run --rm --no-deps`; a trava
 * do fim, que exige a linha "Pronto" do after-restore, o `posts:due` sem nada (ou conferido), o
 * `posts:cancel`, o aviso do Story e a caixa do banco antigo perdido (o `posts:due --sem-lista`, o
 * `--ja-publicado` e os clientes excluídos de novo); e o worker só depois dela. Toda restauração do
 * guia contra o banco de produção fica na 8.4 (a volta de versão, 10.3, manda para ela).
 */
const LOST_BOX_PROBLEM =
  'a trava da restauração não tem a caixa do banco antigo perdido (posts:due --sem-lista, posts:cancel --ja-publicado, clients:erase dos clientes excluídos, sessions:end-all, os acessos retirados depois do backup e os convites aceitos depois dele)';

function restoreOrderProblems(text: string): Problem[] {
  const { body, offset } = section(text, /^### 8\.4 /m);
  if (body === '') {
    return [`${DEPLOY}: falta a seção 8.4 (restaurar o banco)`];
  }
  const problems: Problem[] = [];
  for (const match of text.matchAll(PROD_RESTORE)) {
    const index = match.index ?? 0;
    if (index < offset || index >= offset + body.length) {
      problems.push(
        `${DEPLOY}:${lineOf(text, index)}: restauração do banco fora da 8.4 (mande para a 8.4, que guarda a lista, recria o banco e tem a trava)`,
      );
    }
  }
  const at = (index: number) => `${DEPLOY}:${lineOf(text, offset + Math.max(index, 0))}`;
  const restore = body.search(/gunzip -c[^\n]*\|\s*psql\b/);
  if (restore < 0) {
    return [...problems, `${at(0)}: a restauração não tem o psql do dump`];
  }
  const stop = workerStops(body)[0]?.index ?? -1;
  const stopBoth = body.search(STOP_WEB_AND_WORKER);
  const listing = body.search(/cli\.js posts:before-restore --desde=/);
  const drop = body.search(/\bdropdb\b/);
  const create = body.search(/\bcreatedb\b/);
  const flush = body.search(/redis-cli FLUSHALL/);
  const site = siteUps(body);
  const webUp = site.find((up) => up.index > restore)?.index ?? -1;
  const migrate = body.search(MIGRATE_WITHOUT_SITE);
  const apply = body.search(/cli\.js posts:after-restore --desde=/);
  const due = body.search(/cli\.js posts:due(?! --sem-lista)/);
  const travas = [...body.matchAll(/\*\*Trava\b/g)].map((match) => match.index ?? 0);
  const listTrava =
    travas.find((index) => listing >= 0 && index > listing && (drop < 0 || index < drop)) ?? -1;
  const trava = travas.find((index) => due >= 0 && index > due) ?? -1;
  if (stop < 0 || stop > restore) {
    problems.push(`${at(restore)}: o psql da restauração roda sem parar o worker antes`);
  }
  if (listing < 0 || stop < 0 || listing < stop || listing > restore) {
    problems.push(
      `${at(restore)}: a restauração não guarda, com o worker parado e antes do psql, a lista do que mudou desde o backup (posts:before-restore)`,
    );
  }
  // O web também para antes da lista: no ar, a equipe e o cliente continuam publicando, aprovando
  // e retirando acessos enquanto a lista é feita, e isso fica de fora dela (e o dropdb recusa).
  if (listing >= 0 && (stopBoth < 0 || stopBoth > listing)) {
    problems.push(
      `${at(listing)}: a restauração faz a lista sem parar o web e o worker juntos (docker compose stop web worker)`,
    );
  }
  if (drop < 0 || create < drop || create > restore || (listing >= 0 && drop < listing)) {
    problems.push(
      `${at(restore)}: a restauração não apaga e recria o banco (dropdb e createdb) entre a lista e o psql`,
    );
  }
  const listBlock = listTrava < 0 ? '' : travaBlock(body.slice(listTrava));
  if (
    !listBlock.includes(`\`${CLI_TEXT.listSaved}\``) ||
    !listBlock.includes(`\`${CLI_TEXT.noList}\``)
  ) {
    problems.push(
      `${at(drop)}: a restauração apaga o banco sem a trava que exige o "${CLI_TEXT.listSaved}" do posts:before-restore (ou o "${CLI_TEXT.noList}" do banco antigo perdido)`,
    );
  }
  // Seguir sem a lista só com a mensagem do banco antigo perdido: com qualquer outra (uso errado,
  // worker ligado há pouco), o banco antigo ainda está lá e a lista sai dele.
  for (const match of body.slice(0, Math.max(drop, 0)).matchAll(/\bsiga sem\b/g)) {
    const index = match.index ?? 0;
    if (!body.slice(Math.max(0, index - 200), index).includes(`\`${CLI_TEXT.noList}\``)) {
      problems.push(
        `${at(index)}: a restauração manda seguir sem a lista sem ser a mensagem "${CLI_TEXT.noList}" (com qualquer outra, o banco antigo ainda dá a lista)`,
      );
    }
  }
  if (!/ON_ERROR_STOP=1/.test(body.slice(restore).split('\n')[0] ?? '')) {
    problems.push(`${at(restore)}: o psql da restauração roda sem -v ON_ERROR_STOP=1`);
  }
  if (flush < restore || (webUp >= 0 && flush > webUp)) {
    problems.push(`${at(restore)}: falta o redis-cli FLUSHALL entre o psql e a subida do web`);
  }
  // As migrations que o backup não tem (de antes de uma versão nova), sem subir o site.
  if (migrate < restore || (apply >= 0 && migrate > apply)) {
    problems.push(
      `${at(restore)}: a restauração não aplica as migrations sem subir o site (run --rm --no-deps migrate) entre o psql e o posts:after-restore`,
    );
  }
  const desde = (index: number) => /--desde=(\S+)/.exec(body.slice(index))?.[1] ?? '';
  if (apply < restore || (listing >= 0 && desde(apply) !== desde(listing))) {
    problems.push(
      `${at(restore)}: a restauração não aplica a lista depois do psql com o mesmo --desde (posts:after-restore)`,
    );
  }
  for (const match of body.matchAll(/docker compose exec (?:-T )?worker\b[^\n`]*posts:due/g)) {
    problems.push(
      `${at(match.index ?? 0)}: o posts:due pelo exec worker não roda com o worker parado (use run --rm --no-deps)`,
    );
  }
  const gated = due > restore && due > apply && trava > due;
  if (!gated) {
    problems.push(`${at(0)}: a restauração não confere o posts:due antes da trava`);
  }
  const block = trava < 0 ? '' : travaBlock(body.slice(trava));
  if (!block.includes(CLI_TEXT.restoreDone)) {
    problems.push(
      `${at(trava)}: a trava da restauração não exige o "${CLI_TEXT.restoreDone}" do posts:after-restore`,
    );
  }
  if (!/`posts:due` mostra `Nenhum post seria publicado agora`/.test(block)) {
    problems.push(
      `${at(trava)}: a trava da restauração não exige o posts:due sem nada (ou só com o que foi conferido no Instagram)`,
    );
  }
  // A caixa do banco antigo perdido vale só sem a lista: o cancelamento do caso comum (o que o
  // posts:due mostrou) e o aviso do Story ficam nas outras caixas.
  const lost = block.split(/\n- \[ \] /).find((item) => item.includes(`\`${CLI_TEXT.noList}\``));
  const common = lost === undefined ? block : block.replace(lost, '');
  if (!/cli\.js posts:cancel\b/.test(common)) {
    problems.push(`${at(trava)}: a trava da restauração não manda cancelar (posts:cancel)`);
  }
  if (!/\bStory\b[\s\S]{0,200}\b24 h\b/.test(common)) {
    problems.push(
      `${at(trava)}: a trava da restauração não avisa que o Story some do perfil em 24 h`,
    );
  }
  if (
    lost === undefined ||
    !/cli\.js posts:due --sem-lista\b/.test(lost) ||
    !/cli\.js posts:cancel --ja-publicado\b/.test(lost) ||
    !/cli\.js clients:erase\b/.test(lost) ||
    // As sessões do banco restaurado são as da hora do backup (a de quem saiu ou foi desativado
    // depois volta a valer) e os convites aceitos depois dele voltam pendentes com o link valendo.
    !/cli\.js sessions:end-all\b/.test(lost) ||
    !/o que a agência retirou depois do\s+backup/.test(lost) ||
    !/convites aceitos depois do backup[\s\S]{0,120}revogue-os em "Convites\s+pendentes"/.test(lost)
  ) {
    problems.push(`${at(trava)}: ${LOST_BOX_PROBLEM}`);
  }
  for (const start of workerStarts(body)) {
    if (start.bare || !gated || start.index < trava) {
      problems.push(
        `${at(start.index)}: "${start.command}" liga o worker antes da trava do posts:due`,
      );
    }
  }
  // O site fora do ar do dropdb até a trava: no banco restaurado, o que foi retirado depois do
  // backup (o link revogado, a pessoa desativada, as sessões) vale de novo até o after-restore.
  for (const up of site) {
    if (drop >= 0 && up.index > drop && (trava < 0 || up.index < trava)) {
      problems.push(
        `${at(up.index)}: "${up.command}" põe o site no ar antes da trava do posts:after-restore (o que foi retirado depois do backup vale de novo até lá)`,
      );
    }
  }
  if (trava >= 0 && !site.some((up) => up.index > trava)) {
    problems.push(`${at(trava)}: a restauração não sobe o site de novo depois da trava`);
  }
  // Os papéis mudados depois do backup entram na lista (o after-restore rebaixa de novo o
  // rebaixado e mostra o promovido para refazer pela tela): o guia não pode dizer que eles ficam
  // de fora — só as senhas trocadas ficam (Fase E, §32).
  for (const match of body.matchAll(ROLES_OUTSIDE_LIST)) {
    problems.push(`${at(match.index ?? 0)}: ${ROLES_OUTSIDE_LIST_PROBLEM}`);
  }
  return problems;
}

/** Uma frase que põe os papéis mudados fora da lista do `posts:before-restore`. */
const ROLES_OUTSIDE_LIST =
  /[^.]*\bpap(?:é|e)is\b[^.]*\b(?:não entram na|não entra na|ficam fora da|fora da) lista\b[^.]*/gi;
const ROLES_OUTSIDE_LIST_PROBLEM =
  'a 8.4 diz que os papéis mudados ficam fora da lista (o posts:after-restore rebaixa de novo os rebaixados e mostra os promovidos; só as senhas trocadas ficam de fora)';

/**
 * Backup e restauração do volume `storage` (8.2 e 8.5): a pasta `manutencao` (a lista do
 * `posts:before-restore`) fica de fora dos dois `tar` (`--exclude=./manutencao`) — senão a 8.5
 * troca a lista pendente pela da cópia, e a suspensão cai antes do after-restore —, com o `tar` do
 * GNU (a imagem do Postgres; o do `alpine` não tem o `--exclude`). A 8.5 para o web e o worker
 * antes de extrair e diz que, com a 8.4, vem antes do passo 1 dela ou depois da trava, nunca no
 * meio (o `up -d web worker` do fim ligaria o site e o worker antes do after-restore).
 */
function storageRestoreProblems(text: string): Problem[] {
  const problems: Problem[] = [];
  for (const [heading, what, flag] of [
    [/^### 8\.2 /m, 'o backup do storage (8.2)', /\s-czf\s/],
    [/^### 8\.5 /m, 'a restauração do storage (8.5)', /\s-xzf\s/],
  ] as const) {
    const { body, offset } = section(text, heading);
    const at = (index: number) => `${DEPLOY}:${lineOf(text, offset + Math.max(index, 0))}`;
    const tars = [...body.matchAll(/docker run\b[^\n]*\btar\b[^\n]*/g)].filter((match) =>
      flag.test(match[0]),
    );
    if (tars.length === 0) {
      problems.push(`${at(0)}: ${what} não tem o tar do volume`);
      continue;
    }
    for (const tar of tars) {
      if (!/\s--exclude=\.\/manutencao(?:\s|$)/.test(tar[0])) {
        problems.push(
          `${at(tar.index ?? 0)}: ${what} leva a pasta manutencao (a lista do posts:before-restore): falta --exclude=./manutencao`,
        );
      }
      if (/\balpine\b/.test(tar[0])) {
        problems.push(
          `${at(tar.index ?? 0)}: ${what} usa o tar do alpine, que não tem o --exclude`,
        );
      }
    }
  }
  const { body, offset } = section(text, /^### 8\.5 /m);
  if (body !== '') {
    const at = (index: number) => `${DEPLOY}:${lineOf(text, offset + Math.max(index, 0))}`;
    const tar = body.search(/docker run\b[^\n]*\btar\b[^\n]*\s-xzf\s/);
    const stop = body.search(STOP_WEB_AND_WORKER);
    if (stop < 0 || stop > tar) {
      problems.push(
        `${at(tar)}: a restauração do storage extrai sem parar o web e o worker antes (docker compose stop web worker)`,
      );
    }
    // E1 (§32): o primeiro `up` depois do stop vem depois do tar — um `up` no meio liga o web e o
    // worker de novo com o volume pela metade (e a lista do before-restore pode estar trocada).
    if (stop >= 0 && tar > stop) {
      for (const up of [...siteUps(body), ...workerStarts(body)]) {
        if (up.index > stop && up.index < tar) {
          problems.push(
            `${at(up.index)}: "${up.command}" liga o web ou o worker entre o stop e o tar da restauração do storage (o primeiro up vem depois do tar)`,
          );
          break;
        }
      }
    }
    if (
      !/\bantes\s+do\s+passo\s+1\s+da\s+8\.4\b[\s\S]{0,120}?\bdepois\s+da\s+trava\b[\s\S]{0,60}?\bnunca\s+no\s+meio\b/.test(
        body,
      )
    ) {
      problems.push(
        `${at(0)}: a 8.5 não diz que, junto com a 8.4, vem antes do passo 1 dela ou depois da trava, nunca no meio`,
      );
    }
  }
  return problems;
}

/**
 * A volta de versão (10.3) e o teste mensal (8.6). Nenhum `git checkout <versão>` no guia: ele
 * deixa o HEAD solto (detached) e o `git pull` seguinte não leva de volta à versão mais nova; a
 * volta é o `git reset --hard <versão-anterior>`, o 10.3 confere a migration (`git diff --stat …
 * -- drizzle`) e manda o caso com migration para a 8.4. No 8.6, o `createdb recjota_teste` vem
 * depois de um `dropdb --if-exists recjota_teste` no mesmo comando: o banco de teste que sobrou de
 * um teste que falhou no meio não trava o do mês seguinte.
 */
function versionRollbackProblems(text: string): Problem[] {
  const problems: Problem[] = [];
  for (const match of text.matchAll(/\bgit checkout (?!-b\b)\S+/g)) {
    problems.push(
      `${DEPLOY}:${lineOf(text, match.index ?? 0)}: "${match[0]}" deixa o HEAD solto e o git pull seguinte não volta à versão mais nova (use git reset --hard <versão-anterior>)`,
    );
  }
  const { body, offset } = section(text, /^### 10\.3 /m);
  if (body === '') {
    problems.push(`${DEPLOY}: falta a seção 10.3 (atualizar para uma versão nova)`);
  } else {
    const at = `${DEPLOY}:${lineOf(text, offset)}`;
    if (!/\bgit reset --hard <versão-anterior>/.test(body)) {
      problems.push(`${at}: a volta de versão não usa git reset --hard <versão-anterior>`);
    }
    if (!/\bgit diff --stat <versão-anterior> -- drizzle\b/.test(body)) {
      problems.push(`${at}: a volta de versão não confere se a versão nova tinha migration`);
    }
    // O ramo com migration, até o próximo item: o 8.4 inteiro (a lista, o banco recriado, a lista
    // aplicada e a trava), nunca "o passo N do 8.4" nem o worker ligado por um `up -d` ali.
    const branchStart = body.search(/\bCom migration\b/);
    const branchEnd = branchStart < 0 ? -1 : body.indexOf('\n- ', branchStart);
    const branch =
      branchStart < 0 ? '' : body.slice(branchStart, branchEnd < 0 ? undefined : branchEnd);
    if (!/\b8\.4\s+inteiro\b/.test(branch)) {
      problems.push(
        `${at}: a volta de versão com migration não manda seguir o 8.4 inteiro (a lista, o banco recriado e a trava)`,
      );
    }
    for (const match of body.matchAll(/\bpassos?\s+\d+(?:\s*(?:a|e|,)\s*\d+)*\s+d[oa]\s+8\.4\b/g)) {
      problems.push(
        `${DEPLOY}:${lineOf(text, offset + (match.index ?? 0))}: "${match[0]}": a volta de versão manda só parte do 8.4 (pula a lista, a aplicação ou a trava)`,
      );
    }
    for (const start of workerStarts(branch)) {
      problems.push(
        `${DEPLOY}:${lineOf(text, offset + branchStart + start.index)}: "${start.command}" no ramo com migration liga o worker sem a lista e a trava do 8.4`,
      );
    }
  }
  for (const match of text.matchAll(/\bcreatedb recjota_teste\b/g)) {
    const index = match.index ?? 0;
    const line = text.slice(text.lastIndexOf('\n', index) + 1, index);
    if (!/\bdropdb --if-exists recjota_teste &&\s*$/.test(line)) {
      problems.push(
        `${DEPLOY}:${lineOf(text, index)}: o createdb recjota_teste não vem logo depois de um dropdb --if-exists recjota_teste (o banco que sobrou de um teste que falhou trava o próximo)`,
      );
    }
  }
  return problems;
}

/**
 * Atualização (10.3, achado VER-04): no `docker compose up -d --build` o compose recria o `web` e o
 * `worker` com a imagem nova (o antigo é parado e removido) antes de esperar o `migrate`
 * (`service_completed_successfully`), e o migrate que falha ali deixa o site fora do ar. A ordem
 * certa: a `APP_DB_PASSWORD` acrescentada antes do `git pull` (sem ela o compose novo nem lê o
 * `.env`), o backup antes de tudo, `git pull`, `config -q`, e então `build`,
 * `run --rm --no-deps migrate` e `up -d` num encadeamento só (`&&`: colado de uma vez, o migrate
 * que falha não chega ao `up`). O texto de falha manda ler a saída do `run` ou o
 * `docker compose logs migrate`, e nenhum parágrafo promete os containers antigos no ar quando o
 * `up` para no migrate.
 */
function updateOrderProblems(text: string): Problem[] {
  const { body, offset } = section(text, /^### 10\.3 /m);
  if (body === '') {
    return [`${DEPLOY}: falta a seção 10.3 (atualizar para uma versão nova)`];
  }
  const problems: Problem[] = [];
  const at = (index: number) => `${DEPLOY}:${lineOf(text, offset + Math.max(index, 0))}`;
  // Os comandos dos blocos de código (também os de citação, "> "), um encadeamento por linha: a
  // linha que termina em && continua na seguinte.
  const statements: Array<{ index: number; commands: string[] }> = [];
  let fenced = false;
  let position = 0;
  let pending: { index: number; text: string } | null = null;
  for (const raw of body.split('\n')) {
    const line = raw.replace(/^>\s?/, '');
    if (/^\s*```/.test(line)) {
      fenced = !fenced;
    } else if (fenced && line.trim() !== '') {
      const current: { index: number; text: string } = pending ?? { index: position, text: '' };
      current.text = `${current.text} ${line.trim()}`.trim();
      if (/&&\s*$/.test(line)) {
        pending = current;
      } else {
        pending = null;
        statements.push({
          index: current.index,
          commands: current.text.split('&&').map((command) => command.trim()),
        });
      }
    }
    position += raw.length + 1;
  }
  const find = (pattern: RegExp, from = 0) =>
    statements.findIndex(
      (statement, index) =>
        index >= from && statement.commands.some((command) => pattern.test(command)),
    );
  const pull = find(/^git pull$/);
  if (pull < 0) {
    return [`${at(0)}: o 10.3 não tem o git pull da versão nova`];
  }
  const pullAt = statements[pull]?.index ?? 0;
  const password = find(/printf '\\nAPP_DB_PASSWORD=/);
  if (password < 0 || password > pull) {
    problems.push(
      `${at(pullAt)}: a APP_DB_PASSWORD não é acrescentada antes do git pull (sem ela todo docker compose da versão nova para)`,
    );
  }
  const backup = find(/^docker compose exec backup backup\.sh once$/);
  if (backup < 0 || backup > pull) {
    problems.push(`${at(pullAt)}: o backup do banco não vem antes do git pull`);
  }
  const config = find(/^docker compose config -q$/, pull);
  if (config < 0) {
    problems.push(`${at(pullAt)}: falta o docker compose config -q depois do git pull`);
  }
  const up = find(/^docker compose up\b/, pull);
  const chain = statements[up]?.commands ?? [];
  const chainAt = statements[up]?.index ?? pullAt;
  const upCommand = chain.findIndex((command) => /^docker compose up\b/.test(command));
  if (up < 0) {
    problems.push(`${at(pullAt)}: o 10.3 não sobe a versão nova (docker compose up -d)`);
  } else if (/\s--build\b/.test(chain[upCommand] ?? '')) {
    problems.push(
      `${at(chainAt)}: "${chain[upCommand]}" recria o web e o worker antes do migrate: se ele falhar, o site fica fora do ar (use build, run --rm --no-deps migrate e up -d, encadeados por &&)`,
    );
  } else {
    const build = chain.findIndex((command) => /^docker compose build$/.test(command));
    const migrate = chain.findIndex((command) => MIGRATE_WITHOUT_SITE.test(command));
    if (migrate < 0 || migrate > upCommand) {
      problems.push(
        `${at(chainAt)}: o migrate não roda sozinho (docker compose run --rm --no-deps migrate) antes do up -d, no mesmo encadeamento (&&): o up recria o web e o worker antes de saber se as migrations passaram`,
      );
    }
    if (build < 0 || (migrate >= 0 && build > migrate) || build > upCommand) {
      problems.push(
        `${at(chainAt)}: o docker compose build não vem antes do migrate, no mesmo encadeamento (&&): o migrate rodaria com a imagem antiga`,
      );
    }
  }
  const prose = body.replace(/```[\s\S]*?```/g, (block) => block.replace(/[^\n]/g, ' '));
  if (
    !/\bSe\s+o\s+`docker compose run --rm --no-deps migrate`\s+falhar\b[\s\S]{0,400}?\bweb\b[\s\S]{0,40}?\bworker\b[\s\S]{0,40}?continuam\s+no\s+ar/.test(
      prose,
    ) ||
    !/\bsaída do próprio `run`|docker compose logs migrate/.test(prose)
  ) {
    problems.push(
      `${at(chainAt)}: o 10.3 não diz o que fazer se o migrate falhar (a saída do run ou docker compose logs migrate) nem que o web e o worker antigos continuam no ar`,
    );
  }
  for (const paragraph of prose.split(/\n\s*\n|\n(?=- )/)) {
    if (
      /didn't\s+complete\s+successfully/.test(paragraph) &&
      /antigos\s+continuam\s+no\s+ar/.test(paragraph)
    ) {
      problems.push(
        `${at(prose.indexOf(paragraph))}: promete os containers antigos no ar quando o up para no migrate (o compose já recriou o web e o worker)`,
      );
    }
  }
  return problems;
}

/**
 * "Recomeçar do zero" (6.9): a reimportação traz cada post como estava no Laravel, e o que o
 * sistema novo publicou voltaria "Agendado" ou "Aguardando cliente". Então, sempre (com ou sem o
 * worker já ligado): o worker parado e a lista do `posts:before-restore --desde=importacao` antes
 * do `dropdb`; o `FLUSHALL` depois de recriar o banco e antes de subir o `web`; depois da
 * reimportação, o `posts:after-restore --desde=importacao` e o `posts:due`, e uma trava que exige
 * a linha "Pronto"; e o worker não liga dentro dele (liga no 6.11, com a trava de lá).
 */
function startOverProblems(text: string): Problem[] {
  const { body, offset } = section(text, /^#### Recomeçar do zero/m);
  if (body === '') {
    return [`${DEPLOY}: falta o "#### Recomeçar do zero" no 6.9`];
  }
  const at = (index: number) => `${DEPLOY}:${lineOf(text, offset + Math.max(index, 0))}`;
  const stop = workerStops(body)[0]?.index ?? -1;
  const listing = body.search(/cli\.js posts:before-restore --desde=importacao\b/);
  const drop = body.search(/\bdropdb\b/);
  const create = body.search(/\bcreatedb\b/);
  const flush = body.search(/redis-cli FLUSHALL/);
  const migrate = body.search(MIGRATE_WITHOUT_SITE);
  const apply = body.search(/cli\.js posts:after-restore --desde=importacao\b/);
  const due = body.search(/cli\.js posts:due/);
  const trava = body.search(/\*\*Trava\b/);
  const problems: Problem[] = [];
  if (drop < 0 || create < drop) {
    return [`${at(0)}: o recomeçar não apaga e recria o banco (dropdb e createdb)`];
  }
  if (listing < 0 || listing > drop || stop < 0 || stop > listing) {
    problems.push(
      `${at(drop)}: o recomeçar não guarda, com o worker parado e antes do dropdb, a lista do que o sistema novo publicou ou mudou (posts:before-restore --desde=importacao)`,
    );
  }
  if (flush < create || (apply >= 0 && flush > apply)) {
    problems.push(
      `${at(create)}: falta o redis-cli FLUSHALL entre o createdb e o posts:after-restore`,
    );
  }
  if (migrate < create || (apply >= 0 && migrate > apply)) {
    problems.push(
      `${at(create)}: o recomeçar não cria as tabelas sem subir o site (run --rm --no-deps migrate) depois do createdb`,
    );
  }
  // O site fica fora do ar até a trava (sobe no 6.11): no banco reimportado, o que o sistema novo
  // retirou vale de novo até o after-restore.
  for (const up of siteUps(body)) {
    if (up.index > drop) {
      problems.push(
        `${at(up.index)}: "${up.command}" põe o site no ar dentro do recomeçar (antes do "${CLI_TEXT.restoreDone}" e da trava; ele sobe no 6.11)`,
      );
    }
  }
  if (apply < create || due < apply) {
    problems.push(
      `${at(create)}: o recomeçar não aplica a lista (posts:after-restore --desde=importacao) e confere o posts:due depois de reimportar`,
    );
  }
  if (trava < Math.max(apply, due) || !travaBlock(body).includes(CLI_TEXT.restoreDone)) {
    problems.push(
      `${at(due)}: falta a trava, depois do posts:after-restore e do posts:due, que exige o "${CLI_TEXT.restoreDone}"`,
    );
  } else if (!/`posts:due` mostra `Nenhum post seria publicado agora`/.test(travaBlock(body))) {
    problems.push(
      `${at(trava)}: a trava do recomeçar não exige o posts:due sem nada (ou só com o que foi conferido no Instagram)`,
    );
  }
  if (listing >= 0 && !body.slice(listing, drop).includes(`\`${CLI_TEXT.listSaved}\``)) {
    problems.push(
      `${at(listing)}: o recomeçar não diz que o posts:before-restore termina com "${CLI_TEXT.listSaved}" (com outra mensagem, rodar de novo antes do dropdb)`,
    );
  }
  // Depois da limpeza (6.13) o MariaDB, os segredos e os arquivos do Laravel não existem mais: o
  // "importe de novo" falharia com o banco já apagado.
  if (
    !/\b6\.13\b[\s\S]{0,300}\brefaça\s+o\s+6\.4\s+a\s+6\.7\b/.test(body.slice(0, Math.max(drop, 0)))
  ) {
    problems.push(
      `${at(0)}: o recomeçar não diz que, depois da limpeza (6.13), é preciso refazer o 6.4 a 6.7 antes de apagar o banco`,
    );
  }
  // Depois do 6.11 o worker está ligado: no 6.7 refeito, o "Para conferir" dele (nenhum worker no
  // ps) falharia sem explicação. O guia diz que é esperado e que o passo 1 o para.
  if (
    !/\brefaça\s+o\s+6\.4\s+a\s+6\.7\b[\s\S]{0,500}`worker`[\s\S]{0,120}\besperado\b[\s\S]{0,80}\bpasso 1 o para\b/.test(
      body.slice(0, Math.max(drop, 0)),
    )
  ) {
    problems.push(
      `${at(0)}: o recomeçar não avisa que, no 6.7 refeito, o worker ainda aparece no ps (é esperado: o passo 1 o para)`,
    );
  }
  // Com o banco recriado vazio, o migrate.js imprime o link de primeiro acesso: aberto, cria um
  // proprietário e a reimportação recusa o banco com dados (E1, §32).
  if (
    migrate >= 0 &&
    !/`Primeiro acesso:?`[\s\S]{0,160}\bignore\b/.test(
      body.slice(migrate, apply >= 0 ? apply : undefined),
    )
  ) {
    problems.push(
      `${at(migrate)}: o recomeçar não diz para ignorar o link "Primeiro acesso" que o migrate.js imprime no banco vazio (a reimportação traz os usuários)`,
    );
  }
  for (const start of workerStarts(body)) {
    problems.push(`${at(start.index)}: "${start.command}" liga o worker dentro do recomeçar`);
  }
  return problems;
}

/**
 * Nenhuma trava aceita "não seria publicado pelo worker" como resposta boa: o post que voltou
 * "Aguardando cliente" não seria publicado pelo worker, mas o cliente o aprovaria de novo pelo
 * link e ele sairia em dobro (o `posts:after-restore` e o `posts:cancel --ja-publicado` o cancelam).
 */
function lenientTravaProblems(text: string): Problem[] {
  const problems: Problem[] = [];
  for (const match of text.matchAll(/\*\*Trava\b/g)) {
    const block = travaBlock(text.slice(match.index ?? 0));
    const lenient = /não\s+seria\s+publicado/.exec(block);
    if (lenient !== null) {
      problems.push(
        `${DEPLOY}:${lineOf(text, (match.index ?? 0) + lenient.index)}: a trava aceita "não seria publicado pelo worker" (o cliente ainda aprovaria o post de novo)`,
      );
    }
  }
  return problems;
}

/**
 * A conferência das datas, de ponta a ponta: no 6.2, anotar o ULID e o horário UTC do
 * "Agendamento" de dois posts com data (o publicado ao aprovar mostra `—`); no fim do 6.9, depois
 * da importação, o `psql` que mostra o `agendamento_utc` desses dois; e a trava do 6.11, que
 * compara com o anotado.
 */
function dateCheckProblems(text: string): Problem[] {
  const problems: Problem[] = [];
  const day = section(text, /^### 6\.\d+ Avisar/m);
  for (const [pattern, what] of [
    [/Anote/, 'mandar anotar'],
    [/\/painel\/posts\/<ULID>/, 'o ULID do endereço da página do post'],
    [/horário UTC do campo\s+"Agendamento"/, 'o horário UTC do "Agendamento"'],
    [/mostra só `—`/, 'o que fazer com o publicado sem data (—)'],
  ] as const) {
    if (!pattern.test(day.body)) {
      problems.push(`${DEPLOY}:${lineOf(text, day.offset)}: o 6.2 não diz ${what}`);
    }
  }
  const importStep = section(text, /^### 6\.\d+ Importar/m);
  const head = importStep.body.split(/^#### /m)[0] ?? '';
  const command = head.search(/import-laravel\.js(?![^\n]*--simular)/);
  const psql = head.search(/psql[^\n]*agendamento_utc/);
  if (command < 0 || psql < command) {
    problems.push(
      `${DEPLOY}:${lineOf(text, importStep.offset)}: o fim do 6.9 não confere as datas (o psql do agendamento_utc depois da importação)`,
    );
  }
  const trava = travaBlock(section(text, /^### 6\.\d+ Virar o DNS/m).body);
  if (!/agendamento_utc[\s\S]*anotado do Laravel \(6\.2\)/.test(trava)) {
    problems.push(
      `${DEPLOY}: a trava do 6.11 não compara o agendamento_utc com o horário anotado no 6.2`,
    );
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
  // A lista pendente, sempre (todo recomeço deixa uma, até vazia): a caixa do `posts:due` que
  // "não diz" a recusa — com a negação, nunca "diz" — e, se disser, o after-restore até o "Pronto".
  const box = trava.split(/\n- \[ \] /).find((item) => /cli\.js posts:due\b/.test(item));
  const listBox = new RegExp(
    `cli\\.js posts:due\`[\\s\\S]{0,40}?\\bnão\\s+diz\\s+\`${CLI_TEXT.restorePending}\`[\\s\\S]*posts:after-restore[\\s\\S]*\`${CLI_TEXT.restoreDone}\``,
  );
  if (box === undefined || !listBox.test(box) || /^\s*(?:-\s*\[ \]\s*)?Se\b/.test(box)) {
    problems.push(
      `${DEPLOY}:${lineOf(text, offset)}: a trava do 6.11 não confere, sempre, o posts:due sem a lista pendente ("não diz \`${CLI_TEXT.restorePending}\`"; se disser, o posts:after-restore até o "${CLI_TEXT.restoreDone}")`,
    );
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
  // O post agendado que não saiu: a publicação suspensa (lista do posts:before-restore pendente ou
  // ilegível) é uma das causas, e o aviso dela e o posts:due dizem o que rodar (E1, §32).
  const scheduled = items.find((item) => /post agendado/.test(item) && /na hora/.test(item));
  if (scheduled !== undefined && !citesSuspendedPublishing(scheduled)) {
    problems.push(
      `${DEPLOY}:${lineOf(text, offset)}: a conferência (6.12) não manda olhar, se o post agendado não sair, o aviso "${SUSPENDED_PUBLISHING}" e o posts:due`,
    );
  }
  return problems;
}

/** O título do aviso vermelho da publicação suspensa, como a tela mostra (antes do ":"). */
const SUSPENDED_PUBLISHING = SYSTEM_HEALTH_TEXT.publishingSuspendedTitle.split(':')[0] ?? '';

function citesSuspendedPublishing(text: string): boolean {
  return text.includes(`"${SUSPENDED_PUBLISHING}"`) && /cli\.js posts:due\b/.test(text);
}

/**
 * A linha "Posts agendados não saem" da solução de problemas (12) cita a publicação suspensa: o
 * aviso vermelho "A publicação está suspensa" e o `posts:due`, que diz o que rodar (E1, §32).
 */
function troubleshootingSuspendedProblems(text: string): Problem[] {
  const { body, offset } = section(text, /^## 12\. /m);
  const row = /^\| Posts agendados não saem \|[^\n]*/m.exec(body);
  if (row === null) {
    return [
      `${DEPLOY}:${lineOf(text, offset)}: a seção 12 não tem a linha "Posts agendados não saem"`,
    ];
  }
  if (!citesSuspendedPublishing(row[0])) {
    return [
      `${DEPLOY}:${lineOf(text, offset + row.index)}: a linha "Posts agendados não saem" (12) não cita o aviso "${SUSPENDED_PUBLISHING}" e o posts:due`,
    ];
  }
  return [];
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
const UFW_ALLOWED = new Set([
  'OpenSSH',
  '22',
  '22/tcp',
  '80',
  '80/tcp',
  '443',
  '443/tcp',
  '443/udp',
]);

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
    [
      text,
      /^printf '[^'\n]*\bPasswordAuthentication no\b[^'\n]*' \| sudo tee \/etc\/ssh\/sshd_config\.d\//m,
      'PasswordAuthentication no no sshd',
    ],
    [text, /^sudo ufw enable$/m, 'sudo ufw enable'],
    [
      section(text, /^### 2\.5 /m).body,
      /^echo '\{"log-driver":"local","log-opts":\{"max-size":"20m","max-file":"5"\}\}' \| sudo tee \/etc\/docker\/daemon\.json$/m,
      'o /etc/docker/daemon.json com o log local limitado no 2.5 (os containers criados à mão encheriam o disco)',
    ],
  ] as const) {
    if (!pattern.test(where)) {
      problems.push(`${DEPLOY}: falta ${what}`);
    }
  }
  // Nada alarga a pasta da troca nem o arquivo de segredos: o `a+rX` vale só dentro da pasta
  // extraída (o container lê), e o dump fica 0600.
  for (const match of text.matchAll(/\b(chmod|chown)\b([^\n`;&|]*\/root\/troca[^\n`;&|]*)/g)) {
    const args = (match[2] ?? '').trim();
    const allowed =
      match[1] === 'chmod' &&
      (/^-R a\+rX \/root\/troca\/laravel-storage$/.test(args) ||
        /^600 \/root\/troca\/laravel\.sql$/.test(args));
    if (!allowed) {
      problems.push(
        `${DEPLOY}:${lineOf(text, match.index ?? 0)}: "${match[1]} ${args}" alarga a pasta da troca ou o arquivo de segredos (só a laravel-storage ganha a+rX)`,
      );
    }
  }
  // O firewall abre só 22, 80 e 443: qualquer outro `ufw allow` (o Postgres em 5432, o Redis, um
  // `from <ip>`) põe na internet o que o compose deixa só entre os containers.
  for (const match of text.matchAll(/\bufw allow\s+(\S+)/g)) {
    if (!UFW_ALLOWED.has(match[1] ?? '')) {
      problems.push(
        `${DEPLOY}:${lineOf(text, match.index ?? 0)}: "ufw allow ${match[1]}" abre outra porta além de 22, 80 e 443`,
      );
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

/**
 * `docker compose config` sem `-q` imprime o compose inteiro já com o `.env` aplicado: todas as
 * senhas e chaves no terminal (e no histórico de rolagem). No guia, só `docker compose config -q`
 * (ou `--quiet`).
 */
function composeConfigProblems(file: string, text: string): Problem[] {
  const problems: Problem[] = [];
  for (const match of text.matchAll(/docker compose config\b([^\n`]*)/g)) {
    if (!/(?:^|\s)(?:-q|--quiet)\b/.test(match[1] ?? '')) {
      problems.push(
        `${file}:${lineOf(text, match.index ?? 0)}: "docker compose config" sem -q imprime as senhas e chaves do .env no terminal`,
      );
    }
  }
  return problems;
}

/**
 * A cópia para fora da VPS (8.3) sai só cifrada: o `gpg --symmetric` de cada arquivo (o do volume
 * e o do banco) vem antes do `scp`, o `scp` leva só `.gpg`, e nada copia em claro nem abre a
 * leitura a outros usuários.
 */
function offsiteCopyProblems(text: string): Problem[] {
  const { body, offset } = section(text, /^### 8\.3 /m);
  if (body === '') {
    return [`${DEPLOY}: falta a seção 8.3 (cópia para fora)`];
  }
  const at = (index: number) => `${DEPLOY}:${lineOf(text, offset + index)}`;
  const problems: Problem[] = [];
  const scp = body.search(/^scp /m);
  for (const kind of ['storage-<data>.tar.gz', 'recjota-<data>.sql.gz']) {
    const gpg = body.search(
      new RegExp(
        `gpg --pinentry-mode loopback --symmetric --cipher-algo AES256 -o ~/${kind.replace(/[.<>]/g, '\\$&')}\\.gpg /srv/recjota-backups/${kind.replace(/[.<>]/g, '\\$&')}`,
      ),
    );
    if (gpg < 0 || (scp >= 0 && gpg > scp)) {
      problems.push(
        `${at(Math.max(scp, 0))}: a cópia para fora não cifra ${kind} (gpg --symmetric) antes do scp`,
      );
    }
  }
  for (const match of body.matchAll(/^scp ([^\n]*)/gm)) {
    if (!/\.gpg'? \.$/.test(match[1] ?? '')) {
      problems.push(`${at(match.index ?? 0)}: o scp da cópia para fora leva arquivo sem cifrar`);
    }
  }
  if (
    !/últimas\s+4\s+semanas[\s\S]{0,120}apague\s+as\s+mais\s+antigas/.test(body) ||
    !/\bLGPD\b/.test(body)
  ) {
    problems.push(
      `${at(0)}: a cópia para fora não tem prazo (as últimas 4 semanas, apagando as mais antigas): um cliente excluído (LGPD) ficaria nela para sempre`,
    );
  }
  for (const match of body.matchAll(
    /\b(?:cp|rsync|chmod [0-7]?[0-7][4-7][4-7]|chmod [ago]*\+r)\b[^\n]*/g,
  )) {
    problems.push(
      `${at(match.index ?? 0)}: "${match[0].trim()}" copia em claro ou abre a leitura da cópia`,
    );
  }
  return problems;
}

/** A trava do "Parar o Laravel" (6.3) tem as três caixas: o cron, a manutenção e o log do cron. */
function stopLaravelTravaProblems(text: string): Problem[] {
  const { body, offset } = section(text, /^### 6\.\d+ Parar o Laravel/m);
  const trava = travaBlock(body);
  const problems: Problem[] = [];
  for (const [pattern, what] of [
    [
      /Tarefas Cron do hPanel \*\*não\*\* lista nenhuma tarefa do Laravel/,
      'a caixa do cron do hPanel',
    ],
    [/"O sistema está em manutenção"[\s\S]*503/, 'a caixa da página de manutenção (503)'],
    [/storage\/logs\/cron\.log[\s\S]*não\s+mudou/, 'a caixa do cron.log parado'],
  ] as const) {
    if (!pattern.test(trava)) {
      problems.push(`${DEPLOY}:${lineOf(text, offset)}: a trava do 6.3 não tem ${what}`);
    }
  }
  return problems;
}

/**
 * A fila do Laravel no "Parar o Laravel" (6.3): os e-mails que ainda não saíram (o pedido de
 * aprovação com o link, o convite com o token que o banco só guarda em hash) ficam na tabela
 * `jobs`, que o importador não traz. O passo esvazia a fila ("Processar a fila agora" do console
 * `/manutencao`) antes de tudo, cria o `down` antes de apagar o cron (sem cron e sem `down`, o site
 * no ar enfileira e-mails que nada mais envia) e a trava confere `jobs` vazia (`0`).
 */
function laravelQueueProblems(text: string): Problem[] {
  const { body, offset } = section(text, /^### 6\.\d+ Parar o Laravel/m);
  const at = `${DEPLOY}:${lineOf(text, offset)}`;
  if (body === '') {
    return [`${DEPLOY}: falta o passo "Parar o Laravel" (6.3)`];
  }
  const problems: Problem[] = [];
  const trava = body.search(/\*\*Trava\b/);
  const steps = trava < 0 ? body : body.slice(0, trava);
  const drain = steps.search(/"Processar a fila agora"/);
  const down = steps.search(LARAVEL_DOWN);
  const cron = steps.search(/apague a tarefa do Laravel/);
  if (drain < 0) {
    problems.push(
      `${at}: o 6.3 não esvazia a fila do Laravel ("Processar a fila agora") antes de parar: o que ficar nela nunca é enviado`,
    );
  } else if ((down >= 0 && drain > down) || (cron >= 0 && drain > cron)) {
    problems.push(
      `${at}: o 6.3 esvazia a fila depois de criar o down ou de apagar o cron (nada mais a processa)`,
    );
  }
  if (down < 0 || cron < 0) {
    problems.push(`${at}: o 6.3 não cria o arquivo down ou não apaga a tarefa do cron`);
  } else if (cron < down) {
    problems.push(
      `${at}: o 6.3 apaga o cron antes de criar o down (com o site no ar e sem cron, os e-mails novos ficam presos na fila)`,
    );
  }
  if (!/SELECT COUNT\(\*\) FROM jobs;[\s\S]*?`0`/.test(travaBlock(body))) {
    problems.push(
      `${at}: a trava do 6.3 não confere a fila do Laravel vazia (SELECT COUNT(*) FROM jobs; dando 0)`,
    );
  }
  return problems;
}

/** O item de lista (`- [ ]` ou `- `) inteiro, com as linhas de continuação. */
const LIST_ITEMS = /^- (?:\[ \] )?[^\n]*(?:\n {2,}[^\n]*)*/gm;

/**
 * O que muda para a equipe na troca: o Criador de conteúdo do Laravel agendava e mandava para
 * aprovação; no webapp, não (POSTS-225, POSTS-226). O MANUAL diz isso numa parte própria (com o
 * caminho para mudar o papel), o 6.1 combina com a agência quem passa a Gestor e o 6.2 avisa a
 * equipe.
 */
function teamChangeProblems(deploy: string, manual: string): Problem[] {
  const problems: Problem[] = [];
  const part =
    /\*\*O que muda para a equipe depois da troca\.\*\*([\s\S]*?)(?=\n\n|$(?![\s\S]))/.exec(manual);
  if (part === null) {
    problems.push(`${MANUAL}: falta a parte "O que muda para a equipe depois da troca"`);
  } else {
    for (const [pattern, what] of [
      [/"Criador de\s+conteúdo"/, 'o "Criador de conteúdo"'],
      [/"Agendar\s+para"/, 'a data ("Agendar para")'],
      [/"Enviar\s+para\s+aprovação"/, 'o "Enviar para aprovação"'],
      [/"Gestor\s+de\s+contas"/, 'quem passa a "Gestor de contas"'],
      [/"Mudar\s+papel"/, 'onde mudar o papel ("Mudar papel")'],
    ] as const) {
      if (!pattern.test(part[1] ?? '')) {
        problems.push(
          `${MANUAL}:${lineOf(manual, part.index)}: "O que muda para a equipe depois da troca" não cita ${what}`,
        );
      }
    }
  }
  const before = section(deploy, /^### 6\.\d+ Antes do dia/m);
  const combine = [...before.body.matchAll(LIST_ITEMS)].some(
    (item) => /Criador de\s+conteúdo/.test(item[0]) && /"Mudar\s+papel"/.test(item[0]),
  );
  if (!combine) {
    problems.push(
      `${DEPLOY}:${lineOf(deploy, before.offset)}: o 6.1 não combina quem passa a Gestor (o Criador de conteúdo não agenda nem manda para aprovação) nem diz onde mudar o papel ("Mudar papel")`,
    );
  }
  const warn = section(deploy, /^### 6\.\d+ Avisar/m);
  if (!/Criador de\s+conteúdo[^.]*\bagendar\b[^.]*aprovação/.test(warn.body)) {
    problems.push(
      `${DEPLOY}:${lineOf(deploy, warn.offset)}: o aviso à equipe (6.2) não diz que o Criador de conteúdo deixa de agendar e de mandar para aprovação`,
    );
  }
  return problems;
}

/**
 * Onde refazer um papel pela tela (o `posts:after-restore` mostra os promovidos): a equipe em
 * Configurações › "Usuários da agência" (a tela só lista a equipe); a pessoa do cliente no "Mudar
 * papel" da página do cliente. Todo trecho que manda refazer o promovido em "Usuários da agência"
 * cita também a página do cliente.
 */
function roleRedoScreenProblems(text: string): Problem[] {
  const problems: Problem[] = [];
  for (const block of text.split(/\n\n+/)) {
    if (/promovid/.test(block) && /"Usuários da\s+agência"/.test(block)) {
      if (!/página\s+do\s+cliente/.test(block)) {
        problems.push(
          `${DEPLOY}:${lineOf(text, text.indexOf(block))}: manda refazer o papel promovido só em "Usuários da agência", que lista só a equipe (a pessoa do cliente muda na página do cliente)`,
        );
      }
    }
  }
  return problems;
}

/** Segundos de uma duração do compose (`60s`, `1m30s`, `90s`). */
function composeSeconds(value: string): number {
  const match = /^(?:(\d+)m)?(?:(\d+)s)?$/.exec(value.trim());
  if (match === null || (match[1] === undefined && match[2] === undefined)) {
    return Number.NaN;
  }
  return Number(match[1] ?? 0) * 60 + Number(match[2] ?? 0);
}

/** O valor de uma chave de 4 espaços dentro de um serviço do docker-compose.yml. */
function serviceSetting(yaml: string, service: string, key: string): string | null {
  let current: string | null = null;
  let inServices = false;
  for (const line of yaml.split('\n')) {
    const top = /^([a-z][\w-]*):/.exec(line);
    if (top) {
      inServices = top[1] === 'services';
      current = null;
      continue;
    }
    const name = /^ {2}([a-z][\w-]*):/.exec(line);
    if (inServices && name) {
      current = name[1] ?? null;
      continue;
    }
    const setting = new RegExp(`^ {4}${key}:\\s*(\\S+)`).exec(line);
    if (inServices && current === service && setting) {
      return setting[1] ?? null;
    }
  }
  return null;
}

/**
 * Encerramento gracioso: o `web` espera os envios e as exportações em andamento (o Next só sai
 * depois de `server.close`) e o `worker` termina os jobs; sem `stop_grace_period`, o Docker manda
 * SIGKILL em 10 s. O 10.3 diz o que cai na atualização e pede um horário sem uso.
 */
function shutdownGraceProblems(yaml: string, deploy: string): Problem[] {
  const problems: Problem[] = [];
  for (const [service, minimum] of [
    ['web', 30],
    ['worker', 60],
  ] as const) {
    const value = serviceSetting(yaml, service, 'stop_grace_period');
    const seconds = value === null ? Number.NaN : composeSeconds(value);
    if (!(seconds >= minimum)) {
      problems.push(
        `docker-compose.yml: o serviço "${service}" sem stop_grace_period de pelo menos ${minimum}s (${value ?? 'ausente'}): o Docker mata em 10 s o que estiver em andamento`,
      );
    }
  }
  const update = section(deploy, /^### 10\.3 /m);
  if (!/envios de mídia[\s\S]*?fora do horário de uso/.test(update.body)) {
    problems.push(
      `${DEPLOY}:${lineOf(deploy, update.offset)}: o 10.3 não diz que envios e exportações em curso caem na atualização nem pede um horário sem uso`,
    );
  }
  return problems;
}

/**
 * O `$` no `.env`: o compose lê o `.env` interpolando `$nome` também entre aspas duplas (só um aviso
 * "variable is not set") e a senha chega cortada. O `.env.example` e o 4 mandam pôr entre aspas
 * simples o valor com `$`, `#` ou espaço; o quadro do 12 explica o aviso. Nenhuma atribuição do
 * `.env.example` (nem as dos comentários) tem `$` fora de aspas simples, salvo o `$$` entre aspas
 * duplas.
 */
function envQuotingProblems(example: string, deploy: string): Problem[] {
  const problems: Problem[] = [];
  const header = example.slice(0, Math.max(0, example.indexOf('# ---')));
  if (!/Valor com \$/.test(header) || !/aspas simples/.test(header)) {
    problems.push(
      '.env.example: o cabeçalho não diz que valor com $ (senha) vai entre aspas simples (o compose cortaria a senha)',
    );
  }
  for (const match of example.matchAll(/\b([A-Z][A-Z0-9_]*)=('[^'\n]*'|"[^"\n]*"|[^\s'"]*)/g)) {
    const value = match[2] ?? '';
    const safe =
      !value.includes('$') || /^'[^']*'$/.test(value) || /^"(?:[^"$]|\$\$)*"$/.test(value);
    if (!safe) {
      problems.push(
        `.env.example:${lineOf(example, match.index ?? 0)}: ${match[1]} com $ fora de aspas simples (o compose lê $… como outra variável)`,
      );
    }
  }
  const env = section(deploy, /^## 4\. /m);
  if (!/`\$`[\s\S]{0,40}aspas simples|aspas simples[\s\S]{0,200}`\$`/.test(env.body)) {
    problems.push(
      `${DEPLOY}:${lineOf(deploy, env.offset)}: a seção 4 não diz que valor com $ vai entre aspas simples`,
    );
  }
  const troubleshooting = section(deploy, /^## 12\. /m);
  if (!/^\|[^\n]*variable is not set[^\n]*aspas simples[^\n]*\|$/m.test(troubleshooting.body)) {
    problems.push(
      `${DEPLOY}:${lineOf(deploy, troubleshooting.offset)}: o quadro do 12 não explica o aviso "variable is not set" (o $ sem aspas simples)`,
    );
  }
  return problems;
}

/**
 * O `.env` inválido no start: o serviço `migrate` sai com 1 (o `up` para e o `web` não sobe), e o
 * `migrate.js --wait-only` do entrypoint do `web` faz o mesmo, com o compose reiniciando o `web`
 * em laço (`Restarting`), não `unhealthy`; a linha `fatal` começa com "Configuração de ambiente
 * inválida (.env)" e diz a variável (scripts/migrate.ts). O 5.1 e o quadro do 12 dizem o
 * `Restarting`, a frase a procurar e o log do `migrate`.
 */
function envFailureDocsProblems(text: string): Problem[] {
  const problems: Problem[] = [];
  const first = section(text, /^### 5\.1 /m);
  const table = section(text, /^## 12\. /m);
  for (const [where, body, offset] of [
    ['5.1', first.body, first.offset],
    ['quadro do 12', table.body, table.offset],
  ] as const) {
    if (
      !/Restarting/.test(body) ||
      !/Configuração de ambiente\s+inválida \(\.env\)/.test(body) ||
      !/docker compose logs migrate/.test(body)
    ) {
      problems.push(
        `${DEPLOY}:${lineOf(text, offset)}: o ${where} não diz que o web fica reiniciando (Restarting) com o .env inválido, a frase "Configuração de ambiente inválida (.env)" da linha fatal e o log do migrate (docker compose logs migrate)`,
      );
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
    const admin = /^admin\b(?:\s+(\S+))?/.exec(line);
    if (
      admin !== null &&
      !/^(?:off|localhost:\d+|127\.0\.0\.1:\d+|\[::1\]:\d+|unix\/\S+)$/.test(admin[1] ?? '')
    ) {
      problems.push(
        `Caddyfile: "${line}" expõe a API de administração do Caddy (fica no padrão, localhost, ou off)`,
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
// 12. Domínio do site (SITE_HOSTS)

/** As linhas do serviço `caddy` no docker-compose.yml (chaves de 4 espaços em diante). */
function caddyServiceLines(yaml: string): string[] {
  const lines = yaml.split('\n');
  const start = lines.findIndex((line) => /^ {2}caddy:\s*$/.test(line));
  if (start < 0) {
    return [];
  }
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => /^ {0,2}\S/.test(line));
  return end < 0 ? rest : rest.slice(0, end);
}

/**
 * O Caddy só atende os domínios do site se subir pelo `docker/caddy-start.sh`: o Caddyfile não
 * aceita a lista com vírgula de `SITE_HOSTS`, e o script a monta com espaço em
 * `CADDY_SITE_HOSTS`. No compose, o `caddy` usa o script como entrypoint (montado só leitura) e
 * recebe `SITE_HOSTS`. No guia, mudar `SITE_HOSTS` pede recriar o `caddy` e o `web` (os dois
 * leem a variável); `caddy reload` por dentro do container perderia a lista, e o `restart` não
 * relê o `.env`.
 */
/** O valor de `SITE_HOSTS` no `environment` do caddy: a variável do `.env`, vazia por padrão. */
const COMPOSE_SITE_HOSTS = `"\${SITE_HOSTS:-}"`;

function siteHostsProblems(yaml: string, caddyfile: string, deploy: string): Problem[] {
  const problems: Problem[] = [];
  const caddy = caddyServiceLines(yaml);
  const has = (pattern: RegExp) => caddy.some((line) => pattern.test(line));
  if (!has(/^ {4}entrypoint:\s*\["\/bin\/sh",\s*"\/usr\/local\/bin\/caddy-start\.sh"\]\s*$/)) {
    problems.push(
      'docker-compose.yml: o caddy não sobe pelo script (entrypoint: ["/bin/sh", "/usr/local/bin/caddy-start.sh"])',
    );
  }
  if (!has(/^ {4}command:\s*\["run"\]\s*$/)) {
    problems.push('docker-compose.yml: o caddy sem command: ["run"]');
  }
  if (!has(/^ {6}- \.\/docker\/caddy-start\.sh:\/usr\/local\/bin\/caddy-start\.sh:ro\s*$/)) {
    problems.push(
      'docker-compose.yml: o caddy sem o volume ./docker/caddy-start.sh:/usr/local/bin/caddy-start.sh:ro',
    );
  }
  if (!has(/^ {6}SITE_HOSTS:\s*"\$\{SITE_HOSTS:-\}"\s*$/)) {
    problems.push(`docker-compose.yml: o caddy não recebe SITE_HOSTS (${COMPOSE_SITE_HOSTS})`);
  }
  const siteBlock = caddyfile
    .split('\n')
    .map((line) => line.replace(/#.*$/, '').trim())
    .some((line) => line === '{$APP_DOMAIN} {$CADDY_SITE_HOSTS} {');
  if (!siteBlock) {
    problems.push(
      'docker/Caddyfile: o bloco do site não é "{$APP_DOMAIN} {$CADDY_SITE_HOSTS} {" (os domínios do site ficam de fora)',
    );
  }
  for (const match of deploy.matchAll(/caddy reload/g)) {
    problems.push(
      `${DEPLOY}:${lineOf(deploy, match.index ?? 0)}: "caddy reload" perde os domínios do site (a lista é montada pelo script na subida; recrie com docker compose up -d caddy web)`,
    );
  }
  let offset = 0;
  let recreate = false;
  for (const paragraph of deploy.split(/(\n[ \t]*\n)/)) {
    if (/\bSITE_HOSTS\b/.test(paragraph)) {
      if (/docker compose up (?:-d|--detach) (?:caddy web|web caddy)\b/.test(paragraph)) {
        recreate = true;
      }
      for (const match of paragraph.matchAll(/docker compose restart\b[^\n`]*/g)) {
        problems.push(
          `${DEPLOY}:${lineOf(deploy, offset + (match.index ?? 0))}: "${match[0].trim()}" junto de SITE_HOSTS (o restart não relê o .env; recrie com docker compose up -d caddy web)`,
        );
      }
    }
    offset += paragraph.length;
  }
  if (!recreate) {
    problems.push(
      `${DEPLOY}: nenhum parágrafo de SITE_HOSTS manda recriar o caddy e o web (docker compose up -d caddy web)`,
    );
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
const sources = sourceFiles(path.join(root, 'src')).map((file) => ({
  file,
  text: readFileSync(file, 'utf8'),
}));
const corpus = labelCorpus(sources);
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
      new Set(['migrate', 'caddy', 'web', 'worker', 'postgres', 'redis', 'backup']),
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

  it('todo rótulo de tela entre aspas no MANUAL.md existe no código, e o botão que conclui cada formulário aparece nele', () => {
    expect(quotedLabels(manualText).length).toBeGreaterThan(250);
    expect(labelProblems(MANUAL, manualText, corpus)).toEqual([]);
    expect(submitLabelProblems(MANUAL, manualText, sources)).toEqual([]);
  });

  it('nenhum valor com cara de segredo no DEPLOY.md nem no MANUAL.md', () => {
    expect([...secretProblems(DEPLOY, deployText), ...secretProblems(MANUAL, manualText)]).toEqual(
      [],
    );
  });

  it('na troca, o Laravel para antes do importador e o worker só sobe depois do último comando do importador', () => {
    expect(cutoverOrderProblems(deployText)).toEqual([]);
  });

  it('o ensaio não para o Laravel e apaga os volumes, o plano de volta religa o cron por último (depois do SQL do posts:laravel-rollback e do SELECT vazio), a restauração guarda a lista, recria o banco e aplica a lista antes do worker, a volta de versão usa git reset e o teste mensal começa pelo dropdb --if-exists, e a limpeza apaga o volume do MariaDB e passa shred', () => {
    expect([
      ...rollbackOrderProblems(deployText),
      ...restoreOrderProblems(deployText),
      ...versionRollbackProblems(deployText),
      ...storageRestoreProblems(deployText),
      ...cleanupProblems(deployText),
    ]).toEqual([]);
  });

  it('a atualização (10.3) acrescenta a APP_DB_PASSWORD antes do git pull, faz o backup antes de tudo e roda o migrate sozinho (build, run --rm --no-deps migrate e up -d encadeados) antes de recriar o web e o worker', () => {
    expect(updateOrderProblems(deployText)).toEqual([]);
  });

  it('o recomeçar do zero guarda a lista antes do dropdb, zera o Redis e só libera o worker depois do posts:after-restore, do posts:due e de uma trava; nenhuma trava aceita "não seria publicado"', () => {
    expect([...startOverProblems(deployText), ...lenientTravaProblems(deployText)]).toEqual([]);
  });

  it('a trava do 6.3 tem as três caixas, a do 6.11 confere o Laravel parado, a importação com os arquivos e as datas (anotadas no 6.2 e conferidas no fim do 6.9); a conferência do 6.12 troca o monitor, vê o primeiro post agendado sair na hora e uma renovação de token', () => {
    expect([
      ...stopLaravelTravaProblems(deployText),
      ...cutoverTravaProblems(deployText),
      ...dateCheckProblems(deployText),
      ...conferenceProblems(deployText),
      ...troubleshootingSuspendedProblems(deployText),
    ]).toEqual([]);
  });

  it('a troca esvazia a fila do Laravel antes de parar (o down antes de apagar o cron, a trava com a tabela jobs vazia) e avisa a equipe do que muda para o Criador de conteúdo (6.1, 6.2 e o MANUAL)', () => {
    expect([
      ...laravelQueueProblems(deployText),
      ...teamChangeProblems(deployText, manualText),
    ]).toEqual([]);
  });

  it('o papel promovido se refaz na tela certa (equipe ou página do cliente), web e worker têm encerramento gracioso, o $ do .env vai entre aspas simples e o .env inválido aparece como Restarting com a linha fatal', () => {
    expect([
      ...roleRedoScreenProblems(deployText),
      ...shutdownGraceProblems(read('docker-compose.yml'), deployText),
      ...envQuotingProblems(exampleText, deployText),
      ...envFailureDocsProblems(deployText),
    ]).toEqual([]);
  });

  it('nenhum docker compose exec worker com o worker parado, nenhum docker run publica porta ou usa a rede do host, as permissões dos segredos e dos backups e o servidor fechado estão no guia, e a cópia para fora sai cifrada', () => {
    expect([
      ...stoppedWorkerExecProblems(deployText),
      ...dockerRunProblems(deployText),
      ...permissionProblems(deployText),
      ...offsiteCopyProblems(deployText),
      ...composeConfigProblems(DEPLOY, deployText),
      ...composeConfigProblems(MANUAL, manualText),
      ...composeConfigProblems('README.md', read('README.md')),
    ]).toEqual([]);
  });

  it('o próximo passo e o recomeçar que o importador imprime são os comandos do DEPLOY.md (6.9 e 6.11; com a lista do recomeçar pendente, o after-restore e o posts:due, sem a subida do worker), e todo exemplo de fuso do LARAVEL_DB_TIME_ZONE o importador aceita', () => {
    const cutover = section(deployText, /^### 6\.\d+ Virar o DNS/m).body;
    for (const command of [
      'docker compose up -d caddy worker backup',
      'docker compose exec worker node /app/worker/dist/cli.js media:derivatives',
    ]) {
      expect(NEXT_STEP_AFTER_IMPORT, command).toContain(command);
      expect(cutover, command).toContain(command);
    }
    const startOver = section(deployText, /^#### Recomeçar do zero/m).body;
    // Com a lista do recomeçar pendente, o importador manda o after-restore e o posts:due do
    // "Recomeçar do zero" — e nunca a subida do worker.
    const reimport = nextStepAfterReimport({
      format: 1,
      point: 'importacao',
      pointLabel: 'a importação do Laravel',
      desde: 'importacao',
      createdAt: '2026-12-01T00:00:00.000Z',
      published: [],
      changed: [],
      erasedClients: [],
      revoked: {
        approvalLinks: [],
        invitations: [],
        acceptedInvitations: [],
        instagramAccounts: [],
        cloudConnections: [],
        people: [],
        memberships: [],
        roleChanges: [],
        galleryLinks: [],
        closedGalleries: [],
      },
      appliedAt: null,
    });
    expect(reimport).not.toContain('docker compose up -d caddy worker backup');
    for (const command of [
      'docker compose run --rm --no-deps worker node /app/worker/dist/cli.js posts:after-restore --desde=importacao',
      'docker compose run --rm --no-deps worker node /app/worker/dist/cli.js posts:due',
    ]) {
      expect(reimport, command).toContain(command);
      expect(startOver, command).toContain(command);
    }
    const commands = [...START_OVER.matchAll(/docker compose [^;—]+/g)].map((match) =>
      (match[0] ?? '').trim().replace(/\.$/, ''),
    );
    expect(commands.length).toBe(7);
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

  it('domínio do site: o caddy sobe pelo script (entrypoint e volume) com SITE_HOSTS, só ele publica portas, e o DEPLOY manda recriar caddy web sem citar caddy reload', () => {
    expect(
      siteHostsProblems(read('docker-compose.yml'), read('docker/Caddyfile'), deployText),
    ).toEqual([]);
    expect(publishedPortsProblems(read('docker-compose.yml'))).toEqual([]);
    expect(existsSync(path.join(root, 'docker', 'caddy-start.sh'))).toBe(true);
    expect(manualText).not.toContain('caddy reload');
  });

  it('a imagem do Caddy é a mesma versão fixada no compose, no CI e no script, e o Caddyfile não liga buffer nem prazo total', () => {
    expect(caddyProblems(proxyFiles)).toEqual([]);
    // A versão exata, que conhece write_idle e read_body_idle (2.11.5 ou mais nova).
    expect(proxyFiles['docker-compose.yml']).toContain('image: caddy:2.11.9');
  });
});

/** O fim do ensaio: os dados do webapp apagados (os testes montados com o defeito o acrescentam). */
const REHEARSAL_CLEANUP =
  ' Depois apague os dados do webapp (docker compose down e docker volume rm recjota_pgdata recjota_redisdata recjota_storage recjota_backups).';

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

  it('rótulo: o botão que conclui um formulário (submitLabel) e não aparece no manual é citado; quebrado em duas linhas vale', () => {
    const forms = [
      { file: 'a.tsx', text: '<Form submitLabel="Criar campanha" />' },
      { file: 'b.tsx', text: '<Form submitLabel="Salvar dados do cliente" />' },
    ];
    expect(submitLabelProblems('x.md', 'Preencha e clique em "Criar\ncampanha".', forms)).toEqual([
      'x.md: o botão "Salvar dados do cliente" (submitLabel) não aparece no manual',
    ]);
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
      `- [ ] Ensaio, com o Laravel no ar: faça os passos 6.4 a 6.8; pule o 6.3 inteiro.${REHEARSAL_CLEANUP}`,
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
    // DOCS-TESTE-LACUNAS-R6: a trava do "Recomeçar do zero" (6.9) não vale pela do 6.11 — o start
    // subido para antes da trava da própria subseção é pego.
    const startOver =
      '#### Recomeçar do zero\n**Trava — antes de subir o site e o worker de novo**\n- [ ] Pronto.';
    const withStartOver = base.replace(
      '### 6.11 Virar o DNS e subir o resto',
      `${startOver}\n### 6.11 Virar o DNS e subir o resto`,
    );
    expect(cutoverOrderProblems(withStartOver)).toEqual([]);
    expect(
      cutoverOrderProblems(
        withStartOver
          .replace('docker compose up -d caddy worker backup\n', '')
          .replace(
            '**Trava — antes de ligar o worker, confira:**',
            'docker compose up -d caddy worker backup\n**Trava — antes de ligar o worker, confira:**',
          ),
      ),
    ).toEqual([`${DEPLOY}:17: falta a trava antes de ligar o worker`]);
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
    const doc = (rehearsal: string, cleanup = REHEARSAL_CLEANUP) =>
      [
        '## 6. Dia da troca',
        '### 6.1 Antes do dia',
        `${rehearsal}${cleanup}`,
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
    // Sem apagar os dados do webapp, a troca de verdade acha o banco cheio (ou o volume storage
    // com os arquivos do ensaio); sem o volume dos backups, sobra uma cópia do banco do ensaio.
    const good = '- [ ] Ensaio: faça os passos 6.4 a 6.8 (pule o 6.3), só o --simular.';
    expect(cutoverOrderProblems(doc(good, ' Depois apague a cópia do MariaDB.'))).toEqual(
      ['recjota_pgdata', 'recjota_redisdata', 'recjota_storage', 'recjota_backups'].map(
        (volume) =>
          `${DEPLOY}:3: o ensaio não apaga os dados do webapp (docker compose down e docker volume rm ${volume})`,
      ),
    );
    expect(
      cutoverOrderProblems(doc(good, REHEARSAL_CLEANUP.replace(' recjota_backups', ''))),
    ).toEqual([
      `${DEPLOY}:3: o ensaio não apaga os dados do webapp (docker compose down e docker volume rm recjota_backups)`,
    ]);
  });

  it('plano de volta: cron religado antes da trava, do DNS, do posts:laravel-rollback, dos UPDATE dele, do down ou da nova exclusão dos clientes excluídos — inclusive quando um passo do meio manda recriar a tarefa —, lista gerada antes de parar o web e o worker, down apagado antes do SQL ou da trava, trava sem o SELECT vazio ou sem o web e o worker parados e UPDATE escrito à mão com o filtro antigo são citados; "não recrie" não conta', () => {
    const rollback = (steps: string) =>
      ['### 6.14 Plano de volta', steps, '### 6.15 Fim'].join('\n');
    const STEP_ONE =
      '1. Se o TTL do registro A subiu, baixe-o para 300 segundos. docker compose stop web worker';
    const PASTE =
      '3. No phpMyAdmin, cole e execute os comandos que o passo 2 imprimiu (`UPDATE` e `DELETE`).';
    const good = [
      STEP_ONE,
      '2. docker compose run --rm --no-deps worker node /app/worker/dist/cli.js posts:laravel-rollback',
      PASTE,
      '**Trava — não tire o Laravel da manutenção sem conferir:**',
      '- [ ] O `web` e o `worker` da VPS estão parados.',
      `- [ ] O \`SELECT\` de conferência do passo 2 não devolve nenhuma linha (ou \`${CLI_TEXT.rollbackNothing}\`).`,
      '',
      '4. Volte o registro A do DNS para a Hostinger.',
      '5. No Laravel, apague só o arquivo `storage/framework/down`. O cron continua desligado.',
      `6. Cliente \`${CLI_TEXT.rollbackErased}\` na lista: na página dele, "Excluir definitivamente".`,
      '7. Recrie a tarefa no hPanel › Tarefas Cron.',
    ].join('\n');
    expect(rollbackOrderProblems(rollback(good))).toEqual([]);
    const variant = (from: string, to: string | null) => {
      const lines = good.split('\n');
      const index = lines.indexOf(from);
      expect(index, from).toBeGreaterThanOrEqual(0);
      lines.splice(index, 1, ...(to === null ? [] : [to]));
      return rollbackOrderProblems(rollback(lines.join('\n')));
    };
    const old = [
      '1. docker compose stop worker',
      '2. Antes de religar o cron do Laravel, tire os posts do agendamento.',
      '3. Volte o registro A do DNS para a Hostinger.',
      '4. Recrie a tarefa no hPanel; depois apague o storage/framework/down.',
    ].join('\n');
    expect(rollbackOrderProblems(rollback(old))).toEqual([
      `${DEPLOY}:5: o Laravel sai da manutenção (storage/framework/down) antes do SQL do posts:laravel-rollback (uma tela aberta antes decidiria o pedido antigo)`,
      `${DEPLOY}:5: o Laravel sai da manutenção antes da trava do plano de volta`,
      `${DEPLOY}:3: o cron do Laravel volta antes de voltar o DNS`,
      `${DEPLOY}:3: o cron do Laravel volta antes de apagar o storage/framework/down`,
      `${DEPLOY}:3: o cron do Laravel volta antes de a trava`,
      `${DEPLOY}:3: o cron do Laravel volta antes de parar o web e o worker`,
      `${DEPLOY}:3: o cron do Laravel volta antes de gerar a lista e o SQL do Laravel (posts:laravel-rollback)`,
      `${DEPLOY}:3: o cron do Laravel volta antes de rodar no phpMyAdmin os comandos (UPDATE e DELETE) que o posts:laravel-rollback imprimiu`,
      `${DEPLOY}:3: o cron do Laravel volta antes de excluir de novo no Laravel os clientes excluídos (LGPD) que o posts:laravel-rollback listou`,
      `${DEPLOY}:3: a trava do plano de volta não exige o SELECT de conferência sem nenhuma linha (ou "${CLI_TEXT.rollbackNothing}")`,
      `${DEPLOY}:1: a trava do plano de volta não exige o web e o worker parados`,
      `${DEPLOY}:2: o passo 1 do plano de volta não manda baixar o TTL do registro A para 300 segundos`,
    ]);
    // O passo 5 manda recriar a tarefa (o passo 7 continua lá): o cron volta antes da nova
    // exclusão dos clientes.
    expect(
      variant(
        '5. No Laravel, apague só o arquivo `storage/framework/down`. O cron continua desligado.',
        '5. No Laravel, apague só o arquivo `storage/framework/down` e recrie a tarefa do cron.',
      ),
    ).toEqual([
      `${DEPLOY}:10: o cron do Laravel volta antes de excluir de novo no Laravel os clientes excluídos (LGPD) que o posts:laravel-rollback listou`,
    ]);
    // Q10: a lista gerada com o worker (ou o web) ainda no ar — o que a equipe mudar depois dela
    // não entra no SQL, e o cron do Laravel publica o post retirado.
    const late = [
      '1. Baixe o TTL do registro A para 300 segundos. docker compose run --rm --no-deps worker node /app/worker/dist/cli.js posts:laravel-rollback',
      '2. docker compose stop web worker',
      ...good.split('\n').slice(2),
    ].join('\n');
    expect(rollbackOrderProblems(rollback(late))).toEqual([
      `${DEPLOY}:2: a lista do posts:laravel-rollback sai antes de parar o web e o worker (o que mudar no sistema novo depois dela não entra no SQL)`,
    ]);
    expect(variant(STEP_ONE, STEP_ONE.replace('stop web worker', 'stop worker'))).toEqual([
      `${DEPLOY}:3: a lista do posts:laravel-rollback sai antes de parar o web e o worker (o que mudar no sistema novo depois dela não entra no SQL)`,
      `${DEPLOY}:12: o cron do Laravel volta antes de parar o web e o worker`,
    ]);
    // Q8/AI: a trava sem a caixa do web e do worker parados.
    expect(variant('- [ ] O `web` e o `worker` da VPS estão parados.', null)).toEqual([
      `${DEPLOY}:5: a trava do plano de volta não exige o web e o worker parados`,
    ]);
    // AL: o Laravel sai da manutenção antes do SQL (e da trava): uma tela do portal carregada antes
    // decidiria o pedido antigo.
    const downFirst = [
      ...good.split('\n').slice(0, 2),
      '3. No Laravel, apague só o arquivo `storage/framework/down`. O cron continua desligado.',
      PASTE.replace('3.', '4.'),
      ...good.split('\n').slice(3, 8),
      ...good.split('\n').slice(9),
    ].join('\n');
    expect(rollbackOrderProblems(rollback(downFirst))).toEqual([
      `${DEPLOY}:4: o Laravel sai da manutenção (storage/framework/down) antes do SQL do posts:laravel-rollback (uma tela aberta antes decidiria o pedido antigo)`,
      `${DEPLOY}:4: o Laravel sai da manutenção antes da trava do plano de volta`,
    ]);
    // A trava que aceita "o passo 2 rodou" sem o SELECT vazio deixa um UPDATE que falhou passar.
    expect(
      variant(
        `- [ ] O \`SELECT\` de conferência do passo 2 não devolve nenhuma linha (ou \`${CLI_TEXT.rollbackNothing}\`).`,
        '- [ ] O passo 3 foi feito.',
      ),
    ).toEqual([
      `${DEPLOY}:12: a trava do plano de volta não exige o SELECT de conferência sem nenhuma linha (ou "${CLI_TEXT.rollbackNothing}")`,
    ]);
    // O UPDATE de antes, escrito à mão e só com os quatro estados que o cron pega: o
    // "Aguardando cliente" ficava para o link antigo aprovar e o cron publicar de novo.
    expect(
      variant(
        PASTE,
        `${PASTE}\n   UPDATE posts SET status = 'canceled' WHERE ulid IN ('<ulid>') AND status IN ('approved', 'scheduled', 'failed', 'publishing');`,
      ),
    ).toEqual([
      `${DEPLOY}:5: UPDATE escrito à mão no guia (o SQL do plano de volta sai do posts:laravel-rollback)`,
    ]);
    // R27/S2: a saída da manutenção com outra redação (maiúscula, "Remova", um passo 2b) antes do SQL
    // também é pega — o passo 5 continua lá, intacto.
    for (const [line, text] of [
      [3, '2b. Apague só o arquivo `storage/framework/down`, para o site voltar logo.'],
      [3, '2b. Remova o arquivo `storage/framework/down` do Laravel.'],
      [3, '2b. No Gerenciador de Arquivos, apague o STORAGE/FRAMEWORK/DOWN.'],
      // DOCS-TESTE-REDACAO-DOWN-R6: a pasta e o arquivo em trechos separados, e o arquivo `down`
      // sem a pasta.
      [
        3,
        '2b. No Gerenciador de Arquivos do hPanel, entre em `storage/framework` e apague o arquivo `down`.',
      ],
      [3, '2b. Tire o Laravel da manutenção: remova o arquivo down.'],
    ] as const) {
      const lines = good.split('\n');
      lines.splice(2, 0, text);
      expect(rollbackOrderProblems(rollback(lines.join('\n'))), text).toEqual([
        `${DEPLOY}:${line + 1}: o Laravel sai da manutenção (storage/framework/down) antes do SQL do posts:laravel-rollback (uma tela aberta antes decidiria o pedido antigo)`,
        `${DEPLOY}:${line + 1}: o Laravel sai da manutenção antes da trava do plano de volta`,
      ]);
    }
    // E1 (§32): a saída da manutenção por paráfrase — sem o arquivo `down` perto de "arquivo" ou
    // "manutenção" — antes do SQL também é pega.
    for (const text of [
      '2b. Tire o Laravel do modo de manutenção, para o portal voltar logo.',
      '2b. Desfaça o 6.3 para o site voltar.',
      '2b. No terminal do hPanel, rode `php artisan up`.',
      '2b. Apague o `down`.',
    ]) {
      const lines = good.split('\n');
      lines.splice(2, 0, text);
      expect(rollbackOrderProblems(rollback(lines.join('\n'))), text).toEqual([
        `${DEPLOY}:4: o Laravel sai da manutenção (storage/framework/down) antes do SQL do posts:laravel-rollback (uma tela aberta antes decidiria o pedido antigo)`,
        `${DEPLOY}:4: o Laravel sai da manutenção antes da trava do plano de volta`,
      ]);
    }
    // E1 (§32): a regra invertida no lugar certo do texto — tirar da manutenção "antes do passo 3",
    // o SQL "depois de tirar" e a trava que manda tirar "sem conferir".
    const inverted = (line: number) =>
      `${DEPLOY}:${line}: o plano de volta manda tirar o Laravel da manutenção antes do SQL do posts:laravel-rollback ou sem a conferência da trava (regra invertida)`;
    const STEP_FIVE =
      '5. No Laravel, apague só o arquivo `storage/framework/down`. O cron continua desligado.';
    expect(
      variant(
        STEP_FIVE,
        '5. Antes do passo 3, tire o Laravel da manutenção: apague só o arquivo `storage/framework/down`.',
      ),
    ).toEqual([inverted(10)]);
    expect(
      variant(
        STEP_FIVE,
        '5. Rode o SQL do passo 3 depois de tirar o Laravel da manutenção (apague o arquivo `storage/framework/down`).',
      ),
    ).toEqual([inverted(10)]);
    expect(
      variant(
        '**Trava — não tire o Laravel da manutenção sem conferir:**',
        '**Trava — tire o Laravel da manutenção sem conferir:**',
      ),
    ).toEqual([inverted(5)]);
    // Depois do SQL e da trava, a mesma redação passa (e o "arquivo `down` no lugar" da abertura
    // não conta).
    expect(
      rollbackOrderProblems(
        rollback(
          `Mantenha o Laravel parado, arquivo \`down\` no lugar.\n${good.replace('apague só o arquivo', 'Remova o arquivo')}`,
        ),
      ),
    ).toEqual([]);
    // X27: o passo 1 sem baixar o TTL (a volta do DNS levaria horas).
    expect(variant(STEP_ONE, '1. docker compose stop web worker')).toEqual([
      `${DEPLOY}:2: o passo 1 do plano de volta não manda baixar o TTL do registro A para 300 segundos`,
    ]);
  });

  it('backup e restauração do storage (8.2/8.5): sem o --exclude=./manutencao, com o tar do alpine, a 8.5 sem parar o web e o worker ou sem a ordem junto com a 8.4 são citados', () => {
    const BACKUP_TAR =
      'docker run --rm -v recjota_storage:/data:ro -v "$DIR":/backup postgres:16 tar --numeric-owner --exclude=./manutencao -czf "/backup/$OUT" -C /data .';
    const RESTORE_TAR =
      'docker run --rm -v recjota_storage:/data -v /opt/backups:/backup postgres:16 tar --numeric-owner --exclude=./manutencao -xzf /backup/storage-<data>.tar.gz -C /data';
    const good = [
      '## 8. Backup',
      '### 8.2 Backup semanal',
      BACKUP_TAR,
      '### 8.4 Restaurar o banco',
      '1. docker compose stop web worker',
      '### 8.5 Restaurar o storage',
      'Junto com a 8.4, faça esta 8.5 antes do passo 1 da 8.4 ou depois da trava do fim dela, nunca no meio:',
      'docker compose stop web worker',
      RESTORE_TAR,
      'docker compose up -d web worker',
      '### 8.6 Testar',
    ].join('\n');
    expect(storageRestoreProblems(good)).toEqual([]);
    const variant = (from: string, to: string) => {
      expect(good).toContain(from);
      return storageRestoreProblems(good.replace(from, to));
    };
    // RESTAURAR-STORAGE-SOBRESCREVE-LISTA: o tar sem o --exclude leva (8.2) e devolve (8.5) a
    // lista da cópia.
    expect(variant(BACKUP_TAR, BACKUP_TAR.replace(' --exclude=./manutencao', ''))).toEqual([
      `${DEPLOY}:3: o backup do storage (8.2) leva a pasta manutencao (a lista do posts:before-restore): falta --exclude=./manutencao`,
    ]);
    expect(variant(RESTORE_TAR, RESTORE_TAR.replace(' --exclude=./manutencao', ''))).toEqual([
      `${DEPLOY}:9: a restauração do storage (8.5) leva a pasta manutencao (a lista do posts:before-restore): falta --exclude=./manutencao`,
    ]);
    // O --exclude de outra pasta não vale.
    expect(
      variant(
        RESTORE_TAR,
        RESTORE_TAR.replace('--exclude=./manutencao', '--exclude=./manutencao-velha'),
      ),
    ).toEqual([
      `${DEPLOY}:9: a restauração do storage (8.5) leva a pasta manutencao (a lista do posts:before-restore): falta --exclude=./manutencao`,
    ]);
    // O tar do busybox (alpine) não tem o --exclude.
    expect(variant(BACKUP_TAR, BACKUP_TAR.replace('postgres:16', 'alpine:3'))).toEqual([
      `${DEPLOY}:3: o backup do storage (8.2) usa o tar do alpine, que não tem o --exclude`,
    ]);
    expect(variant(BACKUP_TAR, '')).toEqual([
      `${DEPLOY}:2: o backup do storage (8.2) não tem o tar do volume`,
    ]);
    // A 8.5 que extrai com o web e o worker de pé, ou que para só depois.
    expect(variant(`docker compose stop web worker\n${RESTORE_TAR}`, RESTORE_TAR)).toEqual([
      `${DEPLOY}:8: a restauração do storage extrai sem parar o web e o worker antes (docker compose stop web worker)`,
    ]);
    expect(
      variant(
        `docker compose stop web worker\n${RESTORE_TAR}`,
        `${RESTORE_TAR}\ndocker compose stop web worker`,
      ),
    ).toEqual([
      `${DEPLOY}:8: a restauração do storage extrai sem parar o web e o worker antes (docker compose stop web worker)`,
    ]);
    // E1 (§32): um `up` (ou `start`) entre o stop e o tar liga o web ou o worker com o volume pela
    // metade; o primeiro up vem depois do tar.
    for (const up of [
      'docker compose up -d web',
      'docker compose up -d worker',
      'docker compose start web worker',
      'docker compose up -d',
    ]) {
      expect(
        variant(
          `docker compose stop web worker\n${RESTORE_TAR}`,
          `docker compose stop web worker\n${up}\n${RESTORE_TAR}`,
        ),
        up,
      ).toEqual([
        `${DEPLOY}:9: "${up}" liga o web ou o worker entre o stop e o tar da restauração do storage (o primeiro up vem depois do tar)`,
      ]);
    }
    // Sem a ordem com a 8.4: no meio dela, o "up -d web worker" do fim liga tudo antes do
    // after-restore.
    expect(
      variant(
        'Junto com a 8.4, faça esta 8.5 antes do passo 1 da 8.4 ou depois da trava do fim dela, nunca no meio:',
        'Junto com a 8.4, faça esta 8.5 depois de restaurar o banco:',
      ),
    ).toEqual([
      `${DEPLOY}:6: a 8.5 não diz que, junto com a 8.4, vem antes do passo 1 dela ou depois da trava, nunca no meio`,
    ]);
  });

  it('restauração (8.4): sem parar o worker, sem a lista do posts:before-restore, sem a trava da lista antes do dropdb (ou seguir sem ela com outra mensagem), sem recriar o banco, sem ON_ERROR_STOP, sem o FLUSHALL antes do web, sem o after-restore (ou com outro --desde), posts:due pelo exec, trava sem o "Pronto", sem o posts:due, sem posts:cancel, sem o aviso do Story ou sem a caixa do banco antigo perdido, worker ligado antes da trava e restauração fora da 8.4 são citados', () => {
    const restore = (body: string, before = '') =>
      [before, '### 8.4 Restaurar o banco', body, '### 8.5 Outro'].join('\n').replace(/^\n/, '');
    const cli = 'docker compose run --rm --no-deps worker node /app/worker/dist/cli.js';
    const lostBox = `- [ ] Só se disse \`${CLI_TEXT.noList}\`: ${cli} posts:due --sem-lista, cancele com ${cli} posts:cancel --ja-publicado <ULID>, ${cli} clients:erase <ULID do cliente>, encerre as sessões com ${cli} sessions:end-all e refaça pela tela o que a agência retirou depois do backup; os convites aceitos depois do backup voltam pendentes: revogue-os em "Convites pendentes".`;
    const MIGRATE = 'docker compose run --rm --no-deps migrate';
    const good = [
      'docker compose stop web worker',
      `${cli} posts:before-restore --desde=recjota-<data>.sql.gz`,
      `Se disser \`${CLI_TEXT.noList}\`, siga sem ela.`,
      '**Trava — não apague o banco sem conferir:**',
      `- [ ] Terminou com \`${CLI_TEXT.listSaved}\` ou disse \`${CLI_TEXT.noList}\`.`,
      '',
      'docker compose exec postgres dropdb -U recjota recjota',
      'docker compose exec postgres createdb -U recjota recjota',
      "docker compose exec backup sh -c 'gunzip -c /backups/recjota-<data>.sql.gz | psql -v ON_ERROR_STOP=1'",
      'docker compose exec redis redis-cli FLUSHALL',
      MIGRATE,
      `${cli} posts:after-restore --desde=recjota-<data>.sql.gz`,
      `${cli} posts:due`,
      '**Trava — antes de ligar o worker:**',
      `- [ ] O posts:after-restore terminou com \`${CLI_TEXT.restoreDone}\`.`,
      '- [ ] O `posts:due` mostra `Nenhum post seria publicado agora` ou só o conferido.',
      `- [ ] O que já está no Instagram: ${cli} posts:cancel <ULID>; um Story some do perfil 24 h depois.`,
      lostBox,
      '',
      'docker compose up -d web',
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
    const psql = good[8] ?? '';
    // Sem parar o worker: ele despacharia no meio do psql (e a lista sairia com ele ligado).
    expect(without('docker compose stop web worker', 'docker compose stop web')).toEqual([
      `${DEPLOY}:10: o psql da restauração roda sem parar o worker antes`,
      `${DEPLOY}:10: a restauração não guarda, com o worker parado e antes do psql, a lista do que mudou desde o backup (posts:before-restore)`,
      `${DEPLOY}:3: a restauração faz a lista sem parar o web e o worker juntos (docker compose stop web worker)`,
    ]);
    // X32: parando só o worker, o web fica no ar enquanto a lista é feita (o que a equipe e o
    // cliente fizerem nesse meio fica de fora dela) e o dropdb recusa o banco em uso.
    expect(without('docker compose stop web worker', 'docker compose stop worker')).toEqual([
      `${DEPLOY}:3: a restauração faz a lista sem parar o web e o worker juntos (docker compose stop web worker)`,
    ]);
    // A caixa do banco antigo perdido sem os acessos retirados depois do backup (voltaram a valer),
    // sem encerrar as sessões da hora do backup ou sem os convites aceitos depois dele (E1, §32).
    const lostProblem15 = `${DEPLOY}:15: ${LOST_BOX_PROBLEM}`;
    for (const cut of [
      ' e refaça pela tela o que a agência retirou depois do backup',
      `encerre as sessões com ${cli} sessions:end-all e `,
      '; os convites aceitos depois do backup voltam pendentes: revogue-os em "Convites pendentes"',
    ]) {
      expect(lostBox).toContain(cut);
      expect(without(lostBox, lostBox.replace(cut, '')), cut).toEqual([lostProblem15]);
    }
    expect(without(good[1] ?? '')).toEqual([
      `${DEPLOY}:9: a restauração não guarda, com o worker parado e antes do psql, a lista do que mudou desde o backup (posts:before-restore)`,
      `${DEPLOY}:7: a restauração apaga o banco sem a trava que exige o "${CLI_TEXT.listSaved}" do posts:before-restore (ou o "${CLI_TEXT.noList}" do banco antigo perdido)`,
    ]);
    // A trava da lista antes do dropdb: sem ela, um before-restore que falhou por uso errado leva
    // ao dropdb sem lista.
    expect(without('**Trava — não apague o banco sem conferir:**')).toEqual([
      `${DEPLOY}:7: a restauração apaga o banco sem a trava que exige o "${CLI_TEXT.listSaved}" do posts:before-restore (ou o "${CLI_TEXT.noList}" do banco antigo perdido)`,
    ]);
    expect(
      without(
        `- [ ] Terminou com \`${CLI_TEXT.listSaved}\` ou disse \`${CLI_TEXT.noList}\`.`,
        '- [ ] O comando rodou.',
      ),
    ).toEqual([
      `${DEPLOY}:8: a restauração apaga o banco sem a trava que exige o "${CLI_TEXT.listSaved}" do posts:before-restore (ou o "${CLI_TEXT.noList}" do banco antigo perdido)`,
    ]);
    // Qualquer falha manda seguir sem a lista (o texto antigo): uso errado também.
    expect(
      without(
        `Se disser \`${CLI_TEXT.noList}\`, siga sem ela.`,
        'Se o banco atual não abre, esse comando falha: siga sem ele.',
      ),
    ).toEqual([
      `${DEPLOY}:4: a restauração manda seguir sem a lista sem ser a mensagem "${CLI_TEXT.noList}" (com qualquer outra, o banco antigo ainda dá a lista)`,
    ]);
    // Por cima do banco atual: um backup de antes de uma versão nova para no meio do psql.
    expect(without('docker compose exec postgres dropdb -U recjota recjota')).toEqual([
      `${DEPLOY}:9: a restauração não apaga e recria o banco (dropdb e createdb) entre a lista e o psql`,
    ]);
    expect(without(psql, psql.replace(' -v ON_ERROR_STOP=1', ''))).toEqual([
      `${DEPLOY}:10: o psql da restauração roda sem -v ON_ERROR_STOP=1`,
    ]);
    expect(without('docker compose exec redis redis-cli FLUSHALL')).toEqual([
      `${DEPLOY}:10: falta o redis-cli FLUSHALL entre o psql e a subida do web`,
    ]);
    expect(without(`${cli} posts:after-restore --desde=recjota-<data>.sql.gz`)).toEqual([
      `${DEPLOY}:10: a restauração não aplica a lista depois do psql com o mesmo --desde (posts:after-restore)`,
    ]);
    expect(
      without(
        `${cli} posts:after-restore --desde=recjota-<data>.sql.gz`,
        `${cli} posts:after-restore --desde=importacao`,
      ),
    ).toEqual([
      `${DEPLOY}:10: a restauração não aplica a lista depois do psql com o mesmo --desde (posts:after-restore)`,
    ]);
    expect(
      without(
        `${cli} posts:due`,
        'docker compose exec worker node /app/worker/dist/cli.js posts:due',
      ),
    ).toEqual([
      `${DEPLOY}:14: o posts:due pelo exec worker não roda com o worker parado (use run --rm --no-deps)`,
    ]);
    expect(
      without(`- [ ] O posts:after-restore terminou com \`${CLI_TEXT.restoreDone}\`.`),
    ).toEqual([
      `${DEPLOY}:15: a trava da restauração não exige o "${CLI_TEXT.restoreDone}" do posts:after-restore`,
    ]);
    // AJ: a trava sem a caixa do posts:due (ficam o "Pronto", o cancel e o Story).
    expect(
      without('- [ ] O `posts:due` mostra `Nenhum post seria publicado agora` ou só o conferido.'),
    ).toEqual([
      `${DEPLOY}:15: a trava da restauração não exige o posts:due sem nada (ou só com o que foi conferido no Instagram)`,
    ]);
    expect(
      without(
        `- [ ] O que já está no Instagram: ${cli} posts:cancel <ULID>; um Story some do perfil 24 h depois.`,
        '- [ ] Confira o perfil do cliente.',
      ),
    ).toEqual([
      `${DEPLOY}:15: a trava da restauração não manda cancelar (posts:cancel)`,
      `${DEPLOY}:15: a trava da restauração não avisa que o Story some do perfil em 24 h`,
    ]);
    // Q2: a trava sem a caixa do servidor perdido (ou com a caixa antiga, só os que aguardam
    // aprovação com a data passada).
    const lostProblem = `${DEPLOY}:15: ${LOST_BOX_PROBLEM}`;
    expect(without(lostBox)).toEqual([lostProblem]);
    expect(
      without(
        lostBox,
        `- [ ] Só se o banco antigo não abriu (\`${CLI_TEXT.noList}\`): confira os que aguardam aprovação com a data já passada e cancele com ${cli} posts:cancel --ja-publicado <ULID>.`,
      ),
    ).toEqual([lostProblem]);
    expect(without(MIGRATE, `${MIGRATE}\ndocker start recjota-worker-1`)).toEqual([
      `${DEPLOY}:13: "docker start recjota-worker-1" liga o worker antes da trava do posts:due`,
      `${DEPLOY}:13: "docker start recjota-worker-1" põe o site no ar antes da trava do posts:after-restore (o que foi retirado depois do backup vale de novo até lá)`,
    ]);
    // RESTAURAR-WEB-NO-AR-ANTES-DO-AFTER-RESTORE: o web subido para aplicar as migrations (o texto
    // antigo), o Caddy ou o run sem --no-deps (sobe o web junto) põem o banco restaurado no ar
    // antes da trava; sem o migrate.js, o backup de antes de uma versão nova quebra o after-restore.
    expect(without(MIGRATE, 'docker compose up -d web')).toEqual([
      `${DEPLOY}:10: a restauração não aplica as migrations sem subir o site (run --rm --no-deps migrate) entre o psql e o posts:after-restore`,
      `${DEPLOY}:12: "docker compose up -d web" põe o site no ar antes da trava do posts:after-restore (o que foi retirado depois do backup vale de novo até lá)`,
    ]);
    expect(without(MIGRATE, `${MIGRATE}\ndocker compose up -d caddy`)).toEqual([
      `${DEPLOY}:13: "docker compose up -d caddy" põe o site no ar antes da trava do posts:after-restore (o que foi retirado depois do backup vale de novo até lá)`,
    ]);
    expect(
      without(
        `${cli} posts:after-restore --desde=recjota-<data>.sql.gz`,
        'docker compose run --rm worker node /app/worker/dist/cli.js posts:after-restore --desde=recjota-<data>.sql.gz',
      ),
    ).toEqual([
      `${DEPLOY}:13: "docker compose run --rm worker node /app/worker/dist/cli.js posts:after-restore --desde=recjota-<data>.sql.gz" põe o site no ar antes da trava do posts:after-restore (o que foi retirado depois do backup vale de novo até lá)`,
    ]);
    expect(
      restoreOrderProblems(
        restore(
          good.filter((line) => !/^docker compose up -d (?:web|worker)$/.test(line)).join('\n'),
        ),
      ),
    ).toEqual([`${DEPLOY}:15: a restauração não sobe o site de novo depois da trava`]);
    // A volta de versão (10.3) com o próprio psql, sem a lista nem o banco recriado.
    expect(
      restoreOrderProblems(
        restore(
          good.join('\n'),
          `### 10.3 Atualizar\ndocker compose exec backup sh -c 'gunzip -c /backups/recjota-<data>.sql.gz | psql -v ON_ERROR_STOP=1'\ndocker compose up -d`,
        ),
      ),
    ).toEqual([
      `${DEPLOY}:2: restauração do banco fora da 8.4 (mande para a 8.4, que guarda a lista, recria o banco e tem a trava)`,
    ]);
    // O teste mensal, no banco de teste, não é restauração de produção.
    expect(
      restoreOrderProblems(
        restore(
          good.join('\n'),
          `### 8.6 Testar\ndocker compose exec backup sh -c 'gunzip -c x.sql.gz | psql -q -d recjota_teste'`,
        ),
      ),
    ).toEqual([]);
    expect(
      restoreOrderProblems(
        restore('docker compose stop web worker\ndocker compose up -d web worker'),
      ),
    ).toEqual([`${DEPLOY}:1: a restauração não tem o psql do dump`]);
  });

  it('restauração (8.4): dizer que os papéis mudados depois do backup ficam fora da lista (o after-restore rebaixa de novo o rebaixado e mostra o promovido) é citado; só as senhas ficam de fora', () => {
    const real = read(DEPLOY);
    expect(restoreOrderProblems(real)).toEqual([]);
    const start = real.indexOf('Os papéis mudados depois do backup entram na lista');
    expect(start).toBeGreaterThan(0);
    const wrong = real.replace(
      /Os papéis mudados depois do backup entram na lista:[\s\S]*?troque de\snovo\./,
      'Papéis mudados e senhas trocadas depois do backup também voltam\ncomo eram e não entram na lista: refaça em Configurações › "Usuários da\nagência" e peça a quem trocou a senha que troque de novo.',
    );
    expect(wrong).not.toBe(real);
    const problems = restoreOrderProblems(wrong);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(
      /^docs\/DEPLOY\.md:\d+: a 8\.4 diz que os papéis mudados ficam fora da lista/,
    );
    // Também com outra redação.
    const other = real.replace(
      'Os papéis mudados depois do backup entram na lista:',
      'Os papéis mudados ficam fora da lista:',
    );
    expect(restoreOrderProblems(other)).toHaveLength(1);
  });

  it('atualização (10.3, VER-04): up -d --build, migrate depois do up ou fora do encadeamento, build depois do migrate, backup ou APP_DB_PASSWORD depois do git pull, sem o que fazer se o migrate falhar e a promessa dos containers antigos no ar com o up parado no migrate são citados', () => {
    const at = (problems: Problem[]) => problems.map((problem) => problem.replace(/:\d+:/, ':N:'));
    const mutate = (from: string | RegExp, to: string) => {
      const changed = deployText.replace(from, to);
      expect(changed).not.toBe(deployText);
      return at(updateOrderProblems(changed));
    };
    const chain = [
      'docker compose build &&',
      '  docker compose run --rm --no-deps migrate &&',
      '  docker compose up -d',
    ].join('\n');
    expect(deployText).toContain(chain);
    const notAlone = `${DEPLOY}:N: o migrate não roda sozinho (docker compose run --rm --no-deps migrate) antes do up -d, no mesmo encadeamento (&&): o up recria o web e o worker antes de saber se as migrations passaram`;
    const buildLate = `${DEPLOY}:N: o docker compose build não vem antes do migrate, no mesmo encadeamento (&&): o migrate rodaria com a imagem antiga`;
    // O procedimento de antes do VER-04: up -d --build, e a falha do migrate prometendo os
    // containers antigos no ar.
    expect(
      mutate(chain, 'docker compose up -d --build').concat(
        mutate(
          /- Se o `up -d` parar com `service "migrate" didn't complete successfully`[^\n]*\n[^\n]*\n[^\n]*\n[^\n]*\n[^\n]*\n/,
          '- Se o `up` parar com `service "migrate" didn\'t complete successfully`, `docker compose logs migrate` diz o motivo (os containers antigos continuam no ar).\n',
        ),
      ),
    ).toEqual([
      `${DEPLOY}:N: "docker compose up -d --build" recria o web e o worker antes do migrate: se ele falhar, o site fica fora do ar (use build, run --rm --no-deps migrate e up -d, encadeados por &&)`,
      `${DEPLOY}:N: promete os containers antigos no ar quando o up para no migrate (o compose já recriou o web e o worker)`,
    ]);
    // O migrate depois do up, ou numa linha à parte (colado de uma vez, o up roda mesmo com o
    // migrate falhando).
    expect(
      mutate(
        chain,
        'docker compose build &&\n  docker compose up -d &&\n  docker compose run --rm --no-deps migrate',
      ),
    ).toEqual([notAlone]);
    expect(
      mutate(
        chain,
        'docker compose build &&\n  docker compose run --rm --no-deps migrate\ndocker compose up -d',
      ),
    ).toEqual([notAlone, buildLate]);
    expect(
      mutate(
        chain,
        'docker compose run --rm --no-deps migrate &&\n  docker compose build &&\n  docker compose up -d',
      ),
    ).toEqual([buildLate]);
    // O backup e a APP_DB_PASSWORD depois do git pull.
    expect(
      mutate(
        'docker compose exec backup backup.sh once\ngit pull\n',
        'git pull\ndocker compose exec backup backup.sh once\n',
      ),
    ).toEqual([`${DEPLOY}:N: o backup do banco não vem antes do git pull`]);
    const passwordLate = `${DEPLOY}:N: a APP_DB_PASSWORD não é acrescentada antes do git pull (sem ela todo docker compose da versão nova para)`;
    const withoutQuotedPassword = deployText.replace(
      /printf '\\nAPP_DB_PASSWORD=%s\\n'/,
      "printf 'APP_DB_PASSWORD=%s'",
    );
    expect(withoutQuotedPassword).not.toBe(deployText);
    expect(at(updateOrderProblems(withoutQuotedPassword))).toEqual([passwordLate]);
    const passwordAfterPull = withoutQuotedPassword.replace(
      'docker compose exec backup backup.sh once\ngit pull\n',
      'docker compose exec backup backup.sh once\ngit pull\nprintf \'\\nAPP_DB_PASSWORD=%s\\n\' "$(openssl rand -hex 24)" >> .env\n',
    );
    expect(passwordAfterPull).not.toBe(withoutQuotedPassword);
    expect(at(updateOrderProblems(passwordAfterPull))).toEqual([passwordLate]);
    // Sem o que fazer se o migrate falhar.
    expect(
      mutate(
        /- Se o `docker compose run --rm --no-deps migrate` falhar[\s\S]*?siga a volta de versão abaixo\.\n/,
        '',
      ),
    ).toEqual([
      `${DEPLOY}:N: o 10.3 não diz o que fazer se o migrate falhar (a saída do run ou docker compose logs migrate) nem que o web e o worker antigos continuam no ar`,
    ]);
    expect(updateOrderProblems('### 10.4 Reiniciar\n')).toEqual([
      `${DEPLOY}: falta a seção 10.3 (atualizar para uma versão nova)`,
    ]);
  });

  it('volta de versão e teste mensal: git checkout de uma versão, 10.3 sem git reset --hard, sem conferir a migration, sem mandar seguir o 8.4 inteiro (ou só um passo dele, ou com um up -d no ramo com migration), e createdb recjota_teste sem o dropdb --if-exists antes são citados', () => {
    const good = [
      '### 10.3 Atualizar para uma versão nova',
      'git log --oneline',
      'git diff --stat <versão-anterior> -- drizzle',
      'git reset --hard <versão-anterior>',
      'Sem migration nova, suba tudo: `docker compose up -d`. Com migration, restaure o backup seguindo o 8.4 inteiro.',
      '- Quando a correção sair, atualize como sempre.',
      '### 10.4 Reiniciar',
      "docker compose exec backup sh -c 'dropdb --if-exists recjota_teste && createdb recjota_teste && gunzip -c x | psql -d recjota_teste'",
    ];
    expect(versionRollbackProblems(good.join('\n'))).toEqual([]);
    const swap = (index: number, line: string) =>
      versionRollbackProblems(good.map((l, i) => (i === index ? line : l)).join('\n'));
    expect(swap(3, 'git checkout <versão-anterior>')).toEqual([
      `${DEPLOY}:4: "git checkout <versão-anterior>" deixa o HEAD solto e o git pull seguinte não volta à versão mais nova (use git reset --hard <versão-anterior>)`,
      `${DEPLOY}:1: a volta de versão não usa git reset --hard <versão-anterior>`,
    ]);
    expect(swap(2, 'git log -p')).toEqual([
      `${DEPLOY}:1: a volta de versão não confere se a versão nova tinha migration`,
    ]);
    const notWhole = `${DEPLOY}:1: a volta de versão com migration não manda seguir o 8.4 inteiro (a lista, o banco recriado e a trava)`;
    expect(swap(4, 'Sem migration nova, suba tudo. Com migration, restaure o backup.')).toEqual([
      notWhole,
    ]);
    // AF: só o passo 2 do 8.4 (o psql) e tudo de pé com up -d: pula a lista, o after-restore e a
    // trava — o publicado depois do backup sairia de novo.
    expect(
      swap(
        4,
        'Sem migration nova, suba tudo. Com migration, restaure o backup com o passo 2 do 8.4 e suba tudo: `docker compose up -d`.',
      ),
    ).toEqual([
      notWhole,
      `${DEPLOY}:5: "passo 2 do 8.4": a volta de versão manda só parte do 8.4 (pula a lista, a aplicação ou a trava)`,
      `${DEPLOY}:5: "docker compose up -d" no ramo com migration liga o worker sem a lista e a trava do 8.4`,
    ]);
    expect(
      swap(
        4,
        'Com migration, restaure seguindo o 8.4 inteiro e depois `docker compose up -d worker`.',
      ),
    ).toEqual([
      `${DEPLOY}:5: "docker compose up -d worker" no ramo com migration liga o worker sem a lista e a trava do 8.4`,
    ]);
    expect(
      swap(
        7,
        "docker compose exec backup sh -c 'createdb recjota_teste && gunzip -c x | psql -d recjota_teste'",
      ),
    ).toEqual([
      `${DEPLOY}:8: o createdb recjota_teste não vem logo depois de um dropdb --if-exists recjota_teste (o banco que sobrou de um teste que falhou trava o próximo)`,
    ]);
    expect(versionRollbackProblems('### 10.4 Reiniciar\ngit checkout -b teste')).toEqual([
      `${DEPLOY}: falta a seção 10.3 (atualizar para uma versão nova)`,
    ]);
  });

  it('recomeçar do zero: sem a lista antes do dropdb (com o worker parado), sem o FLUSHALL antes do web, sem o after-restore e o posts:due depois de reimportar, sem trava (ou trava sem o "Pronto"), com o worker ligado dentro dele, e trava que aceita "não seria publicado" são citados', () => {
    const startOver = (body: string) =>
      ['### 6.9 Importar', '#### Recomeçar do zero', body, '### 6.10 Outro'].join('\n');
    const MIGRATE = 'docker compose run --rm --no-deps migrate';
    const cli = 'docker compose run --rm --no-deps worker node /app/worker/dist/cli.js';
    const good = [
      'Depois da limpeza (6.13), antes do passo 1, refaça o 6.4 a 6.7; no 6.7 refeito o `worker` ainda aparece no ps — é esperado, o passo 1 o para.',
      '1. docker compose stop web worker',
      `${cli} posts:before-restore --desde=importacao`,
      `Ele termina com \`${CLI_TEXT.listSaved}\`; com outra mensagem, rode de novo.`,
      '2. docker compose exec postgres dropdb -U recjota recjota',
      'docker compose exec postgres createdb -U recjota recjota',
      'docker compose exec redis redis-cli FLUSHALL',
      MIGRATE,
      'Com o banco vazio, ele imprime `Primeiro acesso:` e um link — ignore esse link.',
      '3. Importe de novo.',
      `4. ${cli} posts:after-restore --desde=importacao`,
      `${cli} posts:due`,
      '**Trava — antes de ligar o worker de novo**',
      `- [ ] O posts:after-restore terminou com \`${CLI_TEXT.restoreDone}\`.`,
      '- [ ] O `posts:due` mostra `Nenhum post seria publicado agora` ou só o conferido.',
    ];
    expect(startOverProblems(startOver(good.join('\n')))).toEqual([]);
    const variant = (from: string, to: string | null) => {
      const index = good.indexOf(from);
      expect(index, from).toBeGreaterThanOrEqual(0);
      const copy = [...good];
      copy.splice(index, 1, ...(to === null ? [] : [to]));
      return startOverProblems(startOver(copy.join('\n')));
    };
    // RECOMECAR-REFAZER-6.7-CONFERIR: sem dizer que o worker ainda aparece no 6.7 refeito, o
    // "Para conferir" dele (nenhum worker no ps) falha sem explicação.
    expect(
      variant(good[0] ?? '', 'Depois da limpeza (6.13), antes do passo 1, refaça o 6.4 a 6.7.'),
    ).toEqual([
      `${DEPLOY}:2: o recomeçar não avisa que, no 6.7 refeito, o worker ainda aparece no ps (é esperado: o passo 1 o para)`,
    ]);
    const listing = `${DEPLOY}:7: o recomeçar não guarda, com o worker parado e antes do dropdb, a lista do que o sistema novo publicou ou mudou (posts:before-restore --desde=importacao)`;
    expect(variant(good[2] ?? '', null)).toEqual([listing.replace(':7:', ':6:')]);
    expect(variant('1. docker compose stop web worker', '1. Guarde a lista.')).toEqual([listing]);
    expect(variant('docker compose exec redis redis-cli FLUSHALL', null)).toEqual([
      `${DEPLOY}:8: falta o redis-cli FLUSHALL entre o createdb e o posts:after-restore`,
    ]);
    // JANELA-WEB-ANTES-DO-AFTER-RESTORE: o web subido para criar as tabelas (o texto antigo) põe o
    // banco reimportado no ar antes do after-restore; sem o migrate.js, a reimportação não acha as
    // tabelas.
    expect(variant(MIGRATE, 'docker compose up -d web')).toEqual([
      `${DEPLOY}:8: o recomeçar não cria as tabelas sem subir o site (run --rm --no-deps migrate) depois do createdb`,
      `${DEPLOY}:10: "docker compose up -d web" põe o site no ar dentro do recomeçar (antes do "${CLI_TEXT.restoreDone}" e da trava; ele sobe no 6.11)`,
    ]);
    expect(variant(MIGRATE, `${MIGRATE}\ndocker compose up -d caddy`)).toEqual([
      `${DEPLOY}:11: "docker compose up -d caddy" põe o site no ar dentro do recomeçar (antes do "${CLI_TEXT.restoreDone}" e da trava; ele sobe no 6.11)`,
    ]);
    // E1 (§32): sem dizer para ignorar o link de primeiro acesso do migrate.js no banco vazio,
    // quem o abre cria um proprietário e a reimportação recusa o banco com dados.
    expect(
      variant(
        'Com o banco vazio, ele imprime `Primeiro acesso:` e um link — ignore esse link.',
        null,
      ),
    ).toEqual([
      `${DEPLOY}:10: o recomeçar não diz para ignorar o link "Primeiro acesso" que o migrate.js imprime no banco vazio (a reimportação traz os usuários)`,
    ]);
    expect(
      variant(
        'Com o banco vazio, ele imprime `Primeiro acesso:` e um link — ignore esse link.',
        'Com o banco vazio, ele imprime `Primeiro acesso:` e um link: abra-o e crie o proprietário.',
      ),
    ).toEqual([
      `${DEPLOY}:10: o recomeçar não diz para ignorar o link "Primeiro acesso" que o migrate.js imprime no banco vazio (a reimportação traz os usuários)`,
    ]);
    expect(variant(`4. ${cli} posts:after-restore --desde=importacao`, null)).toEqual([
      `${DEPLOY}:8: o recomeçar não aplica a lista (posts:after-restore --desde=importacao) e confere o posts:due depois de reimportar`,
    ]);
    expect(variant('**Trava — antes de ligar o worker de novo**', null)).toEqual([
      `${DEPLOY}:14: falta a trava, depois do posts:after-restore e do posts:due, que exige o "${CLI_TEXT.restoreDone}"`,
    ]);
    expect(
      variant(
        `- [ ] O posts:after-restore terminou com \`${CLI_TEXT.restoreDone}\`.`,
        '- [ ] Cada ULID respondeu cancelado (ou "não seria publicado pelo worker").',
      ),
    ).toEqual([
      `${DEPLOY}:14: falta a trava, depois do posts:after-restore e do posts:due, que exige o "${CLI_TEXT.restoreDone}"`,
    ]);
    // Q1: a trava sem a caixa do posts:due (fica só o "Pronto").
    expect(
      variant(
        '- [ ] O `posts:due` mostra `Nenhum post seria publicado agora` ou só o conferido.',
        null,
      ),
    ).toEqual([
      `${DEPLOY}:15: a trava do recomeçar não exige o posts:due sem nada (ou só com o que foi conferido no Instagram)`,
    ]);
    // Seguir para o dropdb sem dizer que a lista tem de ter sido guardada.
    expect(
      variant(`Ele termina com \`${CLI_TEXT.listSaved}\`; com outra mensagem, rode de novo.`, null),
    ).toEqual([
      `${DEPLOY}:5: o recomeçar não diz que o posts:before-restore termina com "${CLI_TEXT.listSaved}" (com outra mensagem, rodar de novo antes do dropdb)`,
    ]);
    // Depois da limpeza (6.13): sem refazer o 6.4 a 6.7, o "importe de novo" falha com o banco
    // já apagado.
    expect(variant(good[0] ?? '', null)).toEqual([
      `${DEPLOY}:2: o recomeçar não diz que, depois da limpeza (6.13), é preciso refazer o 6.4 a 6.7 antes de apagar o banco`,
      `${DEPLOY}:2: o recomeçar não avisa que, no 6.7 refeito, o worker ainda aparece no ps (é esperado: o passo 1 o para)`,
    ]);
    expect(variant(MIGRATE, `${MIGRATE}\ndocker compose up -d web worker`)).toEqual([
      `${DEPLOY}:11: "docker compose up -d web worker" põe o site no ar dentro do recomeçar (antes do "${CLI_TEXT.restoreDone}" e da trava; ele sobe no 6.11)`,
      `${DEPLOY}:11: "docker compose up -d web worker" liga o worker dentro do recomeçar`,
    ]);
    expect(startOverProblems('### 6.9 Importar\nsem recomeçar\n')).toEqual([
      `${DEPLOY}: falta o "#### Recomeçar do zero" no 6.9`,
    ]);
    // Em qualquer trava: o post que voltou "Aguardando cliente" não seria publicado pelo worker,
    // mas o cliente o aprovaria de novo pelo link.
    expect(
      lenientTravaProblems(
        [
          '**Trava — antes de ligar o worker:**',
          '- [ ] Todo ulid respondeu `cancelado` (ou "não seria publicado pelo worker").',
          '',
          '```bash',
          'docker compose up -d worker',
          '```',
          '**Trava — outra:**',
          '- [ ] O posts:due mostra Nenhum post seria publicado agora.',
        ].join('\n'),
      ),
    ).toEqual([
      `${DEPLOY}:2: a trava aceita "não seria publicado pelo worker" (o cliente ainda aprovaria o post de novo)`,
    ]);
  });

  it('datas: o 6.2 sem mandar anotar o ULID e o horário UTC (ou sem dizer o que fazer com o publicado sem data), o fim do 6.9 sem o psql do agendamento_utc e a trava do 6.11 sem comparar com o anotado são citados; a trava do 6.3 sem uma das três caixas também', () => {
    expect(dateCheckProblems(deployText)).toEqual([]);
    const at = (problems: Problem[]) => problems.map((problem) => problem.replace(/:\d+:/, ':N:'));
    const noNote = deployText.replace(
      /- Anote, para conferir as datas[\s\S]*?essa tela não abre mais\./,
      '- Confira um post no Laravel.',
    );
    expect(noNote).not.toBe(deployText);
    expect(at(dateCheckProblems(noNote))).toEqual([
      `${DEPLOY}:N: o 6.2 não diz mandar anotar`,
      `${DEPLOY}:N: o 6.2 não diz o ULID do endereço da página do post`,
      `${DEPLOY}:N: o 6.2 não diz o horário UTC do "Agendamento"`,
      `${DEPLOY}:N: o 6.2 não diz o que fazer com o publicado sem data (—)`,
    ]);
    const noPsql = deployText.replace(
      /^docker compose exec postgres psql[^\n]*agendamento_utc[^\n]*\n/m,
      '',
    );
    expect(noPsql).not.toBe(deployText);
    expect(at(dateCheckProblems(noPsql))).toEqual([
      `${DEPLOY}:N: o fim do 6.9 não confere as datas (o psql do agendamento_utc depois da importação)`,
    ]);
    const noCompare = deployText.replace(
      /- \[ \] As datas conferidas no fim do 6\.9:[\s\S]*?\(6\.2\)\./,
      '- [ ] As datas conferidas.',
    );
    expect(noCompare).not.toBe(deployText);
    expect(dateCheckProblems(noCompare)).toEqual([
      `${DEPLOY}: a trava do 6.11 não compara o agendamento_utc com o horário anotado no 6.2`,
    ]);

    expect(stopLaravelTravaProblems(deployText)).toEqual([]);
    const noCronBox = deployText.replace(
      /- \[ \] Tarefas Cron do hPanel \*\*não\*\* lista nenhuma tarefa do Laravel\.\n/,
      '',
    );
    expect(noCronBox).not.toBe(deployText);
    expect(at(stopLaravelTravaProblems(noCronBox))).toEqual([
      `${DEPLOY}:N: a trava do 6.3 não tem a caixa do cron do hPanel`,
    ]);
  });

  it('servidor e cópia para fora: sshd sem PasswordAuthentication no, sem ufw enable, chmod/chown que alarga a pasta da troca ou o arquivo de segredos, cópia para fora sem gpg (ou scp de arquivo em claro, cp, chmod 644) e a API admin do Caddy aberta são citados', () => {
    const at = (problems: Problem[]) => problems.map((problem) => problem.replace(/:\d+:/, ':N:'));
    const server = deployText
      .replace(
        "printf 'PasswordAuthentication no\\nPermitRootLogin no\\n'",
        "printf 'PermitRootLogin no\\n'",
      )
      .replace(/^sudo ufw enable\n/m, '')
      .replace('chmod -R a+rX /root/troca/laravel-storage', 'chmod -R a+rX /root/troca')
      .replace(
        'install -m 600 /dev/null /root/troca/importacao.env',
        'install -m 600 /dev/null /root/troca/importacao.env && chmod 644 /root/troca/importacao.env',
      );
    expect(at(permissionProblems(server))).toEqual([
      `${DEPLOY}: falta install -m 600 /dev/null /root/troca/importacao.env`,
      `${DEPLOY}: falta PasswordAuthentication no no sshd`,
      `${DEPLOY}: falta sudo ufw enable`,
      `${DEPLOY}:N: "chmod -R a+rX /root/troca" alarga a pasta da troca ou o arquivo de segredos (só a laravel-storage ganha a+rX)`,
      `${DEPLOY}:N: "chmod 644 /root/troca/importacao.env" alarga a pasta da troca ou o arquivo de segredos (só a laravel-storage ganha a+rX)`,
    ]);
    expect(at(permissionProblems(`${deployText}\nsudo chown -R deploy /root/troca`))).toEqual([
      `${DEPLOY}:N: "chown -R deploy /root/troca" alarga a pasta da troca ou o arquivo de segredos (só a laravel-storage ganha a+rX)`,
    ]);
    // X15: o firewall com outra porta aberta (o Postgres, o Redis, um IP de fora) além de 22, 80 e
    // 443 — o compose deixa os dois só entre os containers.
    const firewall = deployText.replace(
      'sudo ufw allow 443/udp\n',
      'sudo ufw allow 443/udp\nsudo ufw allow 5432/tcp\nsudo ufw allow 6379\nsudo ufw allow from 203.0.113.7\n',
    );
    expect(at(permissionProblems(firewall))).toEqual([
      `${DEPLOY}:N: "ufw allow 5432/tcp" abre outra porta além de 22, 80 e 443`,
      `${DEPLOY}:N: "ufw allow 6379" abre outra porta além de 22, 80 e 443`,
      `${DEPLOY}:N: "ufw allow from" abre outra porta além de 22, 80 e 443`,
    ]);

    const offsite = deployText
      .replace(
        /^sudo gpg [^\n]*storage-<data>\.tar\.gz\.gpg [^\n]*\n/m,
        'sudo cp /srv/recjota-backups/storage-<data>.tar.gz ~/\nsudo chmod 644 ~/storage-<data>.tar.gz\n',
      )
      .replace(
        "scp 'deploy@<ip-da-vps>:*.gpg' .",
        "scp 'deploy@<ip-da-vps>:*.gpg' 'deploy@<ip-da-vps>:*.tar.gz' .",
      );
    expect(at(offsiteCopyProblems(offsite))).toEqual([
      `${DEPLOY}:N: a cópia para fora não cifra storage-<data>.tar.gz (gpg --symmetric) antes do scp`,
      `${DEPLOY}:N: o scp da cópia para fora leva arquivo sem cifrar`,
      `${DEPLOY}:N: "cp /srv/recjota-backups/storage-<data>.tar.gz ~/" copia em claro ou abre a leitura da cópia`,
      `${DEPLOY}:N: "chmod 644 ~/storage-<data>.tar.gz" copia em claro ou abre a leitura da cópia`,
    ]);

    const caddyfile = (admin: string) =>
      [
        '{',
        `  ${admin}`,
        '  servers {',
        '    timeouts {',
        '      write_idle 1m',
        '    }',
        '  }',
        '}',
      ].join('\n');
    for (const admin of ['admin off', 'admin localhost:2019', 'admin 127.0.0.1:2019']) {
      expect(
        caddyProblems({ c: 'image: caddy:2.11.9', Caddyfile: caddyfile(admin) }),
        admin,
      ).toEqual([]);
    }
    expect(
      caddyProblems({ c: 'image: caddy:2.11.9', Caddyfile: caddyfile('admin 0.0.0.0:2019') }),
    ).toEqual([
      'Caddyfile: "admin 0.0.0.0:2019" expõe a API de administração do Caddy (fica no padrão, localhost, ou off)',
    ]);
  });

  it('daemon.json, prazo da cópia de fora e compose config: o 2.5 sem o daemon.json do log local, a 8.3 sem o prazo das últimas 4 semanas (o cliente excluído ficaria nas cópias para sempre) e docker compose config sem -q (imprime as senhas) são citados', () => {
    const at = (problems: Problem[]) => problems.map((problem) => problem.replace(/:\d+:/, ':N:'));
    // Q14: o 2.5 sem o daemon.json (ou com o log sem limite).
    const daemonLine =
      'echo \'{"log-driver":"local","log-opts":{"max-size":"20m","max-file":"5"}}\' | sudo tee /etc/docker/daemon.json';
    expect(deployText).toContain(daemonLine);
    const daemon =
      'o /etc/docker/daemon.json com o log local limitado no 2.5 (os containers criados à mão encheriam o disco)';
    expect(permissionProblems(deployText.replace(`${daemonLine}\n`, ''))).toEqual([
      `${DEPLOY}: falta ${daemon}`,
    ]);
    expect(
      permissionProblems(
        deployText.replace(
          daemonLine,
          'echo \'{"log-driver":"json-file"}\' | sudo tee /etc/docker/daemon.json',
        ),
      ),
    ).toEqual([`${DEPLOY}: falta ${daemon}`]);
    // A cópia de fora sem prazo: o cliente excluído (LGPD) continua nas cópias de antes.
    const retention = section(deployText, /^### 8\.3 /m).body;
    expect(retention).toContain('últimas 4 semanas');
    const noRetention = deployText.replace(/\nGuarde fora só as cópias[\s\S]*?\(8\.4\)\.\n/, '\n');
    expect(noRetention).not.toBe(deployText);
    expect(at(offsiteCopyProblems(noRetention))).toEqual([
      `${DEPLOY}:N: a cópia para fora não tem prazo (as últimas 4 semanas, apagando as mais antigas): um cliente excluído (LGPD) ficaria nela para sempre`,
    ]);
    // Q20: docker compose config sem -q imprime o compose inteiro com as senhas do .env.
    expect(deployText).toContain('`docker compose config -q`');
    expect(
      composeConfigProblems(
        DEPLOY,
        deployText.replace('docker compose config -q', 'docker compose config'),
      ),
    ).toEqual([
      `${DEPLOY}:${lineOf(deployText, deployText.indexOf('docker compose config -q'))}: "docker compose config" sem -q imprime as senhas e chaves do .env no terminal`,
    ]);
    expect(composeConfigProblems('x.md', 'rode `docker compose config --quiet` e depois')).toEqual(
      [],
    );
    expect(composeConfigProblems('x.md', 'docker compose config | grep APP')).toEqual([
      'x.md:1: "docker compose config" sem -q imprime as senhas e chaves do .env no terminal',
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
    const restarted = `- [ ] O \`docker compose run --rm --no-deps worker node /app/worker/dist/cli.js posts:due\`\n  não diz \`${CLI_TEXT.restorePending}\`. Se disser, rode o \`posts:after-restore\` que ele mostra até o \`${CLI_TEXT.restoreDone}\`.`;
    const goodTrava = [
      '- [ ] O Laravel continua parado.',
      '- [ ] A importação terminou com código 0 e a cópia dos arquivos sem falhas.',
      '- [ ] As datas conferidas no fim do 6.9.',
      restarted,
    ].join('\n');
    expect(cutoverTravaProblems(cutover(goodTrava))).toEqual([]);
    const listProblem = `${DEPLOY}:1: a trava do 6.11 não confere, sempre, o posts:due sem a lista pendente ("não diz \`${CLI_TEXT.restorePending}\`"; se disser, o posts:after-restore até o "${CLI_TEXT.restoreDone}")`;
    expect(
      cutoverTravaProblems(
        cutover('- [ ] O Laravel continua parado.\n- [ ] A importação terminou com código 0.'),
      ),
    ).toEqual([
      `${DEPLOY}:1: a trava do 6.11 não confere a importação com código 0 e a cópia dos arquivos sem falhas`,
      `${DEPLOY}:1: a trava do 6.11 não confere as datas conferidas`,
      listProblem,
    ]);
    // RECOMECAR-IMPORTADOR-PULA-AFTER-RESTORE: a trava com só as três caixas deixa o worker ligar
    // com a lista do recomeçar pendente; sem o "Pronto" ou sem o posts:due, também.
    // DOCS-TESTE-LACUNAS-R6 e SUSPENSAO-INVISIVEL: a caixa com o sentido invertido ("diz" no
    // lugar de "não diz") e a caixa só para quem recomeçou "depois de o worker já ter ligado" (todo
    // recomeço deixa a lista) também.
    for (const box of [
      '',
      restarted.replace(`\`${CLI_TEXT.restoreDone}\``, 'sucesso'),
      restarted.replace('posts:due', 'posts:list'),
      restarted.replace('não diz', 'diz'),
      restarted.replace(
        '- [ ] O ',
        '- [ ] Se você recomeçou do zero depois de o worker já ter ligado, o ',
      ),
    ]) {
      expect(cutoverTravaProblems(cutover(goodTrava.replace(restarted, box))), box).toEqual([
        listProblem,
      ]);
    }
    const conference = (items: string[]) =>
      ['### 6.12 Conferência', ...items.map((item) => `- [ ] ${item}`), '### 6.13 Limpar'].join(
        '\n',
      );
    const goodItems = [
      'No serviço de monitoramento externo, troque o endereço `/health` por `https://<seu-domínio>/api/health`.',
      'O primeiro post agendado depois da troca saiu na hora: virou "Publicado". Se não: o aviso "A publicação está suspensa" e o docker compose run --rm --no-deps worker node /app/worker/dist/cli.js posts:due.',
      'Uma renovação de token: o "Token vence em" passou a perto de 60.',
    ];
    expect(conferenceProblems(conference(goodItems))).toEqual([]);
    // E1 (§32): o post agendado que não sai sem a causa "publicação suspensa" (o aviso e o
    // posts:due).
    for (const cut of [
      ' o aviso "A publicação está suspensa" e o',
      ' e o docker compose run --rm --no-deps worker node /app/worker/dist/cli.js posts:due',
    ]) {
      const items = goodItems.map((item) => item.replace(cut, ''));
      expect(items).not.toEqual(goodItems);
      expect(conferenceProblems(conference(items)), cut).toEqual([
        `${DEPLOY}:1: a conferência (6.12) não manda olhar, se o post agendado não sair, o aviso "A publicação está suspensa" e o posts:due`,
      ]);
    }
    const troubleshooting = (row: string) =>
      [
        '## 12. Solução de problemas',
        '| Sintoma | Causa | O que fazer |',
        '|---|---|---|',
        row,
        '## 13. Fim',
      ].join('\n');
    const goodRow =
      '| Posts agendados não saem | worker parado ou publicação suspensa (o aviso vermelho "A publicação está suspensa") | `docker compose run --rm --no-deps worker node /app/worker/dist/cli.js posts:due` |';
    expect(troubleshootingSuspendedProblems(troubleshooting(goodRow))).toEqual([]);
    for (const row of [
      goodRow.replace(
        ' ou publicação suspensa (o aviso vermelho "A publicação está suspensa")',
        '',
      ),
      goodRow.replace(
        '`docker compose run --rm --no-deps worker node /app/worker/dist/cli.js posts:due`',
        'Saúde do sistema',
      ),
    ]) {
      expect(troubleshootingSuspendedProblems(troubleshooting(row)), row).toEqual([
        `${DEPLOY}:4: a linha "Posts agendados não saem" (12) não cita o aviso "A publicação está suspensa" e o posts:due`,
      ]);
    }
    expect(troubleshootingSuspendedProblems(troubleshooting('| Outro | x | y |'))).toEqual([
      `${DEPLOY}:1: a seção 12 não tem a linha "Posts agendados não saem"`,
    ]);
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

  it('domínio do site: caddy sem o script, sem o volume ou sem SITE_HOSTS, Caddyfile sem a lista, caddy reload, restart junto de SITE_HOSTS e sem recriar caddy web são citados', () => {
    const compose = read('docker-compose.yml');
    const caddyfile = read('docker/Caddyfile');
    const deploy = [
      '# Guia',
      '',
      '- `SITE_HOSTS`: depois de mudar, `docker compose up -d caddy web`.',
    ].join('\n');
    expect(siteHostsProblems(compose, caddyfile, deploy)).toEqual([]);

    const noScript = compose
      .replace(/^ {4}entrypoint: .*\n/m, '')
      .replace(/^ {4}command: \["run"\]\n/m, '')
      .replace(/^ {6}- \.\/docker\/caddy-start\.sh:.*\n/m, '')
      .replace(/^ {6}SITE_HOSTS: .*\n/m, '');
    expect(noScript).not.toBe(compose);
    expect(siteHostsProblems(noScript, caddyfile, deploy)).toEqual([
      'docker-compose.yml: o caddy não sobe pelo script (entrypoint: ["/bin/sh", "/usr/local/bin/caddy-start.sh"])',
      'docker-compose.yml: o caddy sem command: ["run"]',
      'docker-compose.yml: o caddy sem o volume ./docker/caddy-start.sh:/usr/local/bin/caddy-start.sh:ro',
      `docker-compose.yml: o caddy não recebe SITE_HOSTS (${COMPOSE_SITE_HOSTS})`,
    ]);
    // O SITE_HOSTS do web (env_file) não conta: o caddy precisa recebê-lo.
    const onWeb = noScript.replace(
      /^ {2}web:\n/m,
      `  web:\n    environment:\n      SITE_HOSTS: ${COMPOSE_SITE_HOSTS}\n`,
    );
    expect(siteHostsProblems(onWeb, caddyfile, deploy)).toContain(
      `docker-compose.yml: o caddy não recebe SITE_HOSTS (${COMPOSE_SITE_HOSTS})`,
    );

    const onlyApp = caddyfile.replace('{$APP_DOMAIN} {$CADDY_SITE_HOSTS} {', '{$APP_DOMAIN} {');
    expect(onlyApp).not.toBe(caddyfile);
    expect(siteHostsProblems(compose, onlyApp, deploy)).toEqual([
      'docker/Caddyfile: o bloco do site não é "{$APP_DOMAIN} {$CADDY_SITE_HOSTS} {" (os domínios do site ficam de fora)',
    ]);

    const reload = [
      '# Guia',
      '',
      '- `SITE_HOSTS`: depois de mudar, `docker compose restart caddy`.',
      '',
      'Ou `docker compose exec caddy caddy reload --config /etc/caddy/Caddyfile`.',
      '',
      'Sem a variável: `docker compose restart caddy` depois de um erro de certificado.',
    ].join('\n');
    expect(siteHostsProblems(compose, caddyfile, reload)).toEqual([
      `${DEPLOY}:5: "caddy reload" perde os domínios do site (a lista é montada pelo script na subida; recrie com docker compose up -d caddy web)`,
      `${DEPLOY}:3: "docker compose restart caddy" junto de SITE_HOSTS (o restart não relê o .env; recrie com docker compose up -d caddy web)`,
      `${DEPLOY}: nenhum parágrafo de SITE_HOSTS manda recriar o caddy e o web (docker compose up -d caddy web)`,
    ]);
    // Só o caddy (o web continuaria com a lista velha e mandaria o domínio novo para o login).
    expect(
      siteHostsProblems(compose, caddyfile, deploy.replace('up -d caddy web', 'up -d caddy')),
    ).toEqual([
      `${DEPLOY}: nenhum parágrafo de SITE_HOSTS manda recriar o caddy e o web (docker compose up -d caddy web)`,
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

  it('fila do Laravel (6.3): sem o "Processar a fila agora", com ele depois do down, com o cron apagado antes do down e sem o SELECT da tabela jobs na trava são citados', () => {
    const at = (problems: Problem[]) => problems.map((problem) => problem.replace(/:\d+:/, ':N:'));
    expect(laravelQueueProblems(deployText)).toEqual([]);
    const noDrain = deployText.replace(
      /1\. \*\*Esvazie a fila do Laravel\.\*\*[\s\S]*?nunca é enviado\.\n/,
      '',
    );
    expect(noDrain).not.toBe(deployText);
    expect(at(laravelQueueProblems(noDrain))).toEqual([
      `${DEPLOY}:N: o 6.3 não esvazia a fila do Laravel ("Processar a fila agora") antes de parar: o que ficar nela nunca é enviado`,
    ]);
    // A ordem antiga: o cron apagado primeiro, o down depois, e a fila nem citada.
    const stop = section(deployText, /^### 6\.\d+ Parar o Laravel/m).body;
    const steps = stop.slice(0, stop.search(/\*\*Trava\b/));
    const [drain = '', down = '', cron = ''] = steps.split(/\n(?=[123]\. )/).slice(1);
    const reordered = deployText.replace(
      steps,
      steps.replace(`${drain}\n${down}\n${cron}`, `${cron}\n${down}\n${drain}`),
    );
    expect(reordered).not.toBe(deployText);
    expect(at(laravelQueueProblems(reordered))).toEqual([
      `${DEPLOY}:N: o 6.3 esvazia a fila depois de criar o down ou de apagar o cron (nada mais a processa)`,
      `${DEPLOY}:N: o 6.3 apaga o cron antes de criar o down (com o site no ar e sem cron, os e-mails novos ficam presos na fila)`,
    ]);
    const noBox = deployText.replace(
      /- \[ \] No phpMyAdmin do Laravel[\s\S]*?depois\n {2}da troca\.\n/,
      '',
    );
    expect(noBox).not.toBe(deployText);
    expect(at(laravelQueueProblems(noBox))).toEqual([
      `${DEPLOY}:N: a trava do 6.3 não confere a fila do Laravel vazia (SELECT COUNT(*) FROM jobs; dando 0)`,
    ]);
  });

  it('o que muda para a equipe: o MANUAL sem a parte (ou sem o Criador, a data, o envio para aprovação ou o "Mudar papel"), o 6.1 sem combinar quem passa a Gestor e o 6.2 sem avisar a equipe são citados', () => {
    const at = (problems: Problem[]) => problems.map((problem) => problem.replace(/:\d+:/, ':N:'));
    expect(teamChangeProblems(deployText, manualText)).toEqual([]);
    const noPart = manualText.replace(
      /\*\*O que muda para a equipe depois da troca\.\*\*/,
      '**Mudanças.**',
    );
    expect(noPart).not.toBe(manualText);
    expect(teamChangeProblems(deployText, noPart)).toEqual([
      `${MANUAL}: falta a parte "O que muda para a equipe depois da troca"`,
    ]);
    const vague = manualText.replace(
      /(\*\*O que muda para a equipe depois da troca\.\*\*)[\s\S]*?(?=\n\n)/,
      '$1 Alguns papéis mudaram; pergunte ao proprietário.',
    );
    expect(at(teamChangeProblems(deployText, vague))).toEqual([
      `${MANUAL}:N: "O que muda para a equipe depois da troca" não cita o "Criador de conteúdo"`,
      `${MANUAL}:N: "O que muda para a equipe depois da troca" não cita a data ("Agendar para")`,
      `${MANUAL}:N: "O que muda para a equipe depois da troca" não cita o "Enviar para aprovação"`,
      `${MANUAL}:N: "O que muda para a equipe depois da troca" não cita quem passa a "Gestor de contas"`,
      `${MANUAL}:N: "O que muda para a equipe depois da troca" não cita onde mudar o papel ("Mudar papel")`,
    ]);
    const noCombine = deployText.replace(
      /- \[ \] Combine com a agência quem passa a "Gestor de contas"[\s\S]*?"Mudar papel"\.\n/,
      '',
    );
    expect(noCombine).not.toBe(deployText);
    const noWarn = deployText.replace(
      / Diga à equipe o que muda \(MANUAL\.md[\s\S]*?combinado no 6\.1\./,
      '',
    );
    expect(noWarn).not.toBe(deployText);
    expect(at(teamChangeProblems(noCombine, manualText))).toEqual([
      `${DEPLOY}:N: o 6.1 não combina quem passa a Gestor (o Criador de conteúdo não agenda nem manda para aprovação) nem diz onde mudar o papel ("Mudar papel")`,
    ]);
    expect(at(teamChangeProblems(noWarn, manualText))).toEqual([
      `${DEPLOY}:N: o aviso à equipe (6.2) não diz que o Criador de conteúdo deixa de agendar e de mandar para aprovação`,
    ]);
  });

  it('papel promovido refeito só em "Usuários da agência" (sem a página do cliente), web sem stop_grace_period (ou o 10.3 sem dizer o que cai), worker com prazo curto, o $ do .env fora de aspas simples (exemplo, guia e quadro do 12) e o .env inválido descrito só como unhealthy são citados', () => {
    const at = (problems: Problem[]) => problems.map((problem) => problem.replace(/:\d+:/, ':N:'));
    const agencyOnly = deployText.replace(
      /a equipe em Configurações ›\n"Usuários da agência"; a pessoa do cliente em "Mudar papel", na página do\ncliente\./,
      'em Configurações › "Usuários da agência".',
    );
    expect(agencyOnly).not.toBe(deployText);
    expect(at(roleRedoScreenProblems(agencyOnly))).toEqual([
      `${DEPLOY}:N: manda refazer o papel promovido só em "Usuários da agência", que lista só a equipe (a pessoa do cliente muda na página do cliente)`,
    ]);

    const composeYaml = read('docker-compose.yml');
    const noWebGrace = composeYaml.replace(/^ {4}stop_grace_period: 60s\n/m, '');
    expect(noWebGrace).not.toBe(composeYaml);
    const shortWorker = composeYaml.replace(/stop_grace_period: 90s/, 'stop_grace_period: 10s');
    expect(shortWorker).not.toBe(composeYaml);
    expect(shutdownGraceProblems(noWebGrace, deployText)).toEqual([
      'docker-compose.yml: o serviço "web" sem stop_grace_period de pelo menos 30s (ausente): o Docker mata em 10 s o que estiver em andamento',
    ]);
    expect(shutdownGraceProblems(shortWorker, deployText)).toEqual([
      'docker-compose.yml: o serviço "worker" sem stop_grace_period de pelo menos 60s (10s): o Docker mata em 10 s o que estiver em andamento',
    ]);
    expect(composeSeconds('1m30s')).toBe(90);
    const silentUpdate = deployText.replace(
      /Atualize fora do horário de uso da agência/,
      'Atualize',
    );
    expect(silentUpdate).not.toBe(deployText);
    expect(at(shutdownGraceProblems(composeYaml, silentUpdate))).toEqual([
      `${DEPLOY}:N: o 10.3 não diz que envios e exportações em curso caem na atualização nem pede um horário sem uso`,
    ]);

    const doubleQuoted = exampleText
      .replace(/Valor com \$, # ou espaço/, 'Valor com # ou espaço')
      .replace(/aspas simples, por\n# exemplo/, 'aspas duplas, por\n# exemplo')
      .replace(/^SMTP_PASS=$/m, 'SMTP_PASS="Ab$cd9#x"');
    expect(doubleQuoted).not.toBe(exampleText);
    const lines = envQuotingProblems(doubleQuoted, deployText).map((problem) =>
      problem.replace(/:\d+:/, ':N:'),
    );
    expect(lines).toEqual([
      '.env.example: o cabeçalho não diz que valor com $ (senha) vai entre aspas simples (o compose cortaria a senha)',
      '.env.example:N: SMTP_PASS com $ fora de aspas simples (o compose lê $… como outra variável)',
    ]);
    // O $ escrito $$ entre aspas duplas e o valor entre aspas simples passam.
    expect(
      envQuotingProblems(
        exampleText
          .replace(/^SMTP_PASS=$/m, () => 'SMTP_PASS="it\'s$$ok"')
          .replace(/^SMTP_USER=$/m, () => "SMTP_USER='a$b'"),
        deployText,
      ),
    ).toEqual([]);
    const noGuide = deployText
      .replace(
        /\*\*Valor com `\$`, `#` ou espaço vai entre aspas simples\.\*\*[\s\S]*?escrito `\$\$`\.\n/,
        '',
      )
      .replace(
        / Com `\$`, `#` ou espaço, entre aspas simples \(veja o\n {2}começo desta seção\)\./,
        '',
      )
      .replace(
        / Um aviso `The "…" variable is not set` nessa hora é um `\$` sem\naspas simples \(veja acima\): corrija antes de subir\./,
        '',
      )
      .replace(/^\| `docker compose` avisa `The "…" variable is not set[^\n]*\n/m, '');
    expect(noGuide).not.toBe(deployText);
    expect(at(envQuotingProblems(exampleText, noGuide))).toEqual([
      `${DEPLOY}:N: a seção 4 não diz que valor com $ vai entre aspas simples`,
      `${DEPLOY}:N: o quadro do 12 não explica o aviso "variable is not set" (o $ sem aspas simples)`,
    ]);

    // O .env inválido: o web fica reiniciando, e a linha fatal diz a variável.
    expect(envFailureDocsProblems(deployText)).toEqual([]);
    const onlyUnhealthy = deployText
      .replace(/reiniciando \(`Restarting` no `docker compose ps`\) ou\n {2}/, '')
      .replace(/ fica reiniciando \(`Restarting`\) ou `unhealthy`/, ' fica `unhealthy`');
    expect(onlyUnhealthy).not.toBe(deployText);
    expect(at(envFailureDocsProblems(onlyUnhealthy))).toEqual([
      `${DEPLOY}:N: o 5.1 não diz que o web fica reiniciando (Restarting) com o .env inválido, a frase "Configuração de ambiente inválida (.env)" da linha fatal e o log do migrate (docker compose logs migrate)`,
      `${DEPLOY}:N: o quadro do 12 não diz que o web fica reiniciando (Restarting) com o .env inválido, a frase "Configuração de ambiente inválida (.env)" da linha fatal e o log do migrate (docker compose logs migrate)`,
    ]);
  });
});
