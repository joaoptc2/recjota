import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { avisarQuePagueiNoPortal, avisarQuePagueiPeloLink } from '@/app/_actions/finance-payments';
import { GET as chargeFileRoute } from '@/app/pagar/[token]/arquivo/[fileUlid]/route';
import PublicChargePage, { generateMetadata as chargeMetadata } from '@/app/pagar/[token]/page';
import ChargeNotFound, { metadata as chargeNotFoundMetadata } from '@/app/pagar/not-found';
import PortalHomePage from '@/app/portal/(inicio)/page';
import { GET as portalFileRoute } from '@/app/portal/pagamentos/[ulid]/arquivo/[fileUlid]/route';
import PortalPaymentPage, {
  generateMetadata as portalPaymentMetadata,
} from '@/app/portal/pagamentos/[ulid]/page';
import PortalPaymentsPage, {
  generateMetadata as portalPaymentsMetadata,
} from '@/app/portal/pagamentos/page';
import { consumeRateLimit, RATE_LIMITS } from '@/server/auth/rate-limit';
import { createSession, SESSION_COOKIE } from '@/server/auth/session';
import { getDb } from '@/server/db/client';
import { commercialSettings, financeCollectionEvents, financeEntries } from '@/server/db/schema';
import { ensureCommercialSettings } from '@/server/modules/commercial/settings';
import { FinanceFileKind, RoleName } from '@/shared/enums';
import { FINANCE_EMPTY_STATES, FINANCE_PUBLIC_PAGE_TITLE } from '@/shared/finance-view';
import { FINANCE_MESSAGES } from '@/shared/rules/finance';
import { CHARGE_MESSAGES } from '@/shared/rules/finance-charge';
import { formatBrl } from '@/shared/rules/money';
import { resetDb, resetRedis } from '../../helpers/db';
import { createClient, createUser, hashToken } from '../../helpers/factories';
import {
  createFinanceChargeLink,
  createFinanceEntry,
  createFinanceFile,
  createFinanceInvoice,
  createFinancePayment,
  type FinanceFileRow,
  reloadFinanceEntry,
} from '../../helpers/finance';
import { chargeWorld, configurePix, PIX } from '../../helpers/finance-charge';
import { useInlineMail } from '../../helpers/mail';
import { setupTemporaryStorage } from '../../helpers/media';
import { fakeRequest, resetFakeRequest } from '../../helpers/next';
import { TEST_CONTRACTOR_CNPJ } from '../../helpers/quote-document';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);
vi.mock('next/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/navigation')>()),
  usePathname: () => '/portal/pagamentos',
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({
    refresh: () => undefined,
    replace: () => undefined,
    push: () => undefined,
  }),
}));
vi.mock('next/cache', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/cache')>()),
  refresh: () => undefined,
  revalidatePath: () => undefined,
}));

/**
 * Telas de pagamento do cliente (ESPEC-FASES-2-4, H.2.5, H.2.6, H.7 e H.9; passo F4-12)
 * renderizadas no servidor, contra o banco real:
 *
 * - `/pagar/<token>`: título genérico sem valor nem nome (`noindex`, `no-referrer`), o saldo, o
 *   bloco do Pix (código, **Copiar código Pix**, QR em SVG, **Ver QR Code**, recebedor com o CNPJ
 *   só quando cadastrado), o boleto, o "Já paguei" e os estados (pago com a nota, cancelado, link
 *   sem validade, limite, inexistente → 404); nada do token, da observação interna nem técnico;
 * - o "Já paguei" pelas Server Actions (link e portal), sem o token no retorno;
 * - os downloads (link e portal) só do arquivo visível do próprio título;
 * - o portal (`/portal/pagamentos`, o detalhe e o cartão do "Seu painel") por papel e por cliente.
 */

const storage = setupTemporaryStorage('rj-fin-telas-pagamento-');

// biome-ignore lint/correctness/useHookAtTopLevel: registra beforeEach/afterEach do Vitest, não é hook do React
useInlineMail();

const REQUEST_HEADERS = {
  'x-forwarded-for': '198.51.100.30',
  'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)',
};

const TECHNICAL = /fila|BullMQ|stack|Redis|token_hash|undefined|null/i;

beforeEach(async () => {
  await resetDb();
  await resetRedis();
  process.env.__NEXT_EXPERIMENTAL_AUTH_INTERRUPTS = 'true';
  resetFakeRequest({ headers: REQUEST_HEADERS });
});

