import { describe, expect, it } from 'vitest';
import { normalizeBrDocument } from '@/shared/rules/br-document';
import { commercialSettingsDefaults } from '@/shared/rules/commercial/settings';
import { SITE } from '@/shared/site';

/**
 * Padrões de Configurações → Comercial (ESPEC-FASES-2-4, G.2.1 e G.3.2; decisão de 2026-12-23): a
 * linha nasce com os dados públicos da RecJota, menos o CNPJ. O número do material da marca não
 * fecha o dígito verificador e não é "corrigido": o dono cadastra o real na tela.
 */
describe('commercialSettingsDefaults', () => {
  it('nasce sem CNPJ: nem o do material da marca, nem um "corrigido"', () => {
    const defaults = commercialSettingsDefaults();
    expect(defaults.contractorDocument).toBe('');
    expect(JSON.stringify(defaults)).not.toMatch(/41\.?882\.?106/);
    expect(SITE.cnpj).toBeNull();
  });

  it('o resto vem dos dados públicos de SITE', () => {
    const defaults = commercialSettingsDefaults();
    expect(defaults.contractorLegalName).toBe(SITE.legalName);
    expect(defaults.contractorEmail).toBe(SITE.email);
    expect(defaults.contractorPhone).toBe(SITE.phoneDisplay);
    expect(defaults.contractorCityUf).toBe('Recife/PE');
    expect(defaults.contractorWebsite).toBe('recjota.com.br');
    expect(normalizeBrDocument(defaults.contractorDocument)).toBe('');
  });
});
