import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Alert, Badge, EmptyState, NEUTRAL_BADGE, Stat } from '@/components/ui/display';
import { Field, Input } from '@/components/ui/form';
import { Pagination } from '@/components/ui/pagination';
import { mobileColumns, Table, type TableColumn } from '@/components/ui/table';
import { PostStatus } from '@/shared/enums';
import { componentClasses } from './component-classes';

interface Row {
  id: string;
  name: string;
  status: string;
}

const columns: TableColumn<Row>[] = [
  { key: 'name', header: 'Nome', cell: (row) => row.name, primary: true },
  { key: 'status', header: 'Situação', cell: (row) => row.status },
  { key: 'id', header: 'Código', cell: (row) => row.id, hideOnMobile: true },
];

describe('componentes de UI', () => {
  it('tabela vira cartões no celular: título = coluna principal, colunas ocultas fora', () => {
    const { primary, details } = mobileColumns(columns);
    expect(primary?.key).toBe('name');
    expect(details.map((column) => column.key)).toEqual(['status']);

    const html = renderToStaticMarkup(
      <Table
        columns={columns}
        rows={[{ id: 'r1', name: 'Acme Café', status: 'Ativo' }]}
        rowKey={(row) => row.id}
        caption="Clientes"
        empty="vazio"
      />,
    );
    expect(html).toContain('<caption class="sr-only">Clientes</caption>');
    expect(html).toContain('<th scope="col"');
    // Lista de cartões (só abaixo de 768 px) com "rótulo: valor".
    expect(html).toMatch(/<ul class="space-y-2 md:hidden" aria-label="Clientes">/);
    expect(html).toContain('<dt class="text-slate-500 dark:text-slate-400">Situação</dt>');
    expect(html).not.toMatch(/<dt[^>]*>Código<\/dt>/);
  });

  it('tabela sem linhas mostra o estado vazio recebido', () => {
    const html = renderToStaticMarkup(
      <Table
        columns={columns}
        rows={[]}
        rowKey={(row) => row.id}
        caption="Clientes"
        empty={
          <EmptyState title="Nenhum cliente atribuído a você">
            Peça a um administrador para vincular você a um cliente.
          </EmptyState>
        }
      />,
    );
    expect(html).not.toContain('<table');
    expect(html).toContain('Nenhum cliente atribuído a você');
  });

  it('estado vazio só mostra o botão com rótulo e destino (TELAS-049)', () => {
    const withAction = renderToStaticMarkup(
      <EmptyState
        title="Nenhuma conta conectada"
        action={{ label: 'Conectar Instagram', href: '/painel/clientes' }}
      >
        Conecte uma conta na página do cliente.
      </EmptyState>,
    );
    expect(withAction).toContain('href="/painel/clientes"');
    expect(withAction).toContain('Conectar Instagram');
    const withoutAction = renderToStaticMarkup(
      <EmptyState title="Nada aqui">Próximo passo.</EmptyState>,
    );
    expect(withoutAction).not.toContain('<a');
  });

  it('indicador sem valor mostra "indisponível", nunca zero', () => {
    expect(renderToStaticMarkup(<Stat label="Alcance" value={null} />)).toContain('indisponível');
    const zero = renderToStaticMarkup(<Stat label="Falhas" value={0} tone="good" />);
    expect(zero).toContain('>0<');
    expect(zero).toContain('text-emerald-600');
  });

  it('"indisponível" legível no tema claro: slate-500 sobre branco (4,76:1), slate-400 só no escuro', () => {
    const html = renderToStaticMarkup(<Stat label="Seguidores" value={null} />);
    const classes = /<p class="([^"]*)">indisponível<\/p>/.exec(html)?.[1]?.split(/\s+/) ?? [];
    expect(classes).toContain('text-slate-500');
    expect(classes).toContain('dark:text-slate-400');
    // slate-400 (#94a3b8) sobre branco dá 2,56:1, abaixo dos 4,5:1 da WCAG AA.
    expect(classes).not.toContain('text-slate-400');
  });

  it('selo "Cancelado" legível no claro: slate-600 sobre slate-100 (no Laravel, slate-500: 4,35:1; B-27)', () => {
    const classes = PostStatus.badgeClasses(PostStatus.Canceled).split(/\s+/);
    expect(classes).toContain('text-slate-600');
    expect(classes).toContain('dark:text-slate-400');
    expect(classes).not.toContain('text-slate-500');
    expect(classes).not.toContain('text-slate-400');
  });

  it('placeholder dos campos legível: slate-500 no claro (4,76:1 sobre branco), slate-400 só no escuro (B-27)', () => {
    const css = readFileSync(join(__dirname, '..', '..', '..', 'src/app/globals.css'), 'utf8');
    // Cada estado do .input é uma regra própria (ARQUITETURA §15): ::placeholder → placeholder:.
    const input = componentClasses(css, '.input');
    expect(input).toContain('placeholder:text-slate-500');
    expect(input).toContain('dark:placeholder:text-slate-400');
    // slate-400 sobre branco dá 2,56:1 (no Laravel, app.css:78).
    expect(input).not.toContain('placeholder:text-slate-400');
  });

  it('alerta sempre com role="status" e o tom pedido', () => {
    const html = renderToStaticMarkup(<Alert type="error">Falhou.</Alert>);
    expect(html).toContain('role="status"');
    expect(html).toContain('bg-rose-50');

    // Os três tipos do `x-alert` do Laravel (TELAS-047), com as mesmas classes nos dois
    // temas; o padrão é `info`.
    const tones = {
      info: 'border-sky-200 bg-sky-50 text-sky-800 dark:border-sky-900 dark:bg-sky-950 dark:text-sky-200',
      success:
        'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950 dark:text-emerald-200',
      error:
        'border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-900 dark:bg-rose-950 dark:text-rose-200',
    } as const;
    for (const [type, classes] of Object.entries(tones) as [keyof typeof tones, string][]) {
      const alert = renderToStaticMarkup(<Alert type={type}>Texto</Alert>);
      const own = /^<div role="status" class="([^"]*)"/.exec(alert)?.[1]?.split(/\s+/) ?? [];
      expect(own, type).toEqual(expect.arrayContaining(classes.split(' ')));
      expect(own, type).toEqual(
        expect.arrayContaining(['rounded-lg', 'border', 'px-4', 'py-3', 'text-sm']),
      );
    }
    expect(renderToStaticMarkup(<Alert>Texto</Alert>)).toContain('bg-sky-50');

    // Divergência (ARQUITETURA §15): dentro de uma região que já anuncia, sem o papel —
    // o leitor de tela não lê o mesmo texto duas vezes.
    const quiet = renderToStaticMarkup(
      <Alert type="success" live={false}>
        Salvo.
      </Alert>,
    );
    expect(quiet).not.toContain('role=');
    expect(quiet).toContain('bg-emerald-50');
  });

  it('indicador: rótulo em maiúsculas de 12 px, valor de 24 px, dica opcional e os tons default, alert, warn e good do x-stat (TELAS-048)', () => {
    const tones = {
      default: 'text-slate-900 dark:text-slate-50',
      alert: 'text-rose-600 dark:text-rose-400',
      warn: 'text-amber-600 dark:text-amber-400',
      good: 'text-emerald-600 dark:text-emerald-400',
    } as const;
    for (const [tone, classes] of Object.entries(tones) as [keyof typeof tones, string][]) {
      const html = renderToStaticMarkup(<Stat label="Alcance" value="1.234" tone={tone} />);
      expect(html, tone).toMatch(/^<div class="card p-4">/);
      expect(html, tone).toContain(
        '<p class="text-xs font-medium uppercase tracking-wide text-slate-500 dark:text-slate-400">Alcance</p>',
      );
      expect(html, tone).toContain(`<p class="mt-1 text-2xl font-semibold ${classes}">1.234</p>`);
      // Sem dica, nenhum terceiro parágrafo.
      expect(html.match(/<p /g), tone).toHaveLength(2);
    }
    expect(renderToStaticMarkup(<Stat label="Alcance" value="1" />)).toContain(tones.default);
    expect(
      renderToStaticMarkup(<Stat label="Alcance" value="1" hint="últimos 30 dias" />),
    ).toContain('<p class="mt-1 text-xs text-slate-500 dark:text-slate-400">últimos 30 dias</p>');
  });

  it('selo: span .badge com o cinza do x-badge do Laravel por padrão e a cor que a tela passar (TELAS-416)', () => {
    expect(renderToStaticMarkup(<Badge>Ativo</Badge>)).toBe(
      '<span class="badge bg-slate-100 text-slate-600 ring-slate-500/20 dark:bg-slate-500/10 dark:text-slate-300 dark:ring-slate-400/30">Ativo</span>',
    );
    expect(NEUTRAL_BADGE).toBe(
      'bg-slate-100 text-slate-600 ring-slate-500/20 dark:bg-slate-500/10 dark:text-slate-300 dark:ring-slate-400/30',
    );
    const colored = renderToStaticMarkup(
      <Badge classes={PostStatus.badgeClasses(PostStatus.Approved)}>Aprovado</Badge>,
    );
    expect(colored).toBe(
      `<span class="badge ${PostStatus.badgeClasses(PostStatus.Approved)}">Aprovado</span>`,
    );
    // A classe .badge é a do app.css do Laravel.
    const css = readFileSync(join(__dirname, '..', '..', '..', 'src/app/globals.css'), 'utf8');
    expect(/\.badge\s*\{\s*@apply ([^;]*);/.exec(css)?.[1]).toBe(
      'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset',
    );
  });

  it('campo com erro mostra a mensagem abaixo com o id ligado ao campo', () => {
    const html = renderToStaticMarkup(
      <Field id="email" label="E-mail" errors={['Informe seu e-mail.']}>
        <Input id="email" aria-invalid aria-describedby="email-erro" />
      </Field>,
    );
    expect(html).toContain('<label class="label" for="email">E-mail</label>');
    expect(html).toContain('<p id="email-erro"');
    expect(html).toContain('Informe seu e-mail.');
  });

  it('paginação em pt-BR com página atual marcada e links preservando filtros', () => {
    const html = renderToStaticMarkup(
      <Pagination
        page={2}
        totalPages={5}
        basePath="/painel/biblioteca"
        searchParams={{ cliente: '01ABC' }}
        perPage={24}
        totalItems={110}
      />,
    );
    expect(html).toContain('aria-label="Paginação"');
    expect(html).toContain('Mostrando 25–48 de 110');
    expect(html).toContain('Anterior');
    expect(html).toContain('Próxima');
    expect(html).toContain('aria-current="page"');
    expect(html).toContain('href="/painel/biblioteca?cliente=01ABC&amp;pagina=3"');
    expect(html).toContain('href="/painel/biblioteca?cliente=01ABC"');
  });

  it('paginação de uma página só não mostra navegação', () => {
    expect(renderToStaticMarkup(<Pagination page={1} totalPages={1} basePath="/x" />)).toBe('');
  });
});
