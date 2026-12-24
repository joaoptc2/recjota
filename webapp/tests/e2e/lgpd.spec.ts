import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { Download, Page } from '@playwright/test';
import { Redis } from 'ioredis';
import pg from 'pg';
import { readZip } from '../helpers/zip';
import { textContrast } from './contrast-helpers';
import {
  DEMO,
  expect,
  expectNoServiceWorker,
  isMobile,
  login,
  test,
  waitForHydration,
} from './fixtures';
import { ownerOfTest, planningClient, suffix, withDatabase } from './planning-helpers';
import { E2E_OWNER_DATABASE_URL, E2E_REDIS_URL, E2E_RUN_NAME } from './run-env';

/**
 * "Dados do cliente (LGPD)" na página do cliente (ARQUITETURA §30), no celular (390 px) e no
 * desktop: exportar o .zip (nome e conteúdo) e excluir de vez (nome errado, diálogo de
 * confirmação, volta à lista com a mensagem). Cada teste usa um cliente próprio, com sufixo
 * aleatório, e o teste que exporta usa um owner próprio (o limite de 5 exportações a cada 10 min
 * é por pessoa: com o owner do seed, as repetições em paralelo recebiam 429).
 */

/**
 * Uma exportação por vez entre os workers do e2e (trava no banco do e2e, que todos os processos
 * compartilham): o servidor aceita no máximo 3 ao mesmo tempo e recusaria a 4ª com "Há outras
 * exportações sendo geradas agora" sob `--repeat-each` com vários workers. Quem exporta espera,
 * dentro da trava, o .zip chegar inteiro (`finished`): nenhum stream de outro teste corre junto.
 */
async function oneExportAtATime<T>(work: () => Promise<T>): Promise<T> {
  const lock = new pg.Client({ connectionString: E2E_OWNER_DATABASE_URL });
  await lock.connect();
  try {
    await lock.query(`select pg_advisory_lock(hashtext('e2e-lgpd-exportacao'))`);
    return await work();
  } finally {
    await lock.end();
  }
}

/** O download inteiro no disco (o stream do servidor terminou e devolveu a vaga). */
async function finished(download: Download): Promise<Download> {
  await download.path();
  return download;
}

/**
 * Trilha do foco a partir de agora: o elemento focado a cada mudança no DOM e a cada `focusin`.
 * Um diálogo que some com o foco dentro e só devolve o foco depois (num `setTimeout`) deixa um
 * `BODY` na trilha, mesmo que o `toBeFocused` (que espera) passe no fim.
 */
async function trackFocus(page: Page): Promise<() => Promise<string[]>> {
  await page.evaluate(() => {
    const holder = window as unknown as { __trilhaDoFoco: string[] };
    holder.__trilhaDoFoco = [];
    const record = () => holder.__trilhaDoFoco.push(document.activeElement?.tagName ?? 'NENHUM');
    new MutationObserver(record).observe(document.body, { childList: true, subtree: true });
    document.addEventListener('focusin', record, true);
  });
  return () =>
    page.evaluate(() => (window as unknown as { __trilhaDoFoco: string[] }).__trilhaDoFoco);
}

async function noHorizontalScroll(page: Page): Promise<void> {
  await expect
    .poll(() =>
      page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      ),
    )
    .toBe(0);
}

/**
 * Enche o limite de exportações da pessoa (5 em 10 min, `RATE_LIMITS.clientExport`) direto no
 * Redis do e2e, como se ela tivesse acabado de exportar 5 vezes; devolve a limpeza.
 */
async function fillExportRateLimit(userId: number): Promise<() => Promise<void>> {
  const key = `${E2E_RUN_NAME}:rl:client-export:${createHash('sha256').update(`user:${userId}`).digest('hex')}`;
  const redis = new Redis(E2E_REDIS_URL, { maxRetriesPerRequest: null });
  const now = Date.now();
  await redis.zadd(key, ...Array.from({ length: 5 }, (_, i) => [now, `e2e-${i}`]).flat());
  await redis.pexpire(key, 10 * 60_000);
  return async () => {
    await redis.del(key);
    await redis.quit();
  };
}

