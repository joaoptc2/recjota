import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { InstagramPreview } from '@/components/posts/instagram-preview';
import { PostComposer } from '@/components/posts/post-composer';
import type { ComposerData, ComposerMedia } from '@/shared/posts-view';
import { PLATFORM_LIMITS } from '@/shared/rules/limits';

/** Resposta do "Salvar rascunho" que o `useActionState` devolve na renderização (null = nenhuma). */
const action = vi.hoisted(() => ({ state: null as unknown }));

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  return {
    ...actual,
    useActionState: (_action: unknown, initial: unknown) => [
      action.state ?? initial,
      () => undefined,
      false,
    ],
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
    permissions: {
      canSchedule: true,
      canRequestApproval: true,
      canUploadMedia: true,
      canConnectInstagram: true,
    },
    removedMediaCount: 0,
    instagramEnabled: true,
    cloud: null,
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
            lockVersion: 9,
            scheduledAtIso: null,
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
    // O token de concorrência que a tela recebeu vai em cada salvamento (B-06 a B-08).
    expect(html).toContain('name="expectedLockVersion" value="9"');
  });
});

describe('composer com a publicação automática desligada (Fase 1, o organizador; ARQUITETURA §34)', () => {
  it('sem "Conta", sem o aviso de conta do Instagram e sem "Publicar também em"; "Data planejada" no lugar de "Agendar para"; a conta gravada segue em campo oculto', () => {
    const html = text(
      <PostComposer
        data={data({
          instagramEnabled: false,
          accounts: [ACCOUNT, { ...ACCOUNT, ulid: '01JCONTA000000000000000001', handle: '@outra' }],
        })}
      />,
    );
    expect(html).toContain('>Data planejada</label>');
    expect(html).not.toContain('Agendar para');
    expect(html).toContain('aria-label="Data planejada e campanha"');
    expect(html).toContain('aria-label="Tipo"');
    expect(html).not.toContain('id="post-account"');
    expect(html).toContain(
      '<input type="hidden" name="socialAccount" value="01JCONTA000000000000000000"/>',
    );
    expect(html).not.toContain('Publicar também em');
    expect(html).not.toContain('Instagram conectada');
  });

  it('cliente sem conta nenhuma: nada de bloqueio de conta, e o Story em conta Creator não é bloqueio (quem posta é a equipe)', () => {
    const noAccount = text(
      <PostComposer
        data={data({
          instagramEnabled: false,
          accounts: [],
          initial: {
            ...data().initial,
            socialAccount: '',
            media: [media('FOTO')],
          },
        })}
      />,
    );
    expect(noAccount).not.toContain('Resolva antes de enviar para aprovação');
    expect(noAccount).not.toContain('composer-no-account');
    const creatorStory = text(
      <PostComposer
        data={data({
          instagramEnabled: false,
          initial: {
            ...data().initial,
            type: 'story',
            media: [media('VERTICAL', { width: 1080, height: 1920 })],
          },
          accounts: [{ ...ACCOUNT, accountType: 'creator', label: '@acme · Creator' }],
        })}
      />,
    );
    expect(creatorStory).not.toContain('Stories por API exigem conta Business');
  });

  it('criador: a explicação fala da data planejada', () => {
    const html = text(
      <PostComposer
        data={data({
          instagramEnabled: false,
          permissions: { ...data().permissions, canSchedule: false },
        })}
      />,
    );
    expect(html).toContain(
      'Seu papel não define a data planejada: um gestor define a data do post.',
    );
  });
});

