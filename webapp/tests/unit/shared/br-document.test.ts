import { describe, expect, it } from 'vitest';
import {
  BR_DOCUMENT_MESSAGES,
  brDocumentKindOf,
  brDocumentPlaceholder,
  cnpjCheckDigits,
  cpfCheckDigits,
  formatBrDocument,
  formatBrDocumentOnBlur,
  formatCnpj,
  formatCpf,
  isValidCnpj,
  isValidCpf,
  normalizeBrDocument,
  parseBrDocument,
  parseCnpjOrCpf,
  sameBrDocument,
} from '@/shared/rules/br-document';

/**
 * CPF e CNPJ, inclusive o alfanumérico da IN RFB 2.229/2024 (ESPEC-FASES-2-4, A.0 item 17 e G.10):
 * valor de cada caractere = ASCII − 48, módulo 11 com os pesos de sempre.
 */

/** Monta um CNPJ com os dígitos certos a partir das 12 primeiras posições (independe da função). */
function referenceCnpj(first12: string): string {
  const value = (char: string) => char.charCodeAt(0) - 48;
  const digit = (body: string, weights: number[]) => {
    const sum = weights.reduce(
      (acc, weight, index) => acc + value(body[index] as string) * weight,
      0,
    );
    const rest = sum % 11;
    return rest < 2 ? 0 : 11 - rest;
  };
  const d1 = digit(first12, [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
  const d2 = digit(`${first12}${d1}`, [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
  return `${first12}${d1}${d2}`;
}

describe('CPF', () => {
  it('válidos, com e sem pontuação', () => {
    expect(isValidCpf('123.456.789-09')).toBe(true);
    expect(isValidCpf('12345678909')).toBe(true);
    expect(isValidCpf(' 529.982.247-25 ')).toBe(true);
    expect(cpfCheckDigits('123456789')).toBe('09');
    expect(cpfCheckDigits('529982247')).toBe('25');
  });

  it('inválidos: dígito errado, tamanho, letra e sequência repetida', () => {
    expect(isValidCpf('123.456.789-08')).toBe(false);
    expect(isValidCpf('123.456.789-90')).toBe(false);
    expect(isValidCpf('1234567890')).toBe(false);
    expect(isValidCpf('123456789091')).toBe(false);
    expect(isValidCpf('12345678A09')).toBe(false);
    expect(isValidCpf('')).toBe(false);
    expect(isValidCpf(null)).toBe(false);
    for (let digit = 0; digit <= 9; digit++) {
      expect(isValidCpf(String(digit).repeat(11)), `${digit} repetido`).toBe(false);
    }
  });

  it('formata', () => {
    expect(formatCpf('12345678909')).toBe('123.456.789-09');
  });
});

describe('CNPJ numérico', () => {
  it('válidos (o resultado é o mesmo da regra antiga)', () => {
    expect(isValidCnpj('11.222.333/0001-81')).toBe(true);
    expect(isValidCnpj('11222333000181')).toBe(true);
    expect(isValidCnpj('04.252.011/0001-10')).toBe(true);
    expect(cnpjCheckDigits('112223330001')).toBe('81');
    // O CNPJ impresso no material da RecJota (41.882.106/0001-47) não fecha o dígito verificador:
    // por isso ele não entra em SITE nem nas Configurações → Comercial; o dono informa o número
    // real (decisão de 2026-12-23). Os dígitos calculados aqui não são "o CNPJ certo" da agência.
    expect(cnpjCheckDigits('418821060001')).not.toBe('47');
    expect(isValidCnpj('41.882.106/0001-47')).toBe(false);
    expect(isValidCnpj('12.345.678/0001-95')).toBe(true);
  });

  it('inválidos: dígito errado, tamanho e sequência repetida', () => {
    expect(isValidCnpj('11.222.333/0001-82')).toBe(false);
    expect(isValidCnpj('1122233300018')).toBe(false);
    expect(isValidCnpj('112223330001811')).toBe(false);
    expect(isValidCnpj('00.000.000/0000-00')).toBe(false);
    for (let digit = 1; digit <= 9; digit++) {
      expect(isValidCnpj(String(digit).repeat(14)), `${digit} repetido`).toBe(false);
    }
  });
});

describe('CNPJ alfanumérico (IN RFB 2.229/2024)', () => {
  it('exemplo oficial da Receita: 12.ABC.345/01DE-35', () => {
    expect(cnpjCheckDigits('12ABC34501DE')).toBe('35');
    expect(isValidCnpj('12.ABC.345/01DE-35')).toBe(true);
    expect(isValidCnpj('12ABC34501DE35')).toBe(true);
    // Letras minúsculas digitadas viram maiúsculas na normalização.
    expect(isValidCnpj('12.abc.345/01de-35')).toBe(true);
    expect(isValidCnpj('12.ABC.345/01DE-36')).toBe(false);
  });

  it('valor do caractere é ASCII − 48: "A" vale 17 e "Z" vale 42', () => {
    for (const body of ['A1B2C3D4E5F6', 'ZZZZZZZZ0001', 'AB12CD340001', 'RECJOTA00001']) {
      const expected = referenceCnpj(body);
      expect(`${body}${cnpjCheckDigits(body)}`, body).toBe(expected);
      expect(isValidCnpj(expected), expected).toBe(true);
    }
  });

  it('recusa letra nos dígitos verificadores e caractere fora de A–Z/0–9', () => {
    expect(isValidCnpj('12ABC34501DE3A')).toBe(false);
    expect(isValidCnpj('12ABC34501D#35')).toBe(false);
    expect(isValidCnpj('12ÁBC34501DE35')).toBe(false);
  });

  it('formata com a máscara de sempre', () => {
    expect(formatCnpj('12ABC34501DE35')).toBe('12.ABC.345/01DE-35');
    expect(formatBrDocument('12abc34501de35')).toBe('12.ABC.345/01DE-35');
  });
});

describe('parseBrDocument', () => {
  it('normaliza, detecta o tipo pelo tamanho e formata', () => {
    expect(parseBrDocument('123.456.789-09')).toEqual({
      ok: true,
      kind: 'cpf',
      value: '12345678909',
      formatted: '123.456.789-09',
    });
    expect(parseBrDocument(' 12.abc.345/01de-35 ')).toEqual({
      ok: true,
      kind: 'cnpj',
      value: '12ABC34501DE35',
      formatted: '12.ABC.345/01DE-35',
    });
  });

  it('mensagens: vazio, inválido, e tipo esperado', () => {
    expect(parseBrDocument('')).toEqual({ ok: false, message: BR_DOCUMENT_MESSAGES.empty });
    expect(parseBrDocument('123')).toEqual({ ok: false, message: BR_DOCUMENT_MESSAGES.invalid });
    expect(parseBrDocument('123.456.789-00')).toEqual({
      ok: false,
      message: 'Este CPF ou CNPJ não é válido. Confira os números e tente de novo.',
    });
    expect(parseBrDocument('11.222.333/0001-81', 'cpf')).toEqual({
      ok: false,
      message: BR_DOCUMENT_MESSAGES.invalidCpf,
    });
    expect(parseBrDocument('123.456.789-09', 'cnpj')).toEqual({
      ok: false,
      message: BR_DOCUMENT_MESSAGES.invalidCnpj,
    });
  });

  it('normalização, tipo e igualdade', () => {
    expect(normalizeBrDocument(' 12.abc.345/01de-35\u00a0')).toBe('12ABC34501DE35');
    expect(brDocumentKindOf('123.456.789-09')).toBe('cpf');
    expect(brDocumentKindOf('11.222.333/0001-81')).toBe('cnpj');
    expect(brDocumentKindOf('123')).toBeNull();
    expect(sameBrDocument('123.456.789-09', '12345678909')).toBe(true);
    expect(sameBrDocument('123.456.789-09', '529.982.247-25')).toBe(false);
    expect(sameBrDocument('', '')).toBe(false);
  });
});

describe('CNPJ ou CPF com o CNPJ primeiro (ESPEC-FASE-5, D-D1 a D-D3)', () => {
  it('wrongLength diz quantos caracteres a pessoa digitou', () => {
    expect(BR_DOCUMENT_MESSAGES.wrongLength(9)).toBe(
      'O CNPJ tem 14 caracteres e o CPF tem 11. Você digitou 9. Confira e tente de novo.',
    );
    expect(BR_DOCUMENT_MESSAGES.invalidCnpjOrCpf).toBe(
      'Este CNPJ ou CPF não é válido. Confira os números (e as letras, no CNPJ novo) e tente de novo.',
    );
  });

  it('colado com espaços, espaço não separável e pontuação: normaliza e aceita', () => {
    expect(parseCnpjOrCpf(' 12.345.678/0001-95 ')).toMatchObject({
      ok: true,
      kind: 'cnpj',
      value: '12345678000195',
      formatted: '12.345.678/0001-95',
    });
    expect(parseCnpjOrCpf('12\u00a0345\u00a0678\u00a00001\u00a095')).toMatchObject({
      ok: true,
      value: '12345678000195',
    });
    expect(parseCnpjOrCpf('123 456 789-09')).toMatchObject({
      ok: true,
      kind: 'cpf',
      value: '12345678909',
    });
  });

  it('CNPJ com letras minúsculas sai em maiúsculas', () => {
    expect(parseCnpjOrCpf('12.abc.345/01de-35')).toMatchObject({
      ok: true,
      kind: 'cnpj',
      value: '12ABC34501DE35',
      formatted: '12.ABC.345/01DE-35',
    });
  });

  it('tamanho errado (contado sem a pontuação) → wrongLength; tamanho certo e dígito errado → inválido', () => {
    expect(parseCnpjOrCpf('123.456.789')).toEqual({
      ok: false,
      message: BR_DOCUMENT_MESSAGES.wrongLength(9),
    });
    expect(parseCnpjOrCpf('12.345.678/0001-9')).toEqual({
      ok: false,
      message: BR_DOCUMENT_MESSAGES.wrongLength(13),
    });
    expect(parseCnpjOrCpf('12.345.678/0001-90')).toEqual({
      ok: false,
      message: BR_DOCUMENT_MESSAGES.invalidCnpjOrCpf,
    });
    expect(parseCnpjOrCpf('111.111.111-11')).toEqual({
      ok: false,
      message: BR_DOCUMENT_MESSAGES.invalidCnpjOrCpf,
    });
    // Letra no lugar dos dígitos verificadores ou caractere fora de A–Z/0–9: inválido, não tamanho.
    expect(parseCnpjOrCpf('12ABC34501DE3A')).toEqual({
      ok: false,
      message: BR_DOCUMENT_MESSAGES.invalidCnpjOrCpf,
    });
    expect(parseCnpjOrCpf('')).toEqual({ ok: false, message: BR_DOCUMENT_MESSAGES.empty });
    expect(parseCnpjOrCpf(' ./- ')).toEqual({ ok: false, message: BR_DOCUMENT_MESSAGES.empty });
  });

  it('nenhuma mensagem de erro repete o valor digitado', () => {
    for (const typed of ['98765', '98.765.432/1098-76', 'ZZZ999', '111.111.111-11']) {
      const parsed = parseCnpjOrCpf(typed);
      expect(parsed.ok, typed).toBe(false);
      if (!parsed.ok) {
        expect(parsed.message).not.toContain(typed);
        expect(parsed.message).not.toContain(normalizeBrDocument(typed));
      }
    }
  });

  it('formatar ao sair do campo: válido sai formatado; o resto fica como a pessoa escreveu', () => {
    expect(formatBrDocumentOnBlur('12345678000195')).toBe('12.345.678/0001-95');
    expect(formatBrDocumentOnBlur('12abc34501de35')).toBe('12.ABC.345/01DE-35');
    expect(formatBrDocumentOnBlur('12345678909')).toBe('123.456.789-09');
    expect(formatBrDocumentOnBlur('1234')).toBe('1234');
    expect(formatBrDocumentOnBlur('12345678000190')).toBe('12345678000190');
    expect(formatBrDocumentOnBlur('')).toBe('');
    // Campo de um tipo só: o documento do outro tipo não é formatado (o servidor recusa).
    expect(formatBrDocumentOnBlur('12345678909', 'cnpj')).toBe('12345678909');
    expect(formatBrDocumentOnBlur('12345678000195', 'cpf')).toBe('12345678000195');
    expect(formatBrDocumentOnBlur('12345678000195', 'cnpj')).toBe('12.345.678/0001-95');
  });

  it('exemplo do campo: o do CNPJ onde ele é aceito; o do CPF só no campo de CPF', () => {
    expect(brDocumentPlaceholder('any')).toBe('00.000.000/0000-00');
    expect(brDocumentPlaceholder('cnpj')).toBe('00.000.000/0000-00');
    expect(brDocumentPlaceholder('cpf')).toBe('000.000.000-00');
  });

  it('formatBrDocument de valor antigo inválido devolve o normalizado, sem inventar máscara', () => {
    expect(formatBrDocument('abc-123')).toBe('ABC123');
    expect(formatBrDocument('12.345.678/0001-90')).toBe('12.345.678/0001-90');
  });
});
