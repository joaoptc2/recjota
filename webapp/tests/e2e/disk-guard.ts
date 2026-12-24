import { statfs } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { formatFileSize } from '../../src/shared/rules/galleries';

/**
 * Disco livre antes do e2e (tests/e2e/global-setup.ts). Sem espaço, a suíte não falha logo: os
 * specs quebram no meio, um por um, com erro de envio, de .zip ("O servidor está sem espaço…") ou
 * do banco, e a causa fica escondida. Aqui ela para antes do primeiro teste dizendo quanto liberar
 * e onde.
 */

/** Bytes livres no volume de `path` (ou da pasta acima mais próxima que existe). */
export async function freeBytesAt(path: string): Promise<number> {
  let current = resolve(path);
  for (;;) {
    try {
      const info = await statfs(current);
      return Number(info.bavail) * Number(info.bsize);
    } catch (error) {
      const parent = dirname(current);
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || parent === current) {
        throw error;
      }
      current = parent;
    }
  }
}

/** A mensagem que para o e2e (em pt-BR, com quanto liberar e onde), ou `null` se há espaço. */
export function e2eDiskProblem(input: {
  path: string;
  freeBytes: number;
  minFreeBytes: number;
}): string | null {
  if (input.freeBytes >= input.minFreeBytes) {
    return null;
  }
  const missing = input.minFreeBytes - input.freeBytes;
  return [
    `Disco sem espaço para o e2e: o volume de ${input.path} tem ${formatFileSize(input.freeBytes)} livres e a suíte precisa de pelo menos ${formatFileSize(input.minFreeBytes)} (a reserva do .zip das galerias no e2e mais folga para os arquivos que os testes gravam).`,
    `Libere pelo menos ${formatFileSize(missing)} nesse disco (por exemplo, apague as pastas .tmp/e2e-storage-*, .tmp/e2e-backups-* e test-results-* de execuções antigas, em webapp/) e rode de novo.`,
  ].join('\n');
}
