import { describe, expect, it } from 'vitest';
import { GalleryStatus } from '@/shared/enums';
import {
  GALLERY_MESSAGES,
  GALLERY_ROUTES,
  GALLERY_STATUS_FILTERS,
  GALLERY_TAB_LABELS,
  GALLERY_TABS,
  galleryActivityLabel,
  galleryDeadlineLabel,
  galleryEyebrow,
  galleryItemsLabel,
  galleryLinkLabel,
  galleryOpenedLabel,
  galleryStatusFilterLabel,
  galleryTimeLabel,
  parseGalleryStatusFilter,
  parseGalleryTab,
  visitorCookieName,
} from '@/shared/galleries-view';
import { isPublicTokenPath } from '@/shared/public-links';
import { GALLERY_MESSAGES as RULE_MESSAGES } from '@/shared/rules/galleries';

/** Endereços e abas das galerias (ESPEC-FASES-2-4, F.6.1). */

const G = '01HZX3V4Q8G9W2K5M7N6P1R2S3';
const I = '01HZX3V4Q8G9W2K5M7N6P1R2S4';
const R = '01HZX3V4Q8G9W2K5M7N6P1R2S5';
const D = '01HZX3V4Q8G9W2K5M7N6P1R2S6';

describe('GALLERY_ROUTES', () => {
  it('agência: lista com filtros, nova com cliente, página com aba, comprovante', () => {
    expect(GALLERY_ROUTES.list()).toBe('/painel/galerias');
    expect(GALLERY_ROUTES.list({ cliente: G, status: 'prazo_vencido', pagina: 2 })).toBe(
      `/painel/galerias?cliente=${G}&status=prazo_vencido&pagina=2`,
    );
    expect(GALLERY_ROUTES.list({ pagina: 1 })).toBe('/painel/galerias');
    expect(GALLERY_ROUTES.create()).toBe('/painel/galerias/nova');
    expect(GALLERY_ROUTES.create(G)).toBe(`/painel/galerias/nova?cliente=${G}`);
    expect(GALLERY_ROUTES.show(G)).toBe(`/painel/galerias/${G}`);
    expect(GALLERY_ROUTES.show(G, 'fotos')).toBe(`/painel/galerias/${G}`);
    expect(GALLERY_ROUTES.show(G, 'escolha')).toBe(`/painel/galerias/${G}?aba=escolha`);
    expect(GALLERY_ROUTES.receipt(G, 2)).toBe(`/painel/galerias/${G}/comprovante/2`);
  });

  it('arquivos com sessão: CSV, prévia da marca, item, .zip e envio direto', () => {
    expect(GALLERY_ROUTES.selectionCsv(G)).toBe(`/api/galerias/${G}/escolha.csv`);
    expect(GALLERY_ROUTES.watermarkPreview(G, I, '{"kind":"text"}')).toBe(
      `/api/galerias/${G}/previa-marca?item=${I}&config=%7B%22kind%22%3A%22text%22%7D`,
    );
    expect(GALLERY_ROUTES.itemFile(I, 'prova')).toBe(`/api/galerias/itens/${I}/prova`);
    expect(GALLERY_ROUTES.itemFile(I, 'arquivo')).toBe(`/api/galerias/itens/${I}/arquivo`);
    expect(GALLERY_ROUTES.zip(D)).toBe(`/api/galerias/entregas/${D}`);
    expect(GALLERY_ROUTES.upload({ clientUlid: G, folderUlid: R, galleryUlid: I })).toBe(
      `/api/midia/enviar?cliente=${G}&pasta=${R}&galeria=${I}`,
    );
    expect(
      GALLERY_ROUTES.upload({ clientUlid: G, folderUlid: null, galleryUlid: I, final: true }),
    ).toBe(`/api/midia/enviar?cliente=${G}&galeria=${I}&papel=final`);
  });

  it('visitante: link pessoal e arquivos pela sessão; tudo debaixo de /galeria/', () => {
    const token = 'AbC123xyz';
    expect(GALLERY_ROUTES.visitor(token)).toBe('/galeria/AbC123xyz');
    expect(GALLERY_ROUTES.visitorMedia(R, I, 'grade')).toBe(`/galeria/s/${R}/midia/${I}/grade`);
    expect(GALLERY_ROUTES.visitorDownload(R, I)).toBe(`/galeria/s/${R}/baixar/${I}`);
    expect(GALLERY_ROUTES.visitorZip(R, D)).toBe(`/galeria/s/${R}/pacote/${D}`);
    for (const path of [
      GALLERY_ROUTES.visitor(token),
      GALLERY_ROUTES.visitorMedia(R, I, 'prova'),
      GALLERY_ROUTES.visitorDownload(R, I),
      GALLERY_ROUTES.visitorZip(R, D),
    ]) {
      expect(isPublicTokenPath(path), path).toBe(true);
    }
    expect(isPublicTokenPath(GALLERY_ROUTES.show(G))).toBe(false);
    expect(GALLERY_ROUTES.visitor('a/b?c')).toBe('/galeria/a%2Fb%3Fc');
    expect(visitorCookieName(R)).toBe(`rjg_${R}`);
  });

  it('portal: "Fotos"', () => {
    expect(GALLERY_ROUTES.portalList).toBe('/portal/galerias');
    expect(GALLERY_ROUTES.portalShow(G)).toBe(`/portal/galerias/${G}`);
  });
});

