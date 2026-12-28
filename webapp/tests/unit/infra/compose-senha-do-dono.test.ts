import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * AUD-03 (C16): a conexão do dono das tabelas (o POSTGRES_USER, superusuário da imagem oficial)
 * só chega ao serviço `migrate`. O `env_file: .env` entrega o arquivo inteiro ao container, e o
 * `.env` de produção traz a `POSTGRES_PASSWORD` (e pode trazer uma `MIGRATION_DATABASE_URL`), então
 * o `x-app-environment` esvazia as duas por cima: sem isso o web e o worker recebem a senha do dono,
 * e um processo do web comprometido sai do papel `app_recjota` (DEPLOY.md seção 4).
 *
 * O passo "docker compose config" do CI confere o resultado com um `.env` de produção; este teste
 * confere o próprio docker-compose.yml, sem precisar do Docker. A leitura cobre só o pedaço de YAML
 * que o compose usa (mapas por indentação, listas de texto, âncoras, `*alias` e `<<:`) e recusa o
 * que não entende, para não aprovar um arquivo lido pela metade.
 */

const root = fileURLToPath(new URL('../../../', import.meta.url));
const COMPOSE = path.join(root, 'docker-compose.yml');

type YamlValue = string | null | YamlValue[] | YamlMap;
type YamlMap = { [key: string]: YamlValue };
type Line = { indent: number; text: string; number: number };

function readLines(yaml: string): Line[] {
  const lines: Line[] = [];
  yaml.split('\n').forEach((raw, index) => {
    const text = raw.trim();
    if (text === '' || text.startsWith('#')) {
      return;
    }
    if (raw.includes('\t')) {
      throw new Error(`linha ${index + 1}: tabulação no docker-compose.yml`);
    }
    lines.push({ indent: raw.length - raw.trimStart().length, text, number: index + 1 });
  });
  return lines;
}

