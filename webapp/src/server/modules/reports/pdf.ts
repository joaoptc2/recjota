import 'server-only';
import { existsSync } from 'node:fs';
import path from 'node:path';
import type { Browser, BrowserType } from 'playwright-core';
import { getEnv } from '@/server/lib/env';

/**
 * HTML → PDF com o Chromium do sistema pelo `playwright-core` (o `Dompdf` do Laravel,
 * METRICAS-183; ARQUITETURA §9 e §28). Atrás da interface `PdfRenderer`: os testes trocam o
 * renderizador para simular falha e prazo estourado sem o navegador, e pelo menos um teste gera o
 * PDF de verdade.
 *
 * - **Sem JavaScript e sem rede**: o contexto tem `javaScriptEnabled: false` e `offline`, e toda
 *   requisição (imagem, folha de estilo, fonte, iframe) é abortada pela rota `**\/*` e anotada em
 *   `blockedRequests` — o que o PDF usa já vem embutido como `data:` (logo e miniaturas) ou é
 *   fonte instalada na máquina (Noto na imagem Docker).
 * - **Prazos explícitos**: abrir o navegador, carregar a página, gerar o PDF e o total.
 * - **Chromium sempre fechado** (`finally`), também em erro e no prazo estourado: o prazo total
 *   fecha o navegador, o que interrompe a operação pendente; se o prazo estoura com o navegador
 *   ainda abrindo, o `finally` espera a abertura terminar e fecha o que ela devolver (nenhum
 *   processo nem perfil temporário fica para trás). Exceção: se estoura o próprio prazo de
 *   abertura (`launchMs`) com um Chromium que não responde, o processo e o perfil só somem quando
 *   o Playwright manda SIGKILL (até 30 s, `closeOrKill` interno; o `launch` não expõe o processo).
 * - **Sem os tratadores de sinal do Playwright** (`handleSIGTERM/SIGINT/SIGHUP: false`): com eles,
 *   o SIGTERM do `docker stop` fecharia o navegador na hora (o PDF em curso falharia em vez de
 *   terminar dentro do encerramento gracioso do worker) e o SIGINT chamaria `process.exit(130)`,
 *   cortando o encerramento das outras filas. Quem fecha o navegador é o `finally`; o
 *   encerramento do worker espera o job (seção 6).
 * - Sem sandbox do Chromium (`--no-sandbox`): no container ele não teria os namespaces de que
 *   precisa; a página é nossa, montada no servidor com todo texto escapado, sem script e sem rede.
 */

export interface PdfRenderInput {
  /** A página inteira (já com o texto escapado). */
  html: string;
  /** Rodapé de toda página (`footerTemplate`), também já escapado. */
  footerHtml: string;
}

export interface PdfRenderOutput {
  pdf: Buffer;
  /** Requisições que a página tentou e foram barradas (deve ficar vazia). */
  blockedRequests: string[];
}

export interface PdfRenderer {
  render(input: PdfRenderInput): Promise<PdfRenderOutput>;
}

export type PdfRenderFailure = 'browser_missing' | 'launch' | 'timeout' | 'render';

/** Falha do renderizador, com o tipo (para o log) e sem nada do conteúdo do relatório. */
export class PdfRenderError extends Error {
  constructor(
    readonly kind: PdfRenderFailure,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = 'PdfRenderError';
  }
}

/**
 * Prazos da geração. O total fica bem abaixo dos 48 s que o encerramento do worker espera um job
 * (`jobsTimeoutMs`, seção 6): o PDF termina (pronto ou falho) antes de ser abandonado no SIGTERM.
 */
export const PDF_TIMEOUTS = Object.freeze({
  launchMs: 15_000,
  contentMs: 10_000,
  pdfMs: 20_000,
  totalMs: 35_000,
});

/** Margens do `@page { margin: 22mm 18mm }` do Blade (METRICAS-142). */
export const PDF_MARGINS = Object.freeze({
  top: '22mm',
  bottom: '22mm',
  left: '18mm',
  right: '18mm',
});

/**
 * O `playwright-core` só é carregado quando um PDF é gerado (no worker), nunca ao importar este
 * módulo. O servidor web importa este arquivo por tabela (Saúde do sistema → `retryFailedJob` →
 * `commercial/pdf-job` → `documents/render`, por `PdfRenderError` e pelos tipos), e o
 * `playwright-core`, ao ser avaliado, lê o próprio `browsers.json`, que o rastreamento do
 * standalone não copia: com o import estático, toda página que chegava aqui (Configurações) caía
 * em erro na imagem Docker e no e2e, que roda o standalone fora da árvore do projeto. O web não
 * gera PDF (não tem Chromium); quem gera é o worker, que tem o pacote inteiro.
 */
async function loadChromium(): Promise<BrowserType> {
  const { chromium } = await import('playwright-core');
  return chromium;
}

/**
 * O executável do Chromium: `PLAYWRIGHT_CHROMIUM_PATH` (a imagem Docker define
 * `/usr/bin/chromium`); fora dela, o do Playwright instalado (o CI) ou o pré-instalado em
 * `PLAYWRIGHT_BROWSERS_PATH`. Sem nenhum, `null`.
 */
