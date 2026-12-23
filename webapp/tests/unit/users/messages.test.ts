import { describe, expect, it } from 'vitest';
import { MESSAGES, revokedLinksNoun } from '@/server/modules/users/rules';

/** Textos do módulo de usuários que dependem de número (LoginRequest do Laravel). */
describe('mensagens do login', () => {
  it('bloqueio do login: segundo no singular só com 1 (AUTH-109)', () => {
    expect(MESSAGES.tooManyLoginAttempts(1)).toBe(
      'Muitas tentativas. Tente novamente em 1 segundo.',
    );
    expect(MESSAGES.tooManyLoginAttempts(2)).toBe(
      'Muitas tentativas. Tente novamente em 2 segundos.',
    );
    expect(MESSAGES.tooManyLoginAttempts(60)).toBe(
      'Muitas tentativas. Tente novamente em 60 segundos.',
    );
  });
});

/** Revogação ao perder acesso (G8): o texto cita só as áreas que tinham link ativo. */
describe('links revogados ao perder acesso', () => {
  it('sem galeria, o texto de antes ("links de aprovação"); com galeria, cita a galeria', () => {
    expect(revokedLinksNoun({ approvalLinks: 0, galleryLinks: 0 })).toBe('links de aprovação');
    expect(revokedLinksNoun({ approvalLinks: 2, galleryLinks: 0 })).toBe('links de aprovação');
    expect(revokedLinksNoun({ approvalLinks: 0, galleryLinks: 1 })).toBe('links de galeria');
    expect(revokedLinksNoun({ approvalLinks: 1, galleryLinks: 3 })).toBe(
      'links de aprovação e de galeria',
    );
  });

  it('as mensagens de desativar, mudar papel e remover acesso usam o texto calculado', () => {
    const both = revokedLinksNoun({ approvalLinks: 1, galleryLinks: 1 });
    expect(MESSAGES.userDeactivatedLinksRevoked('Ana', both)).toBe(
      'Ana desativado(a). Ele(a) não consegue mais entrar e os links de aprovação e de galeria enviados a ele(a) deixaram de valer; nada foi apagado.',
    );
    expect(
      MESSAGES.roleChangedLinksRevoked('Ana', 'Visualizador do cliente', 'links de galeria'),
    ).toBe(
      'Ana agora é Visualizador do cliente. Os links de galeria enviados a essa pessoa deixaram de valer.',
    );
    expect(MESSAGES.memberUnlinkedWithLinks('Ana', 'Clínica Vida')).toBe(
      'Ana não tem mais acesso a Clínica Vida. Os links de aprovação enviados a essa pessoa para este cliente deixaram de valer.',
    );
  });
});
