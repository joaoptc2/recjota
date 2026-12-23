import { describe, expect, it } from 'vitest';
import {
  CARD_BACKGROUND,
  chartLineColors,
  contrastRatio,
  DARK_TEXT,
  DEFAULT_PRIMARY_COLOR,
  GRAPHIC_CONTRAST,
  graphicColorOn,
  LIGHT_TEXT,
  parseHexColor,
  readableTextColor,
  relativeLuminance,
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
    // O índigo do Laravel (padrão da agência até a Fase 1) com texto branco: 6,3:1.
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

/**
 * Linha dos gráficos de métricas (WCAG 1.4.11: objeto gráfico, 3:1 contra o fundo do cartão nos
 * dois temas; ARQUITETURA §27). A cor da marca fica quando passa; senão escurece (tema claro) ou
 * clareia (tema escuro) só o necessário, mantendo o tom.
 */
describe('cor padrão da agência (Fase 1: a tinta da RecJota, ARQUITETURA §33 e §34)', () => {
  it('é #0A0A0A, com texto branco em 19,8:1 no quadrado da inicial do portal', () => {
    expect(DEFAULT_PRIMARY_COLOR).toBe('#0A0A0A');
    expect(readableTextColor(DEFAULT_PRIMARY_COLOR)).toBe(LIGHT_TEXT);
    expect(contrastRatio(DEFAULT_PRIMARY_COLOR, LIGHT_TEXT)).toBeGreaterThan(19);
  });

  it('a linha do gráfico fica preta no tema claro e clareia no escuro até 3:1', () => {
    const colors = chartLineColors(DEFAULT_PRIMARY_COLOR);
    expect(colors.light).toBe(DEFAULT_PRIMARY_COLOR);
    expect(colors.dark).not.toBe(DEFAULT_PRIMARY_COLOR);
    expect(contrastRatio(colors.dark, CARD_BACKGROUND.dark)).toBeGreaterThanOrEqual(
      GRAPHIC_CONTRAST,
    );
  });
});

describe('cor da linha do gráfico sobre o cartão', () => {
  it('cor que já passa nos dois temas fica como está', () => {
    expect(chartLineColors('#B45309')).toEqual({ light: '#B45309', dark: '#B45309' });
    expect(chartLineColors('#059669')).toEqual({ light: '#059669', dark: '#059669' });
  });

  it('o índigo do Laravel (2,8:1 no escuro) clareia no tema escuro e fica no claro', () => {
    expect(contrastRatio('#4F46E5', CARD_BACKGROUND.dark)).toBeLessThan(GRAPHIC_CONTRAST);
    const colors = chartLineColors('#4F46E5');
    expect(colors.light).toBe('#4F46E5');
    expect(colors.dark).not.toBe('#4F46E5');
    expect(contrastRatio(colors.dark, CARD_BACKGROUND.dark)).toBeGreaterThanOrEqual(
      GRAPHIC_CONTRAST,
    );
    // Só o necessário: um passo antes ainda não passava (não vira branco).
    expect(contrastRatio(colors.dark, CARD_BACKGROUND.dark)).toBeLessThan(3.5);
  });

  it.each(['#FEFEFE', '#fff', '#FACC15', '#000000', '#0F172A', '#777777'])(
    'qualquer cor do cliente (%s) passa de 3:1 nos dois temas',
    (color) => {
      const colors = chartLineColors(color);
      expect(colors.light).toMatch(/^#[0-9A-Fa-f]{3,6}$/);
      expect(contrastRatio(colors.light, CARD_BACKGROUND.light)).toBeGreaterThanOrEqual(
        GRAPHIC_CONTRAST,
      );
      expect(contrastRatio(colors.dark, CARD_BACKGROUND.dark)).toBeGreaterThanOrEqual(
        GRAPHIC_CONTRAST,
      );
    },
  );

  it('graphicColorOn mistura em direção ao preto ou ao branco, o lado de mais contraste com o fundo', () => {
    expect(graphicColorOn('#FEFEFE', '#FFFFFF')).toMatch(/^#[0-9A-F]{6}$/);
    expect(relativeLuminance(graphicColorOn('#FEFEFE', '#FFFFFF'))).toBeLessThan(
      relativeLuminance('#FEFEFE'),
    );
    expect(relativeLuminance(graphicColorOn('#111111', '#0F172A'))).toBeGreaterThan(
      relativeLuminance('#111111'),
    );
  });
});
