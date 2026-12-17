import { describe, expect, it } from 'vitest';
import { AUDITABLE_ATTRIBUTES, auditableValues, auditProperties } from '@/server/audit';

describe('auditoria: só colunas auditáveis, só o que mudou', () => {
  const before = {
    id: 1,
    name: 'Ana',
    email: 'ana@x.test',
    password: 'hash-antigo',
    rememberToken: 'abc',
    isActive: true,
    timezone: 'America/Sao_Paulo',
    lastLoginAt: new Date('2026-01-01T00:00:00Z'),
  };

  it('created grava os atributos auditáveis presentes, em snake_case', () => {
    expect(auditProperties('User', 'created', null, before)).toEqual({
      attributes: {
        name: 'Ana',
        email: 'ana@x.test',
        is_active: true,
        timezone: 'America/Sao_Paulo',
      },
    });
  });

  it('restored grava todos os atributos auditáveis, como o created (a conta desconectada que volta; CLIENTES-068)', () => {
    const account = {
      username: 'loja',
      displayName: 'Loja',
      accountType: 'BUSINESS',
      connectionStatus: 'expired',
      tokenExpiresAt: new Date('2026-12-01T00:00:00Z'),
      scopes: ['instagram_business_basic'],
      accessToken: 'segredo',
      deletedAt: null,
    };
    expect(auditProperties('SocialAccount', 'restored', null, account)).toEqual({
      attributes: {
        username: 'loja',
        display_name: 'Loja',
        account_type: 'BUSINESS',
        connection_status: 'expired',
        token_expires_at: '2026-12-01T00:00:00.000Z',
        scopes: ['instagram_business_basic'],
      },
    });
    expect(auditProperties('SocialAccount', 'restored', null, account)).toEqual(
      auditProperties('SocialAccount', 'created', null, account),
    );
  });

  it('updated grava só as colunas auditáveis que mudaram (antes e depois)', () => {
    const after = { ...before, isActive: false, password: 'hash-novo', lastLoginAt: new Date() };
    expect(auditProperties('User', 'updated', before, after)).toEqual({
      attributes: { is_active: false },
      old: { is_active: true },
    });
  });

  it('mudança só em coluna não auditável (senha, last_login_at) não grava nada', () => {
    const after = { ...before, password: 'outro', rememberToken: 'xyz', lastLoginAt: new Date() };
    expect(auditProperties('User', 'updated', before, after)).toBeNull();
  });

  it('deleted grava os valores antigos; datas viram ISO', () => {
    const post = { status: 'draft', scheduledAt: new Date('2026-12-10T12:00:00Z'), caption: 'Oi' };
    expect(auditProperties('Post', 'deleted', post, null)).toEqual({
      old: { status: 'draft', scheduled_at: '2026-12-10T12:00:00.000Z', caption: 'Oi' },
    });
  });

  it('as colunas auditadas de cada model são as do $auditable do Laravel (CLIENTES-069)', () => {
    // Copiadas de app/Models/{Client,ClientSetting,User,Post,SocialAccount,CloudConnection}.php.
    expect(AUDITABLE_ATTRIBUTES).toEqual({
      Client: ['name', 'legal_name', 'document', 'status', 'timezone', 'notes', 'brand_colors'],
      ClientSetting: [
        'approval_required',
        'internal_review_required',
        'approval_deadline_hours',
        'auto_publish_on_approval',
        'min_approvals',
      ],
      User: ['name', 'email', 'type', 'is_active', 'timezone', 'locale'],
      Post: [
        'caption',
        'first_comment',
        'scheduled_at',
        'status',
        'approval_status',
        'social_account_id',
        'campaign_id',
        'type',
        'current_version',
        'approved_version',
      ],
      SocialAccount: [
        'username',
        'display_name',
        'account_type',
        'connection_status',
        'token_expires_at',
        'scopes',
      ],
      CloudConnection: [
        'provider',
        'account_email',
        'account_name',
        'status',
        'token_expires_at',
        'root_folder_id',
      ],
    });
  });

  it('nenhuma lista auditável tem senha ou token', () => {
    for (const columns of Object.values(AUDITABLE_ATTRIBUTES)) {
      for (const column of columns) {
        expect(column).not.toMatch(/password|remember|secret|access_token|refresh_token/);
      }
    }
    expect(auditableValues('SocialAccount', { accessToken: 'x', username: 'u' })).toEqual({
      username: 'u',
    });
  });
});
