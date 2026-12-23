import 'server-only';
import { statfs } from 'node:fs/promises';
import { getEnv } from '@/server/lib/env';
import { type DiskUsage, diskUsageFromStatfs } from '@/shared/rules/system-health';

/**
 * Uso do volume onde fica o `STORAGE_PATH` (originais, prévias das galerias, .zip), lido por
 * `statfs` (Fase 2, ESPEC A.17). `null` se a leitura falhar (pasta que não existe, permissão,
 * volume desmontado): a Saúde mostra "indisponível" e o batimento não avisa nada — nunca um
 * número inventado.
 */
export async function readStorageDisk(
  storagePath: string = getEnv().STORAGE_PATH,
): Promise<DiskUsage | null> {
  try {
    return diskUsageFromStatfs(await statfs(storagePath));
  } catch {
    return null;
  }
}
