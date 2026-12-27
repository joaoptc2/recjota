import { Writable } from 'node:stream';
import { DrizzleQueryError } from 'drizzle-orm';
import { DatabaseError } from 'pg';
import { describe, expect, it } from 'vitest';
import {
  postgresSafeMessage,
  redactDatabaseErrorsInConsole,
  scrubDatabaseErrors,
} from '@/server/lib/db-errors';
import {
  buildLogger,
  isSensitiveEntry,
  isSensitiveKey,
  maskEmails,
  REDACTED,
  redactDeep,
  sanitizeString,
} from '@/server/lib/logger';
import { PUBLIC_TOKEN_PREFIXES } from '@/shared/public-links';

function captureLogger() {
  const lines: Record<string, unknown>[] = [];
  const stream = new Writable({
    write(chunk, _encoding, callback) {
      for (const line of String(chunk).split('\n').filter(Boolean)) {
        lines.push(JSON.parse(line) as Record<string, unknown>);
      }
      callback();
    },
  });
  const log = buildLogger({ level: 'info' }, stream);
  return { log, lines };
}

describe('isSensitiveKey', () => {
  it('reconhece chaves de segredo em qualquer grafia', () => {
    for (const key of [
      'access_token',
      'accessToken',
      'refresh_token',
      'password',
      'password_confirmation',
      'token',
      'tokens',
      'Authorization',
      'cookie',
      'set-cookie',
      'client_secret',
      'IG_APP_SECRET',
    ]) {
      expect(isSensitiveKey(key), key).toBe(true);
    }
    for (const key of ['user_id', 'caption', 'status', 'expires_at', 'key', 'settings_key']) {
      expect(isSensitiveKey(key), key).toBe(false);
    }
  });

  it('cobre os nomes comuns de segredo de SMTP, APP_KEY, VAPID, APIs e push', () => {
    for (const key of [
      'pass',
      'SMTP_PASS',
      'passwd',
      'APP_KEY',
      'appKey',
      'VAPID_PRIVATE_KEY',
      'privateKey',
      'api_key',
      'apiKey',
      'GOOGLE_API_KEY',
      'secretKey',
      'credentials',
      'credential',
      'signature',
      'p256dh',
      'authCode',
      'authorization_code',
    ]) {
      expect(isSensitiveKey(key), key).toBe(true);
    }
  });

  it('PIN, colunas cifradas e hash do link das galerias (ESPEC-FASES-2-4, C-1)', () => {
    for (const key of [
      'pin',
      'PIN',
      'galleryPin',
      'gallery_pin',
      'pins',
      'pin_encrypted',
      'pinEncrypted',
      'token_encrypted',
      'tokenEncrypted',
      'encrypted',
      'token_hash',
      'tokenHash',
    ]) {
      expect(isSensitiveKey(key), key).toBe(true);
    }
    // O que só parece: contadores e versões do PIN, a marca d'água e o hash do comprovante saem.
    for (const key of [
      'pin_version',
      'pinVersion',
      'pin_failures',
      'pin_changed_at',
      'watermark_hash',
      'snapshot_sha256',
      'shipping',
      'encrypted_at',
    ]) {
      expect(isSensitiveKey(key), key).toBe(false);
    }
    const output = redactDeep({
      gallery: { pin: '482913', pin_encrypted: 'v1:abc', pin_version: 2 },
      reviewer: { token_hash: 'f'.repeat(64), token_encrypted: 'v1:def', link_version: 1 },
    });
    expect(output).toEqual({
      gallery: { pin: REDACTED, pin_encrypted: REDACTED, pin_version: 2 },
      reviewer: { token_hash: REDACTED, token_encrypted: REDACTED, link_version: 1 },
    });
  });

  it('código por e-mail e o HMAC dele (ESPEC-FASES-2-4, A.5 e C-1; passo C2)', () => {
    for (const key of ['otp', 'otpCode', 'otp_code', 'code_hmac', 'codeHmac', 'hmac', 'otps']) {
      expect(isSensitiveKey(key), key).toBe(true);
    }
    // O que só parece: contadores e datas do desafio, o ULID e o hash do documento saem.
    for (const key of ['attempts', 'max_attempts', 'expires_at', 'challengeUlid', 'stop']) {
      expect(isSensitiveKey(key), key).toBe(false);
    }
    expect(
      redactDeep({ challenge: { otpCode: '123456', code_hmac: 'a'.repeat(64), attempts: 2 } }),
    ).toEqual({ challenge: { otpCode: REDACTED, code_hmac: REDACTED, attempts: 2 } });
    // Um código de 6 dígitos na chave `code` não é redigido: por isso ele nunca vai nela.
    expect(isSensitiveEntry('code', '123456')).toBe(false);
  });

  it('código Pix, chave Pix e linha digitável do boleto (ESPEC-FASES-2-4, H.9; passo F4-6)', () => {
    for (const key of ['brcode', 'brCode', 'pixKey', 'pix_key', 'boletoLine', 'boleto_line']) {
      expect(isSensitiveKey(key), key).toBe(true);
    }
    // O que só parece: o tipo da chave, a chave mascarada, o host do boleto e o código do título.
    for (const key of ['pixKeyType', 'keyMasked', 'boletoHost', 'boleto_url', 'entry_ulid']) {
      expect(isSensitiveKey(key), key).toBe(false);
    }
    expect(
      redactDeep({
        pix: { brcode: '000201abc', pixKey: '11222333000181', amountCents: 150_000 },
        boleto: { boletoLine: '1'.repeat(47), boletoHost: 'bb.com.br' },
      }),
    ).toEqual({
      pix: { brcode: REDACTED, pixKey: REDACTED, amountCents: 150_000 },
      boleto: { boletoLine: REDACTED, boletoHost: 'bb.com.br' },
    });
  });

  it('nome de paciente e texto livre do termo de imagem e da conferência (ESPEC-FASE-5, CFM-D11; trilha F0)', () => {
    for (const key of [
      'subject_name',
      'subjectName',
      'subject_name_encrypted',
      'guardian_name',
      'guardianName',
      'guardian_name_encrypted',
      'purpose',
      'revocation_note',
      'revocationNote',
      'justification',
    ]) {
      expect(isSensitiveKey(key), key).toBe(true);
    }
    // O que fica: o tipo de pessoa, se é menor, os canais, as datas e os identificadores.
    for (const key of [
      'subject_kind',
      'subjectIsMinor',
      'channels',
      'valid_until',
      'consent_ulid',
      'revoked_at',
    ]) {
      expect(isSensitiveKey(key), key).toBe(false);
    }
    expect(
      redactDeep({
        consent: {
          consentUlid: '01JX',
          subjectName: 'Maria',
          purpose: 'Divulgação do tratamento de Maria',
          channels: ['instagram'],
        },
        check: { justification: 'Maria autorizou', status: 'draft' },
      }),
    ).toEqual({
      consent: {
        consentUlid: '01JX',
        subjectName: REDACTED,
        purpose: REDACTED,
        channels: ['instagram'],
      },
      check: { justification: REDACTED, status: 'draft' },
    });
  });

  it('auth e code dependem do valor: texto secreto sai, objeto e código de erro ficam', () => {
    expect(isSensitiveEntry('auth', 'chave-de-push')).toBe(true);
    expect(isSensitiveEntry('auth', { user: 'smtp-user', pass: 'x' })).toBe(false);
    expect(isSensitiveEntry('code', 'AQBx'.repeat(20))).toBe(true);
    for (const code of ['23505', 'ECONNREFUSED', 'invalid_state_transition', 'forbidden']) {
      expect(isSensitiveEntry('code', code), code).toBe(false);
    }
    expect(isSensitiveEntry('code', 190)).toBe(false);
  });
});

