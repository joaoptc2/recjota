import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { renderBrandPdf } from '@/server/documents/render';
import { buildQuoteDocument } from '@/server/modules/commercial/documents/quote-html';
import { ChromiumPdfRenderer, resolveChromiumExecutable } from '@/server/modules/reports/pdf';
import { isCi } from '../../helpers/ffmpeg';
import { quoteDocumentSnapshot } from '../../helpers/quote-document';

/**
 * O orçamento pelo Chromium de verdade (ESPEC-FASES-2-4, A.7 e G.6; passo C3): o fragmento do
 * `buildQuoteDocument` dentro do `wrapBrandDocument`, com o rodapé da marca, vira um PDF com os textos
 * do wireframe, sem nenhuma requisição de rede e com a fonte Inter Tight embutida.
 */

function popplerTool(tool: 'pdftotext' | 'pdffonts', pdf: Buffer, args: string[]): string | null {
  if (spawnSync(tool, ['-v']).error !== undefined) {
    return null;
  }
  const dir = mkdtempSync(path.join(tmpdir(), 'rjt-orc-'));
  try {
    const file = path.join(dir, 'o.pdf');
    writeFileSync(file, pdf);
    const result = spawnSync(tool, [...args, file, ...(tool === 'pdftotext' ? ['-'] : [])], {
      encoding: 'utf8',
    });
    return result.status === 0 ? result.stdout : null;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const chromium = await resolveChromiumExecutable();

describe('orçamento em PDF pelo Chromium', () => {
  it.skipIf(chromium === null && !isCi())(
    'gera o PDF com os textos do orçamento, o rodapé da marca, a fonte Inter Tight e nenhuma requisição de rede',
    async () => {
      expect(chromium, 'Chromium ausente: defina PLAYWRIGHT_CHROMIUM_PATH').not.toBeNull();
      const fragment = buildQuoteDocument(quoteDocumentSnapshot());
      const output = await renderBrandPdf({
        fragment,
        reference: 'Orçamento 2026/112 v1',
        code: '3F2A-91C0',
        title: 'Orçamento 2026/112',
        renderer: new ChromiumPdfRenderer(),
      });

      expect(output.pdf.subarray(0, 4).toString('latin1')).toBe('%PDF');
      expect(output.sha256).toBe(createHash('sha256').update(output.pdf).digest('hex'));
      // Fontes e marca embutidas: nada saiu para a rede.
      expect(output.blockedRequests).toEqual([]);

      const text = popplerTool('pdftotext', output.pdf, ['-layout']);
      if (text === null) {
        expect(isCi(), 'pdftotext ausente no CI: instale poppler-utils').toBe(false);
        return;
      }
      for (const expected of [
        'ORÇAMENTO 2026/112',
        'Escopo e valores',
        'Condições',
        'Nome, cargo e data',
        'RECJOTA COMUNICAÇÃO LTDA. · RECJOTA.COM.BR',
        'Clínica Sol',
        'Fee mensal',
      ]) {
        expect(text, expected).toContain(expected);
      }
      // O rodapé tem o código de conferência e a paginação em todas as páginas.
      expect(text).toContain('3F2A-91C0');
      expect(text).toMatch(/pág\. 1\/\d/);

      const fonts = popplerTool('pdffonts', output.pdf, []);
      if (fonts === null) {
        expect(isCi(), 'pdffonts ausente no CI: instale poppler-utils').toBe(false);
        return;
      }
      // pdffonts lista o nome PostScript (ex.: "ABCDEF+InterTight-Bold").
      expect(fonts).toMatch(/InterTight/);
      expect(fonts).toMatch(/\bInter(?!Tight)/);
    },
    60_000,
  );
});
