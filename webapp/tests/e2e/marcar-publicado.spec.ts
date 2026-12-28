import { ulid as newUlid } from 'ulid';
import { DEMO, expect, login, test, waitForHydration } from './fixtures';
import {
  expectNoHorizontalOverflow,
  planningClient,
  suffix,
  withDatabase,
} from './planning-helpers';

/**
 * "Marcar como publicado" na página do post (Fase 1, o organizador; ARQUITETURA §34). O servidor
 * do e2e sobe com a publicação automática ligada (playwright.config.ts); a seção aparece nos dois
 * modos para post aprovado ou agendado, e este spec passa também com `E2E_INSTAGRAM_ENABLED=false`
 * (o organizador). Celular e desktop pelos projetos do Playwright.
 */

async function approvedPost(clientId: number, caption: string): Promise<string> {
  const ulid = newUlid();
  await withDatabase((db) =>
    db.query(
      `insert into posts (ulid, client_id, type, caption, status, approval_status, current_version,
         approved_version, scheduled_at, created_at, updated_at)
       values ($1, $2, 'feed_image', $3, 'approved', 'approved', 1, 1, now() - interval '1 hour',
         now(), now())`,
      [ulid, clientId, caption],
    ),
  );
  return ulid;
}

test('gestor marca o post aprovado como publicado: link inválido fica no campo; com o link certo, a página mostra "Publicado em … · Ver no Instagram"', async ({
  page,
}) => {
  const client = await planningClient(`Marcar ${suffix()}`);
  const postUlid = await approvedPost(client.id, `Post para marcar ${suffix()}`);
  await login(page, DEMO.gestor.email);
  await page.waitForURL('**/painel');
  await page.goto(`/painel/posts/${postUlid}`);
  const section = page.getByTestId('post-mark-published');
  await expect(section.getByRole('heading', { name: 'Marcar como publicado' })).toBeVisible();
  await waitForHydration(section.getByRole('button', { name: 'Marcar como publicado' }));
  await expect(section.getByLabel('Publicado em')).toHaveValue(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);

  const link = section.getByLabel('Link do post no Instagram (opcional)');
  await link.fill('https://exemplo.com/p/ABC/');
  await section.getByRole('button', { name: 'Marcar como publicado' }).click();
  await expect(section.getByText(/precisa ser um endereço https do Instagram/)).toBeVisible();
  await expect(link).toHaveAttribute('aria-invalid', 'true');
  await expect(link).toBeFocused();
  await expectNoHorizontalOverflow(page);

  await link.fill('https://www.instagram.com/p/E2EMARCADO/');
  await section.getByRole('button', { name: 'Marcar como publicado' }).click();
  await expect(page.getByText('Post marcado como publicado.')).toBeVisible();
  await expect(page.getByTestId('post-mark-published')).toHaveCount(0);
  const published = page.getByTestId('published-line');
  await expect(published).toContainText(/Publicado em \d{2}\/\d{2}\/\d{4} \d{2}:\d{2}/);
  await expect(published.getByRole('link', { name: /Ver no Instagram/ })).toHaveAttribute(
    'href',
    'https://www.instagram.com/p/E2EMARCADO/',
  );
  await expect(
    page.getByTestId('post-status').getByText('Publicado', { exact: true }).first(),
  ).toBeVisible();
  await expectNoHorizontalOverflow(page);
});