describe('redactDeep', () => {
  it('mascara segredos em qualquer profundidade', () => {
    const input = {
      account: { username: 'loja', items: [{ access_token: 'IGQV123', expires_in: 60 }] },
      headers: { authorization: 'Bearer abc', 'content-type': 'application/json' },
      url: 'https://graph.instagram.com/v23.0/me?fields=id&access_token=IGQV123',
      raw: '{"access_token":"IGQV123","user_id":1}',
    };
    const output = redactDeep(input) as typeof input;
    const serialized = JSON.stringify(output);
    expect(serialized).not.toContain('IGQV123');
    expect(serialized).not.toContain('Bearer abc');
    expect(output.account.items[0]?.access_token).toBe(REDACTED);
    expect(output.account.items[0]?.expires_in).toBe(60);
    expect(output.headers['content-type']).toBe('application/json');
    expect(output.url).toBe(
      `https://graph.instagram.com/v23.0/me?fields=id&access_token=${REDACTED}`,
    );
    expect(input.account.items[0]?.access_token).toBe('IGQV123');
  });

  it('trata ciclos, Map, Headers e erros com causa', () => {
    const cyclic: Record<string, unknown> = { name: 'x' };
    cyclic.self = cyclic;
    expect((redactDeep(cyclic) as Record<string, unknown>).self).toBe('[Circular]');

    const map = new Map([['refresh_token', 'r1']]);
    expect(redactDeep(map)).toEqual({ refresh_token: REDACTED });

    const headers = new Headers({ Cookie: 'rj_session=abc' });
    expect(redactDeep(headers)).toEqual({ cookie: REDACTED });

    const error = new Error('falhou em https://x.test/?access_token=segredo', {
      cause: { token: 'segredo' },
    });
    const redacted = JSON.stringify(redactDeep(error));
    expect(redacted).not.toContain('segredo');
  });

  it('mascara o auth do nodemailer, a assinatura de push e o code do OAuth em objetos', () => {
    const output = redactDeep({
      transport: { host: 'smtp.x', auth: { user: 'contato', pass: 'SENHA-SMTP' } },
      subscription: { endpoint: 'https://push.x/abc', keys: { p256dh: 'P256', auth: 'AUTH' } },
      callback: { code: 'AQD'.repeat(40), state: 'abc' },
      env: { APP_KEY: 'chave', VAPID_PRIVATE_KEY: 'vapid', SMTP_PASS: 'smtp' },
      error: { code: '23505' },
    }) as Record<string, Record<string, unknown>>;
    const serialized = JSON.stringify(output);
    for (const secret of ['SENHA-SMTP', 'P256', '"AUTH"', 'AQDAQD', 'chave', 'vapid', '"smtp"']) {
      expect(serialized, secret).not.toContain(secret);
    }
    expect(output.transport?.auth).toEqual({ user: 'contato', pass: REDACTED });
    expect(output.callback?.state).toBe('abc');
    expect(output.error?.code).toBe('23505');
  });

  it('mascara tokens no caminho dos links do sistema e parâmetros com prefixo', () => {
    const url = 'https://app.x/redefinir-senha/TOKEN123?email=a%40b.c';
    expect(sanitizeString(url)).toBe(`https://app.x/redefinir-senha/${REDACTED}?email=a%40b.c`);
    expect(sanitizeString('Abra /convite/ABCDEF para entrar')).toBe(
      `Abra /convite/${REDACTED} para entrar`,
    );
    expect(sanitizeString('/aprovar/MAGIC1')).toBe(`/aprovar/${REDACTED}`);
    expect(sanitizeString('/aprovar/lote/MAGIC2')).toBe(`/aprovar/lote/${REDACTED}`);
    // Link público da galeria (ESPEC-FASES-2-4, A.4): o token some do log.
    expect(sanitizeString('GET https://app.x/galeria/AbCd_efGH-123?x=1')).toBe(
      `GET https://app.x/galeria/${REDACTED}?x=1`,
    );
    expect(sanitizeString('/painel/galerias/01JABC')).toBe('/painel/galerias/01JABC');
    expect(sanitizeString('"url":"https://app.x/m/SIGNED.abc"')).toBe(
      `"url":"https://app.x/m/${REDACTED}"`,
    );
    expect(sanitizeString('/painel/clientes/01JABC')).toBe('/painel/clientes/01JABC');
    expect(
      sanitizeString('grant_type=fb_exchange_token&fb_exchange_token=EAAB&appsecret_proof=abc'),
    ).toBe(
      `grant_type=fb_exchange_token&fb_exchange_token=${REDACTED}&appsecret_proof=${REDACTED}`,
    );
    expect(sanitizeString('https://app.x/primeiro-acesso?chave=CHAVE-DE-INSTALACAO')).toBe(
      `https://app.x/primeiro-acesso?chave=${REDACTED}`,
    );
    expect(sanitizeString('{"id_token":"eyJ.x","code":"AQB-codigo"}')).toBe(
      `{"id_token":"${REDACTED}","code":"${REDACTED}"}`,
    );
    expect(sanitizeString('{"error":{"code":190,"message":"x"}}')).toBe(
      '{"error":{"code":190,"message":"x"}}',
    );
  });

  it('sanitiza strings com Bearer e campos de formulário', () => {
    expect(sanitizeString('Authorization: Bearer abc.def')).toBe(
      `Authorization: Bearer ${REDACTED}`,
    );
    expect(sanitizeString('client_secret=xyz&grant_type=ig')).toBe(
      `client_secret=${REDACTED}&grant_type=ig`,
    );
  });
});

