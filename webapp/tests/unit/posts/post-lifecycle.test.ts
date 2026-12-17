import { describe, expect, it } from 'vitest';
import { ApprovalStatus, PostStatus, PostType } from '@/shared/enums';
import {
  CONTAINER_TTL_HOURS,
  cannotRescheduleMessage,
  hasPublishAttemptsLeft,
  hasUsableContainer,
  idempotencyKey,
  isApprovedVersionCurrent,
  isLocked,
  LOCK_TTL_MINUTES,
  MAX_PUBLISH_ATTEMPTS,
  type PostContent,
  relevantContentKey,
  requiresApproval,
  rescheduleSummary,
  returnsToClientOnEdit,
  VERSION_SUMMARIES,
  versionSnapshot,
} from '@/shared/rules/post-lifecycle';

/** Invariantes do model `Post` do Laravel (POSTS-028 a POSTS-032) e textos das versões. */

const NOW = new Date('2026-05-10T12:00:00Z');
const minutesAgo = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000);

describe('invariantes do post', () => {
  it('constantes: 5 tentativas (a 6ª é a última), lock de 15 min, container de 24 h (POSTS-028)', () => {
    expect(MAX_PUBLISH_ATTEMPTS).toBe(5);
    expect(LOCK_TTL_MINUTES).toBe(15);
    expect(CONTAINER_TTL_HOURS).toBe(24);
    expect(hasPublishAttemptsLeft({ publishAttempts: 5 })).toBe(true);
    expect(hasPublishAttemptsLeft({ publishAttempts: 6 })).toBe(false);
  });

  it('a aprovação vale para a versão aprovada (POSTS-029)', () => {
    expect(isApprovedVersionCurrent({ currentVersion: 2, approvedVersion: 2 })).toBe(true);
    expect(isApprovedVersionCurrent({ currentVersion: 3, approvedVersion: 2 })).toBe(false);
    expect(isApprovedVersionCurrent({ currentVersion: 1, approvedVersion: null })).toBe(false);
  });

  it('lock vale 15 min; container 24 h (POSTS-030, POSTS-031)', () => {
    expect(isLocked({ lockedAt: minutesAgo(14) }, NOW)).toBe(true);
    expect(isLocked({ lockedAt: minutesAgo(15) }, NOW)).toBe(false);
    expect(isLocked({ lockedAt: null }, NOW)).toBe(false);
    expect(
      hasUsableContainer({ externalContainerId: '1789', containerCreatedAt: minutesAgo(60) }, NOW),
    ).toBe(true);
    expect(
      hasUsableContainer(
        { externalContainerId: '1789', containerCreatedAt: minutesAgo(24 * 60) },
        NOW,
      ),
    ).toBe(false);
    expect(hasUsableContainer({ externalContainerId: null, containerCreatedAt: NOW }, NOW)).toBe(
      false,
    );
  });

  it('chave de idempotência = post:{id}:v{versão} (POSTS-032)', () => {
    expect(idempotencyKey({ id: 42, currentVersion: 3 })).toBe('post:42:v3');
  });

  it('editar aprovado ou agendado devolve ao cliente; not_required não pede aprovação', () => {
    expect(PostStatus.values.filter((status) => returnsToClientOnEdit(status))).toEqual([
      PostStatus.Approved,
      PostStatus.Scheduled,
    ]);
    expect(requiresApproval({ approvalStatus: ApprovalStatus.NotRequired })).toBe(false);
    expect(requiresApproval({ approvalStatus: ApprovalStatus.Pending })).toBe(true);
  });
});

describe('conteúdo relevante e snapshot (POSTS-046, POSTS-048, POSTS-217, POSTS-339)', () => {
  const content: PostContent = {
    type: PostType.Carousel,
    caption: 'Oi',
    firstComment: null,
    scheduledAt: new Date('2026-03-15T21:00:00Z'),
    socialAccountId: 7,
    media: [
      { mediaAssetId: 2, position: 1, altText: null },
      { mediaAssetId: 1, position: 0, altText: 'capa' },
    ],
  };

  it('segundos da data e ordem de leitura das mídias não mudam a chave; ordem do carrossel muda', () => {
    const key = relevantContentKey(content);
    expect(
      relevantContentKey({ ...content, scheduledAt: new Date('2026-03-15T21:00:42.5Z') }),
    ).toBe(key);
    expect(relevantContentKey({ ...content, media: [...content.media].reverse() })).toBe(key);
    expect(
      relevantContentKey({
        ...content,
        media: [
          { mediaAssetId: 2, position: 0, altText: null },
          { mediaAssetId: 1, position: 1, altText: 'capa' },
        ],
      }),
    ).not.toBe(key);
    expect(relevantContentKey({ ...content, caption: 'Olá' })).not.toBe(key);
    expect(relevantContentKey({ ...content, socialAccountId: null })).not.toBe(key);
  });

  it('snapshot com os campos do Laravel e a mídia em ordem, com nome e checksum', () => {
    expect(
      versionSnapshot({
        ...content,
        campaignId: 3,
        status: PostStatus.Draft,
        media: [
          {
            mediaAssetId: 2,
            position: 1,
            altText: null,
            thumbnailOffsetMs: null,
            filename: 'b.jpg',
            checksum: 'bb',
          },
          {
            mediaAssetId: 1,
            position: 0,
            altText: 'capa',
            thumbnailOffsetMs: 1500,
            filename: 'a.jpg',
            checksum: 'aa',
          },
        ],
      }),
    ).toEqual({
      type: 'carousel',
      caption: 'Oi',
      first_comment: null,
      scheduled_at: '2026-03-15T21:00:00.000Z',
      social_account_id: 7,
      campaign_id: 3,
      status: 'draft',
      media: [
        {
          media_asset_id: 1,
          position: 0,
          alt_text: 'capa',
          thumbnail_offset_ms: 1500,
          filename: 'a.jpg',
          checksum: 'aa',
        },
        {
          media_asset_id: 2,
          position: 1,
          alt_text: null,
          thumbnail_offset_ms: null,
          filename: 'b.jpg',
          checksum: 'bb',
        },
      ],
    });
  });

  it('resumos: "Rascunho criado", "Conteúdo alterado" e "Reagendado de … para …" no fuso do cliente (POSTS-140)', () => {
    expect(VERSION_SUMMARIES).toEqual({
      created: 'Rascunho criado',
      changed: 'Conteúdo alterado',
    });
    expect(
      rescheduleSummary(
        new Date('2026-03-15T21:00:00Z'),
        new Date('2026-03-20T23:00:00Z'),
        'America/Sao_Paulo',
      ),
    ).toBe('Reagendado de 15/03/2026 18:00 para 20/03/2026 20:00');
    expect(rescheduleSummary(null, null, 'America/Sao_Paulo')).toBe(
      'Reagendado de sem data para sem data',
    );
  });

  it('"Um post publicado não pode ser reagendado." / "Um post publicando…" (POSTS-053, POSTS-139)', () => {
    expect(cannotRescheduleMessage(PostStatus.Published)).toBe(
      'Um post publicado não pode ser reagendado.',
    );
    expect(cannotRescheduleMessage(PostStatus.Publishing)).toBe(
      'Um post publicando não pode ser reagendado.',
    );
  });
});
