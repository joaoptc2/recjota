import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fixture } from '../../helpers/http';

/**
 * Referência dos enums do Laravel: `tests/fixtures/laravel/enums.json`,
 * gerado por `scripts/parity/dump-laravel-enums.php` a partir de
 * `../app/Support/Enums`.
 */
export interface LaravelEnum {
  /** Nome do caso no PHP → valor. */
  cases: Record<string, string>;
  /** Método sem argumento → (valor do caso → resultado). */
  methods: Record<string, Record<string, unknown>>;
  /** Método estático sem argumento → resultado. */
  static: Record<string, unknown>;
  forRole?: Record<string, string[]>;
  fromSlug?: Record<string, string | null>;
}

export type LaravelEnums = Record<string, LaravelEnum>;

export const laravelEnums = fixture<LaravelEnums>('laravel/enums.json');

const webappRoot = fileURLToPath(new URL('../../../', import.meta.url));
const dumpScript = path.join(webappRoot, 'scripts/parity/dump-laravel-enums.php');
const laravelEnumsDir = path.join(webappRoot, '../app/Support/Enums');

function phpAvailable(): boolean {
  try {
    execFileSync('php', ['-v'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

/** Há PHP e o Laravel ao lado (repositório completo): dá para regerar a fixture. */
export const canDumpLaravel = existsSync(laravelEnumsDir) && phpAvailable();

/** Roda o script PHP agora e devolve o JSON (só quando `canDumpLaravel`). */
export function dumpLaravelEnums(): LaravelEnums {
  return JSON.parse(execFileSync('php', [dumpScript], { encoding: 'utf8' })) as LaravelEnums;
}
