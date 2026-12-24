import { describe, expect, it } from 'vitest';
import {
  GALLERY_CONNECTION_MESSAGES,
  GALLERY_SUBMIT_CONNECTION_MESSAGES,
  GALLERY_VIEWER_FILTER_LABELS,
  GALLERY_VIEWER_FILTERS,
  galleryUnavailableTitle,
  galleryViewerDueText,
  galleryViewerEyebrow,
  galleryViewerHref,
  localSelectionSummary,
  nextSelectionPrompt,
  parseGalleryViewerFilter,
} from '@/shared/galleries-view';
import { GALLERY_MESSAGES } from '@/shared/rules/galleries';

/** A tela de quem escolhe (link e portal; ESPEC-FASES-2-4 F.2.3, F.2.4 e F.6.3). */

describe('filtros e endereço da grade de quem escolhe', () => {
  it('os seis filtros têm rótulo; desconhecido ou ausente cai no padrão da tela', () => {
    expect(GALLERY_VIEWER_FILTERS.map((filter) => GALLERY_VIEWER_FILTER_LABELS[filter])).toEqual([
      'Todas',
      'Destaques',
      'Escolhidas',
      'Não escolhidas',
      'Sugeridas',
      'Liberadas',
    ]);
    expect(parseGalleryViewerFilter('escolhidas')).toBe('escolhidas');
    expect(parseGalleryViewerFilter('nao-escolhidas')).toBe('nao-escolhidas');
    expect(parseGalleryViewerFilter('qualquer')).toBe('todas');
    expect(parseGalleryViewerFilter(undefined)).toBe('todas');
    expect(parseGalleryViewerFilter(['escolhidas'])).toBe('todas');
    // Depois da liberação, a tela abre em "Liberadas".
    expect(parseGalleryViewerFilter(undefined, 'liberadas')).toBe('liberadas');
  });

  it('o endereço leva o filtro e a página só quando não são o padrão', () => {
    const base = '/galeria/abc';
    expect(galleryViewerHref(base, {})).toBe(base);
    expect(galleryViewerHref(base, { filtro: 'todas', pagina: 1 })).toBe(base);
    expect(galleryViewerHref(base, { filtro: 'destaques' })).toBe('/galeria/abc?filtro=destaques');
    expect(galleryViewerHref(base, { pagina: 3 })).toBe('/galeria/abc?pagina=3');
    expect(galleryViewerHref('/portal/galerias/01J', { filtro: 'escolhidas', pagina: 2 })).toBe(
      '/portal/galerias/01J?filtro=escolhidas&pagina=2',
    );
  });
});

describe('textos do topo da grade', () => {
  it('rótulo editorial com a contagem em maiúsculas', () => {
    expect(galleryViewerEyebrow(300)).toBe('GALERIA · 300 FOTOS');
    expect(galleryViewerEyebrow(1)).toBe('GALERIA · 1 FOTO');
    expect(galleryViewerEyebrow(1200)).toBe('GALERIA · 1.200 FOTOS');
  });

  it('prazo no fuso do cliente: dia da semana, data e hora', () => {
    // 21:00 UTC = 18:00 em São Paulo (sexta, 15/01/2027).
    expect(galleryViewerDueText(new Date('2027-01-15T21:00:00Z'), 'America/Sao_Paulo')).toBe(
      'sex., 15/01, 18:00',
    );
    // No fuso de Lisboa a mesma hora já é 21:00.
    expect(galleryViewerDueText(new Date('2027-01-15T21:00:00Z'), 'Europe/Lisbon')).toBe(
      'sex., 15/01, 21:00',
    );
  });

  it('título da tela indisponível por motivo', () => {
    expect(galleryUnavailableTitle('not_found')).toBe('Galeria não encontrada');
    expect(galleryUnavailableTitle('revoked')).toBe('Este link não vale mais');
    expect(galleryUnavailableTitle('locked')).toBe('Link bloqueado');
    expect(galleryUnavailableTitle('expired')).toBe('Galeria encerrada');
    expect(galleryUnavailableTitle('closed')).toBe('Galeria encerrada');
  });
});

describe('aviso antes de passar do pacote (F.2.3 item 6)', () => {
  const base = { included: 25, allowExtras: true, extraPriceCents: 4000 };

  it('abaixo do pacote, nada; a foto que passa do pacote pede o aviso do preço uma vez', () => {
    expect(nextSelectionPrompt({ ...base, selected: 24 })).toBe('none');
    expect(nextSelectionPrompt({ ...base, selected: 25 })).toBe('first_extra');
    // Já tem extra: o aviso já foi visto nesta escolha.
    expect(nextSelectionPrompt({ ...base, selected: 26 })).toBe('none');
  });

  it('sem extras, no limite: bloqueia; sem pacote, nunca avisa', () => {
    expect(nextSelectionPrompt({ ...base, allowExtras: false, selected: 25 })).toBe('blocked');
    expect(nextSelectionPrompt({ ...base, allowExtras: false, selected: 10 })).toBe('none');
    expect(nextSelectionPrompt({ ...base, included: null, selected: 500 })).toBe('none');
  });
});

describe('resumo da escolha calculado na tela', () => {
  const base = {
    selectionVersion: 7,
    included: 25,
    locked: false,
    allowExtras: true,
    extraPriceCents: 4000,
  };

  it('dentro do pacote: contador "X de N incluídas", sem extra', () => {
    const summary = localSelectionSummary(base, 12);
    expect(summary).toMatchObject({
      selectionVersion: 7,
      selected: 12,
      included: 25,
      extras: 0,
      extraTotalCents: 0,
      counterText: '12 de 25 incluídas',
      atLimit: false,
      locked: false,
    });
  });

  it('acima do pacote: extras e total no contador', () => {
    const summary = localSelectionSummary(base, 27);
    expect(summary.extras).toBe(2);
    expect(summary.extraTotalCents).toBe(8000);
    expect(summary.counterText).toMatch(/^27 de 25 incluídas · 2 extras = R\$\s80,00$/u);
  });

  it('sem extras: no limite não inclui mais; sem pacote, "N fotos na escolha"', () => {
    expect(localSelectionSummary({ ...base, allowExtras: false }, 25).atLimit).toBe(true);
    expect(localSelectionSummary({ ...base, included: null }, 3).counterText).toBe(
      '3 fotos na escolha',
    );
  });
});

describe('mensagens sem conexão de quem escolhe', () => {
  it('o coração usa o aviso da galeria; o envio diz que pode ter chegado e como conferir', () => {
    expect(GALLERY_CONNECTION_MESSAGES.offline).toBe(GALLERY_MESSAGES.offline);
    expect(GALLERY_SUBMIT_CONNECTION_MESSAGES.offline).toContain('atualize a página');
    expect(GALLERY_SUBMIT_CONNECTION_MESSAGES.offline).toContain('não precisa repetir');
    expect(GALLERY_SUBMIT_CONNECTION_MESSAGES.badResponse).toContain('não precisa repetir');
  });
});
