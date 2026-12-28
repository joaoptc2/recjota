import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { CalendarBoard } from '@/components/calendar/calendar-board';
import { CalendarThumb } from '@/components/calendar/calendar-thumb';
import { FeedGrid } from '@/components/calendar/feed-grid';
import type { CalendarDayCell, CalendarPostItem } from '@/shared/calendar-view';

vi.mock('@/app/_actions/calendar', () => ({ moverPostParaDia: vi.fn() }));

/**
 * Os cartões do calendário renderizados (o HTML que chega antes do
 * JavaScript): miniatura e o que mostrar sem ela, chips com status para o
 * leitor de tela, puxador só para quem reagenda, Lista com o nome do
 * cliente na visão agregada e a Grade de feed.
 */

function day(key: string, overrides: Partial<CalendarDayCell> = {}): CalendarDayCell {
  return {
    key,
    dayNumber: Number(key.slice(8)),
    isToday: false,
    outsideMonth: false,
    heading: `ter, ${key.slice(8)} de março`,
    accessibleLabel: `terça-feira, ${Number(key.slice(8))} de março de 2026`,
    ...overrides,
  };
}

function post(overrides: Partial<CalendarPostItem> = {}): CalendarPostItem {
  return {
    ulid: '01JQ2X5Z7Y8W9V0T1S2R3Q4P5N',
    href: '/painel/posts/01JQ2X5Z7Y8W9V0T1S2R3Q4P5N',
    dayKey: '2026-03-10',
    timeLabel: '18:00',
    dateTimeLabel: '10/03/2026 18:00',
    chipText: 'Chegou a nova linha. D...',
    listText: 'Chegou a nova linha. Deslize para ver tudo.',
    typeLabel: 'Carrossel',
    accountLabel: '@acmecafe',
    statusLabel: 'Aguardando cliente',
    statusClasses: 'bg-amber-50 text-amber-700',
    clientName: 'Acme Café',
    timeZoneLabel: 'horário de Brasília',
    movable: true,
    thumb: null,
    mediaCount: 0,
    publishedLabel: '—',
    ...overrides,
  };
}

function board(props: Partial<Parameters<typeof CalendarBoard>[0]> = {}): string {
  return renderToStaticMarkup(
    <CalendarBoard
      view="mes"
      days={[day('2026-03-09'), day('2026-03-10', { isToday: true })]}
      posts={[post()]}
      aggregated={false}
      filtered={false}
      clearFiltersHref="/painel/calendario"
      newPostHref="/painel/posts/novo"
      {...props}
    />,
  ).replaceAll('<!-- -->', '');
}

describe('miniatura dos cartões (MIDIA-369, TELAS-429)', () => {
  it('imagem pela rota autenticada, com carregamento preguiçoso e play no vídeo', () => {
    const html = renderToStaticMarkup(
      <CalendarThumb
        thumb={{ url: '/api/midia/X/miniatura', processingStatus: 'ready', isVideo: true }}
      />,
    );
    expect(html).toContain('src="/api/midia/X/miniatura"');
    expect(html).toContain('alt=""');
    expect(html).toContain('loading="lazy"');
    expect(html).toContain('lucide-play');
  });

  it('sem miniatura ainda: "Processando…"; o worker não leu: "Sem miniatura"; sem mídia: quadro vazio', () => {
    expect(
      renderToStaticMarkup(
        <CalendarThumb thumb={{ url: null, processingStatus: 'pending', isVideo: true }} />,
      ),
    ).toContain('Processando…');
    expect(
      renderToStaticMarkup(
        <CalendarThumb thumb={{ url: null, processingStatus: 'failed', isVideo: false }} compact />,
      ),
    ).toContain('<span class="sr-only">Sem miniatura</span>');
    expect(renderToStaticMarkup(<CalendarThumb thumb={null} />)).toBe(
      '<span aria-hidden="true" class="block size-full"></span>',
    );
  });
});

