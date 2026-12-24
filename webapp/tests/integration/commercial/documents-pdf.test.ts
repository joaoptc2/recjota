import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { renderBrandPdf } from '@/server/documents/render';
import { buildQuoteDocument } from '@/server/modules/commercial/documents/quote-html';
import { ChromiumPdfRenderer, resolveChromiumExecutable } from '@/server/modules/reports/pdf';
import { SUGGESTED_QUOTE_CONDITIONS } from '@/shared/rules/commercial/conditions';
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

  it.skipIf(chromium === null && !isCi())(
    'as linhas de assinatura nunca ficam sozinhas na última página (C16, C15-09): o fim das Condições vai junto',
    async () => {
      expect(chromium, 'Chromium ausente: defina PLAYWRIGHT_CHROMIUM_PATH').not.toBeNull();
      if (spawnSync('pdftotext', ['-v']).error !== undefined) {
        expect(isCi(), 'pdftotext ausente no CI: instale poppler-utils').toBe(false);
        return;
      }
      const renderer = new ChromiumPdfRenderer();
      const base = quoteDocumentSnapshot();
      const firstItem = base.items[0];
      if (firstItem === undefined) {
        throw new Error('retrato sem itens');
      }
      // Com as condições sugeridas, de 5 a 8 itens a mais as Condições terminam no pé da página 2 e,
      // sem o `break-before: avoid`, as assinaturas caíam sozinhas na página 3 (a janela calibrada
      // pela sonda do C16; 4 tamanhos seguidos para não depender de um pixel de fonte).
      for (const extra of [5, 6, 7, 8]) {
        const items = [
          ...base.items,
          ...Array.from({ length: extra }, (_, index) => ({
            ...firstItem,
            groupLabel: 'Extra',
            name: `Item extra ${index + 1}`,
            description: 'Descrição curta.',
          })),
        ];
        const fragment = buildQuoteDocument(
          quoteDocumentSnapshot({ items, conditions: [...SUGGESTED_QUOTE_CONDITIONS] }),
        );
        const output = await renderBrandPdf({
          fragment,
          reference: 'Orçamento 2026/112 v1',
          code: '3F2A-91C0',
          title: 'Orçamento 2026/112',
          renderer,
        });
        const text = popplerTool('pdftotext', output.pdf, ['-layout']) ?? '';
        const pages = text.split('\f').filter((page) => page.trim() !== '');
        const last = (pages.at(-1) ?? '')
          .split('\n')
          .map((line) => line.trim())
          .filter((line) => line !== '');
        expect(last.join('\n'), `${extra} itens a mais`).toContain('Nome, cargo e data');
        const besidesSignatures = last.filter(
          (line) =>
            !/^Contratante\s+RecJota$/.test(line) &&
            !/^Nome, cargo e data(\s+Nome, cargo e data)?$/.test(line) &&
            !line.startsWith('RECJOTA COMUNICAÇÃO LTDA.'),
        );
        expect(
          besidesSignatures.length,
          `${extra} itens a mais: a última página (${pages.length}) só tem a assinatura`,
        ).toBeGreaterThan(0);
      }
    },
    120_000,
  );
});