type Element = Parameters<typeof renderToStaticMarkup>[0];

async function markup(element: Promise<unknown> | unknown): Promise<string> {
  return renderToStaticMarkup((await element) as Element)
    .replaceAll('<!-- -->', '')
    .replaceAll('&#x27;', "'")
    .replaceAll('&quot;', '"')
    .replaceAll('&amp;', '&');
}

/** Código do erro HTTP do Next (`forbidden()` → 403, `notFound()` → 404). */
async function httpError(promise: Promise<unknown>): Promise<number | null> {
  try {
    await promise;
  } catch (error) {
    const digest = (error as { digest?: unknown }).digest;
    if (typeof digest === 'string' && digest.startsWith('NEXT_HTTP_ERROR_FALLBACK;')) {
      return Number(digest.split(';')[1]);
    }
    throw error;
  }
  return null;
}

async function signIn(userId: number) {
  resetFakeRequest({ headers: REQUEST_HEADERS });
  const { token } = await createSession(userId, {});
  fakeRequest.cookies.set(SESSION_COOKIE, { name: SESSION_COOKIE, value: token, options: {} });
}

function chargePage(token: string) {
  return PublicChargePage({ params: Promise.resolve({ token }) });
}

function portalList(query: Record<string, string> = {}) {
  return PortalPaymentsPage({ searchParams: Promise.resolve(query) });
}

function portalDetail(ulid: string) {
  return PortalPaymentPage({ params: Promise.resolve({ ulid }) });
}

function form(values: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) {
    data.set(key, value);
  }
  return data;
}

/** Grava no disco o arquivo da linha (a fábrica só cria a linha). */
function putOnDisk(file: FinanceFileRow, content = '%PDF-1.4 boleto de teste'): void {
  const full = path.join(storage.root(), file.path);
  mkdirSync(path.dirname(full), { recursive: true });
  writeFileSync(full, content);
}

function chargeFile(token: string, fileUlid: string) {
  return chargeFileRoute(new Request(`http://app.test/pagar/${token}/arquivo/${fileUlid}`), {
    params: Promise.resolve({ token, fileUlid }),
  });
}

function portalFile(ulid: string, fileUlid: string) {
  return portalFileRoute(
    new Request(`http://app.test/portal/pagamentos/${ulid}/arquivo/${fileUlid}`),
    { params: Promise.resolve({ ulid, fileUlid }) },
  );
}

