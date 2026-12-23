import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  confirmarAssinaturaDaAgencia,
  enviarOrcamento,
  pedirCodigoDaAgencia,
} from '@/app/_actions/commercial-documents';
import { createSession, SESSION_COOKIE } from '@/server/auth/session';
import { QueueName } from '@/server/jobs/queues';
import type {
  AgencyCodeData,
  AgencySignedData,
  SentQuoteData,
} from '@/server/modules/commercial/agency-screen-actions';
import { sendPayload } from '@/shared/rules/commercial/quote-editor';
import { contractWorld, sentContract } from '../../helpers/contract-flow';
import { resetDb, resetRedis } from '../../helpers/db';
import { obliterateQueues } from '../../helpers/failed-jobs';
import { useInlineMail } from '../../helpers/mail';
import { setupTemporaryStorage } from '../../helpers/media';
import { fakeRequest, resetFakeRequest } from '../../helpers/next';
import { ANA, draftQuote, lastCodeTo, quoteWorld } from '../../helpers/quote-flow';

const nextCache = vi.hoisted(() => ({ refresh: vi.fn() }));

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);
vi.mock('next/cache', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/cache')>()),
  refresh: nextCache.refresh,
  revalidatePath: () => undefined,
}));

/**
 * Achado do e2e do C13: "Enviar orçamento" e "Assinar pela RecJota" devolvem um link de uso único
 * (o "Abrir WhatsApp" e o "Copiar link" do painel de sucesso), mas a Server Action relia a página
 * (`refresh()`). No editor, a página relida troca o editor pelo aviso "Esta versão já foi
 * enviada"; na página do contrato, "Assinar pela RecJota" sai da tela. Nos dois casos o painel com
 * o link sumia antes de a pessoa tocar nele, e o link não volta. No sucesso a ação não relê; na
 * falha relê como antes (a tela mostra o estado novo, por exemplo quem enviou antes).
 */

setupTemporaryStorage('rj-c13-link-unico-');

async function signIn(userId: number) {
  resetFakeRequest({ headers: { 'x-forwarded-for': '198.51.100.31', 'user-agent': 'Vitest' } });
  const { token } = await createSession(userId, {});
  fakeRequest.cookies.set(SESSION_COOKIE, { name: SESSION_COOKIE, value: token, options: {} });
}

describe('ações que devolvem link de uso único não releem a página no sucesso (C13)', () => {
  useInlineMail();

  beforeEach(async () => {
    await resetDb();
    await resetRedis();
    await obliterateQueues([QueueName.Mail, QueueName.Reports]);
    nextCache.refresh.mockClear();
  });

  it('"Enviar orçamento": devolve o link e o WhatsApp sem reler; o segundo envio (versão já enviada) falha e relê', async () => {
    const world = await quoteWorld();
    const draft = await draftQuote(world.client.id);
    await signIn(world.owner.id);
    const payload = sendPayload(
      { versionUlid: draft.version.ulid, lockVersion: draft.version.lockVersion },
      [{ name: ANA.name, email: ANA.email, phone: '(81) 99876-5432' }],
    );

    const sent = await enviarOrcamento(draft.quote.ulid, payload);
    expect(sent.ok).toBe(true);
    const data = (sent as { data: SentQuoteData }).data;
    expect(data.recipients[0]?.url).toMatch(/\/orcamento\/[A-Za-z0-9_-]{20,}$/);
    expect(data.recipients[0]?.whatsAppUrl).toMatch(/^https:\/\/wa\.me\/5581998765432\?text=/);
    expect(nextCache.refresh).not.toHaveBeenCalled();

    // A mesma versão de novo: já foi enviada, a ação falha e a página relê o estado novo.
    const again = await enviarOrcamento(draft.quote.ulid, payload);
    expect(again.ok).toBe(false);
    expect(nextCache.refresh).toHaveBeenCalledTimes(1);
  });

  it('"Assinar pela RecJota": devolve o link do contratante sem reler; código errado falha e relê', async () => {
    const world = await contractWorld();
    const contract = await sentContract(world);
    await signIn(world.owner.id);

    const requested = await pedirCodigoDaAgencia(contract.contractUlid);
    expect(requested.ok).toBe(true);
    const challengeUlid = (requested as { data: AgencyCodeData }).data.challengeUlid;
    const code = lastCodeTo(world.owner.email);

    const wrong = new FormData();
    wrong.set('challengeUlid', challengeUlid);
    wrong.set('code', code === '000000' ? '111111' : '000000');
    const failed = await confirmarAssinaturaDaAgencia(contract.contractUlid, wrong);
    expect(failed.ok).toBe(false);
    expect(nextCache.refresh).toHaveBeenCalledTimes(1);
    nextCache.refresh.mockClear();

    const right = new FormData();
    right.set('challengeUlid', challengeUlid);
    right.set('code', code);
    const signed = await confirmarAssinaturaDaAgencia(contract.contractUlid, right);
    expect(signed.ok).toBe(true);
    const data = (signed as { data: AgencySignedData }).data;
    expect(data.url).toMatch(/\/contrato\/[A-Za-z0-9_-]{20,}$/);
    expect(nextCache.refresh).not.toHaveBeenCalled();
  });
});