describe('tokens nos caminhos públicos (revisão F4-15, F415-04)', () => {
  it('a regex de caminho sai da mesma lista de prefixos públicos do proxy (galeria, orçamento, contrato, verificar, pagar)', () => {
    for (const prefix of PUBLIC_TOKEN_PREFIXES) {
      expect(sanitizeString(`GET https://app.x${prefix}TOKEN-abc_123?x=1`), prefix).toBe(
        `GET https://app.x${prefix}${REDACTED}?x=1`,
      );
    }
    expect(sanitizeString('/pagar/abc123')).toBe(`/pagar/${REDACTED}`);
    expect(sanitizeString('/pagar/abc123/arquivo/01JARQUIVO')).toBe(
      `/pagar/${REDACTED}/arquivo/01JARQUIVO`,
    );
    // As telas da agência com nomes parecidos não perdem o caminho.
    expect(sanitizeString('/painel/financeiro/pagar?status=aberto')).toBe(
      '/painel/financeiro/pagar?status=aberto',
    );
    expect(sanitizeString('/portal/contratos/01JABC')).toBe('/portal/contratos/01JABC');
    expect(sanitizeString('/painel/comercial/orcamentos/01JABC')).toBe(
      '/painel/comercial/orcamentos/01JABC',
    );
  });

  it('logger.info({ url: "/pagar/<token>" }) grava /pagar/[REDACTED]', () => {
    const { log, lines } = captureLogger();
    log.info({ url: '/pagar/abc123' }, 'redirecionado');
    expect(lines[0]?.url).toBe(`/pagar/${REDACTED}`);
    expect(JSON.stringify(lines)).not.toContain('abc123');
  });
});

