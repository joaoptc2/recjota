import { ulid as newUlid } from 'ulid';
import { clientUser, FUTURE_YEAR, pendingApproval } from './approval-helpers';
import { DEMO, expect, isMobile, login, test } from './fixtures';
import {
  expectNoHorizontalOverflow,
  planningClient,
  suffix,
  withDatabase,
} from './planning-helpers';

/**
 * Calendário do portal (`/portal/calendario`; Fase 1, ARQUITETURA §34): o cliente abre pelo menu,
 * vê o contador com o caminho para Aprovações, o mês em grade no desktop e em lista por dia no
 * celular (< 640 px), a situação de cada post em texto, anda pelos meses e abre o post. Rascunho
 * não aparece. Celular e desktop pelos projetos do Playwright; passa nos dois modos da
 * publicação automática (nada aqui depende do Instagram).
 */

async function insertPost(seed: {
  clientId: number;
  caption: string;
  status: string;
  scheduledAt: string;
  publishedAt?: string;
}): Promise<{ id: number; ulid: string }> {
  const ulid = newUlid();
  const id = await withDatabase(async (db) => {
    const { rows } = await db.query<{ id: string }>(
      `insert into posts (ulid, client_id, type, caption, status, approval_status, current_version,
         scheduled_at, published_at, created_at, updated_at)
       values ($1, $2, 'feed_image', $3, $4, 'pending', 1, $5, $6, now(), now()) returning id`,
      [ulid, seed.clientId, seed.caption, seed.status, seed.scheduledAt, seed.publishedAt ?? null],
    );
    return Number(rows[0]?.id);
  });
  return { id, ulid };
}

