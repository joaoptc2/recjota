import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import Forbidden from '@/app/forbidden';
import NotFound from '@/app/not-found';
import { ERROR_CONTENT, PORTAL_FORBIDDEN_CONTENT } from '@/components/errors/error-content';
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
    // O 403 da equipe deixou o texto do Blade para citar o módulo (ESPEC-FASE-5, P-D19); o título,
    // o botão e o molde continuam os do Blade.
    expect(ERROR_CONTENT[403]).toEqual({
      code: 403,
      title: 'Você não tem acesso a isto',
      happened:
        'A sua conta não tem permissão para esta ação, este módulo não está liberado para você ou o registro pertence a outro cliente.',
      whatToDo:
        'Se acha que deveria ter acesso, peça a quem cuida da equipe na agência para revisar o seu papel e os seus módulos. Nada foi alterado.',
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

  it('403 do portal (P-D19, revisão adversarial): sem "módulo" nem "permissão", com o próximo passo', () => {
    expect(PORTAL_FORBIDDEN_CONTENT).toEqual({
      code: 403,
      title: 'Você não tem acesso a isto',
      happened: 'Você não tem acesso a esta área.',
      whatToDo: 'Se acha que deveria ter, fale com a agência.',
      actionLabel: 'Voltar ao início',
    });
    const portalText = Object.values(PORTAL_FORBIDDEN_CONTENT).join(' ').toLowerCase();
    expect(portalText).not.toMatch(/módulo|modulo|permiss/);
    // O da equipe diz o que pode ter barrado: papel, módulo ou cliente.
    expect(ERROR_CONTENT[403].happened).toContain('módulo');
    expect(html(<ErrorPanel content={PORTAL_FORBIDDEN_CONTENT} />)).toContain(
      'Você não tem acesso a esta área.',
    );
  });

  it('molde comum: cartão role=alert com Erro {código}, título, o que aconteceu, O que fazer, o texto e o botão para a raiz; o 403 nunca mostra Detalhe (AUTH-131, AUTH-128)', async () => {
    // A página do 403 escolhe o texto pelo tipo do usuário; fora de uma requisição, o da equipe.
    for (const [page, content] of [
      [await Forbidden(), ERROR_CONTENT[403]],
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
