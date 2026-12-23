import 'server-only';
import { encode } from 'uqr';
import { formatBrl } from '@/shared/rules/money';

/**
 * QR Code do Pix (ESPEC-FASES-2-4, H.6 e F-D8; passo F4-6): `encode(brcode, { ecc: 'M', border: 4 })`
 * do `uqr@0.1.3` (MIT, sem dependências; registrado para a ARQUITETURA §14 em `docs/_notas/f46.md`)
 * → matriz de módulos → SVG montado aqui no servidor. Nada de imagem gravada, serviço externo ou
 * biblioteca no navegador.
 *
 * O SVG é um `<path>` só com os módulos escuros (uma sequência por trecho escuro de cada linha),
 * `shape-rendering="crispEdges"`, fundo branco fixo (o leitor do app do banco precisa do contraste
 * mesmo com o tema escuro da página), `role="img"` e o `aria-label` com o valor ("QR Code do Pix de
 * R$ 1.500,00"). Sem `width`/`height`: quem mostra decide o tamanho; o `viewBox` mantém o quadrado.
 * A borda de 4 módulos é a zona de silêncio da norma.
 */

export const PIX_QR_OPTIONS = Object.freeze({ ecc: 'M', border: 4 } as const);

function escapeAttribute(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

/** O texto que o leitor de tela lê no lugar do QR. */
export function pixQrLabel(amountCents: number): string {
  return `QR Code do Pix de ${formatBrl(amountCents)}`;
}

/**
 * Matriz (`true` = módulo escuro) → SVG. Puro: o teste confere a matriz devolvida pelo `uqr` contra
 * os retângulos do caminho.
 */
export function qrMatrixToSvg(matrix: readonly (readonly boolean[])[], label: string): string {
  const size = matrix.length;
  const parts: string[] = [];
  matrix.forEach((row, y) => {
    let x = 0;
    while (x < row.length) {
      if (!row[x]) {
        x += 1;
        continue;
      }
      let run = 1;
      while (row[x + run]) {
        run += 1;
      }
      parts.push(`M${x} ${y}h${run}v1h-${run}z`);
      x += run;
    }
  });
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" role="img" ` +
    `aria-label="${escapeAttribute(label)}" shape-rendering="crispEdges">` +
    `<rect width="${size}" height="${size}" fill="#FFFFFF"/>` +
    `<path fill="#000000" d="${parts.join('')}"/>` +
    '</svg>'
  );
}

/** O QR do código Pix copia e cola, em SVG. */
export function pixQrSvg(brcode: string, amountCents: number): string {
  const qr = encode(brcode, { ecc: PIX_QR_OPTIONS.ecc, border: PIX_QR_OPTIONS.border });
  return qrMatrixToSvg(qr.data, pixQrLabel(amountCents));
}