/**
 * Erro do SMTP recusando o destinatário (revisão F4-15, F415-02): o nodemailer põe o endereço em
 * `message`, `response`, `stack`, `rejected[]` e em cada `rejectedErrors[]` (com o próprio
 * `message`, `stack` e `recipient`). O formato aqui é o do erro real capturado na sonda.
 */
function smtpRecipientRejected(address: string): Error {
  const reply = `550 5.1.1 <${address}>: Recipient address rejected: User unknown`;
  const rejected = Object.assign(new Error(`Recipient command failed: ${reply}`), {
    code: 'EENVELOPE',
    response: reply,
    responseCode: 550,
    command: 'RCPT TO',
    recipient: address,
  });
  return Object.assign(new Error(`Can't send mail - all recipients were rejected: ${reply}`), {
    code: 'EENVELOPE',
    response: reply,
    responseCode: 550,
    permanent: true,
    command: 'RCPT TO',
    rejected: [address],
    rejectedErrors: [rejected],
    envelope: { from: 'contato@recjota.test', to: [address] },
    accepted: [],
  });
}

describe('erro do SMTP no log (revisão F4-15, F415-02)', () => {
  it('o erro do nodemailer sai reduzido a código, resposta numérica e comando, sem o endereço em nenhum campo', () => {
    const { log, lines } = captureLogger();
    const error = smtpRecipientRejected('ana.souza@clinica.test');
    log.error({ queue: 'mail', job: 'send-mail', jobId: '42', err: error }, 'Job falhou');
    log.error(error);
    log.warn({ err: { cause: error } }, 'aninhado');
    const output = JSON.stringify(lines);
    expect(lines).toHaveLength(3);
    expect(output).not.toContain('ana.souza@clinica.test');
    expect(output).not.toContain('ana.souza');
    expect(lines[0]?.err).toMatchObject({
      type: 'Error',
      code: 'EENVELOPE',
      responseCode: 550,
      command: 'RCPT TO',
    });
    const err = lines[0]?.err as Record<string, unknown>;
    for (const key of ['rejected', 'rejectedErrors', 'envelope', 'accepted', 'response']) {
      expect(err, key).not.toHaveProperty(key);
    }
    // A mensagem continua dizendo o que houve, com o endereço mascarado.
    expect(String(err.message)).toContain('550 5.1.1 <a***@clinica.test>');
  });

  it('e-mail em mensagem e stack de qualquer erro sai mascarado (a***@dominio)', () => {
    expect(redactDeep(new Error('Falhou para marcos.lima@acme.test agora'))).toMatchObject({
      message: 'Falhou para m***@acme.test agora',
    });
    expect(maskEmails('a <x@y.test>, B.C@Z.test e sem-arroba')).toBe(
      'a <x***@y.test>, B***@Z.test e sem-arroba',
    );
  });
});

