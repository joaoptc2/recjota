import { describe, expect, it } from 'vitest';
import {
  defaultLicenseTerms,
  describeLicense,
  licenseTermText,
} from '@/shared/rules/commercial/license';

/** Licença de uso em uma frase (ESPEC-FASES-2-4, G.5.5). */
describe('license', () => {
  it('padrão: licença não exclusiva, redes sociais e site, durante a vigência, no Brasil', () => {
    expect(describeLicense(defaultLicenseTerms())).toBe(
      'Licença de uso não exclusiva, para redes sociais e site, durante a vigência do contrato, no território Brasil, sem crédito obrigatório, sem edição pelo contratante e sem uso em portfólio da agência.',
    );
  });

  it('prazo por extenso', () => {
    expect(licenseTermText({ termMonths: null })).toBe('durante a vigência do contrato');
    expect(licenseTermText({ termMonths: 1 })).toBe('por 1 mês');
    expect(licenseTermText({ termMonths: 12 })).toBe('por 12 meses');
  });

  it('cessão exclusiva com prazo, crédito, edição e portfólio', () => {
    const text = describeLicense({
      ...defaultLicenseTerms(),
      kind: 'cessao',
      exclusive: true,
      termMonths: 24,
      creditRequired: true,
      editsAllowed: true,
      portfolioUse: true,
    });
    expect(text).toContain('Cessão exclusiva dos direitos patrimoniais');
    expect(text).toContain('por 24 meses');
    expect(text).toContain('com crédito à agência');
    expect(text).toContain('com edição permitida ao contratante');
    expect(text).toMatch(/e com uso em portfólio da agência\.$/);
    expect(text).not.toMatch(/para sempre/);
  });

  it('defaultLicenseTerms devolve um objeto novo a cada chamada', () => {
    const a = defaultLicenseTerms();
    a.purposes.push('anuncios_pagos');
    expect(defaultLicenseTerms().purposes).toEqual(['redes_sociais', 'site']);
  });
});