test('exportação por download nativo (Fase E, §30): o .zip vem do envio do formulário, em stream (não de um blob lido pela página), e a recusa do limite (429) aparece na própria tela, com o foco no botão e sem download', async ({
  page,
  baseURL,
}) => {
  const client = await planningClient(`Zz LGPD nativo ${suffix()}`);
  const email = await ownerOfTest('lgpd');
  const userId = await withDatabase(async (db) => {
    const { rows } = await db.query<{ id: string }>('select id from users where email = $1', [
      email,
    ]);
    return Number(rows[0]?.id);
  });
  await login(page, email);
  await expect(page).toHaveURL(/\/painel$/);
  const clientPath = `/painel/clientes/${client.ulid}`;
  await page.goto(clientPath);
  const section = page.getByRole('region', { name: 'Dados do cliente (LGPD)' });
  const exportButton = section.getByRole('button', { name: 'Exportar dados (.zip)' });
  await waitForHydration(exportButton);

  const download = await oneExportAtATime(async (): Promise<Download> => {
    const downloading = page.waitForEvent('download');
    await exportButton.click();
    return finished(await downloading);
  });
  // O navegador baixou a resposta do POST nativo, não um `blob:` montado pela página.
  expect(download.url()).toBe(`${baseURL}${clientPath}/exportar-dados`);
  expect(download.suggestedFilename()).toMatch(/^dados-zz-lgpd-nativo-.+-\d{8}-\d{6}\.zip$/);
  const zip = readZip(await readFile(await download.path()));
  expect(zip.json<{ ulid: string }>('cliente.json')).toMatchObject({ ulid: client.ulid });
  const feedback = section.getByTestId('client-export-feedback');
  await expect(feedback).toHaveText(
    'O download do .zip começou. Confira a pasta de downloads do aparelho.',
  );
  await expect(exportButton).toBeFocused();
  await expect(page).toHaveURL(new RegExp(`${clientPath}$`));

  // Limite por pessoa esgotado: a pré-checagem recusa e a mensagem aparece aqui, junto do botão.
  const cleanup = await fillExportRateLimit(userId);
  try {
    let downloads = 0;
    page.on('download', () => {
      downloads += 1;
    });
    await exportButton.click();
    await expect(feedback).toHaveText(
      /^Muitas exportações em pouco tempo\. Aguarde \d+ minutos? e exporte de novo\.$/,
    );
    await expect(feedback).toHaveAttribute('role', 'alert');
    await expect(exportButton).toBeFocused();
    await expect(exportButton).not.toHaveAttribute('aria-busy', 'true');
    await expect(page).toHaveURL(new RegExp(`${clientPath}$`));
    expect(await textContrast(feedback)).toBeGreaterThanOrEqual(4.5);
    expect(downloads).toBe(0);
    await noHorizontalScroll(page);
  } finally {
    await cleanup();
  }
});

test('gestor vê "Exportar dados (.zip)" e não vê a exclusão; criador não vê a seção', async ({
  page,
}) => {
  const client = await planningClient(`Zz LGPD papéis ${suffix()}`);
  await login(page, DEMO.gestor.email);
  await expect(page).toHaveURL(/\/painel$/);
  await page.goto(`/painel/clientes/${client.ulid}`);
  const section = page.getByRole('region', { name: 'Dados do cliente (LGPD)' });
  await expect(section.getByRole('button', { name: 'Exportar dados (.zip)' })).toBeVisible();
  await expect(section.getByRole('button', { name: 'Excluir definitivamente' })).toHaveCount(0);
  // A rota da exportação aberta pela barra de endereços (GET) volta à página do cliente, sem o
  // 405 em inglês do Laravel e sem exportar nada (TELAS-403).
  await page.goto(`/painel/clientes/${client.ulid}/exportar-dados`);
  await expect(page).toHaveURL(new RegExp(`/painel/clientes/${client.ulid}$`));
  await expect(section.getByRole('button', { name: 'Exportar dados (.zip)' })).toBeVisible();
  await expect(section.getByLabel('Digite o nome do cliente para confirmar')).toHaveCount(0);
  if (isMobile(page)) {
    await noHorizontalScroll(page);
  }

  await page.context().clearCookies();
  await login(page, DEMO.criador.email);
  await expect(page).toHaveURL(/\/painel$/);
  await page.goto(`/painel/clientes/${client.ulid}`);
  await expect(page.getByRole('heading', { level: 1, name: client.name })).toBeAttached();
  await expect(page.getByRole('region', { name: 'Dados do cliente (LGPD)' })).toHaveCount(0);
  await expect(page.getByText('Exportar dados (.zip)')).toHaveCount(0);
});