describe('/pagar/<token>: cobrança em aberto', () => {
  it('título genérico (noindex, no-referrer), saldo, Pix com QR e recebedor, "Já paguei" e WhatsApp; nada do token nem da observação', async () => {
    await configurePix();
    const world = await chargeWorld({ entry: { notes: 'Observação interna: cliente atrasa' } });
    const { token } = await createFinanceChargeLink({ entry: world.entry });

    const metadata = await chargeMetadata({ params: Promise.resolve({ token }) });
    expect(metadata).toEqual({
      title: { absolute: FINANCE_PUBLIC_PAGE_TITLE },
      robots: { index: false, follow: false },
      referrer: 'no-referrer',
    });
    expect(FINANCE_PUBLIC_PAGE_TITLE).toBe('Cobrança — RecJota');

    const html = await markup(chargePage(token));
    expect(html).toContain(`COBRANÇA ${world.entry.code}`);
    expect(html).toContain('Gestão de redes — jan/2027');
    expect(html).toContain('Cliente: Clínica Sorriso');
    expect(html).toContain('Valor a pagar');
    expect(html).toContain(`data-testid="charge-balance">${formatBrl(150_000)}<`);
    expect(html).toContain('data-testid="charge-due"');
    // Pix: código numa caixa, copiar, QR (aberto no desktop; "Ver QR Code" no celular).
    expect(html).toContain('Pagar com Pix');
    expect(html).toContain('Pix copia e cola');
    expect(html).toMatch(/data-testid="pix-code"[^>]*>000201/);
    expect(html).toContain(PIX.key);
    expect(html).toContain('Copiar código Pix');
    expect(html).toContain('Ver QR Code');
    expect(html).toContain('<svg');
    expect(html).toContain('role="img"');
    expect(html).toContain(`aria-label="QR Code do Pix de ${formatBrl(150_000)}"`);
    // Sem CNPJ em Configurações › Comercial: só o nome, como o banco mostra.
    expect(html).toContain(
      'Recebedor: RECJOTA COMUNICACAO. Confira o nome no app do banco antes de confirmar.',
    );
    expect(html).toContain(FINANCE_MESSAGES.confirmationTime);
    expect(html).toContain('Já paguei, avisar a RecJota');
    expect(html).toContain('Falar no WhatsApp');
    expect(html).toContain('data-testid="charge-whatsapp"');
    expect(html).not.toContain('data-testid="boleto-block"');
    // Nada interno nem técnico; o token não volta no HTML.
    expect(html).not.toContain(token);
    expect(html).not.toContain(hashToken(token));
    expect(html).not.toContain('Observação interna');
    expect(html).not.toContain(world.profile.contactEmail ?? '-');
    expect(html).not.toMatch(TECHNICAL);
  });

  it('recebedor com o CNPJ de Configurações › Comercial quando cadastrado', async () => {
    await configurePix();
    await ensureCommercialSettings(getDb());
    await getDb().update(commercialSettings).set({ contractorDocument: TEST_CONTRACTOR_CNPJ });
    const world = await chargeWorld();
    const { token } = await createFinanceChargeLink({ entry: world.entry });
    const html = await markup(chargePage(token));
    expect(html).toContain('Recebedor: RECJOTA COMUNICACAO · CNPJ 12.345.678/0001-95.');
  });

  it('sem chave Pix: aviso com o próximo passo no lugar do bloco; boleto com link, linha e PDF', async () => {
    const world = await chargeWorld({
      entry: { boletoUrl: 'https://www.bb.com.br/boleto/123', boletoLine: '1'.repeat(47) },
    });
    const boleto = await createFinanceFile({
      entry: world.entry,
      columns: { kind: FinanceFileKind.Boleto, visibleToClient: true },
    });
    const { token } = await createFinanceChargeLink({ entry: world.entry });
    const html = await markup(chargePage(token));
    expect(html).not.toContain('data-testid="pix-block"');
    expect(html).toContain('data-testid="pix-unavailable"');
    expect(html).toContain('Fale com a RecJota pelo WhatsApp para combinar o pagamento.');
    expect(html).toContain('Abrir boleto (bb.com.br)');
    expect(html).toContain('href="https://www.bb.com.br/boleto/123"');
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).toContain('Copiar linha digitável');
    expect(html).toContain('1'.repeat(47));
    expect(html).toContain('Baixar boleto (PDF)');
    expect(html).toContain(`/arquivo/${boleto.ulid}`);
  });

  it('recebimento parcial: o destaque e o Pix mostram só o saldo', async () => {
    await configurePix();
    const world = await chargeWorld();
    await createFinancePayment({ entry: world.entry, principalCents: 50_000 });
    const { token } = await createFinanceChargeLink({ entry: world.entry });
    const html = await markup(chargePage(token));
    expect(html).toContain(`data-testid="charge-balance">${formatBrl(100_000)}<`);
    expect(html).toContain(`aria-label="QR Code do Pix de ${formatBrl(100_000)}"`);
    expect(html).not.toContain(formatBrl(50_000));
  });
});