describe('logger', () => {
  it('nunca escreve segredos no log', () => {
    const { log, lines } = captureLogger();
    log.info({ payload: { data: { access_token: 'IGQV-SEGREDO' } }, password: 'senha' }, 'chamada');
    log.error(new Error('token=IGQV-SEGREDO inválido'));
    log.child({ authorization: 'Bearer IGQV-SEGREDO' }).warn('filho');
    const output = JSON.stringify(lines);
    expect(lines).toHaveLength(3);
    expect(output).not.toContain('IGQV-SEGREDO');
    expect(output).not.toContain('senha');
    expect(lines[0]).toMatchObject({ level: 'info', msg: 'chamada', app: 'recjota' });
    expect(lines[1]).toMatchObject({ level: 'error', err: { type: 'Error' } });
  });
});

/**
 * Erro do banco (pendência do D3): o `DrizzleQueryError` leva os parâmetros
 * da consulta no `params`, na mensagem e no `stack`; o erro do pg leva o
 * valor que violou a chave no `detail` e o literal recusado na mensagem.
 * Nada disso pode chegar ao log, em nenhum caminho do logger.
 */
describe('erro do banco no log (DrizzleQueryError e erro do Postgres)', () => {
  const ENDPOINT = 'https://fcm.googleapis.com/fcm/send/ENDERECO-SECRETO-DO-APARELHO';
  const AUTH = 'CHAVE-AUTH-SECRETA';

  function databaseError() {
    const cause = new DatabaseError(
      'duplicate key value violates unique constraint "push_subscriptions_endpoint_unique"',
      200,
      'error',
    );
    Object.assign(cause, {
      severity: 'ERROR',
      code: '23505',
      detail: `Key (endpoint)=(${ENDPOINT}) already exists.`,
      schema: 'public',
      table: 'push_subscriptions',
      constraint: 'push_subscriptions_endpoint_unique',
      routine: '_bt_check_unique',
    });
    return new DrizzleQueryError(
      'insert into "push_subscriptions" ("endpoint", "auth") values ($1, $2)',
      [ENDPOINT, AUTH],
      cause,
    );
  }

  it('a mensagem, o stack e os params do DrizzleQueryError trazem os valores (o problema)', () => {
    const error = databaseError();
    expect(error.message).toContain(ENDPOINT);
    expect(error.stack).toContain(AUTH);
  });

  it('em todo caminho do logger sai mensagem, código e constraint — nunca os parâmetros nem o detail', () => {
    const { log, lines } = captureLogger();
    const error = databaseError();
    log.error({ err: error }, 'Erro inesperado numa ação de formulário');
    log.error(error);
    log.warn({ falhas: [error], contexto: { erro: error } }, 'aninhado');
    log.child({ ultimoErro: error }).info('filho');
    log.error({ err: new Error('embrulho', { cause: error }) }, 'causa');
    const output = JSON.stringify(lines);
    expect(lines).toHaveLength(5);
    expect(output).not.toContain('ENDERECO-SECRETO');
    expect(output).not.toContain(AUTH);
    expect(output).not.toContain('Key (endpoint)');
    expect(lines[0]).toMatchObject({
      err: {
        type: 'DrizzleQueryError',
        message:
          'Failed query: insert into "push_subscriptions" ("endpoint", "auth") values ($1, $2)',
        params: '[REDACTED] (2)',
        cause: {
          code: '23505',
          severity: 'ERROR',
          constraint: 'push_subscriptions_endpoint_unique',
          table: 'push_subscriptions',
          message:
            'duplicate key value violates unique constraint "push_subscriptions_endpoint_unique"',
        },
      },
    });
    expect(lines[1]).toMatchObject({ msg: expect.stringMatching(/^Failed query: insert/) });
    expect(String((lines[0]?.err as { stack?: string } | undefined)?.stack)).toMatch(
      /^Error: Failed query: insert/,
    );
  });

  it('o literal recusado na mensagem do Postgres sai redigido; o resto da mensagem fica', () => {
    const pgError = new DatabaseError(
      `invalid input syntax for type integer: "${AUTH}"`,
      100,
      'error',
    );
    Object.assign(pgError, { severity: 'ERROR', code: '22P02' });
    expect(redactDeep(pgError)).toMatchObject({
      message: 'invalid input syntax for type integer: [REDACTED]',
      code: '22P02',
    });
    expect(JSON.stringify(redactDeep({ err: pgError }))).not.toContain(AUTH);
    // Nome do próprio erro (constraint, tabela…) fica; qualquer outro trecho entre aspas sai.
    expect(postgresSafeMessage('relation "posts" does not exist', ['posts'])).toBe(
      'relation "posts" does not exist',
    );
    expect(postgresSafeMessage('relation "posts" does not exist')).toBe(
      'relation [REDACTED] does not exist',
    );
  });

  it('valor no meio da mensagem, com aspas dentro, ou dois trechos: nada do valor sobra', () => {
    expect(postgresSafeMessage(`value "${AUTH}" is out of range for type integer`)).toBe(
      'value [REDACTED] is out of range for type integer',
    );
    expect(postgresSafeMessage(`time zone "${AUTH}" not recognized`)).toBe(
      'time zone [REDACTED] not recognized',
    );
    expect(postgresSafeMessage(`invalid input syntax for type integer: "a"${AUTH}"`)).toBe(
      'invalid input syntax for type integer: [REDACTED]',
    );
    expect(postgresSafeMessage(`invalid input syntax for type integer: "${AUTH}`)).toBe(
      'invalid input syntax for type integer: [REDACTED]',
    );
    expect(
      postgresSafeMessage(
        'duplicate key value violates unique constraint "push_subscriptions_endpoint_unique"',
        ['push_subscriptions_endpoint_unique', 'push_subscriptions'],
      ),
    ).toBe('duplicate key value violates unique constraint "push_subscriptions_endpoint_unique"');
    // Um valor que contém o nome da constraint não salva o resto do valor.
    expect(
      postgresSafeMessage(`invalid input syntax for type uuid: "x"users_email_unique"${AUTH}"`, [
        'users_email_unique',
      ]),
    ).toBe('invalid input syntax for type uuid: [REDACTED]');
  });

  it('fora do logger (página que o Next imprime, falha de job que o BullMQ grava): limpa no próprio objeto', () => {
    const error = databaseError();
    scrubDatabaseErrors(new Error('fora', { cause: error }));
    expect(error.message).not.toContain(ENDPOINT);
    expect(error.stack ?? '').not.toContain(ENDPOINT);
    expect(error.stack ?? '').not.toContain(AUTH);
    expect(error.params).toEqual([]);
    const cause = error.cause as DatabaseError;
    expect(cause.detail).toBeUndefined();
    expect(cause.code).toBe('23505');
    expect(cause.constraint).toBe('push_subscriptions_endpoint_unique');
  });

  it('o console que o Next usa para o erro que sobe de uma página imprime o erro já limpo', () => {
    const printed: unknown[][] = [];
    const fakeConsole = {
      error: (...args: unknown[]) => printed.push(args),
      warn: (...args: unknown[]) => printed.push(args),
      log: (...args: unknown[]) => printed.push(args),
    };
    redactDatabaseErrorsInConsole(fakeConsole);
    redactDatabaseErrorsInConsole(fakeConsole);
    const error = databaseError();
    fakeConsole.error('⨯', error);
    expect(printed).toHaveLength(1);
    const shown = printed[0]?.[1] as Error;
    expect(`${shown.message}\n${shown.stack}`).not.toContain(ENDPOINT);
    expect(`${shown.message}\n${shown.stack}`).not.toContain(AUTH);
    expect((shown.cause as DatabaseError).detail).toBeUndefined();
  });
});