describe('retorno do "Salvar rascunho" junto dos botões (POSTS-073, POSTS-331, POSTS-332)', () => {
  const POST = {
    ulid: '01JPOST0000000000000000000',
    status: 'draft',
    statusLabel: 'Rascunho',
    statusClasses: '',
    approvalStatus: 'pending',
    approvalLabel: 'Pendente',
    approvalClasses: '',
    version: 2,
    lockVersion: 5,
    scheduledAtIso: null,
  } as const;

  /** Posição no HTML: o retorno fica depois dos campos e logo antes do botão. */
  function positions(html: string) {
    return {
      feedback: html.indexOf('data-testid="save-feedback"'),
      lastField: html.indexOf('Agendar para'),
      button: html.indexOf('>Salvar rascunho<'),
    };
  }

  it('edição simultânea (409): a explicação aparece junto do botão, não no topo do formulário', () => {
    action.state = {
      ok: false,
      message:
        'Este post mudou depois que esta tela abriu, em outra aba, por outra pessoa, por um envio para aprovação ou por uma decisão do cliente (agora está na versão 3). Recarregue a página.',
      errors: {},
      status: 409,
    };
    try {
      const html = text(<PostComposer data={data({ post: POST })} />);
      const at = positions(html);
      expect(at.feedback).toBeGreaterThan(at.lastField);
      expect(at.button).toBeGreaterThan(at.feedback);
      expect(html.indexOf('mudou depois que esta tela abriu')).toBeGreaterThan(at.feedback);
      expect(html.indexOf('mudou depois que esta tela abriu')).toBeLessThan(at.button);
      // Uma vez só (não há mais o alerta no topo do formulário).
      expect(html.split('mudou depois que esta tela abriu')).toHaveLength(2);
      expect(html).toContain('id="post-save-feedback"');
      expect(html).toMatch(/id="post-save-feedback" tabindex="-1" aria-live="polite"/);
    } finally {
      action.state = null;
    }
  });

  it('sucesso: "Rascunho salvo." junto do botão; erro de campo: o resumo com a lista junto do botão e o erro abaixo do campo', () => {
    try {
      action.state = { ok: true, message: 'Rascunho salvo.', data: undefined };
      const saved = text(<PostComposer data={data({ post: POST })} />);
      const at = positions(saved);
      expect(saved.indexOf('Rascunho salvo.')).toBeGreaterThan(at.feedback);
      expect(saved.indexOf('Rascunho salvo.')).toBeLessThan(at.button);

      action.state = {
        ok: false,
        message: 'Alguns campos precisam de correção. Revise os campos destacados e tente de novo.',
        errors: { media: ['A mídia "foto.png" foi excluída da biblioteca. Remova-a do post.'] },
        status: 422,
      };
      const invalid = text(<PostComposer data={data({ post: POST })} />);
      const field = invalid.indexOf('data-testid="media-error"');
      const where = positions(invalid);
      expect(field).toBeGreaterThan(-1);
      expect(field).toBeLessThan(where.feedback);
      expect(invalid).toContain(
        'O rascunho não foi salvo. Corrija o que está indicado e tente de novo:',
      );
      expect(invalid.lastIndexOf('foi excluída da biblioteca')).toBeGreaterThan(where.feedback);
      expect(invalid.lastIndexOf('foi excluída da biblioteca')).toBeLessThan(where.button);
    } finally {
      action.state = null;
    }
  });

  it('mensagens com nome de arquivo sem espaço quebram: indicador do salvamento automático, erro da mídia e dos campos', () => {
    action.state = {
      ok: false,
      message: 'Alguns campos precisam de correção.',
      errors: { media: ['A mídia "x" foi excluída.'], caption: ['legenda'] },
      status: 422,
    };
    try {
      const html = text(<PostComposer data={data({ post: POST })} />);
      expect(html).toMatch(
        /class="[^"]*min-w-0[^"]*\[overflow-wrap:anywhere\][^"]*" aria-live="polite" data-testid="autosave-status"/,
      );
      expect(html).toMatch(
        /class="[^"]*\[overflow-wrap:anywhere\][^"]*" role="alert" data-testid="media-error"/,
      );
      expect(html).toMatch(/<p id="post-caption-erro" class="[^"]*\[overflow-wrap:anywhere\]/);
    } finally {
      action.state = null;
    }
  });
});