describe('/pagar/<token>: estados', () => {
  it('pago: "Pago em …" com a nota visível, sem Pix e sem "Já paguei"', async () => {
    await configurePix();
    const world = await chargeWorld();
    const invoice = await createFinanceInvoice({ clientId: world.client.id, number: '777' });
    await getDb()
      .update(financeEntries)
      .set({ invoiceId: invoice.id })
      .where(eq(financeEntries.id, world.entry.id));
    const pdf = await createFinanceFile({ invoice });
    await createFinancePayment({ entry: await reloadFinanceEntry(world.entry.id) });
    const { token } = await createFinanceChargeLink({ entry: world.entry });

    const html = await markup(chargePage(token));
    expect(html).toContain('data-testid="charge-state-paid"');
    expect(html).toContain('Pagamento confirmado');
    expect(html).toContain('Pago em 08/01/2027. Obrigado!');
    expect(html).toContain('Baixar nota fiscal (PDF)');
    expect(html).toContain(`/arquivo/${pdf.ulid}`);
    expect(html).not.toContain('data-testid="pix-block"');
    expect(html).not.toContain('Já paguei, avisar a RecJota');
  });

  it('cancelado: o aviso de cancelamento, sem Pix, sem arquivo e sem o motivo interno', async () => {
    await configurePix();
    const world = await chargeWorld({
      entry: { status: 'canceled', canceledAt: new Date(), cancelReason: 'Cliente desistiu' },
    });
    const { token } = await createFinanceChargeLink({ entry: world.entry });
    const html = await markup(chargePage(token));
    expect(html).toContain('data-testid="charge-state-canceled"');
    expect(html).toContain(FINANCE_MESSAGES.linkCanceled);
    expect(html).not.toContain('Cliente desistiu');
    expect(html).not.toContain('data-testid="pix-block"');
  });

  it('revogado ou vencido: "Este link não vale mais" com Falar com a agência', async () => {
    const world = await chargeWorld();
    const revoked = await createFinanceChargeLink({
      entry: world.entry,
      columns: { revokedAt: new Date(), revokedReason: 'manual' },
    });
    const expired = await createFinanceChargeLink({
      entry: world.entry,
      columns: { expiresAt: new Date(Date.now() - 60_000) },
    });
    for (const { token } of [revoked, expired]) {
      const html = await markup(chargePage(token));
      expect(html).toContain('data-testid="charge-state-unavailable"');
      expect(html).toContain('Este link não vale mais');
      expect(html).toContain(FINANCE_MESSAGES.linkUnavailable);
      expect(html).toContain('data-testid="public-contact"');
      expect(html).not.toContain('Gestão de redes');
    }
  });

  it('limite estourado: tela própria (200) com o tempo de espera', async () => {
    const world = await chargeWorld();
    const { token } = await createFinanceChargeLink({ entry: world.entry });
    for (let i = 0; i < RATE_LIMITS.chargePagePerLink.max; i += 1) {
      await consumeRateLimit(RATE_LIMITS.chargePagePerLink, hashToken(token));
    }
    const html = await markup(chargePage(token));
    expect(html).toContain('data-testid="charge-rate-limited"');
    expect(html).toContain('Muitas tentativas em pouco tempo');
    expect(html).toContain(FINANCE_MESSAGES.rateLimited);
  });

  it('token inexistente ou malformado: 404 com o not-found próprio (noindex, sem tela técnica)', async () => {
    for (const token of ['a'.repeat(64), 'curto']) {
      expect(await httpError(chargePage(token))).toBe(404);
      expect(await httpError(chargeMetadata({ params: Promise.resolve({ token }) }))).toBe(404);
    }
    expect(chargeNotFoundMetadata).toMatchObject({
      title: { absolute: 'Cobrança não encontrada' },
      robots: { index: false, follow: false },
      referrer: 'no-referrer',
    });
    const html = await markup(ChargeNotFound());
    expect(html).toContain('data-testid="charge-not-found"');
    expect(html).toContain('às vezes o WhatsApp corta o fim');
    expect(html).toContain('data-testid="public-contact"');
    expect(html).not.toMatch(TECHNICAL);
  });
});

