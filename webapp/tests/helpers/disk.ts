import type { DiskUsage } from '@/shared/rules/system-health';

const GB = 1024 ** 3;

/** Metade do volume ocupada: bem abaixo do limite do alerta `espaco_em_disco` (90%). */
export const DISK_BELOW_ALERT: DiskUsage = {
  usedBytes: 50 * GB,
  totalBytes: 100 * GB,
  freeBytes: 50 * GB,
};

/**
 * Substituto de `@/server/modules/system/disk` para testes que rodam o batimento ou a Saúde sem
 * tratar do disco: `vi.mock('@/server/modules/system/disk', async () => (await
 * import('../../helpers/disk')).diskModuleBelowAlert)`. Sem isto, o `statfs` lê o disco de verdade
 * da máquina de teste e, com ele acima de 90%, o batimento manda o alerta de espaço e quebra
 * asserções sobre outros alertas, e-mails e filas. O alerta de disco tem testes próprios, com o uso
 * injetado (`tests/integration/galleries/health.test.ts`).
 */
export const diskModuleBelowAlert = {
  readStorageDisk: async (): Promise<DiskUsage | null> => DISK_BELOW_ALERT,
};
