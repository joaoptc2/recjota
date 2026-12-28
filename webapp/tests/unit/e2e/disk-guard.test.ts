import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { e2eDiskProblem, freeBytesAt } from '../../e2e/disk-guard';
import { E2E_GALLERY_ZIP_DISK_RESERVE_BYTES, E2E_MIN_FREE_BYTES } from '../../e2e/run-env';

/**
 * Disco livre antes do e2e (achado FINAL-02): o `globalSetup` do Playwright para a suíte com a
 * mensagem de quanto liberar e onde, em vez de deixar os specs do .zip falharem um por um com "O
 * servidor está sem espaço…".
 */

const MiB = 1024 ** 2;

describe('reserva do .zip e espaço mínimo do e2e', () => {
  it('64 MiB de reserva (não os 5 GiB de produção) e o mínimo cobre a reserva com folga', () => {
    expect(E2E_GALLERY_ZIP_DISK_RESERVE_BYTES).toBe(64 * MiB);
    expect(E2E_MIN_FREE_BYTES).toBe(320 * MiB);
  });
});

describe('e2eDiskProblem: para o e2e sem espaço, dizendo quanto liberar e onde', () => {
  it('com o mínimo (ou mais) livre, segue', () => {
    expect(
      e2eDiskProblem({ path: '/x', freeBytes: 320 * MiB, minFreeBytes: 320 * MiB }),
    ).toBeNull();
    expect(
      e2eDiskProblem({ path: '/x', freeBytes: 50 * 1024 * MiB, minFreeBytes: 320 * MiB }),
    ).toBeNull();
  });

  it('abaixo do mínimo, a mensagem diz o caminho, o que tem, o que precisa e quanto liberar', () => {
    const problem = e2eDiskProblem({
      path: '/srv/webapp/.tmp/e2e-storage-4410',
      freeBytes: 100 * MiB,
      minFreeBytes: 320 * MiB,
    });
    expect(problem).toBe(
      [
        'Disco sem espaço para o e2e: o volume de /srv/webapp/.tmp/e2e-storage-4410 tem 100 MB livres e a suíte precisa de pelo menos 320 MB (a reserva do .zip das galerias no e2e mais folga para os arquivos que os testes gravam).',
        'Libere pelo menos 220 MB nesse disco (por exemplo, apague as pastas .tmp/e2e-storage-*, .tmp/e2e-backups-* e test-results-* de execuções antigas, em webapp/) e rode de novo.',
      ].join('\n'),
    );
    expect(
      e2eDiskProblem({ path: '/x', freeBytes: 320 * MiB - 1, minFreeBytes: 320 * MiB }),
    ).toContain('Libere pelo menos 1 byte');
  });
});

describe('freeBytesAt: o espaço do volume, mesmo antes de a pasta existir', () => {
  let dir: string | undefined;

  afterEach(async () => {
    if (dir !== undefined) {
      await rm(dir, { recursive: true, force: true });
      dir = undefined;
    }
  });

  it('pasta que ainda não existe usa a pasta acima mais próxima (o mesmo volume)', async () => {
    dir = await mkdtemp(join(tmpdir(), 'rj-disk-guard-'));
    const here = await freeBytesAt(dir);
    expect(here).toBeGreaterThan(0);
    const missing = await freeBytesAt(join(dir, 'ainda', 'nao', 'existe'));
    // O mesmo volume: o espaço livre só pode ter mudado por outra gravação na máquina.
    expect(Math.abs(missing - here)).toBeLessThan(512 * MiB);
  });
});