describe('"Já paguei" (Server Actions)', () => {
  it('pelo link: grava o aviso e devolve a mensagem da tela, sem o token; pago → 409 com o texto', async () => {
    const world = await chargeWorld();
    const { token } = await createFinanceChargeLink({ entry: world.entry });
    const result = await avisarQuePagueiPeloLink(token, null, form({ message: 'Paguei agora' }));
    expect(result).toEqual({ ok: true, message: FINANCE_MESSAGES.payerNotified });
    expect(JSON.stringify(result)).not.toContain(token);
    const notices = await getDb()
      .select()
      .from(financeCollectionEvents)
      .where(eq(financeCollectionEvents.entryId, world.entry.id));
    expect(notices.map((row) => [row.kind, row.message])).toEqual([
      ['payer_notice', 'Paguei agora'],
    ]);

    const paid = await chargeWorld();
    await createFinancePayment({ entry: paid.entry });
    const paidLink = await createFinanceChargeLink({ entry: paid.entry });
    const refused = await avisarQuePagueiPeloLink(paidLink.token, null, form({ message: '' }));
    expect(refused).toMatchObject({
      ok: false,
      status: 409,
      message: CHARGE_MESSAGES.payerAlreadyPaid,
    });
    expect(JSON.stringify(refused)).not.toContain(paidLink.token);
  });

  it('recado longo demais: erro no campo e o texto de volta', async () => {
    const world = await chargeWorld();
    const { token } = await createFinanceChargeLink({ entry: world.entry });
    const long = 'x'.repeat(501);
    const result = await avisarQuePagueiPeloLink(token, null, form({ message: long }));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.status).toBe(422);
    expect(result.errors.message?.[0]).toBeTruthy();
    expect(result.values).toEqual({ message: long });
  });

  it('pelo portal: client_admin do cliente avisa; client_viewer e client_admin de outro cliente → 403', async () => {
    const world = await chargeWorld();
    const admin = await createUser({ role: RoleName.ClientAdmin, clients: [world.client] });
    await signIn(admin.id);
    expect(await avisarQuePagueiNoPortal(world.entry.ulid, null, form({ message: '' }))).toEqual({
      ok: true,
      message: FINANCE_MESSAGES.payerNotified,
    });

    for (const intruder of [
      await createUser({ role: RoleName.ClientViewer, clients: [world.client] }),
      await createUser({ role: RoleName.ClientAdmin, clients: [await createClient()] }),
    ]) {
      await signIn(intruder.id);
      const refused = await avisarQuePagueiNoPortal(world.entry.ulid, null, form({ message: '' }));
      expect(refused).toMatchObject({ ok: false, status: 403 });
    }
  });
});

describe('downloads', () => {
  it('pelo link: o boleto visível sai como anexo, no-store e noindex; o oculto e o de outro título → 404 com página própria', async () => {
    const world = await chargeWorld();
    const boleto = await createFinanceFile({
      entry: world.entry,
      columns: { kind: FinanceFileKind.Boleto, visibleToClient: true, originalName: 'boleto.pdf' },
    });
    putOnDisk(boleto);
    const hidden = await createFinanceFile({
      entry: world.entry,
      columns: { kind: FinanceFileKind.Other, visibleToClient: false },
    });
    putOnDisk(hidden);
    const foreign = await createFinanceFile({
      entry: await createFinanceEntry(),
      columns: { kind: FinanceFileKind.Boleto, visibleToClient: true },
    });
    putOnDisk(foreign);
    const { token } = await createFinanceChargeLink({ entry: world.entry });

    const ok = await chargeFile(token, boleto.ulid);
    expect(ok.status).toBe(200);
    expect(ok.headers.get('content-disposition')).toContain('attachment');
    expect(ok.headers.get('cache-control')).toBe('private, no-store');
    expect(ok.headers.get('x-robots-tag')).toContain('noindex');
    expect(ok.headers.get('x-content-type-options')).toBe('nosniff');
    expect(await ok.text()).toBe('%PDF-1.4 boleto de teste');

    for (const fileUlid of [hidden.ulid, foreign.ulid]) {
      const refused = await chargeFile(token, fileUlid);
      expect(refused.status).toBe(404);
      const body = await refused.text();
      expect(body).toContain('Voltar à cobrança');
      expect(body).not.toMatch(/stack|BullMQ|Redis/i);
      expect(refused.headers.get('referrer-policy')).toBe('no-referrer');
    }
    // Token inventado (bem formado) não abre nada.
    expect((await chargeFile('b'.repeat(64), boleto.ulid)).status).toBe(404);
  });

  it('pelo portal: o client_admin baixa o arquivo visível do próprio título; o de outro cliente → 403; sem sessão → 401', async () => {
    const world = await chargeWorld();
    const receipt = await createFinanceFile({
      entry: world.entry,
      columns: { kind: FinanceFileKind.Receipt, visibleToClient: true },
    });
    putOnDisk(receipt, 'comprovante');
    const hidden = await createFinanceFile({
      entry: world.entry,
      columns: { kind: FinanceFileKind.Other, visibleToClient: false },
    });
    putOnDisk(hidden);
    const otherClient = await createClient();
    const otherEntry = await createFinanceEntry({ clientId: otherClient.id });
    const otherFile = await createFinanceFile({
      entry: otherEntry,
      columns: { kind: FinanceFileKind.Receipt, visibleToClient: true },
    });
    putOnDisk(otherFile);

    resetFakeRequest({ headers: REQUEST_HEADERS });
    expect((await portalFile(world.entry.ulid, receipt.ulid)).status).toBe(401);

    const admin = await createUser({ role: RoleName.ClientAdmin, clients: [world.client] });
    await signIn(admin.id);
    const ok = await portalFile(world.entry.ulid, receipt.ulid);
    expect(ok.status).toBe(200);
    expect(await ok.text()).toBe('comprovante');
    // Arquivo não marcado "Mostrar ao cliente": a policy nega (acesso direto por ULID → 403).
    expect((await portalFile(world.entry.ulid, hidden.ulid)).status).toBe(403);
    // Arquivo de outro título pendurado no ULID deste: 404, sem dizer por quê.
    expect((await portalFile(world.entry.ulid, otherFile.ulid)).status).toBe(404);
    const forbidden = await portalFile(otherEntry.ulid, otherFile.ulid);
    expect(forbidden.status).toBe(403);
    expect(await forbidden.text()).toContain('Voltar para Pagamentos');
  });
});

