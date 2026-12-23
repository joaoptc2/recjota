import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { metadata } from '@/app/site/page';
import { Landing } from '@/components/site/landing';
import { formatTimecode } from '@/components/site/rec-timecode';
import { appHost, isSiteHost, siteHosts, siteRedirectUrl } from '@/server/lib/site-host';
import { parseSiteHosts, SITE_ASSET_PATHS, siteRequestAction } from '@/shared/rules/site-host';
import { SITE, siteCnpjLine, whatsappLink } from '@/shared/site';

/** Página inicial pública da RecJota (ARQUITETURA §33): domínio do site (passo S0). */
describe('página inicial: domínio do site', () => {
  it('parseSiteHosts separa por vírgula, espaço, ponto e vírgula e qualquer outro caractere, em minúsculas, sem repetir nem itens vazios', () => {
    expect([...parseSiteHosts(' RecJota.com.br, www.recjota.com.br ,,')]).toEqual([
      'recjota.com.br',
      'www.recjota.com.br',
    ]);
    // Espaço (o que o Caddy precisa) e vírgula sem espaço valem igual.
    expect([...parseSiteHosts('a.com b.com')]).toEqual(['a.com', 'b.com']);
    expect([...parseSiteHosts('a.com,b.com')]).toEqual(['a.com', 'b.com']);
    expect([...parseSiteHosts('a.com;b.com\tc.com\nd.com')]).toEqual([
      'a.com',
      'b.com',
      'c.com',
      'd.com',
    ]);
    // Aspas e chaves (de um .env mal copiado) separam; não entram no domínio.
    expect([...parseSiteHosts('"a.com" {b.com} \'c-d.com.br\'')]).toEqual([
      'a.com',
      'b.com',
      'c-d.com.br',
    ]);
    expect([...parseSiteHosts('A.COM, a.com,WWW.A.com, www.a.com')]).toEqual([
      'a.com',
      'www.a.com',
    ]);
    expect(parseSiteHosts('').size).toBe(0);
    expect(parseSiteHosts(' , ;; ').size).toBe(0);
    // Só o ASCII vira minúsculo, como o tr 'A-Z' 'a-z' do docker/caddy-start.sh: o K de
    // Kelvin (U+212A) separa, em vez de virar "k" só no app.
    expect([...parseSiteHosts('\u212Aa.com')]).toEqual(['a.com']);
    // O siteHosts() do servidor usa a mesma regra.
    expect([...siteHosts('exemplo.com.br WWW.exemplo.com.br')]).toEqual([
      'exemplo.com.br',
      'www.exemplo.com.br',
    ]);
  });

  it('siteRequestAction: só a raiz e os arquivos ficam no domínio do site; /site vai para a raiz; o resto vai para o APP_URL', () => {
    const table: Record<string, ReturnType<typeof siteRequestAction>> = {
      '/': 'home',
      '/site': 'canonical-home',
      '/robots.txt': 'asset',
      '/sitemap.xml': 'asset',
      '/manifest.webmanifest': 'asset',
      '/sw.js': 'asset',
      '/favicon.ico': 'asset',
      '/icons/icon-192.png': 'asset',
      '/icons/apple-touch-icon.png': 'asset',
      '/icons/icon.svg': 'asset',
      '/entrar': 'redirect',
      '/esqueci-a-senha': 'redirect',
      '/primeiro-acesso': 'redirect',
      '/painel': 'redirect',
      '/painel/clientes': 'redirect',
      '/portal': 'redirect',
      '/aprovar/abc123': 'redirect',
      '/aprovar/lote/abc123': 'redirect',
      '/galeria/abc123': 'redirect',
      '/convite/abc123': 'redirect',
      '/redefinir-senha/abc123': 'redirect',
      '/api/health': 'redirect',
      '/api/midia/01HZZZ/original': 'redirect',
      '/m/abc.jpg': 'redirect',
      '/site/outra': 'redirect',
      '/icons': 'redirect',
      '/robots.txt/x': 'redirect',
      '/apple-touch-icon.png': 'redirect',
    };
    for (const [path, action] of Object.entries(table)) {
      expect(siteRequestAction(path), path).toBe(action);
    }
    expect(SITE_ASSET_PATHS).toEqual([
      '/robots.txt',
      '/sitemap.xml',
      '/manifest.webmanifest',
      '/sw.js',
      '/favicon.ico',
    ]);
  });

  it('isSiteHost: só os domínios listados (a porta não conta), nunca o host do APP_URL', () => {
    const hosts = siteHosts('recjota.com.br,www.recjota.com.br');
    const app = 'app.recjota.com.br';
    expect(isSiteHost('recjota.com.br', hosts, app)).toBe(true);
    expect(isSiteHost('WWW.RECJOTA.COM.BR:443', hosts, app)).toBe(true);
    expect(isSiteHost(' recjota.com.br:8080 ', hosts, app)).toBe(true);
    expect(isSiteHost('painel.recjota.com.br', hosts, app)).toBe(false);
    expect(isSiteHost('app.recjota.com.br', hosts, app)).toBe(false);
    expect(isSiteHost(null, hosts, app)).toBe(false);
    // Lista vazia: nenhum domínio vira site (a raiz segue o fluxo do painel).
    expect(isSiteHost('recjota.com.br', siteHosts(''), app)).toBe(false);
    // O domínio do painel posto na lista por engano: segue o fluxo normal (sem laço de 308).
    const withApp = siteHosts('recjota.com.br app.recjota.com.br');
    expect(isSiteHost('app.recjota.com.br', withApp, app)).toBe(false);
    expect(isSiteHost('APP.recjota.com.br:443', withApp, app)).toBe(false);
    expect(isSiteHost('recjota.com.br', withApp, app)).toBe(true);
    expect(appHost('https://APP.Recjota.com.br:8443')).toBe('app.recjota.com.br');
    expect(appHost('http://localhost:3100')).toBe('localhost');
  });

  it('siteRedirectUrl: mesmo caminho e mesma query no APP_URL; um caminho com // não troca o host', () => {
    expect(
      siteRedirectUrl('/entrar', '?voltar=%2Fpainel', 'https://app.recjota.com.br').toString(),
    ).toBe('https://app.recjota.com.br/entrar?voltar=%2Fpainel');
    expect(siteRedirectUrl('/aprovar/abc', '', 'http://localhost:3100').toString()).toBe(
      'http://localhost:3100/aprovar/abc',
    );
    const tricky = siteRedirectUrl('//evil.example/x', '?a=1', 'https://app.recjota.com.br');
    expect(tricky.host).toBe('app.recjota.com.br');
    expect(tricky.pathname).toBe('//evil.example/x');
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

  it('sem CNPJ em SITE (o do material da marca não fecha o dígito), o rodapé não mostra a linha "CNPJ"', () => {
    expect(SITE.cnpj).toBeNull();
    expect(siteCnpjLine()).toBeNull();
    expect(siteCnpjLine('  ')).toBeNull();
    // Quando o dono informar o número real, a linha volta a aparecer, como estiver em SITE.
    expect(siteCnpjLine('12.345.678/0001-95')).toBe('CNPJ 12.345.678/0001-95');
    const html = renderToStaticMarkup(
      createElement(Landing, { clientAreaUrl: 'https://app.recjota.com.br/entrar', year: 2026 }),
    );
    expect(html).toContain(SITE.legalName);
    expect(html).not.toContain('CNPJ');
    expect(html).not.toMatch(/41\.882\.106/);
  });

  it('timecode do visor em hh:mm:ss:ff a 30 quadros por segundo', () => {
    expect(formatTimecode(0)).toBe('00:00:00:00');
    expect(formatTimecode(1_000)).toBe('00:00:01:00');
    expect(formatTimecode(1_500)).toBe('00:00:01:15');
    expect(formatTimecode((3600 + 2 * 60 + 3) * 1000 + 999)).toBe('01:02:03:29');
  });
});
