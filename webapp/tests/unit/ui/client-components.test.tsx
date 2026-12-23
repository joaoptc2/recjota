import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ClientSelector } from '@/components/clients/client-selector';
import { arrivalTitle, ComingSoon } from '@/components/layout/coming-soon';
import { FutureSection } from '@/components/layout/future-section';
import { PageHeader } from '@/components/layout/page-header';
import { PortalShell } from '@/components/layout/portal-shell';
import { ColorField } from '@/components/ui/color-field';

// A casca do portal usa o caminho atual (navegação) e o botão de sair.
vi.mock('next/navigation', () => ({ usePathname: () => '/portal' }));
vi.mock('@/app/_actions/auth', () => ({ sair: async () => undefined }));

describe('componentes da Fase B (clientes)', () => {
  it('portal mostra a logo do cliente quando há; senão a inicial (TELAS-026)', () => {
    const withLogo = renderToStaticMarkup(
      <PortalShell
        clientName="Acme Café"
        clientInitial="A"
        clientLogoUrl="/api/clientes/01ABC/logo?v=logo-1.webp"
        primaryColor="#B45309"
        userName="Marcos"
        navKeys={['home', 'approvals', 'reports']}
      >
        conteúdo
      </PortalShell>,
    );
    expect(withLogo).toContain('src="/api/clientes/01ABC/logo?v=logo-1.webp"');
    expect(withLogo).toContain('data-testid="portal-logo"');
    expect(withLogo).not.toContain('data-testid="portal-initial"');

    const withoutLogo = renderToStaticMarkup(
      <PortalShell
        clientName="Acme Café"
        clientInitial="A"
        primaryColor="#B45309"
        userName="M"
        navKeys={['home', 'approvals', 'reports']}
      >
        conteúdo
      </PortalShell>,
    );
    expect(withoutLogo).toContain('data-testid="portal-initial"');
    expect(withoutLogo).not.toContain('portal-logo');
  });

  it('botões de tema e sair do cabeçalho do portal com contraste de componente (3:1): slate-500 no claro, não o slate-400 do Laravel (2,56:1 sobre branco)', () => {
    const html = renderToStaticMarkup(
      <PortalShell
        clientName="Acme Café"
        clientInitial="A"
        primaryColor="#B45309"
        userName="Marcos"
        navKeys={['home', 'approvals', 'reports']}
      >
        conteúdo
      </PortalShell>,
    );
    const header = html.slice(html.indexOf('<header'), html.indexOf('</header>'));
    const buttons = [...header.matchAll(/<button[^>]*class="([^"]*)"[^>]*>/g)].map(
      (match) => match[1]?.split(/\s+/) ?? [],
    );
    expect(buttons).toHaveLength(2);
    for (const classes of buttons) {
      expect(classes).toContain('text-slate-500');
      expect(classes).toContain('dark:text-slate-400');
      expect(classes).not.toContain('text-slate-400');
    }
  });

  it('título visível no celular só nas telas de registro', () => {
    expect(renderToStaticMarkup(<PageHeader title="Clientes" />)).toContain(
      'sr-only text-2xl lg:not-sr-only',
    );
    const record = renderToStaticMarkup(<PageHeader titleOnMobile title="Acme Café" />);
    expect(record).not.toContain('sr-only');
    expect(record).toContain('Acme Café');
  });

  it('bloco de módulo futuro diz o que vem, em que fase, e o que fazer enquanto isso', () => {
    const html = renderToStaticMarkup(
      <FutureSection
        title="Contas conectadas"
        module="A conexão com o Instagram"
        verb="chega"
        phase="C"
      >
        As contas aparecem aqui.
      </FutureSection>,
    );
    expect(html).toContain('A conexão com o Instagram chega na Fase C da nova versão');
    expect(html).toContain('Enquanto isso, faça isso no sistema atual');
    expect(html).toContain('aria-label="Contas conectadas"');
  });

  it('blocos "em breve" concordam o verbo com o módulo: sujeito plural ou composto leva "chegam" (B-29)', () => {
    expect(arrivalTitle({ module: 'A tela de integrações', verb: 'chega', phase: 'C' })).toBe(
      'A tela de integrações chega na Fase C da nova versão',
    );
    const composite = renderToStaticMarkup(
      <FutureSection
        title="Dados do cliente (LGPD)"
        module="A exportação e a exclusão de dados"
        verb="chegam"
        phase="D"
      >
        Exportar ou apagar.
      </FutureSection>,
    );
    expect(composite).toContain(
      'A exportação e a exclusão de dados chegam na Fase D da nova versão',
    );
    expect(composite).not.toContain('dados chega ');
    const plural = renderToStaticMarkup(
      <ComingSoon module="Os relatórios" verb="chegam" phase="D">
        Métricas e PDF.
      </ComingSoon>,
    );
    expect(plural).toContain('Os relatórios chegam na Fase D da nova versão');
    expect(plural).not.toContain('Os relatórios chega ');
  });

  it('campo de cor: seletor com aria-label e texto #RRGGBB (CLIENTES-157)', () => {
    const html = renderToStaticMarkup(
      <ColorField id="primaryColor" label="Cor primária" defaultValue="#AB12CD" />,
    );
    expect(html).toContain('aria-label="Escolher cor"');
    expect(html).toContain('value="#ab12cd"');
    expect(html).toContain('maxLength="7"');
    // Placeholder = a cor padrão da agência (a tinta da RecJota desde a Fase 1).
    expect(html).toContain('placeholder="#0A0A0A"');
  });

  it('seletor de cliente: some com um cliente só; "Todos os clientes" quando a tela permite; mantém os outros filtros', () => {
    const one = [{ ulid: 'A1', name: 'Acme' }];
    expect(renderToStaticMarkup(<ClientSelector options={one} selectedUlid={null} />)).toBe('');
    const html = renderToStaticMarkup(
      <ClientSelector
        options={[...one, { ulid: 'B2', name: 'Bonsai' }]}
        selectedUlid="B2"
        allowAll
        keep={{ filtro: 'ajustes' }}
      />,
    );
    expect(html).toContain('method="get"');
    expect(html).toContain('<label for="seletor-cliente" class="sr-only">Cliente</label>');
    expect(html).toContain('<option value="">Todos os clientes</option>');
    expect(html).toContain('name="cliente"');
    expect(html).toContain('<input type="hidden" name="filtro" value="ajustes"/>');
    expect(html).toMatch(/<option value="B2" selected="">Bonsai<\/option>/);
    // Troca pelo botão sempre visível, nunca ao mudar a opção (WCAG 3.2.2).
    expect(html).toMatch(/<button type="submit"[^>]*>Ver<\/button>/);
    expect(html).not.toContain('<noscript>');
  });
});
