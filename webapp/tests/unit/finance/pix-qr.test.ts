import { encode } from 'uqr';
import { describe, expect, it } from 'vitest';
import {
  PIX_QR_OPTIONS,
  pixQrLabel,
  pixQrSvg,
  qrMatrixToSvg,
} from '@/server/modules/finance/pix-qr';
import { formatBrl } from '@/shared/rules/money';
import { buildPixBrCode, pixTxid } from '@/shared/rules/pix-brcode';

/**
 * QR Code do Pix (ESPEC-FASES-2-4, H.6 e F-D8; passo F4-6): `uqr@0.1.3` com correção M e borda de 4
 * módulos, desenhado em SVG no servidor. O caminho tem exatamente os módulos escuros da matriz.
 */

/** Refaz a matriz a partir dos trechos `M{x} {y}h{n}v1h-{n}z` do caminho. */
function matrixFromPath(svg: string, size: number): boolean[][] {
  const d = /<path[^>]* d="([^"]*)"/.exec(svg)?.[1] ?? '';
  const matrix = Array.from({ length: size }, () => Array<boolean>(size).fill(false));
  for (const match of d.matchAll(/M(\d+) (\d+)h(\d+)v1h-(\d+)z/g)) {
    const [x, y, run, back] = [match[1], match[2], match[3], match[4]].map(Number) as [
      number,
      number,
      number,
      number,
    ];
    expect(back).toBe(run);
    for (let i = 0; i < run; i += 1) {
      const row = matrix[y] as boolean[];
      expect(row[x + i], `módulo ${x + i},${y} desenhado duas vezes`).toBe(false);
      row[x + i] = true;
    }
  }
  return matrix;
}

const BRCODE = buildPixBrCode({
  key: '11222333000181',
  merchantName: 'Agência Sol',
  merchantCity: 'Recife',
  amountCents: 150_000,
  txid: pixTxid('2026/0123'),
});

describe('QR Code do Pix', () => {
  it('usa correção M e borda de 4 módulos (zona de silêncio)', () => {
    expect(PIX_QR_OPTIONS).toEqual({ ecc: 'M', border: 4 });
  });

  it('o caminho tem exatamente os módulos escuros da matriz do uqr (ecc M, borda 4)', () => {
    const expected = encode(BRCODE, { ecc: 'M', border: 4 });
    const svg = pixQrSvg(BRCODE, 150_000);
    expect(svg).toContain(`viewBox="0 0 ${expected.size} ${expected.size}"`);
    expect(matrixFromPath(svg, expected.size)).toEqual(expected.data);
    // A borda de 4 módulos fica em branco nos quatro lados.
    for (let i = 0; i < 4; i += 1) {
      expect(expected.data[i]?.some(Boolean)).toBe(false);
      expect(expected.data[expected.size - 1 - i]?.some(Boolean)).toBe(false);
      expect(expected.data.some((row) => row[i] || row[expected.size - 1 - i])).toBe(false);
    }
  });

  it('fundo branco fixo, bordas nítidas, sem tamanho fixo e com o rótulo do valor', () => {
    const svg = pixQrSvg(BRCODE, 150_000);
    expect(svg).toMatch(/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" /);
    expect(svg).toContain('role="img"');
    expect(svg).toContain('shape-rendering="crispEdges"');
    expect(svg).toContain('fill="#FFFFFF"');
    expect(svg).toContain('<path fill="#000000"');
    expect(svg).not.toMatch(/<svg[^>]* (width|height)=/);
    expect(svg).toContain(`aria-label="${pixQrLabel(150_000)}"`);
    expect(pixQrLabel(150_000)).toBe(`QR Code do Pix de ${formatBrl(150_000)}`);
    // O código Pix não aparece em texto no SVG (só os módulos).
    expect(svg).not.toContain(BRCODE);
  });

  it('matriz pequena: um trecho por sequência escura de cada linha; rótulo escapado', () => {
    const svg = qrMatrixToSvg(
      [
        [true, true, false],
        [false, true, false],
        [true, false, true],
      ],
      'A & "B" <C>',
    );
    expect(svg).toContain('viewBox="0 0 3 3"');
    expect(svg).toContain('<rect width="3" height="3" fill="#FFFFFF"/>');
    expect(svg).toContain('d="M0 0h2v1h-2zM1 1h1v1h-1zM0 2h1v1h-1zM2 2h1v1h-1z"');
    expect(svg).toContain('aria-label="A &amp; &quot;B&quot; &lt;C&gt;"');
  });
});
