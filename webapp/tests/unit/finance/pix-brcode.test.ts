import { describe, expect, it } from 'vitest';
import {
  buildPixBrCode,
  crc16ccitt,
  formatPixKey,
  maskPixKey,
  normalizePixText,
  PIX_DEFAULTS,
  PIX_MESSAGES,
  pixAmountText,
  pixTxid,
  validatePixKey,
} from '@/shared/rules/pix-brcode';

/**
 * Pix copia e cola (ESPEC-FASES-2-4, H.6 e F-D8): BR Code estático EMV-MPM sem o campo 01 e sem
 * o 26-02, com CRC16-CCITT-FALSE. Os três vetores de CRC foram conferidos pelo integrador.
 */

const MANUAL_EXAMPLE =
  '00020126580014br.gov.bcb.pix0136123e4567-e12b-12d1-a456-4266554400005204000053039865802BR5913Fulano de Tal6008BRASILIA62070503***63041D3D';

const RECJOTA_EXAMPLE =
  '00020126360014br.gov.bcb.pix01141234567800019552040000530398654071500.005802BR5924RECJOTA COMUNICACAO LTDA6006RECIFE62140510RJ202601236304E08F';

/** Lê os campos EMV de nível 1 (id, tamanho de 2 dígitos, valor). */
function emvFields(text: string): Array<[string, string]> {
  const fields: Array<[string, string]> = [];
  let index = 0;
  while (index < text.length) {
    const id = text.slice(index, index + 2);
    const length = Number(text.slice(index + 2, index + 4));
    fields.push([id, text.slice(index + 4, index + 4 + length)]);
    index += 4 + length;
  }
  return fields;
}

describe('crc16ccitt', () => {
  it('vetor padrão do CRC-16/CCITT-FALSE: "123456789" → 29B1', () => {
    expect(crc16ccitt('123456789')).toBe('29B1');
  });

  it('exemplo do manual do BR Code → 1D3D (calculado com o "6304" do próprio campo)', () => {
    const payload = MANUAL_EXAMPLE.slice(0, -4);
    expect(payload.endsWith('6304')).toBe(true);
    expect(crc16ccitt(payload)).toBe('1D3D');
  });

  it('sempre 4 dígitos hexadecimais maiúsculos', () => {
    expect(crc16ccitt('')).toBe('FFFF');
    for (const text of ['a', 'Pix', '0002010102']) {
      expect(crc16ccitt(text)).toMatch(/^[0-9A-F]{4}$/);
    }
  });
});