test('cliente abre o calendário pelo menu, vê o contador, o mês com a situação de cada post, anda pelos meses e abre o post; rascunho não aparece', async ({
  page,
}) => {
  const tag = suffix();
  const client = await planningClient(`Calendário portal ${tag}`, [
    { email: DEMO.gestor.email, role: 'gestor' },
  ]);
  const approver = await clientUser({
    clientId: client.id,
    role: 'client_admin',
    name: `Aprovadora ${tag}`,
    tag,
  });
  const awaiting = await insertPost({
    clientId: client.id,
    caption: `Aguardando a cliente ${tag}`,
    status: 'awaiting_client',
    scheduledAt: `${FUTURE_YEAR}-04-10T15:00:00Z`,
  });
  await pendingApproval(client.id, awaiting.id);
  await insertPost({
    clientId: client.id,
    caption: `Agendado ${tag} ${'semespacosemespaco'.repeat(5)}`,
    status: 'scheduled',
    scheduledAt: `${FUTURE_YEAR}-04-12T15:00:00Z`,
  });
  await insertPost({
    clientId: client.id,
    caption: `Já no ar ${tag}`,
    status: 'published',
    scheduledAt: `${FUTURE_YEAR}-04-13T15:00:00Z`,
    publishedAt: `${FUTURE_YEAR}-04-14T15:00:00Z`,
  });
  await insertPost({
    clientId: client.id,
    caption: `Rascunho da equipe ${tag}`,
    status: 'draft',
    scheduledAt: `${FUTURE_YEAR}-04-16T15:00:00Z`,
  });

  await login(page, approver.email);
  await expect(page).toHaveURL(/\/portal$/);
  const nav = isMobile(page)
    ? page.getByRole('navigation', { name: 'Navegação inferior' })
    : page.getByRole('navigation', { name: 'Navegação do portal' });
  await nav.getByRole('link', { name: 'Calendário' }).click();
  await expect(page).toHaveURL(/\/portal\/calendario$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Calendário' })).toBeVisible();
  await expect(page).toHaveTitle(`Calendário — ${client.name}`);
  await expect(nav.getByRole('link', { name: 'Calendário' })).toHaveAttribute(
    'aria-current',
    'page',
  );

  // O contador conta o post aguardando (de outro mês) e leva a Aprovações.
  const awaitingBox = page.getByTestId('portal-calendar-awaiting');
  await expect(awaitingBox).toContainText('1 post aguardando sua aprovação');
  await expect(awaitingBox.getByRole('link', { name: 'Decidir em Aprovações' })).toHaveAttribute(
    'href',
    '/portal/aprovacoes',
  );

  await page.goto(`/portal/calendario?mes=${FUTURE_YEAR}-04`);
  await expect(page.getByTestId('portal-month')).toHaveText(`Abril de ${FUTURE_YEAR}`);
  const view = isMobile(page)
    ? page.getByTestId('portal-calendar-list')
    : page.getByTestId('portal-calendar-grid');
  await expect(view).toBeVisible();
  await expect(
    isMobile(page)
      ? page.getByTestId('portal-calendar-grid')
      : page.getByTestId('portal-calendar-list'),
  ).toBeHidden();
  const awaitingItem = view.locator(`[data-post="${awaiting.ulid}"]`);
  await expect(awaitingItem).toContainText('Aguardando você');
  await expect(view).toContainText('Agendado');
  await expect(view).toContainText('Publicado');
  // O publicado cai no dia em que foi ao ar (14), não no planejado (13).
  await expect(view.locator(`[data-day="${FUTURE_YEAR}-04-14"]`)).toContainText('Publicado');
  await expect(page.getByText(`Rascunho da equipe ${tag}`)).toHaveCount(0);
  await expectNoHorizontalOverflow(page);

  // Próximo mês: vazio, com o próximo passo; e volta.
  await page.getByRole('link', { name: 'Próximo mês' }).click();
  await expect(page).toHaveURL(new RegExp(`mes=${FUTURE_YEAR}-05$`));
  await expect(page.getByTestId('portal-calendar-empty')).toContainText('Nenhum post neste mês');
  await expect(page.getByTestId('portal-calendar-empty')).toContainText(
    'Use as setas para ver outros meses.',
  );
  await page.getByRole('link', { name: 'Mês anterior' }).click();
  await expect(page.getByTestId('portal-month')).toHaveText(`Abril de ${FUTURE_YEAR}`);

  // Abrir o post leva à página "Post para revisão" do portal.
  await awaitingItem.getByRole('link').click();
  await expect(page).toHaveURL(new RegExp(`/portal/posts/${awaiting.ulid}$`));
  await expect(page.getByText(`Aguardando a cliente ${tag}`).first()).toBeVisible();

  // "Hoje" volta ao mês corrente.
  await page.goto(`/portal/calendario?mes=${FUTURE_YEAR}-04`);
  await page.getByRole('link', { name: 'Hoje', exact: true }).click();
  await expect(page).toHaveURL(/\/portal\/calendario$/);
});

test('visualizador acompanha sem decidir: "aguardando aprovação" e "Ver em Aprovações"; sem nada pendente, "Nada pendente."', async ({
  page,
}) => {
  const tag = suffix();
  const client = await planningClient(`Calendário leitor ${tag}`, [
    { email: DEMO.gestor.email, role: 'gestor' },
  ]);
  const viewer = await clientUser({
    clientId: client.id,
    role: 'client_viewer',
    name: `Leitor ${tag}`,
    tag,
  });
  const awaiting = await insertPost({
    clientId: client.id,
    caption: `Para acompanhar ${tag}`,
    status: 'awaiting_client',
    scheduledAt: `${FUTURE_YEAR}-06-10T15:00:00Z`,
  });
  await pendingApproval(client.id, awaiting.id);

  await login(page, viewer.email);
  // Espera a entrada terminar: navegar antes cancelaria o envio do formulário.
  await expect(page).toHaveURL(/\/portal$/);
  await page.goto('/portal/calendario');
  const awaitingBox = page.getByTestId('portal-calendar-awaiting');
  await expect(awaitingBox).toContainText('1 post aguardando aprovação');
  await expect(awaitingBox.getByRole('link', { name: 'Ver em Aprovações' })).toBeVisible();

  await withDatabase((db) =>
    db.query(`update posts set status = 'approved' where ulid = $1`, [awaiting.ulid]),
  );
  await page.reload();
  await expect(page.getByTestId('portal-calendar-nothing-pending')).toHaveText(
    /^Nada pendente\. Próximo post previsto para 10\/06\/\d{4}\.$/,
  );
  await expectNoHorizontalOverflow(page);
});