describe('senha em URL de conexão (SEC-01)', () => {
  it('mascara a senha de postgres:// e redis://, inclusive a que quebra a URL; sem senha, fica igual', () => {
    expect(sanitizeString('postgres://app_recjota:Segredo1@postgres:5432/recjota')).toBe(
      `postgres://app_recjota:${REDACTED}@postgres:5432/recjota`,
    );
    for (const url of [
      'postgres://app_recjota:Segredo/Barra1@127.0.0.1:54329/db',
      'postgres://app_recjota:Segredo#Hash1@127.0.0.1:54329/db',
      'postgresql://app_recjota:Se@gredo@127.0.0.1:54329/db',
      'redis://:SegredoRedis@redis:6379',
    ]) {
      const masked = sanitizeString(`falhou em ${url} agora`);
      expect(masked).toContain(REDACTED);
      for (const secret of ['Segredo', 'Barra1', 'Hash1', 'gredo', 'SegredoRedis']) {
        expect(masked).not.toContain(secret);
      }
      expect(masked).toMatch(/ agora$/);
    }
    expect(sanitizeString('postgres://postgres@127.0.0.1:54329/recjota')).toBe(
      'postgres://postgres@127.0.0.1:54329/recjota',
    );
  });

  it('o erro de URL inválida do Node (input com a URL inteira) sai sem a senha', () => {
    let failure: unknown;
    try {
      new URL('postgres://app_recjota:Segredo/Barra1@127.0.0.1:54329/recjota_upgrade_sim');
    } catch (error) {
      failure = error;
    }
    const redacted = JSON.stringify(redactDeep({ err: failure }));
    expect(redacted).not.toContain('Segredo');
    expect(redacted).not.toContain('Barra1');
    expect(isSensitiveEntry('input', 'postgres://u:p@h/db')).toBe(true);
    expect(isSensitiveEntry('input', 'texto digitado')).toBe(false);
  });
});