export async function resolveChromiumExecutable(
  env: Readonly<Record<string, string | undefined>> = process.env,
): Promise<string | null> {
  const configured = getEnv().PLAYWRIGHT_CHROMIUM_PATH?.trim();
  if (configured) {
    return configured;
  }
  try {
    const bundled = (await loadChromium()).executablePath();
    if (bundled !== '' && existsSync(bundled)) {
      return bundled;
    }
  } catch {
    // Sem a revisão do Playwright baixada: procura abaixo.
  }
  const base = env.PLAYWRIGHT_BROWSERS_PATH;
  const candidates = [
    base ? path.join(base, 'chromium') : null,
    base ? path.join(base, 'chromium_headless_shell') : null,
    '/usr/bin/chromium',
  ];
  return (
    candidates.find(
      (candidate): candidate is string => candidate !== null && existsSync(candidate),
    ) ?? null
  );
}

function withDeadline<T>(
  promise: Promise<T>,
  ms: number,
  onTimeout: () => void,
  label: string,
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      onTimeout();
      reject(new PdfRenderError('timeout', `O PDF passou do prazo de ${ms / 1000} s (${label}).`));
    }, ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

export class ChromiumPdfRenderer implements PdfRenderer {
  constructor(
    private readonly options: {
      executablePath?: string | null;
      timeouts?: Partial<Record<keyof typeof PDF_TIMEOUTS, number>>;
    } = {},
  ) {}

  async render(input: PdfRenderInput): Promise<PdfRenderOutput> {
    const timeouts = { ...PDF_TIMEOUTS, ...this.options.timeouts };
    const executablePath =
      this.options.executablePath === undefined
        ? await resolveChromiumExecutable()
        : this.options.executablePath;
    if (executablePath === null) {
      throw new PdfRenderError(
        'browser_missing',
        'Chromium não encontrado: defina PLAYWRIGHT_CHROMIUM_PATH (na imagem Docker, /usr/bin/chromium).',
      );
    }
    // Antes do prazo: carregado dentro dele, um prazo estourado no meio do carregamento abriria o
    // navegador depois do `close()` e ninguém o fecharia.
    let chromium: BrowserType;
    try {
      chromium = await loadChromium();
    } catch (error) {
      throw new PdfRenderError('launch', 'Não foi possível abrir o Chromium.', { cause: error });
    }
    let launching: Promise<Browser> | null = null;
    let closing: Promise<void> | null = null;
    // Fecha uma vez só: o navegador aberto ou, se ainda está abrindo, o que a abertura devolver.
    const close = (): Promise<void> => {
      closing ??= (async () => {
        const opened = launching === null ? null : await launching.catch(() => null);
        await opened?.close().catch(() => undefined);
      })();
      return closing;
    };
    const blockedRequests: string[] = [];
    try {
      return await withDeadline(
        (async () => {
          let browser: Browser;
          try {
            launching = chromium.launch({
              executablePath,
              headless: true,
              timeout: timeouts.launchMs,
              handleSIGTERM: false,
              handleSIGINT: false,
              handleSIGHUP: false,
              args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--no-first-run'],
            });
            browser = await launching;
          } catch (error) {
            throw new PdfRenderError('launch', 'Não foi possível abrir o Chromium.', {
              cause: error,
            });
          }
          if (closing !== null) {
            throw new PdfRenderError('timeout', 'O PDF passou do prazo.');
          }
          const context = await browser.newContext({
            javaScriptEnabled: false,
            offline: true,
            serviceWorkers: 'block',
          });
          await context.route('**/*', (route) => {
            blockedRequests.push(route.request().url());
            return route.abort('blockedbyclient');
          });
          const page = await context.newPage();
          page.setDefaultTimeout(timeouts.pdfMs);
          await page.setContent(input.html, { waitUntil: 'load', timeout: timeouts.contentMs });
          const pdf = await page.pdf({
            format: 'A4',
            printBackground: true,
            margin: PDF_MARGINS,
            displayHeaderFooter: true,
            headerTemplate: '<span></span>',
            footerTemplate: input.footerHtml,
          });
          return { pdf: Buffer.from(pdf), blockedRequests };
        })(),
        timeouts.totalMs,
        () => {
          void close();
        },
        'total',
      );
    } catch (error) {
      if (error instanceof PdfRenderError) {
        throw error;
      }
      const late = closing !== null;
      throw new PdfRenderError(
        late ? 'timeout' : 'render',
        late ? 'O PDF passou do prazo.' : 'O Chromium não conseguiu gerar o PDF.',
        { cause: error },
      );
    } finally {
      await close();
    }
  }
}

let current: PdfRenderer | null = null;

/** O renderizador em uso (o Chromium; os testes trocam por `setPdfRenderer`). */
export function getPdfRenderer(): PdfRenderer {
  current ??= new ChromiumPdfRenderer();
  return current;
}

/** Troca o renderizador (testes); `null` volta ao Chromium. */
export function setPdfRenderer(renderer: PdfRenderer | null): void {
  current = renderer;
}
