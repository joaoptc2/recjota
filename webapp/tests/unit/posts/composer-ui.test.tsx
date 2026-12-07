import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { InstagramPreview } from '@/components/posts/instagram-preview';
import { PostComposer } from '@/components/posts/post-composer';
import type { ComposerData, ComposerMedia } from '@/shared/posts-view';

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  return {
    ...actual,
    useActionState: (_action: unknown, initial: unknown) => [initial, () => undefined, false],
  };
});

/**
 * O composer e o preview renderizados (o HTML que chega antes do
 * JavaScript): layout, bloqueios e avisos, Story, criador e o preview por
 * tipo (POSTS-169, POSTS-170, POSTS-180 a POSTS-183, POSTS-250, POSTS-346,
 * POSTS-347).
 */

function media(ulid: string, overrides: Partial<ComposerMedia> = {}): ComposerMedia {
  return {
    ulid,
    filename: `${ulid}.jpg`,
    mimeType: 'image/jpeg',
    sizeBytes: 1_000_000,
    width: 1080,
    height: 1350,
    durationMs: null,
    isVideo: false,
    thumbUrl: `/api/midia/${ulid}/miniatura`,
    processingStatus: 'ready',
    dimensionsLabel: '1080×1350',
    durationLabel: null,
    ...overrides,
  };
}

const ACCOUNT: ComposerData['accounts'][number] = {
  ulid: '01JCONTA000000000000000000',
  label: '@acme · Business',
  handle: '@acme',
  username: 'acme',
  displayName: 'Acme',
  accountType: 'business',
  connectionStatus: 'connected',
};

function data(overrides: Partial<ComposerData> = {}): ComposerData {
  return {
    client: { ulid: '01JCLIENTE0000000000000000', name: 'Acme', timeZone: 'America/Sao_Paulo' },
    post: null,
    initial: {
      type: 'feed_image',
      caption: '',
      firstComment: '',
      socialAccount: '01JCONTA000000000000000000',
      campaign: '',
      scheduledAt: '',
      media: [],
    },
    accounts: [
      {
        ulid: '01JCONTA000000000000000000',
        label: '@acme · Business',
        handle: '@acme',
        username: 'acme',
        displayName: 'Acme',
        accountType: 'business',
        connectionStatus: 'connected',
      },
    ],
    campaigns: [],
    hashtagSets: [],
    bestHours: {},
    permissions: { canSchedule: true, canRequestApproval: true, canUploadMedia: true },
    removedMediaCount: 0,
    ...overrides,
  };
}

const text = (element: Parameters<typeof renderToStaticMarkup>[0]) =>
  renderToStaticMarkup(element).replaceAll('<!-- -->', '');

describe('composer renderizado', () => {
  it('duas colunas a partir de 1024 px com o preview fixo; bloqueios no topo e avisos como alerta (POSTS-169, POSTS-170)', () => {
    const html = text(
      <PostComposer
        data={data({
          initial: {
            ...data().initial,
            type: 'story',
            media: [media('QUADRADA', { width: 1080, height: 1080 })],
          },
          accounts: [{ ...ACCOUNT, accountType: 'creator', label: '@acme · Creator' }],
        })}
      />,
    );
    expect(html).toContain('lg:grid-cols-[minmax(0,1fr)_380px]');
    expect(html).toContain('lg:sticky');
    expect(html).toContain('Resolva antes de enviar para aprovação');
    expect(html).toContain('· Stories por API exigem conta Business. Esta conta é Creator.');
    expect(html).toContain('QUADRADA.jpg: Stories ficam melhores em 9:16; esta mídia está em 1:1.');
    expect(html).toContain('role="status"');
  });

  it('Story: nota da legenda e o primeiro comentário guardado em campo oculto (POSTS-250, POSTS-347)', () => {
    const html = text(
      <PostComposer
        data={data({
          initial: { ...data().initial, type: 'story', firstComment: 'Texto de antes' },
        })}
      />,
    );
    expect(html).toContain('Stories não levam legenda na publicação');
    expect(html).toContain('<input type="hidden" name="firstComment" value="Texto de antes"/>');
    expect(html).not.toContain('Publicado logo após o post');
  });

  it('post em edição: situação, versão e o aviso de aprovado; sem "Publicar também em" (POSTS-344)', () => {
    const html = text(
      <PostComposer
        data={data({
          post: {
            ulid: '01JPOST0000000000000000000',
            status: 'scheduled',
            statusLabel: 'Agendado',
            statusClasses: '',
            approvalStatus: 'approved',
            approvalLabel: 'Aprovado',
            approvalClasses: '',
            version: 4,
          },
          accounts: [ACCOUNT, { ...ACCOUNT, ulid: '01JCONTA000000000000000001', handle: '@outra' }],
        })}
      />,
    );
    expect(html).toContain('Agendado');
    expect(html).toContain('versão 4');
    expect(html).toContain('Este post já foi aprovado.');
    expect(html).not.toContain('Publicar também em');
    expect(html).toContain('name="expectedVersion" value="4"');
  });
});

describe('preview "Como vai aparecer" (POSTS-180 a POSTS-183, POSTS-346)', () => {
  const caption = `${'a'.repeat(130)} fim`;

  it('feed: usuário sem "@", primeira mídia, "1/3", corte em 125 com "… mais"', () => {
    const html = text(
      <InstagramPreview
        type="carousel"
        account={{ username: 'acme', displayName: 'Acme' }}
        media={[media('A'), media('B'), media('C')]}
        caption={caption}
      />,
    );
    expect(html).toContain('data-kind="feed"');
    expect(html).toContain('>acme<');
    expect(html).toContain('/api/midia/A/miniatura');
    expect(html).toContain('1/3');
    expect(html).toContain(` ${'a'.repeat(125)}<`);
    expect(html).toContain('… mais');
    expect(html).toContain('aria-label="Próximo item do carrossel"');
  });

  it('feed sem mídia diz "sem mídia"; sem conta, "suaconta"', () => {
    const html = text(
      <InstagramPreview type="feed_image" account={null} media={[]} caption="Oi" />,
    );
    expect(html).toContain('sem mídia');
    expect(html).toContain('suaconta');
    expect(html).not.toContain('… mais');
  });

  it('Story: moldura 9:16 e "Stories não têm legenda."; Reel e Vídeo no feed: 9:16 com a legenda', () => {
    const story = text(
      <InstagramPreview
        type="story"
        account={{ username: 'acme', displayName: null }}
        media={[]}
        caption="Oi"
      />,
    );
    expect(story).toContain('data-kind="story"');
    expect(story).toContain('aspect-[9/16]');
    expect(story).toContain('Stories não têm legenda.');
    const reel = text(
      <InstagramPreview
        type="reel"
        account={{ username: 'acme', displayName: null }}
        media={[]}
        caption="Legenda do reel"
      />,
    );
    expect(reel).toContain('data-kind="reel"');
    expect(reel).toContain('Legenda do reel');
    expect(reel).toContain('sem mídia');
    const feedVideo = text(
      <InstagramPreview
        type="feed_video"
        account={null}
        media={[media('V', { isVideo: true })]}
        caption="x"
      />,
    );
    expect(feedVideo).toContain('data-kind="reel"');
    expect(feedVideo).toContain('Vídeo no feed é publicado como Reel.');
  });
});