describe('buildPixBrCode', () => {
  const recjota = {
    key: '12345678000195',
    merchantName: 'RecJota Comunicação Ltda.',
    merchantCity: 'Recife',
    amountCents: 150_000,
    txid: pixTxid('2026/0123'),
  };

  it('caso RecJota completo: chave CNPJ, R$ 1.500,00, txid RJ20260123 → CRC E08F', () => {
    expect(buildPixBrCode(recjota)).toBe(RECJOTA_EXAMPLE);
  });

  it('campos na ordem do padrão, sem o 01 (estático) e sem o 26-02 (descrição)', () => {
    const fields = emvFields(buildPixBrCode(recjota));
    expect(fields.map(([id]) => id)).toEqual([
      '00',
      '26',
      '52',
      '53',
      '54',
      '58',
      '59',
      '60',
      '62',
      '63',
    ]);
    const merchant = emvFields(fields[1]?.[1] ?? '');
    expect(merchant).toEqual([
      ['00', 'br.gov.bcb.pix'],
      ['01', '12345678000195'],
    ]);
    expect(Object.fromEntries(fields)).toMatchObject({
      '00': '01',
      '52': '0000',
      '53': '986',
      '54': '1500.00',
      '58': 'BR',
      '59': 'RECJOTA COMUNICACAO LTDA',
      '60': 'RECIFE',
      '62': '0510RJ20260123',
    });
  });

  it('o CRC do fim confere com o texto inteiro até o "6304"', () => {
    const code = buildPixBrCode({ ...recjota, amountCents: 1 });
    expect(crc16ccitt(code.slice(0, -4))).toBe(code.slice(-4));
    expect(code).toContain('54040.01');
  });

  it('nome e cidade sem acento, em maiúsculas e cortados em 25 e 15 caracteres', () => {
    const code = buildPixBrCode({
      ...recjota,
      merchantName: 'Ação & Cia. Produções Audiovisuais Ltda',
      merchantCity: 'São José dos Campos',
    });
    const fields = Object.fromEntries(emvFields(code));
    expect(fields['59']).toBe('ACAO CIA PRODUCOES AUDIOV');
    expect(fields['60']).toBe('SAO JOSE DOS CA');
  });

  it('chave de e-mail de 77 caracteres cabe; acima disso o campo 26 passa de 99 e recusa', () => {
    const at = '@recjota.com.br';
    const ok = `${'a'.repeat(77 - at.length)}${at}`;
    expect(ok).toHaveLength(77);
    expect(buildPixBrCode({ ...recjota, key: ok })).toContain(`0177${ok}`);
    expect(() => buildPixBrCode({ ...recjota, key: `a${ok}` })).toThrow(RangeError);
  });

  it('recusa valor zerado, nome ou cidade vazios, txid fora do formato e chave sem validar', () => {
    expect(() => buildPixBrCode({ ...recjota, amountCents: 0 })).toThrow(RangeError);
    expect(() => buildPixBrCode({ ...recjota, amountCents: -1 })).toThrow();
    expect(() => buildPixBrCode({ ...recjota, merchantName: '!!!' })).toThrow(RangeError);
    expect(() => buildPixBrCode({ ...recjota, merchantCity: '' })).toThrow(RangeError);
    expect(() => buildPixBrCode({ ...recjota, txid: 'RJ-2026' })).toThrow(RangeError);
    expect(() => buildPixBrCode({ ...recjota, txid: 'X'.repeat(26) })).toThrow(RangeError);
    expect(() => buildPixBrCode({ ...recjota, key: ' 12345678000195' })).toThrow(RangeError);
    expect(buildPixBrCode({ ...recjota, txid: '***' })).toContain('62070503***6304');
  });
});

describe('textos do BR Code', () => {
  it('normalizePixText: sem acento, só [A-Z0-9 ], espaço simples e sem espaço nas pontas', () => {
    expect(normalizePixText('RecJota Comunicação Ltda.', 25)).toBe(PIX_DEFAULTS.merchantName);
    expect(normalizePixText('D’Ávila & Filhos-ME', 25)).toBe('D AVILA FILHOS ME');
    expect(normalizePixText('  recife  ', 15)).toBe('RECIFE');
    expect(normalizePixText('AB CD', 3)).toBe('AB');
    expect(normalizePixText('Ñandú Çedilha', 25)).toBe('NANDU CEDILHA');
  });

  it('pixTxid: "2026/0123" → "RJ20260123", só letras e números, até 25', () => {
    expect(pixTxid('2026/0123')).toBe('RJ20260123');
    expect(pixTxid('2027/12345')).toBe('RJ202712345');
    expect(pixTxid(`2026/${'9'.repeat(30)}`)).toHaveLength(25);
  });

  it('pixAmountText: ponto decimal e duas casas', () => {
    expect(pixAmountText(150_000)).toBe('1500.00');
    expect(pixAmountText(5)).toBe('0.05');
    expect(pixAmountText(999_999_999)).toBe('9999999.99');
  });
});