describe('abas e filtros', () => {
  it('seis abas com rótulo; desconhecida ou ausente = Fotos', () => {
    expect([...GALLERY_TABS]).toEqual([
      'fotos',
      'pessoas',
      'escolha',
      'entrega',
      'atividade',
      'configuracoes',
    ]);
    expect(GALLERY_TAB_LABELS.configuracoes).toBe('Configurações');
    expect(parseGalleryTab('entrega')).toBe('entrega');
    expect(parseGalleryTab('admin')).toBe('fotos');
    expect(parseGalleryTab(undefined)).toBe('fotos');
    expect(parseGalleryTab(['escolha'])).toBe('fotos');
  });

  it('filtro de situação inclui "Link expirado" (o valor na URL continua prazo_vencido)', () => {
    expect(GALLERY_STATUS_FILTERS).toEqual([
      'draft',
      'open',
      'submitted',
      'delivered',
      'closed',
      'prazo_vencido',
    ]);
    expect(parseGalleryStatusFilter('open')).toBe('open');
    expect(parseGalleryStatusFilter('qualquer')).toBeNull();
    expect(galleryStatusFilterLabel('prazo_vencido')).toBe('Link expirado');
    expect(galleryStatusFilterLabel('submitted')).toBe('Escolha enviada');
  });

  it('GALLERY_MESSAGES é o mesmo das regras', () => {
    expect(GALLERY_MESSAGES).toBe(RULE_MESSAGES);
  });
});

