import { describe, expect, it } from 'vitest';
import { parseEnv } from '@/server/lib/env';
import { startsDownload } from '@/server/modules/galleries/delivery';
import { zipDiskReserveBytes } from '@/server/modules/galleries/downloads';
import { weakEntityTag } from '@/server/modules/galleries/http';
import {
  formatFileSize,
  GALLERY_LIMITS,
  GALLERY_MESSAGES,
  galleryDeliverySource,
  galleryFirstName,
  zipHasRoom,
  zipRequiredFreeBytes,
} from '@/shared/rules/galleries';
import { gallerySubmittedPush } from '@/shared/rules/push';
import { retryZipResolvedMessage } from '@/shared/rules/system-health';
import { submitSelectionSchema } from '@/shared/schemas/galleries';

/** Lógica pura dos passos G5 e G6 (ESPEC-FASES-2-4, B.4, B.8, D.2 e F.6). */

describe('startsDownload: o que conta como um download (limite e evento)', () => {
  it('GET sem Range, com Range vazio ou começando do byte 0 conta; HEAD e continuação não', () => {
    expect(startsDownload('GET', null)).toBe(true);
    expect(startsDownload('get', '  ')).toBe(true);
    expect(startsDownload('GET', 'bytes=0-')).toBe(true);
    expect(startsDownload('GET', 'BYTES=0-1023')).toBe(true);
    expect(startsDownload('GET', ' bytes=0-499 ')).toBe(true);
    expect(startsDownload('GET', 'bytes=1024-')).toBe(false);
    expect(startsDownload('GET', 'bytes=500-999')).toBe(false);
    expect(startsDownload('HEAD', null)).toBe(false);
    expect(startsDownload('head', 'bytes=0-')).toBe(false);
  });
});

describe('weakEntityTag: ETag fraca da prévia (tamanho + data em hexadecimal)', () => {
  it('muda quando o arquivo muda e é igual para o mesmo arquivo', () => {
    const modifiedAt = new Date('2026-03-10T12:00:00.000Z');
    const tag = weakEntityTag({ size: 4096, modifiedAt });
    expect(tag).toBe(`W/"1000-${modifiedAt.getTime().toString(16)}"`);
    expect(weakEntityTag({ size: 4096, modifiedAt: new Date(modifiedAt) })).toBe(tag);
    expect(weakEntityTag({ size: 4097, modifiedAt })).not.toBe(tag);
    expect(weakEntityTag({ size: 4096, modifiedAt: new Date(modifiedAt.getTime() + 1) })).not.toBe(
      tag,
    );
  });
});

describe('galleryFirstName: o nome que a galeria usa para falar com a pessoa', () => {
  it('primeira palavra; abreviação com ponto leva a seguinte; vazio vira null', () => {
    expect(galleryFirstName('Ana Paula Souza')).toBe('Ana');
    expect(galleryFirstName('  Marcos   ')).toBe('Marcos');
    expect(galleryFirstName('Dr. Pedro Lima')).toBe('Dr. Pedro');
    expect(galleryFirstName('Sr.')).toBe('Sr.');
    expect(galleryFirstName('   ')).toBeNull();
    expect(galleryFirstName('')).toBeNull();
    expect(galleryFirstName(null)).toBeNull();
    expect(galleryFirstName(undefined)).toBeNull();
  });
});

describe('formatFileSize: tamanho do .zip e dos arquivos em pt-BR', () => {
  it('bytes inteiros, uma casa abaixo de 10 e vírgula decimal', () => {
    expect(formatFileSize(0)).toBe('0 bytes');
    expect(formatFileSize(1)).toBe('1 byte');
    expect(formatFileSize(1023)).toBe('1023 bytes');
    expect(formatFileSize(1024)).toBe('1 KB');
    expect(formatFileSize(1536)).toBe('1,5 KB');
    expect(formatFileSize(10 * 1024 * 1024 + 300_000)).toBe('10 MB');
    expect(formatFileSize(Math.round(2.34 * 1024 ** 3))).toBe('2,3 GB');
    expect(formatFileSize(8 * 1024 ** 3)).toBe('8 GB');
    expect(formatFileSize(3 * 1024 ** 5)).toBe('3072 TB');
    expect(formatFileSize(-5)).toBe('0 bytes');
  });
});

