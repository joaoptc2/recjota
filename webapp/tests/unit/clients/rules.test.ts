import { describe, expect, it } from 'vitest';
import {
  approvalSettingsFormDefaults,
  approvalSettingsView,
  clientLogoUrl,
  storedPrimaryColor,
  withPrimaryColor,
} from '@/server/modules/clients/rules';

describe('regras puras do módulo de clientes', () => {
  it('sem client_settings: Sim/Não como "Não" na tela e padrões 48 h / 1 (CLIENTES-139, CLIENTES-185)', () => {
    expect(approvalSettingsView(null)).toEqual({
      configured: false,
      approvalRequired: false,
      internalReviewRequired: false,
      approvalDeadlineHours: 48,
      minApprovals: 1,
      autoPublishOnApproval: false,
      brandGuidelines: null,
    });
    // O formulário parte do padrão da migration (aprovação obrigatória), que é o que a criação de post assume.
    expect(approvalSettingsFormDefaults(null)).toEqual({
      approvalRequired: true,
      internalReviewRequired: false,
      approvalDeadlineHours: 48,
      autoPublishOnApproval: false,
      brandGuidelines: '',
    });
  });

  it('cor do cliente: troca só a primária e trata nulo/vazio/mal formado como ausente (CLIENTES-308)', () => {
    expect(withPrimaryColor({ primary: '#111111', secondary: '#222222' }, '#ABCDEF')).toEqual({
      primary: '#ABCDEF',
      secondary: '#222222',
    });
    expect(withPrimaryColor({ primary: '#111111' }, null)).toBeNull();
    expect(withPrimaryColor(null, '#000000')).toEqual({ primary: '#000000' });
    expect(storedPrimaryColor({ primary: '#b45309' })).toBe('#B45309');
    expect(storedPrimaryColor({ primary: null })).toBeNull();
    expect(storedPrimaryColor({ primary: '' })).toBeNull();
    expect(storedPrimaryColor({ primary: 'vermelho' })).toBeNull();
    expect(storedPrimaryColor(null)).toBeNull();
  });

  it('endereço da logo leva o arquivo como versão (cache do navegador)', () => {
    expect(clientLogoUrl({ ulid: '01ABC', logoPath: null })).toBeNull();
    expect(clientLogoUrl({ ulid: '01ABC', logoPath: '' })).toBeNull();
    expect(clientLogoUrl({ ulid: '01ABC', logoPath: 'clients/1/logo-01XYZ.webp' })).toBe(
      '/api/clientes/01ABC/logo?v=logo-01XYZ.webp',
    );
  });
});