describe('Mês e Semana', () => {
  it('chip com hora, texto, dica e o status para o leitor de tela; puxador com rótulo; hoje marcado', () => {
    const html = board();
    expect(html).toContain('title="10/03/2026 18:00 — Aguardando cliente"');
    expect(html).toContain('18:00 Chegou a nova linha. D...');
    expect(html).toContain('<span class="sr-only">, Aguardando cliente</span>');
    expect(html).toContain(
      'aria-label="Reagendar “Chegou a nova linha. Deslize para ver tudo.” (10/03/2026 18:00)"',
    );
    expect(html).toContain('terça-feira, 10 de março de 2026 (hoje)');
    // No celular, a grade compacta conta os posts de cada dia para o leitor de tela.
    expect(html).toContain('aria-label="terça-feira, 10 de março de 2026 (hoje): 1 post"');
    expect(html).toContain('aria-label="terça-feira, 9 de março de 2026: nenhum post"');
  });

  it('sem permissão de reagendar (ou publicado), sem puxador; agregado, o cliente no chip', () => {
    const html = board({ posts: [post({ movable: false })], aggregated: true });
    expect(html).not.toContain('data-move-handle');
    expect(html).toContain('<span class="sr-only">, Aguardando cliente, Acme Café</span>');
    expect(html).toContain('title="10/03/2026 18:00 — Aguardando cliente — Acme Café"');
  });

  it('período sem posts: o estado vazio acima da grade e na lista do celular', () => {
    const html = board({ posts: [] });
    expect(html.match(/Nenhum post neste período/g)).toHaveLength(2);
    expect(html).toContain('href="/painel/posts/novo"');
    const filtered = board({ posts: [], filtered: true });
    expect(filtered).toContain('Nenhum post com estes filtros neste período');
    expect(filtered).toContain('>Limpar filtros</a>');
  });
});

describe('Lista', () => {
  it('cabeçalho do dia, miniatura, linha "{hora} · {tipo} · {conta}", selo e o cliente na visão agregada', () => {
    const html = board({
      view: 'lista',
      aggregated: true,
      posts: [
        post({
          thumb: { url: '/api/midia/Y/miniatura', processingStatus: 'ready', isVideo: false },
        }),
      ],
    });
    expect(html).toMatch(/uppercase[^"]*">ter, 10 de março/);
    expect(html).toContain('src="/api/midia/Y/miniatura"');
    expect(html).toContain('18:00 · Carrossel · @acmecafe');
    expect(html).toContain('>Aguardando cliente</span>');
    expect(html).toContain('>Acme Café</span>');
    expect(html).not.toContain('calendar-wide');
  });
});

describe('Grade de feed', () => {
  it('quadrado com miniatura, ❏ com mais de uma mídia e o nome do link com a data', () => {
    const html = renderToStaticMarkup(
      <FeedGrid
        posts={[
          post({
            publishedLabel: '20/03/2026',
            mediaCount: 3,
            thumb: { url: '/api/midia/Z/miniatura', processingStatus: 'ready', isVideo: false },
          }),
        ]}
        aggregated
        filtered={false}
        clearFiltersHref="/painel/calendario"
      />,
    );
    expect(html).toContain(
      'aria-label="Publicado em 20/03/2026 (Acme Café): Chegou a nova linha. Deslize para ver tudo."',
    );
    expect(html).toContain('❏');
    expect(html).toContain('src="/api/midia/Z/miniatura"');
  });

  it('vazia: "Nada publicado ainda"; com filtro: "Limpar filtros"', () => {
    const empty = renderToStaticMarkup(
      <FeedGrid posts={[]} aggregated={false} filtered={false} clearFiltersHref="/x" />,
    );
    expect(empty).toContain('Nada publicado ainda');
    const filtered = renderToStaticMarkup(
      <FeedGrid posts={[]} aggregated={false} filtered clearFiltersHref="/x" />,
    );
    expect(filtered).toContain('Nada publicado com estes filtros');
    expect(filtered).toContain('href="/x"');
  });
});
