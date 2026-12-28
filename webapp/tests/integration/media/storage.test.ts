import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { getStorage, resolveStoragePath } from '@/server/storage';
import { setupTemporaryStorage } from '../../helpers/media';

const storage = setupTemporaryStorage('rj-armazenamento-');

/**
 * Armazenamento em disco (`src/server/storage`): nada é lido, gravado,
 * movido ou apagado fora de `STORAGE_PATH`. A contenção é conferida pelo
 * caminho relativo, não por "começa com" (MIDIA-403: no Laravel uma pasta
 * irmã com o mesmo prefixo passaria).
 */
describe('armazenamento local', () => {
  it('caminhos: relativo dentro da pasta passa; `..`, absoluto de fora e pasta irmã com o mesmo prefixo são recusados (MIDIA-403)', () => {
    const root = storage.root();
    expect(resolveStoragePath('clients/1/midia/a.jpg')).toBe(
      path.join(root, 'clients/1/midia/a.jpg'),
    );
    for (const outside of [
      '../fora.jpg',
      'clients/../../fora.jpg',
      '/etc/passwd',
      `${root}-irma/a.jpg`,
      path.join(root, '..', `${path.basename(root)}x`, 'a.jpg'),
    ]) {
      expect(() => resolveStoragePath(outside), outside).toThrow(
        'Caminho de arquivo fora de STORAGE_PATH.',
      );
    }
  });

  it('mover para o armazenamento só aceita arquivo da pasta temporária; apagar o que não existe não é erro', async () => {
    const disk = getStorage();
    const root = storage.root();
    const sibling = `${root}-irma`;
    mkdirSync(sibling, { recursive: true });
    const outsideFile = path.join(sibling, 'tmp-falso.jpg');
    writeFileSync(outsideFile, 'x');
    await expect(disk.moveIn(outsideFile, 'clients/1/midia/x.jpg')).rejects.toThrow(
      'Só arquivos da pasta temporária podem ser movidos para o armazenamento.',
    );
    expect(existsSync(outsideFile)).toBe(true);

    const temporary = await disk.temporaryPath('../envio', 'part');
    expect(path.dirname(temporary)).toBe(path.join(root, 'tmp'));
    expect(path.basename(temporary)).toMatch(/^envio-[0-9A-HJKMNP-TV-Z]{26}\.part$/);
    writeFileSync(temporary, 'conteúdo');
    await disk.moveIn(temporary, 'clients/1/midia/movido.jpg');
    expect(await disk.stat('clients/1/midia/movido.jpg')).toMatchObject({
      size: Buffer.byteLength('conteúdo'),
    });
    expect(existsSync(temporary)).toBe(false);

    await disk.delete('clients/1/midia/inexistente.jpg');
    await disk.delete(null);
    expect(await disk.stat('clients/1/midia/inexistente.jpg')).toBeNull();
  });

  it('gravação atômica e leitura de um intervalo de bytes', async () => {
    const disk = getStorage();
    await disk.write('clients/2/derivados/a-thumb.webp', Buffer.from('0123456789'));
    const chunks: Buffer[] = [];
    for await (const chunk of disk.createReadStream('clients/2/derivados/a-thumb.webp', {
      start: 2,
      end: 5,
    })) {
      chunks.push(chunk as Buffer);
    }
    expect(Buffer.concat(chunks).toString()).toBe('2345');
  });
});