/** Rótulos das telas da agência (G9; ESPEC-FASES-2-4, F.2.1): texto que a tela mostra, no fuso do cliente. */
describe('rótulos das telas da agência', () => {
  const SP = 'America/Sao_Paulo';
  // Quarta, 23/12/2026, 10:00 em São Paulo.
  const NOW = new Date('2026-12-23T13:00:00Z');

  function deadline(
    dueIso: string | null,
    status: GalleryStatus = GalleryStatus.Open,
    tz = SP,
    hasReleased = false,
  ) {
    return galleryDeadlineLabel({
      status,
      selectionDueAt: dueIso === null ? null : new Date(dueIso),
      now: NOW,
      timeZone: tz,
      hasReleased,
    });
  }

  it('prazo: dias de calendário no fuso do cliente; hoje, amanhã e vencido', () => {
    expect(deadline('2026-12-26T21:00:00Z')).toBe('Prazo: sáb., 26/12, 18:00 · faltam 3 dias');
    expect(deadline('2026-12-24T21:00:00Z')).toBe('Prazo: qui., 24/12, 18:00 · falta 1 dia');
    expect(deadline('2026-12-23T21:00:00Z')).toBe('Prazo: qua., 23/12, 18:00 · termina hoje');
    // G.5: vencido = link expirado, com data e hora; com fotos já liberadas (G5-D9), só a escolha.
    expect(deadline('2026-12-22T21:00:00Z')).toBe(
      'Link expirado — prazo vencido em ter., 22/12, 18:00',
    );
    expect(deadline('2026-12-22T21:00:00Z', GalleryStatus.Open, SP, true)).toBe(
      'Prazo vencido em ter., 22/12, 18:00 — a escolha travou; as fotos liberadas seguem para baixar',
    );
    // 02:00 UTC do dia 24 ainda é dia 23 em São Paulo (termina hoje), mas já é 24 em UTC.
    expect(deadline('2026-12-24T02:00:00Z')).toBe('Prazo: qua., 23/12, 23:00 · termina hoje');
    expect(deadline('2026-12-24T02:00:00Z', GalleryStatus.Open, 'UTC')).toBe(
      'Prazo: qui., 24/12, 02:00 · falta 1 dia',
    );
  });

  it('prazo só aparece com a escolha aberta e com data', () => {
    expect(deadline(null)).toBeNull();
    for (const status of [
      GalleryStatus.Draft,
      GalleryStatus.Submitted,
      GalleryStatus.Delivered,
      GalleryStatus.Closed,
    ]) {
      expect(deadline('2026-12-26T21:00:00Z', status)).toBeNull();
    }
  });

  it('o tempo da galeria: expirada antes de link expirado, link expirado antes de prazo vencido; rascunho e encerrada, nada', () => {
    const none = { expired: false, deadlinePassed: false, linkExpired: false };
    expect(galleryTimeLabel(GalleryStatus.Open, none)).toBeNull();
    expect(
      galleryTimeLabel(GalleryStatus.Open, { ...none, deadlinePassed: true, linkExpired: true }),
    ).toBe('Link expirado');
    // Com fotos já liberadas (G5-D9) o link segue abrindo: só "Prazo vencido".
    expect(galleryTimeLabel(GalleryStatus.Open, { ...none, deadlinePassed: true })).toBe(
      'Prazo vencido',
    );
    expect(
      galleryTimeLabel(GalleryStatus.Delivered, {
        expired: true,
        deadlinePassed: true,
        linkExpired: true,
      }),
    ).toBe('Expirada');
    expect(galleryTimeLabel(GalleryStatus.Closed, { ...none, expired: true })).toBeNull();
    expect(galleryTimeLabel(GalleryStatus.Draft, { ...none, expired: true })).toBeNull();
  });

  it('sobretítulo: a rodada aparece depois da primeira escolha ou a partir da segunda rodada', () => {
    expect(galleryEyebrow(GalleryStatus.Draft, 1)).toBe('RASCUNHO');
    expect(galleryEyebrow(GalleryStatus.Open, 1)).toBe('AGUARDANDO ESCOLHA');
    expect(galleryEyebrow(GalleryStatus.Submitted, 1)).toBe('ESCOLHA ENVIADA · RODADA 1');
    expect(galleryEyebrow(GalleryStatus.Open, 2)).toBe('AGUARDANDO ESCOLHA · RODADA 2');
  });

  it('abertura e link da pessoa: nunca "0 visitas", nunca o link', () => {
    expect(galleryOpenedLabel(null, SP)).toBe(GALLERY_MESSAGES.neverOpened);
    expect(galleryOpenedLabel(NOW, SP)).toBe('Abriu em 23/12 às 10:00');
    expect(galleryLinkLabel('portal', null, SP)).toBe('Entra pelo portal (sem link)');
    expect(galleryLinkLabel('pending', null, SP)).toBe('O link sai quando a galeria for publicada');
    expect(galleryLinkLabel('revoked', NOW, SP)).toBe('Link desativado');
    expect(galleryLinkLabel('locked', NOW, SP)).toBe(GALLERY_MESSAGES.linkLockedAgency);
    expect(galleryLinkLabel('active', null, SP)).toBe('Link ativo');
    expect(galleryLinkLabel('active', NOW, SP)).toBe('Link ativo desde 23/12');
  });

  it('contagem de fotos e última atividade (sem atividade, nada; nunca zero inventado)', () => {
    expect(galleryItemsLabel(0)).toBe('Nenhuma foto');
    expect(galleryItemsLabel(1)).toBe('1 foto');
    expect(galleryItemsLabel(1500)).toBe('1.500 fotos');
    expect(galleryActivityLabel(null, SP)).toBeNull();
    expect(galleryActivityLabel(NOW, SP)).toBe('Última atividade em 23/12');
  });
});