describe('submitSelectionSchema: pacote e preço que a pessoa viu (B.4)', () => {
  it('ausente fica de fora; vazio ou null é "sem limite"; número em texto vira número', () => {
    expect(
      submitSelectionSchema.parse({ expectedSelectionVersion: '1' }).expectedIncludedCount,
    ).toBeUndefined();
    expect(
      submitSelectionSchema.parse({
        expectedSelectionVersion: '1',
        expectedIncludedCount: '25',
        expectedExtraPriceCents: ' 4000 ',
      }),
    ).toMatchObject({ expectedIncludedCount: 25, expectedExtraPriceCents: 4000 });
    expect(
      submitSelectionSchema.parse({
        expectedSelectionVersion: '1',
        expectedIncludedCount: '',
        expectedExtraPriceCents: null,
      }),
    ).toMatchObject({ expectedIncludedCount: null, expectedExtraPriceCents: null });
    expect(
      submitSelectionSchema.parse({ expectedSelectionVersion: 1, expectedIncludedCount: 0 })
        .expectedIncludedCount,
    ).toBe(0);
  });

  it('valor torto (negativo, decimal, texto, grande demais) diz que a página ficou velha', () => {
    for (const bad of ['-1', '2.5', 'vinte', '1e3', '9999999999999']) {
      const result = submitSelectionSchema.safeParse({
        expectedSelectionVersion: '1',
        expectedIncludedCount: bad,
      });
      expect(result.success, bad).toBe(false);
      expect(result.error?.issues[0]?.message, bad).toMatch(/mudou|atualize|recarregue/i);
    }
  });
});

describe('gallerySubmittedPush: aviso à agência quando a escolha chega', () => {
  it('título com o cliente, contagem no singular/plural, link da aba Escolha e tag por rodada', () => {
    const one = gallerySubmittedPush({
      clientName: 'Padaria Sol',
      galleryTitle: 'Sessão de março',
      galleryUlid: '01HZX3V4Q8G9W2K5M7N6P1R2S3',
      round: 2,
      itemCount: 1,
    });
    expect(one.title).toBe('Escolha recebida — Padaria Sol');
    expect(one.body).toBe(
      '1 foto em "Sessão de março". Abra para copiar os nomes e preparar a entrega.',
    );
    expect(one.url).toContain('01HZX3V4Q8G9W2K5M7N6P1R2S3');
    expect(one.url).toContain('escolha');
    expect(one.tag).toBe('galeria-01HZX3V4Q8G9W2K5M7N6P1R2S3-r2');
    const many = gallerySubmittedPush({
      clientName: 'Padaria Sol',
      galleryTitle: 'Sessão de março',
      galleryUlid: '01HZX3V4Q8G9W2K5M7N6P1R2S3',
      round: 3,
      itemCount: 27,
    });
    expect(many.body.startsWith('27 fotos em')).toBe(true);
    expect(many.tag).not.toBe(one.tag);
  });
});

describe('retryZipResolvedMessage: Tentar de novo de um .zip que já não vale', () => {
  it('diz o que houve e o que fazer, com o job e a fila', () => {
    const text = retryZipResolvedMessage('build-gallery-zip', 'deliveries', '42');
    expect(text).toContain('build-gallery-zip (42)');
    expect(text).toContain('fila deliveries');
    expect(text).toContain('Baixar todas');
  });
});

describe('galleryDeliverySource: o que sai no download e no .zip (revisão G13-03)', () => {
  it('editada válida vence; sem ela, o link do master; sem os dois, o original', () => {
    expect(galleryDeliverySource({ hasValidFinal: true, externalFinalUrl: null })).toBe('final');
    expect(
      galleryDeliverySource({ hasValidFinal: true, externalFinalUrl: 'https://x.test/m.mov' }),
    ).toBe('final');
    expect(
      galleryDeliverySource({ hasValidFinal: false, externalFinalUrl: 'https://x.test/m.mov' }),
    ).toBe('link');
    expect(galleryDeliverySource({ hasValidFinal: false, externalFinalUrl: null })).toBe(
      'original',
    );
  });
});

