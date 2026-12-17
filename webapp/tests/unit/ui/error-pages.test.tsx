import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import Forbidden from '@/app/forbidden';
import NotFound from '@/app/not-found';
import { ERROR_CONTENT } from '@/components/errors/error-content';
import { ErrorPanel } from '@/components/errors/error-panel';

/**
 * Páginas de erro contra os Blades do Laravel (`resources/views/errors/*.blade.php`
 * e o molde `errors/layout.blade.php`): os textos inteiros e a estrutura do cartão.
 */

function html(element: Parameters<typeof renderToStaticMarkup>[0]): string {
  return renderToStaticMarkup(element).replaceAll('<!-- -->', '');
}

describe('páginas de erro', () => {
  it('textos de 403, 404 e 429 iguais aos dos Blades, com o botão Voltar ao início (AUTH-127, AUTH-129, AUTH-130)', () => {
    expect(ERROR_CONTENT[403]).toEqual({
      code: 403,
      title: 'Você não tem acesso a isto',
      happened:
        'A sua conta não tem permissão para esta página ou este registro pertence a outro cliente.',
      whatToDo:
        'Se acha que deveria ter acesso, peça a um gestor da agência para revisar o seu papel. Nada foi alterado.',
      actionLabel: 'Voltar ao início',
    });
    expect(ERROR_CONTENT[404]).toEqual({
      code: 404,
      title: 'Página não encontrada',
      happened: 'O endereço não existe ou o registro foi removido.',
      whatToDo:
        'Confira o link que você recebeu. Se veio de um e-mail antigo, o post ou o convite pode ter sido substituído por uma versão nova.',
      actionLabel: 'Voltar ao início',
    });
    expect(ERROR_CONTENT[429]).toEqual({
      code: 429,
      title: 'Muitas tentativas em pouco tempo',
      happened: 'O sistema limita a quantidade de tentativas seguidas para proteger a sua conta.',
      whatToDo:
        'Aguarde um minuto e tente novamente. Se foi um link de aprovação, abra-o direto do e-mail em vez de recarregar várias vezes.',
      actionLabel: 'Voltar ao início',
    });
  });

  it('molde comum: cartão role=alert com Erro {código}, título, o que aconteceu, O que fazer, o texto e o botão para a raiz; o 403 nunca mostra Detalhe (AUTH-131, AUTH-128)', () => {
    for (const [page, content] of [
      [<Forbidden key="403" />, ERROR_CONTENT[403]],
      [<NotFound key="404" />, ERROR_CONTENT[404]],
    ] as const) {
      const markup = html(page);
      const card = /<div role="alert"[^>]*>(.*)<\/div><\/main>/s.exec(markup)?.[1] ?? '';
      expect(card, String(content.code)).not.toBe('');
      // A ordem do Blade: código, título, o que aconteceu, "O que fazer", texto, botão.
      const parts = [
        `Erro ${content.code}</p>`,
        `<h1 class="mt-1 text-xl font-semibold tracking-tight">${content.title}</h1>`,
        `${content.happened}</p>`,
        '<h2 class="mt-6 text-base font-semibold">O que fazer</h2>',
        `${content.whatToDo}</p>`,
        `href="/" class="btn-primary">${content.actionLabel}</a>`,
      ];
      const positions = parts.map((part) => card.indexOf(part));
      expect(positions, String(content.code)).not.toContain(-1);
      expect([...positions].sort((a, b) => a - b)).toEqual(positions);
      expect(card, String(content.code)).not.toContain('Detalhe');
    }

    // O "Detalhe" só aparece com mensagem própria; as genéricas do framework nunca.
    for (const generic of ['This action is unauthorized.', 'Forbidden', 'Not Found', '  ']) {
      expect(html(<ErrorPanel content={ERROR_CONTENT[403]} detail={generic} />)).not.toContain(
        'Detalhe',
      );
    }
    expect(
      html(
        <ErrorPanel
          content={ERROR_CONTENT[500]}
          detail="Este backup não existe mais no servidor."
        />,
      ),
    ).toContain('Detalhe: Este backup não existe mais no servidor.');
  });
});
