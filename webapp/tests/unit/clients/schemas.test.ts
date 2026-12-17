import { describe, expect, it } from 'vitest';
import { PANEL_NOTICES, panelNoticeText, withPanelNotice } from '@/shared/panel-notices';
import { BRAZIL_TIMEZONES, isKnownTimeZone, otherTimeZones } from '@/shared/rules/timezones';
import {
  clientFormSchema,
  clientSettingsFormSchema,
  isCalendarDate,
} from '@/shared/schemas/clients';
import { agencyBrandingSchema } from '@/shared/schemas/settings';
import { changeUserRoleSchema, clientMemberSchema } from '@/shared/schemas/users';

function issues(result: {
  success: boolean;
  error?: { issues: Array<{ path: PropertyKey[]; message: string }> };
}) {
  return Object.fromEntries(
    (result.error?.issues ?? []).map((issue) => [issue.path.join('.'), issue.message]),
  );
}

describe('schema do branding da agência (CLIENTES-089, CLIENTES-090, CLIENTES-045)', () => {
  it('normaliza: nome aparado, e-mail minúsculo, cor maiúscula', () => {
    expect(
      agencyBrandingSchema.parse({
        agencyName: '  Agência Nova  ',
        supportEmail: ' Suporte@Nova.TEST ',
        primaryColor: ' #ab12cd ',
      }),
    ).toEqual({
      agencyName: 'Agência Nova',
      supportEmail: 'suporte@nova.test',
      primaryColor: '#AB12CD',
    });
  });

  it('mensagens do Laravel e limites com texto pt-BR', () => {
    expect(issues(agencyBrandingSchema.safeParse({}))).toEqual({
      agencyName: 'Informe o nome da agência.',
      supportEmail: 'Informe o e-mail de suporte.',
      primaryColor: 'Escolha a cor primária.',
    });
    expect(
      issues(
        agencyBrandingSchema.safeParse({
          agencyName: 'a'.repeat(81),
          supportEmail: 'sem-arroba',
          primaryColor: '#12345',
        }),
      ),
    ).toEqual({
      agencyName: 'O nome da agência pode ter no máximo 80 caracteres. Abrevie e tente de novo.',
      supportEmail: 'O e-mail de suporte não parece válido.',
      primaryColor: 'A cor precisa estar no formato #RRGGBB, por exemplo #4F46E5.',
    });
    expect(
      agencyBrandingSchema.safeParse({
        agencyName: 'a'.repeat(80),
        supportEmail: 'a@b.co',
        primaryColor: '#000000',
      }).success,
    ).toBe(true);
    // z.email() é mais estrito que a regra `email` do Laravel (decisão na
    // ARQUITETURA, seção 16): domínio sem ponto e `!#$%&*/=?^{|}~` na parte
    // local, aceitos lá, são recusados aqui (CLIENTES-309).
    for (const supportEmail of ['suporte@localhost', 'a!b@agencia.com.br', 'x{y}@agencia.com.br']) {
      expect(
        issues(
          agencyBrandingSchema.safeParse({
            agencyName: 'A',
            supportEmail,
            primaryColor: '#000000',
          }),
        ),
      ).toEqual({ supportEmail: 'O e-mail de suporte não parece válido.' });
    }
    expect(
      agencyBrandingSchema.safeParse({
        agencyName: 'A',
        supportEmail: 'suporte+site@agencia.com.br',
        primaryColor: '#000000',
      }).success,
    ).toBe(true);
    // #RGB curto não passa (regra do Laravel exige 6 dígitos).
    expect(
      agencyBrandingSchema.safeParse({
        agencyName: 'A',
        supportEmail: 'a@b.co',
        primaryColor: '#abc',
      }).success,
    ).toBe(false);
  });
});