describe('textos do .zip para o cliente: o que aconteceu e o que fazer (revisão G13-10)', () => {
  it('nada liberado diz que a agência avisa; a agência é mandada à aba Entrega', () => {
    expect(GALLERY_MESSAGES.zipNothingReleased('Agência Sol')).toBe(
      'Ainda não há fotos liberadas para baixar. A Agência Sol avisa quando as fotos forem liberadas.',
    );
    expect(GALLERY_MESSAGES.zipNothingReleasedAgency).toContain('aba Entrega');
  });

  it('conflito do "Baixar todas" não usa o texto da agência ("enquanto você decidia")', () => {
    expect(GALLERY_MESSAGES.zipChanged).toBe(
      'As fotos liberadas acabaram de mudar. Toque em "Baixar todas" de novo.',
    );
    expect(GALLERY_MESSAGES.zipChanged).not.toContain('decidia');
    expect(GALLERY_MESSAGES.zipChangedAgency).toContain('"Preparar .zip"');
  });

  it('vídeos pelo link: singular e plural, com o próximo passo', () => {
    expect(GALLERY_MESSAGES.zipLinksNotice(1)).toBe(
      '1 vídeo vem pelo link do arquivo original e não entra no .zip: toque em Baixar no próprio vídeo.',
    );
    expect(GALLERY_MESSAGES.zipLinksNotice(2)).toContain('2 vídeos vêm');
    expect(GALLERY_MESSAGES.zipLinksNotice(2)).toContain('não entram');
    expect(GALLERY_MESSAGES.zipOnlyLinks).toContain('Toque em Baixar');
  });
});

describe('disco livre que o .zip exige (F.5.2): estimativa × 1,1 + reserva', () => {
  const GiB = 1024 ** 3;
  const MiB = 1024 ** 2;

  it('a reserva padrão é a de produção, 5 GiB; com outra reserva (o e2e) a conta é a mesma', () => {
    expect(GALLERY_LIMITS.zipDiskReserveBytes).toBe(5 * GiB);
    expect(zipRequiredFreeBytes(0)).toBe(5 * GiB);
    expect(zipRequiredFreeBytes(1000)).toBe(1100 + 5 * GiB);
    expect(zipRequiredFreeBytes(2 * GiB)).toBeCloseTo(2.2 * GiB + 5 * GiB, 0);
    expect(zipRequiredFreeBytes(1000, 64 * MiB)).toBe(1100 + 64 * MiB);
    expect(zipRequiredFreeBytes(1000, 0)).toBe(1100);
  });

  it('fronteira exata: livre igual ao exigido aceita; um byte a menos recusa (FINAL-02)', () => {
    // Estimativas que deixam a conta inteira (0 × 1,1 = 0; 10 × 1,1 = 11 e 1000 × 1,1 = 1100, exatos
    // em ponto flutuante): com a conta fracionária a fronteira cai entre dois inteiros e trocar o
    // `>=` por `>` (o `free <= required` no pedido) não mudaria nenhum resultado.
    const cases: Array<[estimated: number, reserve: number]> = [
      [0, 5 * GiB],
      [10, 5 * GiB],
      [0, 64 * MiB],
      [10, 64 * MiB],
      [1000, 0],
    ];
    for (const [estimated, reserve] of cases) {
      const required = zipRequiredFreeBytes(estimated, reserve);
      expect(Number.isInteger(required), `${estimated} × 1,1 + ${reserve}`).toBe(true);
      expect(zipHasRoom(required, estimated, reserve), `livre = ${required}`).toBe(true);
      expect(zipHasRoom(required + 1, estimated, reserve)).toBe(true);
      expect(zipHasRoom(required - 1, estimated, reserve), `livre = ${required - 1}`).toBe(false);
    }
    // Sem reserva informada vale a de produção (5 GiB).
    expect(zipHasRoom(5 * GiB, 0)).toBe(true);
    expect(zipHasRoom(5 * GiB - 1, 0)).toBe(false);
    expect(zipHasRoom(5 * GiB + 11, 10)).toBe(true);
    expect(zipHasRoom(5 * GiB + 10, 10)).toBe(false);
  });

  it('produção de verdade fica nos 5 GiB; só o servidor do e2e (loopback) troca a reserva', () => {
    const production = {
      NODE_ENV: 'production',
      APP_KEY: Buffer.alloc(32, 1).toString('base64'),
    };
    expect(
      zipDiskReserveBytes(parseEnv({ ...production, APP_URL: 'https://app.agencia.com.br' })),
    ).toBe(5 * GiB);
    expect(
      zipDiskReserveBytes(
        parseEnv({
          ...production,
          APP_URL: 'http://localhost:4410',
          E2E_GALLERY_ZIP_DISK_RESERVE_BYTES: String(64 * MiB),
        }),
      ),
    ).toBe(64 * MiB);
    expect(zipDiskReserveBytes(parseEnv({}))).toBe(5 * GiB);
    expect(zipDiskReserveBytes({ E2E_GALLERY_ZIP_DISK_RESERVE_BYTES: 0 })).toBe(0);
  });
});
