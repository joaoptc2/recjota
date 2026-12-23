import { describe, expect, it } from 'vitest';
import { metadata } from '@/app/site/page';
import { formatTimecode } from '@/components/site/rec-timecode';
import { isSiteHost, siteHosts } from '@/server/lib/site-host';
import { SITE, whatsappLink } from '@/shared/site';

/** Página inicial pública da RecJota (ARQUITETURA §33). */
describe('página inicial: domínio do site', () => {
  it('SITE_HOSTS vira um conjunto em minúsculas, sem espaços nem itens vazios', () => {
    expect([...siteHosts(' RecJota.com.br, www.recjota.com.br ,,')]).toEqual([
      'recjota.com.br',
      'www.recjota.com.br',
    ]);
    expect(siteHosts('').size).toBe(0);
  });

  it('só os domínios listados mostram a página inicial na raiz (a porta não conta)', () => {
    const hosts = siteHosts('recjota.com.br,www.recjota.com.br');
    expect(isSiteHost('recjota.com.br', hosts)).toBe(true);
    expect(isSiteHost('WWW.RECJOTA.COM.BR:443', hosts)).toBe(true);
    expect(isSiteHost('painel.recjota.com.br', hosts)).toBe(false);
    expect(isSiteHost(null, hosts)).toBe(false);
    // Lista vazia: nenhum domínio vira site (a raiz segue o fluxo do painel).
    expect(isSiteHost('recjota.com.br', siteHosts(''))).toBe(false);
  });
});

describe('página inicial: conteúdo e metadados', () => {
  it('é a única tela indexável: robots index/follow e canonical no domínio do site', () => {
    expect(metadata.robots).toEqual({ index: true, follow: true });
    expect(metadata.alternates?.canonical).toBe(SITE.url);
    expect(metadata.title).toEqual({ absolute: 'RecJota | Marketing médico em Recife' });
  });

  it('o link do WhatsApp leva ao número da RecJota com a mensagem codificada', () => {
    expect(whatsappLink('Olá, tudo bem?')).toBe(
      'https://wa.me/5581994123340?text=Ol%C3%A1%2C%20tudo%20bem%3F',
    );
  });

  it('timecode do visor em hh:mm:ss:ff a 30 quadros por segundo', () => {
    expect(formatTimecode(0)).toBe('00:00:00:00');
    expect(formatTimecode(1_000)).toBe('00:00:01:00');
    expect(formatTimecode(1_500)).toBe('00:00:01:15');
    expect(formatTimecode((3600 + 2 * 60 + 3) * 1000 + 999)).toBe('01:02:03:29');
  });
});