describe('schema do cliente', () => {
  it('opcionais vazios viram nulo; cor em maiúsculas; data do calendário', () => {
    expect(
      clientFormSchema.parse({
        name: ' Acme ',
        legalName: ' ',
        document: '',
        timezone: 'America/Manaus',
        contractStart: '2028-02-29',
        status: 'paused',
        notes: undefined,
        primaryColor: '#b45309',
      }),
    ).toEqual({
      name: 'Acme',
      legalName: null,
      document: null,
      timezone: 'America/Manaus',
      contractStart: '2028-02-29',
      status: 'paused',
      notes: null,
      primaryColor: '#B45309',
    });
  });

  it('recusa nome vazio, documento longo, fuso desconhecido, data impossível, situação e cor inválidas', () => {
    expect(
      issues(
        clientFormSchema.safeParse({
          name: '',
          document: '1'.repeat(33),
          timezone: 'Marte/Olympus',
          contractStart: '2027-02-29',
          status: 'archived',
          primaryColor: 'blue',
        }),
      ),
    ).toEqual({
      name: 'Informe o nome do cliente.',
      document: 'O documento pode ter no máximo 32 caracteres. Confira o CNPJ ou CPF digitado.',
      timezone: 'Fuso horário desconhecido. Escolha um fuso da lista.',
      contractStart:
        'Data inválida. Escolha a data de início do contrato no calendário ou deixe em branco.',
      status: 'Escolha uma situação válida para o cliente.',
      primaryColor: 'A cor precisa estar no formato #RRGGBB, por exemplo #4F46E5.',
    });
    expect(issues(clientFormSchema.safeParse({ name: 'A', status: 'active' })).timezone).toBe(
      'Escolha o fuso horário do cliente.',
    );
  });

  it('isCalendarDate só aceita AAAA-MM-DD existente', () => {
    expect(isCalendarDate('2026-12-31')).toBe(true);
    expect(isCalendarDate('2026-02-29')).toBe(false);
    expect(isCalendarDate('2026-13-01')).toBe(false);
    expect(isCalendarDate('31/12/2026')).toBe(false);
  });
});

describe('schema da configuração de aprovação', () => {
  it('caixas marcadas chegam como "on"; ausentes viram falso; prazo inteiro de 1 a 720', () => {
    expect(
      clientSettingsFormSchema.parse({
        approvalRequired: 'on',
        approvalDeadlineHours: '72',
        brandGuidelines: '  ',
      }),
    ).toEqual({
      approvalRequired: true,
      internalReviewRequired: false,
      autoPublishOnApproval: false,
      approvalDeadlineHours: 72,
      brandGuidelines: null,
    });
    expect(issues(clientSettingsFormSchema.safeParse({ approvalDeadlineHours: 'abc' }))).toEqual({
      approvalDeadlineHours: 'Informe o prazo de decisão em horas.',
    });
    expect(clientSettingsFormSchema.safeParse({ approvalDeadlineHours: '720' }).success).toBe(true);
  });
});

describe('schemas de usuários', () => {
  it('papel precisa ser um dos seis; pessoa precisa ser escolhida', () => {
    expect(changeUserRoleSchema.safeParse({ role: 'gestor' }).success).toBe(true);
    expect(issues(changeUserRoleSchema.safeParse({ role: 'chefe' }))).toEqual({
      role: 'Escolha um papel válido.',
    });
    expect(issues(clientMemberSchema.safeParse({ userUlid: ' ' }))).toEqual({
      userUlid: 'Escolha uma pessoa da equipe na lista.',
    });
  });
});

describe('fusos do cadastro do cliente', () => {
  it('Brasil primeiro, sem repetir na lista dos outros; validação por Intl', () => {
    expect(BRAZIL_TIMEZONES[0]).toBe('America/Sao_Paulo');
    const others = otherTimeZones();
    expect(others).not.toContain('America/Sao_Paulo');
    expect(others).toContain('Europe/Lisbon');
    expect(BRAZIL_TIMEZONES.every(isKnownTimeZone)).toBe(true);
    expect(isKnownTimeZone('Lua/Base')).toBe(false);
    expect(isKnownTimeZone('')).toBe(false);
    expect(isKnownTimeZone(42)).toBe(false);
  });
});

describe('avisos do painel depois de redirecionar', () => {
  it('só chaves conhecidas viram texto', () => {
    expect(panelNoticeText('cliente-criado')).toBe(PANEL_NOTICES['cliente-criado']);
    expect(panelNoticeText('<script>')).toBeNull();
    expect(panelNoticeText(['cliente-criado'])).toBeNull();
    expect(withPanelNotice('/painel/clientes/X', 'cliente-criado')).toBe(
      '/painel/clientes/X?aviso=cliente-criado',
    );
    expect(withPanelNotice('/a?b=1', 'cliente-criado')).toBe('/a?b=1&aviso=cliente-criado');
  });
});
