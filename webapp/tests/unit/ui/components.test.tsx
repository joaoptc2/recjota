import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Alert, EmptyState, Stat } from '@/components/ui/display';
import { Field, Input } from '@/components/ui/form';
import { Pagination } from '@/components/ui/pagination';
import { mobileColumns, Table, type TableColumn } from '@/components/ui/table';
import { PostStatus } from '@/shared/enums';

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
    const input = /\.input\s*\{\s*@apply ([^;]*);/.exec(css)?.[1]?.split(/\s+/) ?? [];
    expect(input).toContain('placeholder:text-slate-500');
    expect(input).toContain('dark:placeholder:text-slate-400');
    // slate-400 sobre branco dá 2,56:1 (no Laravel, app.css:78).
    expect(input).not.toContain('placeholder:text-slate-400');
  });

  it('alerta sempre com role="status" e o tom pedido', () => {
    const html = renderToStaticMarkup(<Alert type="error">Falhou.</Alert>);
    expect(html).toContain('role="status"');
    expect(html).toContain('bg-rose-50');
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
