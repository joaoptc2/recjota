import { describe, expect, it } from 'vitest';
import { GalleryEventKind, GalleryStatus } from '@/shared/enums';
import { InvalidStateTransition } from '@/shared/errors';

/** Situações da galeria e as transições permitidas (ESPEC-FASES-2-4, F.3.1). */

const ALLOWED: Record<GalleryStatus, GalleryStatus[]> = {
  draft: ['open', 'delivered'],
  open: ['submitted', 'delivered', 'closed'],
  submitted: ['open', 'delivered', 'closed'],
  delivered: ['open', 'closed'],
  closed: ['open', 'submitted', 'delivered'],
};

describe('GalleryStatus', () => {
  it('rótulos em pt-BR', () => {
    expect(GalleryStatus.values.map((status) => GalleryStatus.label(status))).toEqual([
      'Rascunho',
      'Aguardando escolha',
      'Escolha enviada',
      'Entregue',
      'Encerrada',
    ]);
  });

  it('matriz completa de transições (5 × 5)', () => {
    for (const from of GalleryStatus.values) {
      expect([...GalleryStatus.allowedTransitions(from)], from).toEqual(ALLOWED[from]);
      for (const to of GalleryStatus.values) {
        const allowed = ALLOWED[from].includes(to);
        expect(GalleryStatus.canTransitionTo(from, to), `${from} → ${to}`).toBe(allowed);
        if (allowed) {
          expect(() => GalleryStatus.assertCanTransitionTo(from, to)).not.toThrow();
        } else {
          expect(() => GalleryStatus.assertCanTransitionTo(from, to)).toThrow(
            InvalidStateTransition,
          );
        }
      }
    }
  });

  it('transição ilegal diz o que aconteceu e o que fazer', () => {
    expect(() => GalleryStatus.assertCanTransitionTo('draft', 'submitted')).toThrow(
      'Não é possível mudar a galeria de "Rascunho" para "Escolha enviada". Atualize a página para ver a situação atual e tente de novo.',
    );
  });

  it('o cliente nunca vê o rascunho; no ar ficam aberta, enviada e entregue', () => {
    expect(GalleryStatus.values.filter((status) => GalleryStatus.clientCanSee(status))).toEqual([
      'open',
      'submitted',
      'delivered',
      'closed',
    ]);
    expect(GalleryStatus.values.filter((status) => GalleryStatus.isLive(status))).toEqual([
      'open',
      'submitted',
      'delivered',
    ]);
  });
});

describe('GalleryEventKind', () => {
  it('IP e navegador só nos eventos que precisam (F.3.2)', () => {
    expect(
      GalleryEventKind.values.filter((kind) => GalleryEventKind.keepsRequestMeta(kind)),
    ).toEqual([
      'opened',
      'pin_failed',
      'link_locked',
      'submitted',
      'downloaded_item',
      'zip_downloaded',
    ]);
    expect(GalleryEventKind.values.filter((kind) => GalleryEventKind.isSecurity(kind))).toEqual([
      'pin_failed',
      'link_locked',
    ]);
  });

  it('extras pagas: o recebimento no financeiro tem texto próprio; o evento antigo (marcado à mão) mantém o dele (LENTE-06)', () => {
    expect(GalleryEventKind.activityLabel('extras_paid', { via: 'financeiro', round: 1 })).toBe(
      'Extras pagas no financeiro',
    );
    expect(GalleryEventKind.label('extras_paid')).toBe('Extras pagas no financeiro');
    expect(GalleryEventKind.activityLabel('extras_paid', null)).toBe(
      'Extras marcadas como pagas (antes do financeiro)',
    );
    expect(GalleryEventKind.activityLabel('extras_paid', { by: 3 })).toBe(
      'Extras marcadas como pagas (antes do financeiro)',
    );
    expect(GalleryEventKind.activityLabel('released', null)).toBe('Download liberado');
  });
});
