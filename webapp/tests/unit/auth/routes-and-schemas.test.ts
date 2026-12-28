import { describe, expect, it } from 'vitest';
import {
  homeFor,
  loginUrl,
  loginWithStatus,
  ROUTES,
  safeRedirectPath,
  statusNoticeText,
} from '@/shared/routes';
import {
  acceptInvitationSchema,
  firstOwnerSchema,
  forgotPasswordSchema,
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

  it('aviso depois de redefinir a senha vai na URL só como chave conhecida (AUTH-115, AUTH-181)', () => {
    expect(loginWithStatus('senha-redefinida')).toBe('/entrar?aviso=senha-redefinida');
    expect(statusNoticeText('senha-redefinida')).toBe(
      'Senha redefinida. Faça login com a nova senha.',
    );
    for (const unknown of [
      'senha-alterada',
      'Senha redefinida.',
      '',
      undefined,
      ['senha-redefinida'],
    ]) {
      expect(statusNoticeText(unknown), String(unknown)).toBeNull();
    }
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
    ).toEqual({
      name: null,
      email: 'nova@agencia.test',
      role: 'gestor',
      clientUlid: null,
      // Sem o bloco "Acesso" (ESPEC-FASE-5, P-D10; trilha P2): todos os módulos que o papel permite.
      modulesMode: 'all',
      modules: [],
    });
    expect(
      inviteUserSchema.parse({
        email: 'nova@agencia.test',
        role: 'gestor',
        modulesMode: 'custom',
        modules: ['conteudo', 'aprovacoes'],
      }),
    ).toMatchObject({ modulesMode: 'custom', modules: ['conteudo', 'aprovacoes'] });
    expect(messages(inviteUserSchema.safeParse({ email: '', role: 'x' }))).toEqual([
      'email: Informe o e-mail de quem vai receber o convite.',
      'role: Escolha um papel válido.',
    ]);
    expect(messages(inviteUserSchema.safeParse({ email: 'nao', role: 'gestor' }))).toEqual([
      'email: O e-mail do convite não parece válido.',
    ]);
  });

  it('esqueci a senha: e-mail obrigatório e válido com as mensagens do Laravel (AUTH-111)', () => {
    expect(forgotPasswordSchema.parse({ email: '  ana@x.test ' })).toEqual({ email: 'ana@x.test' });
    for (const email of ['', '   ', undefined]) {
      expect(messages(forgotPasswordSchema.safeParse({ email })), String(email)).toEqual([
        'email: Informe seu e-mail.',
      ]);
    }
    expect(messages(forgotPasswordSchema.safeParse({ email: 'x' }))).toEqual([
      'email: Informe um e-mail válido.',
    ]);
  });

  it('redefinição: token, e-mail e senha obrigatórios, com mensagens que dizem o que fazer (AUTH-113)', () => {
    const dev = resetPasswordSchema({ production: false });
    const valid = {
      token: 't'.repeat(64),
      email: 'ana@x.test',
      password: 'senha-nova',
      passwordConfirmation: 'senha-nova',
    };
    expect(dev.safeParse(valid).success).toBe(true);
    expect(messages(dev.safeParse({ ...valid, token: '' }))).toEqual([
      'token: O link de redefinição está incompleto. Abra de novo o link do e-mail.',
    ]);
    expect(messages(dev.safeParse({ ...valid, token: undefined }))).toEqual([
      'token: O link de redefinição está incompleto. Abra de novo o link do e-mail.',
    ]);
    expect(messages(dev.safeParse({ ...valid, email: '' }))).toEqual([
      'email: Informe seu e-mail.',
    ]);
    expect(messages(dev.safeParse({ ...valid, email: 'x' }))).toEqual([
      'email: Informe um e-mail válido.',
    ]);
    expect(messages(dev.safeParse({ ...valid, password: '', passwordConfirmation: '' }))).toEqual([
      'password: Informe a nova senha.',
    ]);
    expect(
      messages(dev.safeParse({ ...valid, password: 'curta', passwordConfirmation: 'curta' })),
    ).toEqual([
      'password: A senha precisa de pelo menos 8 caracteres. Escolha uma senha mais longa.',
    ]);
    // Em produção, a política do AUTH-018 também na redefinição.
    const prod = resetPasswordSchema({ production: true });
    expect(
      messages(
        prod.safeParse({ ...valid, password: 'abcdefghij', passwordConfirmation: 'abcdefghij' }),
      ),
    ).toEqual([
      'password: A senha precisa ter ao menos um número. Inclua um número e tente de novo.',
    ]);
    expect(
      prod.safeParse({ ...valid, password: 'abcdefghi1', passwordConfirmation: 'abcdefghi1' })
        .success,
    ).toBe(true);
  });

  it('aparar texto, nunca a senha, em todos os formulários de acesso (AUTH-302)', () => {
    const password = ' senha com espaço 1 ';
    expect(
      resetPasswordSchema({ production: false }).parse({
        token: 'tok',
        email: '  Ana@X.test ',
        password,
        passwordConfirmation: password,
      }),
    ).toEqual({ token: 'tok', email: 'Ana@X.test', password, passwordConfirmation: password });
    expect(
      acceptInvitationSchema({ production: false }).parse({
        name: '  Gil Souza ',
        password,
        passwordConfirmation: password,
      }),
    ).toEqual({ name: 'Gil Souza', password, passwordConfirmation: password });
    expect(
      firstOwnerSchema.parse({
        name: ' Ana Souza ',
        email: ' ana@x.test ',
        password,
        passwordConfirmation: password,
      }),
    ).toEqual({ name: 'Ana Souza', email: 'ana@x.test', password, passwordConfirmation: password });
    // A confirmação também não é aparada: um espaço a mais não confere.
    expect(
      messages(
        acceptInvitationSchema({ production: false }).safeParse({
          name: 'Gil',
          password: 'senha-longa ',
          passwordConfirmation: 'senha-longa',
        }),
      ),
    ).toEqual(['password: A confirmação da senha não confere.']);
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
