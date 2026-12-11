import { describe, expect, it } from 'vitest';
import {
  accountSnapshotFrom,
  dayWindow,
  insightItems,
  insightValue,
  mediaInsightsFrom,
  mediaMetricSets,
  metricIntOrNull,
} from '@/server/integrations/instagram/insights';
import { PostType } from '@/shared/enums';
import { fixture } from '../../helpers/http';

// Normalização dos insights da Graph API (InstagramInsights.php, METRICAS-013 a METRICAS-019,
// METRICAS-177, METRICAS-206, METRICAS-207, METRICAS-226, METRICAS-255, METRICAS-257), com as
// fixtures reais de tests/fixtures/instagram.

type Json = Record<string, unknown>;

describe('conversão numérica (is_numeric + (int) do PHP)', () => {
  it('número ou texto numérico completo, truncado em direção a zero; o resto é nulo', () => {
    expect(metricIntOrNull(12)).toBe(12);
    expect(metricIntOrNull('12')).toBe(12);
    expect(metricIntOrNull(12.7)).toBe(12);
    expect(metricIntOrNull('12.7')).toBe(12);
    expect(metricIntOrNull('1e3')).toBe(1000);
    expect(metricIntOrNull(' 42 ')).toBe(42);
    expect(metricIntOrNull(0)).toBe(0);
    expect(metricIntOrNull('0')).toBe(0);
    for (const value of ['', '12abc', 'abc', true, false, null, undefined, [], {}, Number.NaN]) {
      expect(metricIntOrNull(value)).toBeNull();
    }
    // Divergências registradas: negativo, infinito e acima de 2^53 viram indisponível.
    expect(metricIntOrNull(-5)).toBeNull();
    expect(metricIntOrNull(Number.POSITIVE_INFINITY)).toBeNull();
    expect(metricIntOrNull('1e30')).toBeNull();
  });
});

describe('leitura dos insights', () => {
  it('série: values[0].value; totais: total_value.value; métrica ausente é nula', () => {
    const series = insightItems(fixture<Json>('instagram/account_insights_series.json'));
    expect(insightValue(series, 'reach')).toBe(1530);
    expect(insightValue(series, 'impressions')).toBeNull();
    const totals = insightItems(fixture<Json>('instagram/account_insights_total_value.json'));
    expect(insightValue(totals, 'profile_views')).toBe(87);
    expect(insightValue(totals, 'website_clicks')).toBe(12);
  });

  it('só o primeiro valor da série; valor não numérico é indisponível; itens que não são objeto saem', () => {
    const items = insightItems({
      data: [
        'lixo',
        { name: 'reach', values: [{ value: 10 }, { value: 99 }] },
        { name: 'saved', values: [{ value: '' }] },
        { name: 'shares', values: [{ value: { n: 1 } }] },
        { name: 'views', values: [], total_value: { value: '7' } },
        { name: 'plays', values: [{ value: null }] },
        { name: 'plays', values: [{ value: 3 }] },
      ],
    });
    expect(items).toHaveLength(6);
    expect(insightValue(items, 'reach')).toBe(10);
    expect(insightValue(items, 'saved')).toBeNull();
    expect(insightValue(items, 'shares')).toBeNull();
    expect(insightValue(items, 'views')).toBe(7);
    // Item com valor nulo não decide: o próximo de mesmo nome vale (o foreach do PHP).
    expect(insightValue(items, 'plays')).toBe(3);
    expect(insightItems({})).toEqual([]);
    expect(insightItems({ data: 'x' })).toEqual([]);
  });

  it('snapshot da conta: seguidores, seguindo e mídias (este só no raw)', () => {
    expect(accountSnapshotFrom(fixture<Json>('instagram/account_fields.json'))).toEqual({
      followers: 4321,
      follows: 210,
      mediaCount: 187,
    });
  });
});

describe('mídia: views conforme o tipo local do post (METRICAS-016, METRICAS-017, METRICAS-207, METRICAS-255)', () => {
  const fields = fixture<Json>('instagram/media_fields.json');

  it('imagem no feed: views entra como impressões; sem visualizações de vídeo', () => {
    const items = insightItems(fixture<Json>('instagram/media_insights_feed.json'));
    expect(mediaInsightsFrom(PostType.FeedImage, fields, items)).toEqual({
      reach: 3200,
      impressions: 4100,
      likes: 240,
      comments: 18,
      saves: 45,
      shares: 9,
      videoViews: null,
    });
  });

  it('Reel e vídeo no feed: views vira visualização de vídeo; impressões nulas', () => {
    const items = insightItems(fixture<Json>('instagram/media_insights_reels.json'));
    for (const type of [PostType.Reel, PostType.FeedVideo]) {
      expect(mediaInsightsFrom(type, fields, items)).toMatchObject({
        reach: 9800,
        impressions: null,
        videoViews: 15400,
      });
    }
    const plays = insightItems({ data: [{ name: 'plays', values: [{ value: 55 }] }] });
    expect(mediaInsightsFrom(PostType.Reel, fields, plays).videoViews).toBe(55);
  });

  it('Story: impressões caem para views; o tipo da Meta (media_product_type) não decide', () => {
    const items = insightItems({
      data: [
        { name: 'reach', values: [{ value: 50 }] },
        { name: 'views', values: [{ value: 80 }] },
      ],
    });
    expect(mediaInsightsFrom(PostType.Story, fields, items)).toMatchObject({
      impressions: 80,
      videoViews: null,
      saves: null,
      shares: null,
    });
    const reelForMeta = { ...fields, media_product_type: 'REELS', media_type: 'VIDEO' };
    expect(mediaInsightsFrom(PostType.FeedImage, reelForMeta, items).impressions).toBe(80);
  });

  it('conjuntos de métricas do maior para o menor, pelo tipo do post (METRICAS-177)', () => {
    expect(mediaMetricSets(PostType.Reel)).toEqual([
      'reach,saved,shares,views,plays',
      'reach,saved,shares,views',
      'reach,saved',
    ]);
    expect(mediaMetricSets(PostType.FeedVideo)).toEqual(mediaMetricSets(PostType.Reel));
    expect(mediaMetricSets(PostType.Story)).toEqual(['reach,views,impressions', 'reach']);
    expect(mediaMetricSets(PostType.Carousel)).toEqual([
      'reach,saved,shares,views,impressions',
      'reach,saved,shares,views',
      'reach,saved',
    ]);
    expect(mediaMetricSets(PostType.FeedImage)).toEqual(mediaMetricSets(PostType.Carousel));
  });

  it('janela do dia UTC em segundos Unix: 00:00:00 a 23:59:59', () => {
    expect(dayWindow('2026-09-21')).toEqual({ since: 1789948800, until: 1790035199 });
    expect(new Date(1789948800 * 1000).toISOString()).toBe('2026-09-21T00:00:00.000Z');
  });
});
