import { describe, expect, it } from 'vitest';
import {
  contrastRatio,
  DARK_TEXT,
  LIGHT_TEXT,
  parseHexColor,
  readableTextColor,
} from '@/shared/rules/color';

/**
 * Letra da inicial sobre a cor do cliente (white-label do portal e das telas
 * do link, decisão de APROVACAO-069): branca ou preta, a de mais contraste,
 * com pelo menos 4,5:1 (WCAG 1.4.3) para qualquer cor.
 */
describe('cor de texto legível sobre a cor do cliente', () => {
  it('lê #RGB e #RRGGBB, e recusa o resto', () => {
    expect(parseHexColor('#4F46E5')).toEqual([79, 70, 229]);
    expect(parseHexColor('#fff')).toEqual([255, 255, 255]);
    expect(parseHexColor(' #B45309 ')).toEqual([180, 83, 9]);
    expect(parseHexColor('azul')).toBeNull();
    expect(parseHexColor('#12345')).toBeNull();
  });

  it('razão de contraste da WCAG (preto × branco = 21)', () => {
    expect(contrastRatio('#000000', '#FFFFFF')).toBeCloseTo(21, 5);
    expect(contrastRatio('#FFFFFF', '#FFFFFF')).toBeCloseTo(1, 5);
    // A cor padrão da agência com texto branco: 6,3:1.
    expect(contrastRatio('#4F46E5', '#FFFFFF')).toBeGreaterThan(6);
  });

  it('cor escura recebe texto branco; cor clara, texto preto', () => {
    expect(readableTextColor('#4F46E5')).toBe(LIGHT_TEXT);
    expect(readableTextColor('#B45309')).toBe(LIGHT_TEXT);
    expect(readableTextColor('#FDE047')).toBe(DARK_TEXT);
    expect(readableTextColor('#FFFFFF')).toBe(DARK_TEXT);
    expect(readableTextColor('#22D3EE')).toBe(DARK_TEXT);
  });

  it('qualquer cor dá pelo menos 4,5:1 com o texto escolhido (varredura do cubo RGB)', () => {
    let worst = 21;
    for (let r = 0; r <= 255; r += 15) {
      for (let g = 0; g <= 255; g += 15) {
        for (let b = 0; b <= 255; b += 15) {
          const hex = `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
          worst = Math.min(worst, contrastRatio(hex, readableTextColor(hex)));
        }
      }
    }
    expect(worst).toBeGreaterThanOrEqual(4.5);
  });
});
