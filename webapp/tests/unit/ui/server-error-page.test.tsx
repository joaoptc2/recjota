import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import ErrorPage from '@/app/error';
import GlobalError from '@/app/global-error';
import { AgencyNameProvider } from '@/components/errors/agency-name';
import { ERROR_CONTENT } from '@/components/errors/error-content';

/**
 * O 500 (`src/app/error.tsx`, TELAS-193/TELAS-195/TELAS-402): é a página que aparece
 * também com o banco fora do ar (decisão em ARQUITETURA §15). Em produção o navegador
 * recebe só o `digest` do erro, nunca a mensagem do servidor.
 */
function html(error: unknown): string {
  return renderToStaticMarkup(<ErrorPage error={error} retry={() => undefined} />).replaceAll(
    '<!-- -->',
    '',
  );
}

describe('página 500', () => {
  it('molde das páginas de erro com o código do registro, "Tentar de novo" e "Voltar ao início"; nada da mensagem do servidor nem do roteiro do hPanel (TELAS-195, TELAS-402)', () => {
    const error = Object.assign(
      new Error('connect ECONNREFUSED 127.0.0.1:5432 password authentication failed'),
      { digest: '2817384950' },
    );
    const page = html(error);
    const content = ERROR_CONTENT[500];
    const parts = [
      `Erro ${content.code}</p>`,
      `>${content.title}</h1>`,
      `>${content.happened}</p>`,
      '>O que fazer</h2>',
      `>${content.whatToDo}</p>`,
      '>Tentar de novo</button>',
      `href="/" class="btn-secondary">${content.actionLabel}</a>`,
      'Detalhe: código do registro 2817384950',
    ];
    const positions = parts.map((part) => page.indexOf(part));
    expect(positions).not.toContain(-1);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
    expect(page).toContain('role="alert"');
    for (const leak of ['ECONNREFUSED', '5432', 'password', 'hPanel', 'DB_PASSWORD', '.env']) {
      expect(page).not.toContain(leak);
    }

    // Sem digest (erro do próprio navegador), sem a linha "Detalhe".
    expect(html(new Error('x'))).not.toContain('Detalhe');
  });

  it('página 500: textos do Laravel, Tentar de novo e Voltar ao início, Detalhe com o código do registro (CLIENTES-113)', () => {
    // Os textos de resources/views/errors/500.blade.php.
    expect(ERROR_CONTENT[500]).toEqual({
      code: 500,
      title: 'Algo deu errado do nosso lado',
      happened:
        'Um erro inesperado interrompeu o que você estava fazendo. O ocorrido foi registrado.',
      whatToDo:
        'Tente de novo em instantes. Se persistir, avise o suporte da agência informando o horário e o que estava fazendo.',
      actionLabel: 'Voltar ao início',
    });
    const error = Object.assign(new Error('falha'), { digest: '99' });

    // Dentro do layout raiz: aba "{erro} — {agência}", como o 403 e o 404 (ARQUITETURA §15).
    const page = renderToStaticMarkup(
      <AgencyNameProvider name="Agência Demo">
        <ErrorPage error={error} retry={() => undefined} />
      </AgencyNameProvider>,
    ).replaceAll('<!-- -->', '');
    expect(page).toContain('<title>Algo deu errado do nosso lado — Agência Demo</title>');
    expect(page).toMatch(
      /<button type="button"[^>]*>Tentar de novo<\/button><a href="\/" class="btn-secondary">Voltar ao início<\/a>/,
    );
    expect(page).toContain('Detalhe: código do registro 99');

    // Fora do layout raiz (global-error): os mesmos textos, botões e "Detalhe", aba só com o
    // erro, documento próprio em pt-BR e fora dos buscadores.
    const global = renderToStaticMarkup(
      <GlobalError error={error} retry={() => undefined} />,
    ).replaceAll('<!-- -->', '');
    expect(global).toMatch(/^<html lang="pt-BR">/);
    expect(global).toContain('<title>Algo deu errado do nosso lado</title>');
    expect(global).toContain('<meta name="robots" content="noindex, nofollow"/>');
    for (const text of [
      'Erro 500',
      ERROR_CONTENT[500].happened,
      'O que fazer',
      ERROR_CONTENT[500].whatToDo,
      '>Tentar de novo</button>',
      '>Voltar ao início</a>',
      'Detalhe: código do registro 99',
    ]) {
      expect(global).toContain(text);
    }
    expect(global).toContain('role="alert"');
  });
});