describe('validatePixKey', () => {
  it('CNPJ com o dígito verificador (pontuado ou não, numérico ou alfanumérico)', () => {
    expect(validatePixKey('12345678000195')).toEqual({
      ok: true,
      type: 'cnpj',
      key: '12345678000195',
    });
    expect(validatePixKey('12.345.678/0001-95')).toEqual({
      ok: true,
      type: 'cnpj',
      key: '12345678000195',
    });
    expect(validatePixKey('12.ABC.345/01DE-35')).toEqual({
      ok: true,
      type: 'cnpj',
      key: '12ABC34501DE35',
    });
    expect(validatePixKey('12abc34501de35')).toMatchObject({ ok: true, key: '12ABC34501DE35' });
    expect(validatePixKey('12345678000196')).toEqual({
      ok: false,
      message: PIX_MESSAGES.cnpjInvalid,
    });
    expect(validatePixKey('11.111.111/1111-11')).toEqual({
      ok: false,
      message: PIX_MESSAGES.cnpjInvalid,
    });
  });

  it('CPF com o dígito verificador; celular sem +55 cai aqui e a mensagem lembra o +55', () => {
    expect(validatePixKey('111.444.777-35')).toEqual({
      ok: true,
      type: 'cpf',
      key: '11144477735',
    });
    expect(validatePixKey('11144477736')).toEqual({ ok: false, message: PIX_MESSAGES.cpfInvalid });
    expect(validatePixKey('111.111.111-11')).toEqual({
      ok: false,
      message: PIX_MESSAGES.cpfInvalid,
    });
    const phoneWithoutCountry = validatePixKey('81994123340');
    expect(phoneWithoutCountry).toEqual({ ok: false, message: PIX_MESSAGES.cpfInvalid });
    expect(PIX_MESSAGES.cpfInvalid).toContain('+55');
  });

  it('celular: +55 + DDD + número (10 ou 11 dígitos), sem espaço, parêntese ou hífen', () => {
    expect(validatePixKey('+55 (81) 99412-3340')).toEqual({
      ok: true,
      type: 'phone',
      key: '+5581994123340',
    });
    expect(validatePixKey('+55 81 3412-3340')).toMatchObject({ ok: true, key: '+558134123340' });
    expect(validatePixKey('+1 415 555 0100')).toEqual({
      ok: false,
      message: PIX_MESSAGES.keyInvalid,
    });
    expect(validatePixKey('+55 81 9941')).toEqual({ ok: false, message: PIX_MESSAGES.keyInvalid });
  });

  it('e-mail em minúsculas, até 77 caracteres', () => {
    expect(validatePixKey(' Financeiro@RecJota.com.br ')).toEqual({
      ok: true,
      type: 'email',
      key: 'financeiro@recjota.com.br',
    });
    expect(validatePixKey(`${'a'.repeat(70)}@recjota.com.br`)).toEqual({
      ok: false,
      message: PIX_MESSAGES.emailTooLong,
    });
    expect(validatePixKey('foo@bar')).toEqual({ ok: false, message: PIX_MESSAGES.keyInvalid });
  });

  it('chave aleatória: UUID com hífens, em minúsculas', () => {
    expect(validatePixKey('123E4567-E12B-12D1-A456-426655440000')).toEqual({
      ok: true,
      type: 'evp',
      key: '123e4567-e12b-12d1-a456-426655440000',
    });
  });

  it('vazio e lixo têm mensagem que diz o que fazer', () => {
    expect(validatePixKey('')).toEqual({ ok: false, message: PIX_MESSAGES.keyEmpty });
    expect(validatePixKey(null)).toEqual({ ok: false, message: PIX_MESSAGES.keyEmpty });
    expect(validatePixKey('abc')).toEqual({ ok: false, message: PIX_MESSAGES.keyInvalid });
    expect(PIX_MESSAGES.keyInvalid).toBe(
      'Esta chave não parece um CNPJ, CPF, e-mail, celular (+55…) ou chave aleatória válida. Confira os caracteres e tente de novo.',
    );
    expect(PIX_MESSAGES.cnpjInvalid).toBe(
      'O CNPJ informado não confere (dígito verificador). Copie a chave direto do app do banco.',
    );
  });
});

describe('máscara e formatação da chave', () => {
  it('maskPixKey mostra só os 4 últimos', () => {
    expect(maskPixKey('12345678000195')).toBe('••••0195');
    expect(maskPixKey('financeiro@recjota.com.br')).toBe('••••m.br');
    expect(maskPixKey('12345678000195')).not.toContain('12345678');
  });

  it('formatPixKey para ler na tela da agência', () => {
    expect(formatPixKey('cnpj', '12345678000195')).toBe('12.345.678/0001-95');
    expect(formatPixKey('cpf', '11144477735')).toBe('111.444.777-35');
    expect(formatPixKey('phone', '+5581994123340')).toBe('+55 81 99412-3340');
    expect(formatPixKey('phone', '+558134123340')).toBe('+55 81 3412-3340');
    expect(formatPixKey('email', 'a@b.com')).toBe('a@b.com');
  });
});