describe('portal (/portal/pagamentos)', () => {
  it('client_admin: abas com contagem, cartão com o saldo e "Pagar com Pix"; Pagos e Notas; nada de outro cliente', async () => {
    const world = await chargeWorld();
    const paid = await createFinanceEntry({
      clientId: world.client.id,
      description: 'Ensaio de fotos — dez/2026',
      dueOn: '2026-12-10',
    });
    const invoice = await createFinanceInvoice({ clientId: world.client.id, number: '555' });
    await getDb()
      .update(financeEntries)
      .set({ invoiceId: invoice.id })
      .where(eq(financeEntries.id, paid.id));
    await createFinanceFile({ invoice });
    await createFinancePayment({
      entry: await reloadFinanceEntry(paid.id),
      columns: { paidOn: new Date().toISOString().slice(0, 10) },
    });
    await createFinanceEntry({
      clientId: world.client.id,
      description: 'Escondido',
      clientVisible: false,
    });
    await createFinanceEntry({ description: 'Título de outro cliente' });
    const admin = await createUser({ role: RoleName.ClientAdmin, clients: [world.client] });
    await signIn(admin.id);

    expect(await portalPaymentsMetadata()).toEqual({ title: 'Pagamentos' });
    const open = await markup(portalList());
    expect(open).toContain('Em aberto (1)');
    expect(open).toContain('Pagos (1)');
    expect(open).toContain('Notas fiscais (1)');
    expect(open).toContain('Gestão de redes — jan/2027');
    expect(open).toContain(formatBrl(150_000));
    expect(open).toContain('Pagar com Pix');
    expect(open).toContain(`/portal/pagamentos/${world.entry.ulid}`);
    expect(open).not.toContain('Escondido');
    expect(open).not.toContain('Título de outro cliente');
    expect(open).not.toMatch(TECHNICAL);

    const paidTab = await markup(portalList({ aba: 'pagos' }));
    expect(paidTab).toContain('Ensaio de fotos — dez/2026');
    expect(paidTab).toContain('Pago em');
    expect(paidTab).toContain('Baixar nota fiscal (PDF)');
    expect(paidTab).toContain('Ver detalhes');

    const notes = await markup(portalList({ aba: 'notas' }));
    expect(notes).toContain('NFS-e 555');
    expect(notes).toContain('Baixar PDF');
  });

  it('vazio: cada aba diz o que acontece a seguir', async () => {
    const client = await createClient();
    const admin = await createUser({ role: RoleName.ClientAdmin, clients: [client] });
    await signIn(admin.id);
    expect(await markup(portalList())).toContain(FINANCE_EMPTY_STATES.portalOpen);
    expect(await markup(portalList({ aba: 'pagos' }))).toContain(FINANCE_EMPTY_STATES.portalPaid);
    expect(await markup(portalList({ aba: 'notas' }))).toContain(
      FINANCE_EMPTY_STATES.portalInvoices,
    );
  });

  it('client_viewer: 403 na lista e no detalhe (título da aba do 403)', async () => {
    const world = await chargeWorld();
    const viewer = await createUser({ role: RoleName.ClientViewer, clients: [world.client] });
    await signIn(viewer.id);
    expect(await httpError(portalList())).toBe(403);
    expect(await httpError(portalDetail(world.entry.ulid))).toBe(403);
    expect((await portalPaymentsMetadata()).title).not.toBe('Pagamentos');
  });

  it('detalhe em aberto: código, saldo, Pix, boleto e "Já paguei"; de outro cliente → 403; inexistente → 404', async () => {
    await configurePix();
    const world = await chargeWorld({
      entry: { boletoLine: '3'.repeat(47), notes: 'Observação interna do financeiro' },
    });
    const admin = await createUser({ role: RoleName.ClientAdmin, clients: [world.client] });
    await signIn(admin.id);

    expect(
      await portalPaymentMetadata({ params: Promise.resolve({ ulid: world.entry.ulid }) }),
    ).toEqual({ title: `Cobrança ${world.entry.code}` });
    const html = await markup(portalDetail(world.entry.ulid));
    expect(html).toContain(`COBRANÇA ${world.entry.code}`);
    expect(html).toContain('Competência: jan/2027');
    expect(html).toContain('Valor a pagar');
    expect(html).toContain('data-testid="pix-block"');
    expect(html).toContain('Copiar código Pix');
    expect(html).toContain('Copiar linha digitável');
    expect(html).toContain('Já paguei, avisar a RecJota');
    expect(html).toContain('Voltar para Pagamentos');
    expect(html).not.toContain('Observação interna');
    expect(html).not.toMatch(TECHNICAL);

    const other = await createFinanceEntry({ description: 'De outro cliente' });
    expect(await httpError(portalDetail(other.ulid))).toBe(403);
    expect(await httpError(portalDetail('01JZZZZZZZZZZZZZZZZZZZZZZZ'))).toBe(404);
    expect(await httpError(portalDetail('nao-e-ulid'))).toBe(404);
  });

  it('detalhe pago: "Valor pago", "Pago em", a nota; sem Pix e sem "Já paguei"', async () => {
    await configurePix();
    const world = await chargeWorld();
    const invoice = await createFinanceInvoice({ clientId: world.client.id, number: '888' });
    await getDb()
      .update(financeEntries)
      .set({ invoiceId: invoice.id })
      .where(eq(financeEntries.id, world.entry.id));
    await createFinanceFile({ invoice });
    await createFinancePayment({ entry: await reloadFinanceEntry(world.entry.id) });
    const admin = await createUser({ role: RoleName.ClientAdmin, clients: [world.client] });
    await signIn(admin.id);

    const html = await markup(portalDetail(world.entry.ulid));
    expect(html).toContain('Valor pago');
    expect(html).toContain('Pago em 08/01/2027');
    expect(html).toContain('NFS-e 888');
    expect(html).toContain('Baixar nota fiscal (PDF)');
    expect(html).not.toContain('data-testid="pix-block"');
    expect(html).not.toContain('Já paguei, avisar a RecJota');
  });
});