describe('preview "Como vai aparecer" (POSTS-180 a POSTS-183, POSTS-346)', () => {
  const caption = `${'a'.repeat(130)} fim`;

  it('contadores acima do limite: rose-600 no claro e rose-400 no escuro (rose-600 sobre slate-900 dava 3,94:1; B-27)', () => {
    const tags = Array.from(
      { length: PLATFORM_LIMITS.hashtagsMax + 1 },
      (_, index) => `#t${index}`,
    ).join(' ');
    const mentions = Array.from(
      { length: PLATFORM_LIMITS.mentionsMax + 1 },
      (_, index) => `@m${index}`,
    ).join(' ');
    const caption = `${tags} ${mentions} ${'a'.repeat(2300)}`;
    const html = text(<PostComposer data={data({ initial: { ...data().initial, caption } })} />);
    for (const label of ['caracteres', 'hashtags', 'menções']) {
      const pattern = new RegExp(`<span class="([^"]*)">\\d+/\\d+ ${label}</span>`);
      const classes = pattern.exec(html)?.[1]?.split(/\s+/) ?? [];
      expect(classes, label).toContain('text-rose-600');
      expect(classes, label).toContain('dark:text-rose-400');
    }
  });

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
    // "… mais" legível: slate-500 sobre o branco do preview no claro (slate-400 dava 2,63:1; B-27).
    expect(html).toContain('<span class="text-slate-500 dark:text-slate-400"> … mais</span>');
    expect(html).toContain('aria-label="Próximo item do carrossel"');
  });

  it('feed sem mídia diz "sem mídia"; sem conta, "suaconta"', () => {
    const html = text(
      <InstagramPreview type="feed_image" account={null} media={[]} caption="Oi" />,
    );
    expect(html).toContain('sem mídia');
    // Sobre o slate-100 da moldura: slate-600 no claro (slate-500 dava 4,35:1; B-27).
    expect(html).toMatch(/text-slate-600 dark:text-slate-400">sem mídia</);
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

describe('"Enviar para aprovação" no composer (POSTS-075, POSTS-308)', () => {
  const READY = {
    ...data().initial,
    caption: 'Legenda pronta',
    media: [media('PRONTA', { width: 1080, height: 1350 })],
  };
  const button = (html: string) =>
    html.match(/<button[^>]*data-testid="send-for-approval"[^>]*>[^<]*<\/button>/)?.[0] ?? '';

  it('sem bloqueios: o botão envia pelo formAction, com a nota de que salva antes', () => {
    const html = text(<PostComposer data={data({ initial: READY })} />);
    const send = button(html);
    expect(send).toContain('type="submit"');
    expect(send).not.toContain('aria-disabled');
    expect(send).not.toContain('disabled=""');
    expect(send).toContain('aria-describedby="post-send-note"');
    expect(html).toContain('O envio para aprovação salva o que está na tela antes de enviar');
    expect(html).not.toContain('próxima etapa');
  });

  it('com bloqueios: indisponível mas focável, apontando para a lista', () => {
    const html = text(<PostComposer data={data()} />);
    const send = button(html);
    expect(send).toContain('aria-disabled="true"');
    expect(send).not.toContain('disabled=""');
    expect(html).toContain('O envio para aprovação fica liberado quando a lista');
  });

  it('criador: indisponível, com a explicação do papel (APROVACAO-046)', () => {
    const html = text(
      <PostComposer
        data={data({
          initial: READY,
          permissions: {
            canSchedule: true,
            canRequestApproval: false,
            canUploadMedia: true,
            canConnectInstagram: true,
          },
        })}
      />,
    );
    expect(button(html)).toContain('aria-disabled="true"');
    expect(html).toContain(
      'Seu papel não envia posts para aprovação: quando estiver pronto, avise um gestor.',
    );
  });

  it('post aguardando o cliente: avisa que alterar invalida os links e leva a situação em campo oculto', () => {
    const html = text(
      <PostComposer
        data={data({
          initial: READY,
          post: {
            ulid: '01JPOST0000000000000000000',
            status: 'awaiting_client',
            statusLabel: 'Aguardando cliente',
            statusClasses: '',
            approvalStatus: 'pending',
            approvalLabel: 'Pendente',
            approvalClasses: '',
            version: 3,
            lockVersion: 7,
            scheduledAtIso: null,
          },
        })}
      />,
    );
    expect(html).toContain('Este post está aguardando o cliente.');
    expect(html).toContain('invalida os links de aprovação já enviados');
    expect(html).toContain('name="expectedStatus" value="awaiting_client"');
  });
});
