import { describe, expect, it } from 'vitest';
import { publicPageMetadata } from '@/server/lib/public-page';

/** Páginas abertas por token (ESPEC-FASES-2-4 A.4): sem índice, sem referer, título genérico. */
describe('publicPageMetadata', () => {
  it('título absoluto (sem o modelo do layout), noindex/nofollow e no-referrer, nada mais', () => {
    expect(publicPageMetadata({ title: 'Suas fotos · RecJota' })).toEqual({
      title: { absolute: 'Suas fotos · RecJota' },
      robots: { index: false, follow: false },
      referrer: 'no-referrer',
    });
  });

  it('sem descrição nem imagem de prévia (o WhatsApp mostra só o título)', () => {
    const metadata = publicPageMetadata({ title: 'Galeria não encontrada' });
    expect(metadata.description).toBeUndefined();
    expect(metadata.openGraph).toBeUndefined();
  });
});