describe('"Seu painel" do portal', () => {
  it('client_admin com cobrança em aberto: "Você tem N pagamento(s) em aberto" com o total e Ver pagamentos', async () => {
    const world = await chargeWorld();
    await createFinanceEntry({ clientId: world.client.id, amountCents: 50_000 });
    const admin = await createUser({ role: RoleName.ClientAdmin, clients: [world.client] });
    await signIn(admin.id);
    const html = await markup(PortalHomePage());
    expect(html).toContain('data-testid="portal-payments-pending"');
    expect(html).toContain('Você tem 2 pagamentos em aberto');
    expect(html).toContain(`Total em aberto: ${formatBrl(200_000)}`);
    expect(html).toContain('Ver pagamentos');
    expect(html).not.toContain('data-testid="portal-payments-link"');
  });

  it('client_admin sem nada em aberto: só o link discreto; client_viewer: nem cartão nem link', async () => {
    const client = await createClient();
    const admin = await createUser({ role: RoleName.ClientAdmin, clients: [client] });
    await signIn(admin.id);
    const adminHtml = await markup(PortalHomePage());
    expect(adminHtml).not.toContain('data-testid="portal-payments-pending"');
    expect(adminHtml).toContain('data-testid="portal-payments-link"');
    expect(adminHtml).toContain('Ver pagamentos e notas fiscais');

    await createFinanceEntry({ clientId: client.id });
    const viewer = await createUser({ role: RoleName.ClientViewer, clients: [client] });
    await signIn(viewer.id);
    const viewerHtml = await markup(PortalHomePage());
    expect(viewerHtml).not.toContain('portal-payments-pending');
    expect(viewerHtml).not.toContain('portal-payments-link');
    expect(viewerHtml).not.toContain('pagamento');
  });
});
