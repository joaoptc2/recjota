import {
  Calendar,
  ChartLine,
  File,
  Image,
  Images,
  LayoutDashboard,
  Link,
  ListChecks,
  LogOut,
  Menu,
  PenLine,
  Settings,
  Signature,
  SquareCheckBig,
  Sun,
  Users,
} from 'lucide-react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ICONS, Icon } from '@/components/ui/icons';

/**
 * Ícones do `../app/Support/Icons.php` (TELAS-038/039) trocados pelos equivalentes do
 * lucide-react (Adaptação 9 de docs/paridade/telas.md, ARQUITETURA §14 e §15): mesmo
 * nome, traço 1.7, 20 px e `aria-hidden`.
 */
describe('ícones', () => {
  it('cada nome do Icons.php aponta o equivalente do lucide-react; approvals é o visto saindo do quadrado aberto (SquareCheckBig, TELAS-039)', () => {
    expect(ICONS).toMatchObject({
      dashboard: LayoutDashboard,
      clients: Users,
      calendar: Calendar,
      approvals: SquareCheckBig,
      media: Image,
      galleries: Images,
      // Contratos no portal (Fase 3, ESPEC-FASES-2-4 B25: `Signature`, não `FileSignature`).
      contracts: Signature,
      tasks: ListChecks,
      reports: ChartLine,
      settings: Settings,
      integrations: Link,
      files: File,
      briefs: PenLine,
      menu: Menu,
      theme: Sun,
      logout: LogOut,
    });

    // O desenho do `approvals` do Laravel: o visto (`M9 11l3 3L22 4`) sai do quadrado,
    // que fica aberto no canto de cima à direita. O SquareCheck desenha o visto dentro de
    // um quadrado fechado (`<rect>`), outro ícone.
    const approvals = renderToStaticMarkup(<Icon name="approvals" />);
    expect(approvals).toContain('d="m9 11 3 3L22 4"');
    expect(approvals).not.toContain('<rect');
  });

  it('traço 1.7, 20 px e escondido do leitor de tela, como o Icons::get do Laravel', () => {
    for (const name of Object.keys(ICONS) as (keyof typeof ICONS)[]) {
      const svg = /<svg[^>]*>/.exec(renderToStaticMarkup(<Icon name={name} />))?.[0] ?? '';
      expect(svg, name).toContain('aria-hidden="true"');
      expect(svg, name).toContain('width="20"');
      expect(svg, name).toContain('height="20"');
      expect(svg, name).toContain('stroke-width="1.7"');
      expect(svg, name).toContain('fill="none"');
      expect(svg, name).toContain('stroke="currentColor"');
    }
  });
});
