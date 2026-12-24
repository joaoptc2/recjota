import { describe, expect, it } from 'vitest';
import { maskSecret, phpUrlencode, scrubSecrets } from '@/server/lib/secret-mask';

// tests/Unit/Domain/SecretMaskTest.php (INSTAGRAM-124, INSTAGRAM-125, INSTAGRAM-388).
describe('maskSecret (SecretMask::mask)', () => {
  it('vazio ou nulo vira texto vazio', () => {
    expect(maskSecret('')).toBe('');
    expect(maskSecret(null)).toBe('');
    expect(maskSecret(undefined)).toBe('');
  });

  it('até 8 caracteres vira só asteriscos, do mesmo tamanho', () => {
    expect(maskSecret('a')).toBe('*');
    expect(maskSecret('12345678')).toBe('********');
  });

  it('acima de 8 caracteres mostra 4 + "…" + 4', () => {
    expect(maskSecret('IGAAtoken000000000000')).toBe('IGAA…0000');
    expect(maskSecret('segredo-do-app')).toBe('segr…-app');
    expect(maskSecret('123456789')).toBe('1234…6789');
  });

  it('conta caracteres, não unidades de UTF-16 (mb_strlen)', () => {
    expect(maskSecret('ção😀😀😀😀çã')).toBe('ção😀…😀😀çã');
    expect(maskSecret('😀😀😀😀😀😀😀😀')).toBe('********');
  });
});

describe('scrubSecrets (SecretMask::scrub)', () => {
  const token = 'IGAAsegredo12345';

  it('troca cada ocorrência do segredo pela máscara e ignora segredos vazios', () => {
    const text = `token=${token} de novo ${token}`;
    expect(scrubSecrets(text, [null, '', token])).toBe('token=IGAA…2345 de novo IGAA…2345');
  });

  it('troca também a forma codificada para URL (urlencode do PHP e encodeURIComponent)', () => {
    const secret = "a b~c*d!e'f(g)h/é";
    const php = phpUrlencode(secret);
    expect(php).toBe('a+b%7Ec%2Ad%21e%27f%28g%29h%2F%C3%A9');
    const fetchForm = new URLSearchParams({ s: secret }).toString().slice(2);
    const text = `cru=${secret} php=${php} uri=${encodeURIComponent(secret)} form=${fetchForm}`;
    const scrubbed = scrubSecrets(text, [secret]);
    expect(scrubbed).not.toContain(secret);
    expect(scrubbed).not.toContain(php);
    expect(scrubbed).not.toContain(encodeURIComponent(secret));
    expect(scrubbed).not.toContain(fetchForm);
    expect(scrubbed).toBe(
      `cru=${maskSecret(secret)} php=${maskSecret(secret)} uri=${maskSecret(secret)} form=${maskSecret(secret)}`,
    );
  });

  it('texto sem segredo volta igual', () => {
    expect(scrubSecrets('nada aqui', ['segredo-que-nao-aparece'])).toBe('nada aqui');
  });
});
