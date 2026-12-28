import type { Page, Request, Response } from '@playwright/test';

/**
 * Temporizador de 20 s do salvamento automático do composer nas mãos do teste (instalado antes
 * de a página carregar): o callback fica guardado em `window.__autosaveTicks` e **não** é armado
 * de verdade. O `setInterval` de 20 s devolve um id falso (negativo: nunca o de um temporizador
 * real) e o `clearInterval` desse id tira o callback da lista, como o composer desmontado tiraria
 * o temporizador. Assim o salvamento automático só corre quando o teste manda (`runAutosaveTick`,
 * ou `__autosaveTicks.at(-1)()` junto de um clique na mesma tarefa do navegador): sem esperar
 * 20 s e sem um salvamento a mais do relógio de verdade quando a máquina está lenta. O último da
 * lista é o do composer montado por último. Os demais temporizadores da página seguem reais.
 */
export async function captureAutosaveTimer(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const ticks: Array<() => void> = [];
    const byId = new Map<number, () => void>();
    (window as unknown as { __autosaveTicks: Array<() => void> }).__autosaveTicks = ticks;
    const originalSet = window.setInterval.bind(window);
    const originalClear = window.clearInterval.bind(window);
    let nextFakeId = -1;
    window.setInterval = ((handler: TimerHandler, timeout?: number, ...rest: unknown[]) => {
      if (timeout === 20_000 && typeof handler === 'function') {
        const tick = () => handler(...rest);
        const id = nextFakeId--;
        byId.set(id, tick);
        ticks.push(tick);
        return id;
      }
      return originalSet(handler, timeout, ...rest);
    }) as typeof window.setInterval;
    window.clearInterval = ((id?: number) => {
      const tick = id === undefined ? undefined : byId.get(id);
      if (id === undefined || tick === undefined) {
        originalClear(id);
        return;
      }
      byId.delete(id);
      const index = ticks.indexOf(tick);
      if (index >= 0) {
        ticks.splice(index, 1);
      }
    }) as typeof window.clearInterval;
  });
}

/** Dispara o salvamento automático do composer montado por último (`captureAutosaveTimer`). */
export async function runAutosaveTick(page: Page): Promise<void> {
  await page.evaluate(() => {
    const ticks = (window as unknown as { __autosaveTicks: Array<() => void> }).__autosaveTicks;
    ticks[ticks.length - 1]?.();
  });
}

/**
 * A resposta **da requisição** que a rota segurou (a guardada no manipulador da rota), com prazo
 * próprio. Não "a próxima resposta de uma Server Action": um `waitForResponse` registrado depois
 * de a resposta passar, ou à espera de outra requisição, só desistia no prazo do teste inteiro, e
 * o erro não apontava a linha. Toda falha daqui sai com a pilha de quem chamou: o relatório
 * aponta a linha do teste, não este arquivo.
 */
export async function responseOf(
  request: Request | undefined,
  what: string,
  timeout = 15_000,
): Promise<Response> {
  const callSite: { stack?: string } = {};
  Error.captureStackTrace(callSite, responseOf);
  const callerFrames = (callSite.stack ?? '').split('\n').slice(1).join('\n');
  const failure = (reason: string): Error => {
    const error = new Error(`${what}: ${reason}`);
    error.stack = `${error.name}: ${error.message}\n${callerFrames}`;
    return error;
  };
  if (request === undefined) {
    throw failure('a rota não segurou nenhuma requisição.');
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(failure(`sem resposta em ${timeout / 1000} s.`)), timeout);
  });
  try {
    const response = await Promise.race([request.response(), deadline]);
    if (response === null) {
      throw failure(
        `a requisição falhou sem resposta (${request.failure()?.errorText ?? 'sem motivo'}).`,
      );
    }
    return response;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Tira as rotas do teste no `finally` sem erro a mais. Com `ignoreErrors`, a rota que ainda está
 * em andamento (uma conferência falhou antes de a requisição segurada ser liberada) não lança
 * depois de tirada. Com a página já fechada (o teste estourou o prazo e o Playwright fechou a
 * página antes de o `finally` rodar) não há rota a tirar: o `unrouteAll` lançaria "Target page,
 * context or browser has been closed" e esconderia a linha em que o teste parou.
 */
export async function unrouteQuietly(page: Page): Promise<void> {
  if (page.isClosed()) {
    return;
  }
  await page.unrouteAll({ behavior: 'ignoreErrors' });
}
