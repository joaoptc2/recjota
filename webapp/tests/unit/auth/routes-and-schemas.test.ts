import { describe, expect, it } from 'vitest';
import { homeFor, loginUrl, ROUTES, safeRedirectPath } from '@/shared/routes';
import {
  acceptInvitationSchema,
  firstOwnerSchema,
  inviteUserSchema,
  loginSchema,
  resetPasswordSchema,
} from '@/shared/schemas/auth';

function messages(result: {
  success: boolean;
  error?: { issues: { path: PropertyKey[]; message: string }[] };
}) {
  return (result.error?.issues ?? []).map((issue) => `${issue.path.join('.')}: ${issue.message}`);
}

describe('rotas', () => {
  it('área inicial por tipo e URLs de token', () => {
    expect(homeFor('agency')).toBe('/painel');
    expect(homeFor('client')).toBe('/portal');
    expect(ROUTES.invitation('abc')).toBe('/convite/abc');
    expect(ROUTES.resetPassword('tok', 'a+b@x.test')).toBe(
      '/redefinir-senha/tok?email=a%2Bb%40x.test',
    );
  });

  it('só aceita caminho relativo do próprio site para voltar depois do login', () => {
    expect(safeRedirectPath('/painel/posts?x=1')).toBe('/painel/posts?x=1');
    for (const bad of [
      'https://evil.test',
      '//evil.test',
      '/\\evil.test',
      'painel',
      '',
      ' ',
      null,
      42,
      '/a\nb',
    ]) {
      expect(safeRedirectPath(bad), String(bad)).toBeNull();
    }
    expect(loginUrl('/painel')).toBe('/entrar?voltar=%2Fpainel');
    expect(loginUrl('/')).toBe('/entrar');
    expect(loginUrl('//evil')).toBe('/entrar');
    expect(loginUrl(null, 'desativada')).toBe('/entrar?conta=desativada');
  });
});

describe('schemas de formulário', () => {
  it('login: e-mail aparado, senha nunca aparada, mensagens do Laravel', () => {
    const ok = loginSchema.parse({ email: '  ana@x.test ', password: ' com espaço ' });
    expect(ok).toEqual({ email: 'ana@x.test', password: ' com espaço ' });
    expect(messages(loginSchema.safeParse({ email: '', password: '' }))).toEqual([
      'email: Informe seu e-mail.',
      'password: Informe sua senha.',
    ]);
    expect(messages(loginSchema.safeParse({ email: 'x', password: 'y' }))).toEqual([
      'email: Informe um e-mail válido.',
    ]);
  });

  it('política de senha: produção exige 10 com letra e número; fora, 8', () => {
    const dev = acceptInvitationSchema({ production: false });
    const prod = acceptInvitationSchema({ production: true });
    const base = { name: 'Ana' };
    expect(
      dev.safeParse({ ...base, password: 'abcdefgh', passwordConfirmation: 'abcdefgh' }).success,
    ).toBe(true);
    expect(
      messages(prod.safeParse({ ...base, password: 'abcdefgh', passwordConfirmation: 'abcdefgh' })),
    ).toEqual([
      'password: A senha precisa de pelo menos 10 caracteres. Escolha uma senha mais longa.',
      'password: A senha precisa ter ao menos um número. Inclua um número e tente de novo.',
    ]);
    expect(
      messages(
        prod.safeParse({ ...base, password: '1234567890', passwordConfirmation: '1234567890' }),
      ),
    ).toEqual([
      'password: A senha precisa ter ao menos uma letra. Inclua uma letra e tente de novo.',
    ]);
    expect(
      prod.safeParse({ ...base, password: 'senha-forte-1', passwordConfirmation: 'senha-forte-1' })
        .success,
    ).toBe(true);
    expect(
      messages(
        resetPasswordSchema({ production: false }).safeParse({
          token: 't',
          email: 'a@x.test',
          password: 'abcdefgh',
          passwordConfirmation: 'abcdefgX',
        }),
      ),
    ).toEqual(['password: A confirmação da senha não confere.']);
  });

  it('convite: e-mail normalizado, nome vazio vira nulo, papel validado', () => {
    expect(
      inviteUserSchema.parse({ name: '  ', email: ' Nova@Agencia.TEST ', role: 'gestor' }),
    ).toEqual({ name: null, email: 'nova@agencia.test', role: 'gestor', clientUlid: null });
    expect(messages(inviteUserSchema.safeParse({ email: '', role: 'x' }))).toEqual([
      'email: Informe o e-mail de quem vai receber o convite.',
      'role: Escolha um papel válido.',
    ]);
    expect(messages(inviteUserSchema.safeParse({ email: 'nao', role: 'gestor' }))).toEqual([
      'email: O e-mail do convite não parece válido.',
    ]);
  });

  it('primeiro proprietário: mínimo 10 sem exigir letra e número', () => {
    expect(
      firstOwnerSchema.safeParse({
        name: 'Ana',
        email: 'a@x.test',
        password: '1234567890',
        passwordConfirmation: '1234567890',
      }).success,
    ).toBe(true);
    expect(
      messages(
        firstOwnerSchema.safeParse({
          name: 'Ana',
          email: 'a@x.test',
          password: 'curta',
          passwordConfirmation: 'curta',
        }),
      ),
    ).toEqual(['password: A senha do proprietário precisa de pelo menos 10 caracteres.']);
  });
});
