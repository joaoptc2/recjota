import { describe, expect, it } from 'vitest';
import {
  firstUnavailableReason,
  isLinkPreviewBot,
  isPublicTokenPath,
  PUBLIC_TOKEN_PREFIXES,
} from '@/shared/public-links';

/** Links públicos com token (ESPEC-FASES-2-4, Parte A): rotas, motivo de indisponível e prévias. */
describe('public-links', () => {
  it('as rotas com token: galeria (Fase 2), orçamento, contrato e verificação (Fase 3) e cobrança (Fase 4)', () => {
    expect(PUBLIC_TOKEN_PREFIXES).toEqual([
      '/galeria/',
      '/orcamento/',
      '/contrato/',
      '/verificar/',
      '/pagar/',
    ]);
    for (const path of ['/pagar/AbC123', '/pagar/AbC123/arquivo/01J']) {
      expect(isPublicTokenPath(path), path).toBe(true);
    }
    for (const path of ['/pagar', '/pagamentos', '/portal/pagamentos/01J']) {
      expect(isPublicTokenPath(path), path).toBe(false);
    }
    for (const path of [
      '/orcamento/AbC123',
      '/orcamento/AbC123/pdf',
      '/contrato/AbC',
      '/verificar/ABCD',
    ]) {
      expect(isPublicTokenPath(path), path).toBe(true);
    }
    for (const path of [
      '/verificar',
      '/orcamentos',
      '/painel/comercial/orcamentos/01J',
      '/portal/contratos',
    ]) {
      expect(isPublicTokenPath(path), path).toBe(false);
    }
    expect(isPublicTokenPath('/galeria/AbC123')).toBe(true);
    expect(isPublicTokenPath('/galeria/s/01J/midia/01K/prova')).toBe(true);
    expect(isPublicTokenPath('/galerias')).toBe(false);
    expect(isPublicTokenPath('/painel/galerias/01J')).toBe(false);
    expect(isPublicTokenPath('/portal/galerias')).toBe(false);
  });

  it('o primeiro motivo vence, numa ordem fixa', () => {
    expect(firstUnavailableReason({ exists: true })).toBeNull();
    expect(firstUnavailableReason({ exists: false, revoked: true })).toBe('not_found');
    expect(
      firstUnavailableReason({ exists: true, clientActive: false, revoked: true, expired: true }),
    ).toBe('client_archived');
    expect(firstUnavailableReason({ exists: true, superseded: true, revoked: true })).toBe(
      'superseded',
    );
    expect(firstUnavailableReason({ exists: true, revoked: true, expired: true })).toBe('revoked');
    expect(firstUnavailableReason({ exists: true, expired: true, closed: true })).toBe('expired');
    expect(firstUnavailableReason({ exists: true, closed: true, locked: true })).toBe('closed');
    expect(firstUnavailableReason({ exists: true, locked: true })).toBe('locked');
    expect(firstUnavailableReason({ exists: true, clientActive: true })).toBeNull();
  });

  it('robôs de prévia (WhatsApp, Facebook, Telegram...) não contam como abertura', () => {
    expect(isLinkPreviewBot('WhatsApp/2.23.20.0 A')).toBe(true);
    expect(
      isLinkPreviewBot('facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)'),
    ).toBe(true);
    expect(isLinkPreviewBot('TelegramBot (like TwitterBot)')).toBe(true);
    expect(isLinkPreviewBot('Slackbot-LinkExpanding 1.0')).toBe(true);
    expect(
      isLinkPreviewBot(
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148',
      ),
    ).toBe(false);
    expect(isLinkPreviewBot('')).toBe(false);
    expect(isLinkPreviewBot(null)).toBe(false);
  });
});