test.describe('exportação e exclusão com o envio segurado', () => {
  // Sem o service worker: o `page.route` que segura a exportação e a Server Action da exclusão
  // não pode ser contornado por ele; cada teste confere com `expectNoServiceWorker`.
  test.use({ serviceWorkers: 'block' });

  test('owner exporta o .zip (dados-{slug}-AAAAMMDD-HHMMSS.zip com os JSON) e exclui de vez: nome errado deixa o erro com o foco no campo, o nome certo passa pelo diálogo e volta à lista com a mensagem, sem o cliente', async ({
    page,
  }) => {
    const tag = suffix();
    // Nome comprido sem espaço no meio: nada pode alargar a tela no celular.
    const name = `Zz LGPD ${tag} Padaria_Com_Nome_Muito_Comprido_${'x'.repeat(60)}`;
    const client = await planningClient(name);
    await login(page, await ownerOfTest('lgpd'));
    await expect(page).toHaveURL(/\/painel$/);
    await page.goto(`/painel/clientes/${client.ulid}`);

    const section = page.getByRole('region', { name: 'Dados do cliente (LGPD)' });
    await expect(
      section.getByText('Exportar tudo que o sistema guarda sobre este cliente, ou apagar de vez.'),
    ).toBeVisible();
    await noHorizontalScroll(page);

    // Exportar: enquanto o servidor não responde (a resposta fica segurada), o botão diz
    // "Gerando o .zip…", fica ocupado e continua com o foco; depois o navegador baixa o arquivo
    // com o nome do servidor e o botão volta, ainda com o foco.
    const exportButton = section.getByRole('button', { name: 'Exportar dados (.zip)' });
    await waitForHydration(exportButton);
    const download = await oneExportAtATime(async (): Promise<Download> => {
      let release = () => {};
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      await expectNoServiceWorker(page);
      await page.route('**/exportar-dados', async (route) => {
        await held;
        await route.continue();
      });
      try {
        const downloadPromise = page.waitForEvent('download');
        await exportButton.click();
        const generating = section.getByRole('button', { name: 'Gerando o .zip…' });
        await expect(generating).toBeVisible();
        await expect(generating).toHaveAttribute('aria-busy', 'true');
        await expect(generating).toHaveAttribute('aria-disabled', 'true');
        await expect(generating).toBeFocused();
        release();
        return await finished(await downloadPromise);
      } finally {
        release();
        await page.unrouteAll({ behavior: 'wait' });
      }
    });
    const slug = `zz-lgpd-${tag}-padaria-com-nome-muito-comprido-${'x'.repeat(60)}`;
    expect(download.suggestedFilename()).toMatch(new RegExp(`^dados-${slug}-\\d{8}-\\d{6}\\.zip$`));
    const zip = readZip(await readFile(await download.path()));
    for (const file of [
      'cliente.json',
      'posts.json',
      'pessoas.json',
      'auditoria.json',
      'LEIA-ME.txt',
    ]) {
      expect(zip.has(file), file).toBe(true);
    }
    expect(zip.json<{ name: string; ulid: string }>('cliente.json')).toMatchObject({
      name,
      ulid: client.ulid,
    });
    await expect(section.getByTestId('client-export-feedback')).toHaveText(
      'O download do .zip começou. Confira a pasta de downloads do aparelho.',
    );
    await expect(exportButton).toBeFocused();

    // Contraste nos dois temas: o aviso em vermelho e o botão de perigo; o diálogo (a pergunta e o
    // botão de perigo dele); e o erro do campo (enviar vazio passa pelo diálogo e volta com o erro).
    const form = section.getByTestId('client-delete-form');
    const deleteButton = form.getByRole('button', { name: 'Excluir definitivamente' });
    const warning = form.getByText('Exclusão definitiva: posts, mídias, relatórios');
    const dialog = page.getByRole('dialog', { name: 'Excluir definitivamente' });
    const question = dialog.getByText(
      `Excluir ${name} e TODOS os seus dados? Não há como desfazer.`,
    );
    const confirm = dialog.getByRole('button', { name: 'Excluir definitivamente' });
    const emptyError = form.getByText(
      'Digite o nome do cliente no campo para confirmar a exclusão definitiva.',
    );
    for (const scheme of ['dark', 'light'] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.goto(`/painel/clientes/${client.ulid}`);
      if (scheme === 'dark') {
        await expect(page.locator('html')).toHaveClass(/\bdark\b/);
      } else {
        await expect(page.locator('html')).not.toHaveClass(/\bdark\b/);
      }
      await waitForHydration(deleteButton);
      const measure = async (label: string, locator: typeof warning) => {
        const ratio = await textContrast(locator);
        expect(
          ratio,
          `contraste do ${label} (${scheme}): ${ratio.toFixed(2)}`,
        ).toBeGreaterThanOrEqual(4.5);
      };
      await measure('botão', deleteButton);
      await measure('aviso', warning);
      // Com o diálogo aberto, o resto da página sai da árvore de acessibilidade (aria-hidden).
      await deleteButton.click();
      await expect(dialog).toBeVisible();
      await measure('pergunta do diálogo', question);
      await measure('botão do diálogo', confirm);
      await confirm.click();
      await expect(emptyError).toBeVisible();
      await measure('erro do campo', emptyError);
    }
    await page.goto(`/painel/clientes/${client.ulid}`);
    await noHorizontalScroll(page);

    // Cancelar o diálogo (clique e Esc): nada acontece e o foco volta ao botão na hora — a trilha
    // do foco nunca passa pelo <body>, nem por um instante.
    const field = form.getByLabel('Digite o nome do cliente para confirmar');
    await waitForHydration(deleteButton);
    await expect(field).toHaveAttribute('placeholder', name);
    await expect(field).toHaveAttribute('maxlength', '255');
    await deleteButton.click();
    await expect(dialog).toBeVisible();
    await expect(question).toBeVisible();
    await expect.poll(() => dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
    let trail = await trackFocus(page);
    await dialog.getByRole('button', { name: 'Cancelar' }).click();
    await expect(dialog).toBeHidden();
    await expect(deleteButton).toBeFocused();
    expect(await trail(), 'foco ao cancelar').not.toContain('BODY');
    await deleteButton.press('Enter');
    await expect(dialog).toBeVisible();
    trail = await trackFocus(page);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(deleteButton).toBeFocused();
    expect(await trail(), 'foco no Esc').not.toContain('BODY');
    await expect(page).toHaveURL(new RegExp(`/painel/clientes/${client.ulid}$`));
    // O Radix ainda devolve o foco depois de fechar, num `setTimeout`: o foco que a pessoa pôs em
    // outro lugar nesse intervalo fica lá. Fechar e mudar o foco na mesma tarefa, e esperar a fila de
    // tarefas da página andar (um `setTimeout(0)` dela, sem relógio) antes de conferir.
    // (O id antes de abrir: com o diálogo aberto, o resto da página sai da árvore de acessibilidade.)
    const fieldId = (await field.getAttribute('id')) ?? '';
    expect(fieldId).not.toBe('');
    await deleteButton.click();
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Cancelar' }).evaluate((cancel, id) => {
      (cancel as HTMLButtonElement).click();
      document.getElementById(id)?.focus();
    }, fieldId);
    await expect(dialog).toBeHidden();
    await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 0)));
    await expect(field).toBeFocused();

    // Nome errado: a mensagem do Laravel no campo, que recebe o foco.
    await field.fill(name.toUpperCase());
    await deleteButton.click();
    await confirm.click();
    const mismatch =
      'Digite o nome do cliente exatamente como aparece para confirmar a exclusão definitiva.';
    await expect(form.getByText(mismatch)).toBeVisible();
    // Uma vez só, junto do campo (no Laravel saía também no alerta do topo, TELAS-219).
    await expect(page.getByText(mismatch)).toHaveCount(1);
    await expect(field).toBeFocused();
    await expect(field).toHaveAttribute('aria-invalid', 'true');
    await expect(field).toHaveValue(name.toUpperCase());
    await noHorizontalScroll(page);

    // Nome certo, pelo teclado (Enter no campo abre o diálogo). Enquanto a exclusão não responde
    // (segurada), o botão diz "Excluindo…", ocupado e ainda focável, e o foco fica no campo de onde
    // veio o Enter; depois, a lista com a mensagem.
    let releaseDelete = () => {};
    const heldDelete = new Promise<void>((resolve) => {
      releaseDelete = resolve;
    });
    await page.route(`**/painel/clientes/${client.ulid}`, async (route) => {
      const request = route.request();
      if (request.method() === 'POST' && request.headers()['next-action'] !== undefined) {
        await heldDelete;
      }
      await route.continue();
    });
    try {
      await field.fill(name);
      await field.press('Enter');
      await expect(dialog).toBeVisible();
      await confirm.click();
      const deleting = form.getByRole('button', { name: 'Excluindo…' });
      await expect(deleting).toBeVisible();
      await expect(deleting).toHaveAttribute('aria-busy', 'true');
      await expect(field).toBeFocused();
      await deleting.focus();
      await expect(deleting).toBeFocused();
      releaseDelete();
      await expect(page).toHaveURL(/\/painel\/clientes\?retorno=/);
    } finally {
      releaseDelete();
      await page.unrouteAll({ behavior: 'wait' });
    }
    const notice = page.getByTestId('page-feedback');
    await expect(notice).toContainText(
      `Cliente "${name}" excluído definitivamente: 0 arquivo(s) e 0 usuário(s) do portal removidos. Isto não pode ser desfeito.`,
    );
    await expect(notice).toBeFocused();
    await expect(page.getByRole('link', { name })).toHaveCount(0);
    await noHorizontalScroll(page);

    // A página do cliente excluído não existe mais.
    const gone = await page.goto(`/painel/clientes/${client.ulid}`);
    expect(gone?.status()).toBe(404);
  });

  test('duas abas exportando ao mesmo tempo: cada uma recebe o próprio aviso de download, sem uma apagar o da outra (cookie por envio)', async ({
    page,
    context,
  }) => {
    test.setTimeout(90_000);
    const first = await planningClient(`Zz LGPD aba 1 ${suffix()}`);
    const second = await planningClient(`Zz LGPD aba 2 ${suffix()}`);
    await login(page, await ownerOfTest('lgpd'));
    await expect(page).toHaveURL(/\/painel$/);
    // A segunda aba, na mesma sessão (os cookies são os mesmos, como duas abas do navegador).
    const other = await context.newPage();
    const tabs = [
      { page, client: first },
      { page: other, client: second },
    ];
    for (const tab of tabs) {
      await tab.page.goto(`/painel/clientes/${tab.client.ulid}`);
      await expectNoServiceWorker(tab.page);
    }

    // Segura os dois envios nativos até os dois chegarem e solta os dois juntos: as respostas
    // gravam o cookie de início quase ao mesmo tempo (antes, um cookie só para todas as abas: a
    // segunda resposta trocava o valor e a primeira aba ficava em "Gerando o .zip…" sem o aviso).
    //
    // O clique **não** é esperado antes de soltar: quando o envio nativo começa ainda dentro do
    // clique (a pré-checagem respondeu rápido), o Playwright faz o `click()` esperar a navegação do
    // envio — que está segura aqui até as duas chegarem. Esperar o clique da segunda aba antes de
    // soltar travava o teste até estourar o tempo, com a vez das exportações presa (revisão E3,
    // E2E-LGPD-DUAS-ABAS-CORRIDA). Espera-se o envio da aba chegar à rota; os cliques terminam
    // depois de soltar.
    let releaseAll = () => {};
    const released = new Promise<void>((resolve) => {
      releaseAll = resolve;
    });
    let held = 0;
    const hold = async (route: import('@playwright/test').Route) => {
      const request = route.request();
      if (
        request.method() === 'POST' &&
        request.headers()['x-recjota-export-check'] === undefined
      ) {
        held += 1;
        await released;
      }
      await route.continue();
    };
    const clicks: Array<Promise<void>> = [];
    try {
      await oneExportAtATime(async () => {
        const downloads: Array<Promise<Download>> = [];
        for (const [index, tab] of tabs.entries()) {
          await tab.page.route('**/exportar-dados', hold);
          const button = tab.page
            .getByRole('region', { name: 'Dados do cliente (LGPD)' })
            .getByRole('button', { name: 'Exportar dados (.zip)' });
          await waitForHydration(button);
          downloads.push(tab.page.waitForEvent('download', { timeout: 30_000 }));
          clicks.push(button.click());
          await expect.poll(() => held, { timeout: 15_000 }).toBe(index + 1);
        }
        releaseAll();
        await Promise.all(clicks);
        const files = await Promise.all(downloads);
        expect(files.map((file) => file.suggestedFilename()).sort()).toEqual([
          expect.stringMatching(/^dados-zz-lgpd-aba-1-.+\.zip$/),
          expect.stringMatching(/^dados-zz-lgpd-aba-2-.+\.zip$/),
        ]);
        await Promise.all(files.map(finished));
      });
      for (const tab of tabs) {
        const section = tab.page.getByRole('region', { name: 'Dados do cliente (LGPD)' });
        await expect(section.getByTestId('client-export-feedback')).toHaveText(
          'O download do .zip começou. Confira a pasta de downloads do aparelho.',
          { timeout: 10_000 },
        );
        await expect(section.getByRole('button', { name: 'Exportar dados (.zip)' })).toBeFocused();
      }
      // Cada aba apagou o próprio cookie de início.
      const left = (await context.cookies()).filter((cookie) =>
        cookie.name.startsWith('rj_export_started'),
      );
      expect(left).toEqual([]);
    } finally {
      releaseAll();
      await Promise.allSettled(clicks);
      for (const tab of tabs) {
        await tab.page.unrouteAll({ behavior: 'wait' });
      }
      await other.close();
    }
  });
});
