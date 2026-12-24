import { describe, expect, it } from 'vitest';
import { galleryFolderName } from '@/server/modules/galleries/actions/create';
import { parseGalleryUploadRole } from '@/server/modules/galleries/actions/items';
import { generateGalleryPin } from '@/server/modules/galleries/actions/pin';
import { proofsAtPublish } from '@/server/modules/galleries/actions/publish';
import { datesProblemsToFields, sameInstant } from '@/server/modules/galleries/actions/shared';
import { escapeXml, watermarkTextSvg } from '@/server/modules/galleries/watermark';
import { GalleryItemKind, GalleryProofStatus } from '@/shared/enums';
import {
  defaultWatermark,
  GALLERY_MESSAGES,
  galleryPackageText,
  galleryProofHash,
  watermarkHash,
} from '@/shared/rules/galleries';
import { MEDIA_FOLDER_NAME_MAX } from '@/shared/rules/media';
import { formatBrl } from '@/shared/rules/money';

describe('galleryPackageText (convite e WhatsApp)', () => {
  it('pacote com extra, só pacote e sem pacote', () => {
    expect(
      galleryPackageText({ includedCount: 25, allowExtras: true, extraPriceCents: 4000 }),
    ).toBe(`Seu pacote inclui 25 fotos; cada extra custa ${formatBrl(4000)}.`);
    expect(
      galleryPackageText({ includedCount: 1, allowExtras: false, extraPriceCents: 4000 }),
    ).toBe('Seu pacote inclui 1 foto.');
    expect(
      galleryPackageText({ includedCount: 10, allowExtras: true, extraPriceCents: null }),
    ).toBe('Seu pacote inclui 10 fotos.');
    expect(
      galleryPackageText({ includedCount: null, allowExtras: true, extraPriceCents: 4000 }),
    ).toBeNull();
  });
});

describe('galleryProofHash (marca + "marcar as miniaturas")', () => {
  it('sem a grade é o hash da marca; com a grade, outro hash; estável', () => {
    const config = defaultWatermark('RecJota');
    expect(galleryProofHash(config, false)).toBe(watermarkHash(config));
    expect(galleryProofHash(config, true)).not.toBe(watermarkHash(config));
    expect(galleryProofHash(config, true)).toMatch(/^[0-9a-f]{64}$/);
    expect(galleryProofHash(config, true)).toBe(galleryProofHash({ ...config }, true));
  });
});

describe('proofsAtPublish (conferência das prévias ao publicar)', () => {
  const hash = 'a'.repeat(64);
  it('conta como pendente a prova de outra marca ou ainda na fila; com defeito à parte; vídeo não conta', () => {
    expect(
      proofsAtPublish(
        [
          {
            kind: GalleryItemKind.Photo,
            proofStatus: GalleryProofStatus.Ready,
            proofWatermarkHash: hash,
          },
          {
            kind: GalleryItemKind.Photo,
            proofStatus: GalleryProofStatus.Ready,
            proofWatermarkHash: 'b'.repeat(64),
          },
          {
            kind: GalleryItemKind.Photo,
            proofStatus: GalleryProofStatus.Ready,
            proofWatermarkHash: null,
          },
          {
            kind: GalleryItemKind.Photo,
            proofStatus: GalleryProofStatus.Pending,
            proofWatermarkHash: null,
          },
          {
            kind: GalleryItemKind.Photo,
            proofStatus: GalleryProofStatus.Failed,
            proofWatermarkHash: null,
          },
          {
            kind: GalleryItemKind.Video,
            proofStatus: GalleryProofStatus.Pending,
            proofWatermarkHash: null,
          },
        ],
        hash,
      ),
    ).toEqual({ pending: 3, failed: 1 });
  });
});

describe('galleryFolderName (pasta "Galerias › título")', () => {
  it('espaços repetidos viram um e o nome cabe no limite das pastas', () => {
    expect(galleryFolderName('  Sessão   consultório ')).toBe('Sessão consultório');
    const long = 'ã'.repeat(MEDIA_FOLDER_NAME_MAX + 20);
    expect(Array.from(galleryFolderName(long))).toHaveLength(MEDIA_FOLDER_NAME_MAX);
    expect(galleryFolderName('   ')).toBe('Galeria');
  });
});

describe('papel do envio com ?galeria=', () => {
  it('prova por padrão, final para as editadas, o resto é recusado', () => {
    expect(parseGalleryUploadRole(null)).toBe('proof');
    expect(parseGalleryUploadRole('')).toBe('proof');
    expect(parseGalleryUploadRole('prova')).toBe('proof');
    expect(parseGalleryUploadRole('final')).toBe('final');
    expect(parseGalleryUploadRole('editada')).toBe('final');
    expect(() => parseGalleryUploadRole('original')).toThrow(
      expect.objectContaining({ fieldErrors: { papel: [GALLERY_MESSAGES.invalidChoice] } }),
    );
  });
});

describe('PIN gerado', () => {
  it('sempre 6 números (com zeros à esquerda)', () => {
    for (let i = 0; i < 200; i++) {
      expect(generateGalleryPin()).toMatch(/^\d{6}$/);
    }
  });
});

describe('datas da galeria', () => {
  it('o problema do prazo vai para o campo do formulário; instantes iguais comparam por valor', () => {
    expect(datesProblemsToFields({ selectionDue: 'a', expiresOn: 'b' })).toEqual({
      dueLocal: 'a',
      expiresOn: 'b',
    });
    expect(sameInstant(null, null)).toBe(true);
    expect(sameInstant(new Date(0), null)).toBe(false);
    expect(sameInstant(new Date(5), new Date(5))).toBe(true);
  });
});

describe('texto da marca d’água (SVG)', () => {
  it('escapa o texto do formulário e respeita a opacidade', () => {
    expect(escapeXml(`<a href="x">&'</a>`)).toBe(
      '&lt;a href=&quot;x&quot;&gt;&amp;&apos;&lt;/a&gt;',
    );
    const { svg, width, height } = watermarkTextSvg('A & B <script>', 40, 0.25);
    expect(svg).toContain('A &amp; B &lt;script&gt;');
    expect(svg).not.toContain('<script>');
    expect(svg).toContain('fill-opacity="0.25"');
    expect(svg).toContain('stroke-opacity="0.15"');
    expect(width).toBeGreaterThan(height);
    expect(watermarkTextSvg('X', 2, 5).svg).toContain('font-size="8"');
    expect(watermarkTextSvg('X', 20, 5).svg).toContain('fill-opacity="1.00"');
  });
});
