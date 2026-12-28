import { createECDH } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  approvalRequestedPush,
  decisionPush,
  galleryDeadlinePassedPush,
  isAllowedPushEndpoint,
  isP256PublicKey,
  PUSH_LIMITS,
  publishFailedPush,
  pushEndpointHost,
} from '@/shared/rules/push';
import { pushEndpointSchema, pushSubscriptionSchema } from '@/shared/schemas/push';

/**
 * Mensagens do Web Push (passo D3): o que vai para o aparelho — título,
 * texto, caminho do próprio site e a `tag` que junta repetições — sem nada
 * técnico nem o link mágico, e a lista dos serviços de push aceitos.
 */

const ULID = '01JABCDEFGHJKMNPQRSTVWXYZ0';

/** Chave `p256dh` como o navegador entrega: ponto P-256 não comprimido em base64url. */
function browserKey(): string {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  return ecdh.getPublicKey().toString('base64url');
}

describe('mensagens do Web Push', () => {
  it('"Aprovação pendente" leva ao cartão do post na fila do portal, com a legenda curta e a tag da versão', () => {
    expect(
      approvalRequestedPush({
        clientName: 'Acme Café',
        caption: 'Promoção de verão #cafe',
        typeLabel: 'Carrossel',
        postUlid: ULID,
        version: 3,
      }),
    ).toEqual({
      title: 'Aprovação pendente — Acme Café',
      body: 'Um post espera o seu aval: Promoção de verão #cafe',
      url: `/portal/aprovacoes?post=${ULID}#post-${ULID}`,
      tag: `aprovacao-${ULID}-v3`,
    });
  });

  it('sem legenda usa o tipo; textos longos são cortados (o push tem 4 KB); nada de token, id inteiro ou termo técnico', () => {
    const empty = approvalRequestedPush({
      clientName: 'Acme',
      caption: '   ',
      typeLabel: 'Reel',
      postUlid: ULID,
      version: 1,
    });
    expect(empty.body).toBe('Um post espera o seu aval: Reel');
    const long = approvalRequestedPush({
      clientName: 'C'.repeat(300),
      caption: 'x'.repeat(500),
      typeLabel: 'Reel',
      postUlid: ULID,
      version: 1,
    });
    expect(long.title.length).toBeLessThanOrEqual(PUSH_LIMITS.title + 3);
    expect(long.body.length).toBeLessThanOrEqual(PUSH_LIMITS.body + 3);
    expect(long.url.startsWith('/')).toBe(true);
    for (const message of [empty, long]) {
      const text = JSON.stringify(message);
      expect(text).not.toMatch(/aprovar\/|token|fila|API|http/i);
    }
  });

  it('decisão para a equipe e falha de publicação levam à página do post', () => {
    expect(
      decisionPush({
        deciderName: null,
        verb: 'pediu ajustes em',
        clientName: 'Acme',
        caption: null,
        typeLabel: 'Imagem no feed',
        postUlid: ULID,
        version: 2,
      }),
    ).toEqual({
      title: 'O cliente pediu ajustes em um post — Acme',
      body: 'Imagem no feed',
      url: `/painel/posts/${ULID}`,
      tag: `decisao-${ULID}-v2`,
    });
    expect(
      publishFailedPush({
        clientName: 'Acme',
        caption: 'Lançamento',
        typeLabel: 'Reel',
        postUlid: ULID,
        version: 1,
      }),
    ).toEqual({
      title: 'Post não publicado — Acme',
      body: 'Lançamento: abra o post para ver o motivo e reagendar.',
      url: `/painel/posts/${ULID}`,
      tag: `falha-${ULID}-v1`,
    });
  });
});

describe('aviso do prazo de escolha vencido (galerias; ESPEC-FASE-5, G.6)', () => {
  it('link expirado: o texto novo, sem nada técnico; abre a atividade; tag por rodada', () => {
    const expired = galleryDeadlinePassedPush({
      clientName: 'Clínica Vida',
      galleryTitle: 'Sessão dezembro',
      galleryUlid: '01JD0000000000000000000GA1',
      round: 2,
      dueLabel: '15/01',
      linkExpired: true,
    });
    expect(expired.title).toBe('Prazo de escolha vencido — Sessão dezembro');
    expect(expired.body).toBe(
      'O link de Clínica Vida expirou: prazo vencido em 15/01. As fotos continuam guardadas. Prorrogue o prazo ou registre a escolha.',
    );
    expect(expired.url).toContain('/painel/galerias/01JD0000000000000000000GA1');
    expect(expired.tag).toBe('galeria-prazo-01JD0000000000000000000GA1-r2');
    const released = galleryDeadlinePassedPush({
      clientName: 'Clínica Vida',
      galleryTitle: 'Sessão dezembro',
      galleryUlid: '01JD0000000000000000000GA1',
      round: 2,
      dueLabel: '15/01',
      linkExpired: false,
    });
    expect(released.body).not.toBe(expired.body);
    expect(released.body).toContain('as fotos liberadas seguem para baixar');
  });
});