function scalar(raw: string, line: Line): string {
  if (raw.startsWith('"')) {
    const end = raw.lastIndexOf('"');
    if (end === 0) {
      throw new Error(`linha ${line.number}: aspas sem fechar`);
    }
    return raw.slice(1, end).replace(/\\(["\\])/g, '$1');
  }
  if (raw.startsWith("'")) {
    const end = raw.lastIndexOf("'");
    if (end === 0) {
      throw new Error(`linha ${line.number}: aspas sem fechar`);
    }
    return raw.slice(1, end).replace(/''/g, "'");
  }
  if (/^[|>]/.test(raw)) {
    throw new Error(`linha ${line.number}: bloco de texto (| ou >) não é lido por este teste`);
  }
  return raw.replace(/\s+#.*$/, '').trim();
}

function parseYaml(yaml: string): YamlMap {
  const lines = readLines(yaml);
  const anchors = new Map<string, YamlValue>();

  const alias = (name: string, line: Line): YamlValue => {
    const value = anchors.get(name);
    if (value === undefined) {
      throw new Error(`linha ${line.number}: âncora *${name} não definida antes`);
    }
    return value;
  };

  const block = (start: number, indent: number): [YamlValue, number] => {
    const first = lines[start];
    if (first?.text.startsWith('- ')) {
      const list: YamlValue[] = [];
      let i = start;
      while (lines[i]?.indent === indent && lines[i]?.text.startsWith('- ')) {
        const line = lines[i] as Line;
        const item = line.text.slice(2).trim();
        if (/^[\w.-]+:(\s|$)/.test(item)) {
          throw new Error(`linha ${line.number}: lista de mapas não é lida por este teste`);
        }
        list.push(scalar(item, line));
        i += 1;
      }
      return [list, i];
    }
    const own: YamlMap = {};
    let merged: YamlMap = {};
    let i = start;
    while (lines[i] !== undefined && (lines[i] as Line).indent >= indent) {
      const line = lines[i] as Line;
      if (line.indent > indent) {
        throw new Error(`linha ${line.number}: indentação inesperada`);
      }
      const match = /^(<<|[\w.-]+):(?:\s+(.*))?$/.exec(line.text);
      if (!match) {
        throw new Error(`linha ${line.number}: "${line.text}" não é chave: valor`);
      }
      const key = match[1] as string;
      const rest = (match[2] ?? '').trim();
      i += 1;
      let value: YamlValue;
      const anchor = /^&([\w-]+)$/.exec(rest);
      if (rest === '' || anchor) {
        const next = lines[i];
        if (next !== undefined && next.indent > indent) {
          [value, i] = block(i, next.indent);
        } else {
          value = null;
        }
        if (anchor) {
          anchors.set(anchor[1] as string, value);
        }
      } else if (rest.startsWith('*')) {
        value = alias(rest.slice(1), line);
      } else if (rest.startsWith('&')) {
        throw new Error(
          `linha ${line.number}: âncora com valor na mesma linha não é lida por este teste`,
        );
      } else {
        value = scalar(rest, line);
      }
      if (key === '<<') {
        if (value === null || typeof value !== 'object' || Array.isArray(value)) {
          throw new Error(`linha ${line.number}: <<: precisa de um mapa`);
        }
        merged = { ...merged, ...value };
      } else {
        if (key in own) {
          throw new Error(`linha ${line.number}: chave ${key} repetida`);
        }
        own[key] = value;
      }
    }
    // Como no YAML: as chaves do próprio mapa valem sobre as do <<:.
    return [{ ...merged, ...own }, i];
  };

  const [document, end] = block(0, 0);
  if (end !== lines.length) {
    throw new Error(`linha ${lines[end]?.number}: o docker-compose.yml não foi lido até o fim`);
  }
  if (document === null || typeof document !== 'object' || Array.isArray(document)) {
    throw new Error('o docker-compose.yml não é um mapa');
  }
  return document;
}

function asMap(value: YamlValue | undefined, where: string): YamlMap {
  if (value === null || value === undefined || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${where} não é um mapa`);
  }
  return value;
}

const compose = parseYaml(readFileSync(COMPOSE, 'utf8'));
const services = asMap(compose.services, 'services');
/** O `environment` do serviço (já com o `<<:`); serviço sem `environment` (o redis) dá mapa vazio. */
const environmentOf = (name: string): YamlMap => {
  const environment = asMap(services[name], `services.${name}`).environment;
  return environment === undefined ? {} : asMap(environment, `services.${name}.environment`);
};
/** Serviços que recebem o .env inteiro pelo env_file. */
const withEnvFile = Object.keys(services)
  .filter((name) => asMap(services[name], `services.${name}`).env_file === '.env')
  .sort();
/** Onde a senha do dono é interpolada, como `serviço.VARIÁVEL`. */
const ownerPasswordUses = Object.keys(services)
  .flatMap((name) =>
    Object.entries(environmentOf(name))
      .filter(([, value]) => typeof value === 'string' && value.includes('${POSTGRES_PASSWORD'))
      .map(([key]) => `${name}.${key}`),
  )
  .sort();

describe('docker-compose.yml: a senha do dono só chega ao migrate (AUD-03)', () => {
  it('lê o compose: web, worker e migrate recebem o .env inteiro pelo env_file', () => {
    expect(withEnvFile).toEqual(expect.arrayContaining(['migrate', 'web', 'worker']));
    expect(environmentOf('web').DATABASE_URL).toMatch(
      /^postgres:\/\/app_recjota:\$\{APP_DB_PASSWORD:\?/,
    );
  });

  it('x-app-environment esvazia a MIGRATION_DATABASE_URL e a POSTGRES_PASSWORD que vêm do .env', () => {
    const shared = asMap(compose['x-app-environment'], 'x-app-environment');
    expect(shared.MIGRATION_DATABASE_URL).toBe('');
    expect(shared.POSTGRES_PASSWORD).toBe('');
  });

  it('todo serviço com o env_file esvazia a POSTGRES_PASSWORD, e só o migrate preenche a MIGRATION_DATABASE_URL', () => {
    for (const name of withEnvFile) {
      const environment = environmentOf(name);
      expect(environment.POSTGRES_PASSWORD, `${name}: POSTGRES_PASSWORD`).toBe('');
      expect(environment.DATABASE_URL, `${name}: DATABASE_URL`).toMatch(
        /^postgres:\/\/app_recjota:\$\{APP_DB_PASSWORD:\?[^}]*\}@postgres:5432\//,
      );
      if (name === 'migrate') {
        expect(environment.MIGRATION_DATABASE_URL, 'migrate: MIGRATION_DATABASE_URL').toMatch(
          /^postgres:\/\/\$\{POSTGRES_USER:-recjota\}:\$\{POSTGRES_PASSWORD:\?[^}]*\}@postgres:5432\//,
        );
      } else {
        expect(environment.MIGRATION_DATABASE_URL, `${name}: MIGRATION_DATABASE_URL`).toBe('');
      }
    }
  });

  it('a senha do dono só é interpolada na URL do migrate, no postgres e no backup', () => {
    expect(ownerPasswordUses).toEqual([
      'backup.PGPASSWORD',
      'migrate.MIGRATION_DATABASE_URL',
      'postgres.POSTGRES_PASSWORD',
    ]);
  });
});