describe('endereços de inscrição aceitos (SSRF)', () => {
  it('só HTTPS dos serviços de push dos navegadores, sem porta estranha, usuário ou controle', () => {
    for (const ok of [
      'https://fcm.googleapis.com/fcm/send/abc',
      'https://updates.push.services.mozilla.com/wpush/v2/abc',
      'https://web.push.apple.com/abc',
      'https://wns2-by3p.notify.windows.com/w/?token=abc',
      'https://fcm.googleapis.com:443/fcm/send/abc',
    ]) {
      expect(isAllowedPushEndpoint(ok)).toBe(true);
    }
    for (const bad of [
      'http://fcm.googleapis.com/fcm/send/abc',
      'https://googleapis.com.evil.test/x',
      'https://evil-fcm.googleapis.com.test/x',
      'https://xfcm.googleapis.com/x',
      'https://127.0.0.1/x',
      'https://[::1]/x',
      'https://a:b@fcm.googleapis.com/x',
      'https://fcm.googleapis.com:8080/x',
      ' https://fcm.googleapis.com/x',
      'https://fcm.googleapis.com/x\u0000',
      `https://fcm.googleapis.com/${'a'.repeat(3000)}`,
      // Fora do ASCII (PUSH-ENDPOINT-MULTIBYTE): 2.000 caracteres CJK = 6 KB, acima do que o índice
      // único do Postgres aceita; o navegador sempre entrega a URL serializada (%XX).
      `https://fcm.googleapis.com/fcm/send/${'一'.repeat(2000)}`,
      'https://fcm.googleapis.com/fcm/send/ação',
      'https://fcm.googleapis.com/fcm/send/a\u00a0b',
      '',
    ]) {
      expect(isAllowedPushEndpoint(bad)).toBe(false);
    }
    // O limite em caracteres é o limite em bytes: o maior aceito cabe no índice.
    const longest = `https://fcm.googleapis.com/fcm/send/${'a'.repeat(2048 - 36)}`;
    expect(longest).toHaveLength(2048);
    expect(isAllowedPushEndpoint(longest)).toBe(true);
    expect(isAllowedPushEndpoint(`${longest}a`)).toBe(false);
    expect(pushEndpointHost('https://fcm.googleapis.com/fcm/send/segredo')).toBe(
      'fcm.googleapis.com',
    );
    expect(pushEndpointHost('lixo')).toBe('desconhecido');
  });

  it('p256dh precisa ser um ponto da curva P-256, não só ter o formato (PUSH-P256DH-PONTO)', () => {
    for (let index = 0; index < 20; index += 1) {
      expect(isP256PublicKey(browserKey())).toBe(true);
    }
    const valid = Buffer.from(browserKey(), 'base64url');
    const offCurve = Buffer.from(valid);
    offCurve[64] = (offCurve[64] ?? 0) ^ 1;
    for (const bad of [
      `B${'A'.repeat(86)}`,
      offCurve.toString('base64url'),
      // x = p (fora do corpo).
      Buffer.concat([
        Buffer.from([4]),
        Buffer.from('ffffffff00000001000000000000000000000000ffffffffffffffffffffffff', 'hex'),
        valid.subarray(33),
      ]).toString('base64url'),
      // Comprimido (33 bytes) e com o prefixo errado.
      Buffer.concat([Buffer.from([2]), valid.subarray(1, 33)]).toString('base64url'),
      Buffer.concat([Buffer.from([5]), valid.subarray(1)]).toString('base64url'),
      'não é base64',
      '',
    ]) {
      expect(isP256PublicKey(bad)).toBe(false);
    }
  });

  it('schema da inscrição: chaves P-256 e auth em base64url (com ou sem "="), validade opcional', () => {
    const p256dh = browserKey();
    const auth = 'A'.repeat(22);
    const endpoint = 'https://fcm.googleapis.com/fcm/send/abc';
    expect(
      pushSubscriptionSchema.parse({ endpoint, p256dh: `${p256dh}=`, auth: `${auth}==` }),
    ).toEqual({
      endpoint,
      p256dh,
      auth,
      expirationTime: undefined,
    });
    expect(
      pushSubscriptionSchema.parse({ endpoint, p256dh, auth, expirationTime: 'amanhã' })
        .expirationTime,
    ).toBeNull();
    expect(
      pushSubscriptionSchema.safeParse({ endpoint, p256dh: `C${'A'.repeat(86)}`, auth }).success,
    ).toBe(false);
    // Formato certo, fora da curva: o worker não conseguiria cifrar (o job inteiro caía).
    expect(
      pushSubscriptionSchema.safeParse({ endpoint, p256dh: `B${'A'.repeat(86)}`, auth }).success,
    ).toBe(false);
    expect(
      pushSubscriptionSchema.safeParse({ endpoint, p256dh, auth: 'A'.repeat(21) }).success,
    ).toBe(false);
    expect(pushEndpointSchema.safeParse({ endpoint: 'https://evil.test/x' }).success).toBe(false);
  });
});
