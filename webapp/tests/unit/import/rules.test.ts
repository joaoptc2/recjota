import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  checkLaravelPath,
  compareMigrations,
  EXPECTED_LARAVEL_MIGRATIONS,
  isMetaRefusal,
  mapAuditProperties,
  mapMorphClass,
  mapNotificationType,
  type PublishLogView,
  pickPrimaryRole,
  scrubTokenParams,
  shouldMarkPublishUnconfirmed,
  supersededAgencySettings,
  supersededPendingApprovals,
} from '@/server/modules/import/rules';

/** Regras puras do importador do Laravel (ARQUITETURA §31). */

const laravelMigrations = new URL('../../../../database/migrations/', import.meta.url);

describe('migrations do Laravel', () => {
  it('a lista esperada é exatamente a pasta ../database/migrations, na ordem', () => {
    if (!existsSync(laravelMigrations)) {
      return; // o webapp copiado sem o Laravel ao lado: a fixture abaixo ainda confere
    }
    const files = readdirSync(laravelMigrations)
      .filter((name) => name.endsWith('.php'))
      .map((name) => name.replace(/\.php$/, ''))
      .sort();
    expect([...EXPECTED_LARAVEL_MIGRATIONS]).toEqual(files);
  });

  it('a fixture do banco do Laravel (data.sql) tem as mesmas migrations', () => {
    const data = readFileSync(new URL('../../fixtures/laravel/data.sql', import.meta.url), 'utf8');
    const found = [...data.matchAll(/INSERT INTO `migrations` .*?VALUES \(\d+,'([^']+)'/g)].map(
      (match) => match[1] as string,
    );
    expect(compareMigrations(found)).toEqual({ missing: [], unknown: [] });
  });

  it('faltando ou sobrando migration: diz quais', () => {
    const [first, ...rest] = EXPECTED_LARAVEL_MIGRATIONS;
    expect(compareMigrations([...rest, '2027_01_01_000000_nova'])).toEqual({
      missing: [first],
      unknown: ['2027_01_01_000000_nova'],
    });
  });
});

describe('papel principal (users.role)', () => {
  it('o primeiro papel do sistema na ordem do id do papel, como o primaryRole() do Laravel', () => {
    expect(pickPrimaryRole(['admin', 'gestor'])).toEqual({
      role: 'admin',
      ignored: [],
      multiple: true,
    });
    expect(pickPrimaryRole(['papel-velho', 'criador'])).toEqual({
      role: 'criador',
      ignored: ['papel-velho'],
      multiple: false,
    });
    expect(pickPrimaryRole([])).toEqual({ role: null, ignored: [], multiple: false });
  });
});

describe('pedido de aprovação pendente que fica (índice da migration 0003)', () => {
  const at = (value: string) => new Date(value);

  it('por (post, versão) fica só o mais recente (requested_at, depois id); decididos e outras versões não contam', () => {
    const skipped = supersededPendingApprovals([
      {
        id: 1,
        postId: 9,
        postVersion: 1,
        status: 'changes_requested',
        requestedAt: at('2026-11-01T10:00:00Z'),
      },
      {
        id: 2,
        postId: 9,
        postVersion: 2,
        status: 'pending',
        requestedAt: at('2026-11-02T10:00:00Z'),
      },
      {
        id: 3,
        postId: 9,
        postVersion: 2,
        status: 'pending',
        requestedAt: at('2026-11-02T10:00:01Z'),
      },
      {
        id: 4,
        postId: 10,
        postVersion: 1,
        status: 'pending',
        requestedAt: at('2026-11-02T10:00:00Z'),
      },
      {
        id: 5,
        postId: 10,
        postVersion: 1,
        status: 'pending',
        requestedAt: at('2026-11-02T10:00:00Z'),
      },
      { id: 6, postId: 11, postVersion: 1, status: 'pending', requestedAt: null },
      {
        id: 7,
        postId: 11,
        postVersion: 1,
        status: 'pending',
        requestedAt: at('2020-01-01T00:00:00Z'),
      },
      { id: 8, postId: 12, postVersion: 3, status: 'pending', requestedAt: null },
    ]);
    // 2 perde para 3 (mais recente); 4 empata com 5 e perde no id; 6 (sem data) perde para 7.
    expect([...skipped].sort()).toEqual([2, 4, 6]);
  });
});

describe('ajuste da agência repetido (settings com client_id nulo)', () => {
  it('por chave sem cliente fica o de maior id (o que o pluck do Settings::all() do Laravel mostrava); ajustes de cliente e chaves únicas ficam', () => {
    const skipped = supersededAgencySettings([
      { id: 1, key: 'agency.name', clientId: null },
      { id: 4, key: 'agency.name', clientId: null },
      { id: 2, key: 'agency.primary_color', clientId: null },
      { id: 3, key: 'portal.welcome', clientId: 1 },
      { id: 5, key: 'portal.welcome', clientId: 2 },
      { id: 7, key: 'agency.support_email', clientId: null },
      { id: 6, key: 'agency.support_email', clientId: null },
      { id: 9, key: 'agency.support_email', clientId: null },
    ]);
    expect([...skipped].sort()).toEqual([1, 6, 7]);
  });
});

describe('marca publish_unconfirmed (PENDENCIAS, casos a e b)', () => {
  const failure = (response: unknown): PublishLogView => ({
    stage: 'publish',
    succeeded: false,
    response,
  });
  const container = { externalContainerId: '17900000000000003', externalPostId: null };

  it('(a) "Falhou" com container: marca quando a última falha do publish não é recusa da Meta', () => {
    const failed = { status: 'failed', ...container };
    // rede, sem resposta da Meta
    expect(
      shouldMarkPublishUnconfirmed(failed, {
        lastPublishFailure: failure({ error: { network: true } }),
        lastLog: null,
      }),
    ).toBe(true);
    // códigos 1 e 2 (transitórios) não são recusa
    for (const code of [1, 2]) {
      expect(
        shouldMarkPublishUnconfirmed(failed, {
          lastPublishFailure: failure({ error: { code, http_status: 400 } }),
          lastLog: null,
        }),
      ).toBe(true);
    }
    // 5xx não é recusa
    expect(
      shouldMarkPublishUnconfirmed(failed, {
        lastPublishFailure: failure({ error: { code: 9007, http_status: 500 } }),
        lastLog: null,
      }),
    ).toBe(true);
    // sem log que decida: marca
    expect(shouldMarkPublishUnconfirmed(failed, { lastPublishFailure: null, lastLog: null })).toBe(
      true,
    );
  });

  it('(a) recusa da Meta (4xx com código diferente de 1 e 2) não marca', () => {
    expect(
      shouldMarkPublishUnconfirmed(
        { status: 'failed', ...container },
        {
          lastPublishFailure: failure({ error: { code: 9007, http_status: 400 } }),
          lastLog: null,
        },
      ),
    ).toBe(false);
    expect(isMetaRefusal({ error: { code: 100, http_status: 403 } })).toBe(true);
    expect(isMetaRefusal({ error: { code: 100 } })).toBe(false);
  });

  it('(b) "Publicando": marca só quando o último log é a checagem de status com FINISHED', () => {
    const publishing = { status: 'publishing', ...container };
    const status = (statusCode: string, succeeded = true): PublishLogView => ({
      stage: 'status',
      succeeded,
      response: { status_code: statusCode },
    });
    expect(
      shouldMarkPublishUnconfirmed(publishing, {
        lastPublishFailure: null,
        lastLog: status('FINISHED'),
      }),
    ).toBe(true);
    expect(
      shouldMarkPublishUnconfirmed(publishing, {
        lastPublishFailure: null,
        lastLog: status('IN_PROGRESS'),
      }),
    ).toBe(false);
    expect(
      shouldMarkPublishUnconfirmed(publishing, {
        lastPublishFailure: null,
        lastLog: { stage: 'container', succeeded: true, response: { id: '1' } },
      }),
    ).toBe(false);
    expect(
      shouldMarkPublishUnconfirmed(publishing, { lastPublishFailure: null, lastLog: null }),
    ).toBe(false);
  });

  it('sem container, já publicado (id de mídia) ou em outro status: nunca marca', () => {
    const logs = { lastPublishFailure: null, lastLog: null };
    expect(
      shouldMarkPublishUnconfirmed(
        { status: 'failed', externalContainerId: null, externalPostId: null },
        logs,
      ),
    ).toBe(false);
    expect(
      shouldMarkPublishUnconfirmed(
        { status: 'failed', externalContainerId: '1', externalPostId: '2' },
        logs,
      ),
    ).toBe(false);
    expect(shouldMarkPublishUnconfirmed({ status: 'approved', ...container }, logs)).toBe(false);
  });
});

describe('caminho de arquivo vindo do banco do Laravel', () => {
  it('aceita só o relativo dentro de clients/{dono}/', () => {
    expect(checkLaravelPath('clients/1/midia/01K-foto.jpg', 1)).toEqual({
      ok: true,
      path: 'clients/1/midia/01K-foto.jpg',
    });
  });

  it('recusa ../, ., absoluto, barra invertida, NUL e controles, segmento vazio, outro cliente e a pasta sozinha', () => {
    const cases: Array<[string, number]> = [
      ['clients/1/../2/midia/x.jpg', 1],
      ['clients/1/./x.jpg', 1],
      ['/etc/passwd', 1],
      ['C:/x.jpg', 1],
      ['clients\\1\\x.jpg', 1],
      ['clients/1/x\u0000.jpg', 1],
      ['clients/1/x\n.jpg', 1],
      ['clients//1/x.jpg', 1],
      ['clients/2/midia/x.jpg', 1],
      ['outra/1/x.jpg', 1],
      ['clients/1', 1],
      ['', 1],
      [`clients/1/${'a'.repeat(1100)}`, 1],
    ];
    for (const [raw, owner] of cases) {
      expect(checkLaravelPath(raw, owner).ok, raw.slice(0, 40)).toBe(false);
    }
  });
});

describe('polimórficas, notificações e auditoria', () => {
  it('classe PHP → apelido; desconhecida vira o nome curto (sinalizada)', () => {
    expect(mapMorphClass('App\\Models\\Post')).toEqual({ type: 'post', known: true });
    expect(mapMorphClass('App\\Models\\MediaAsset')).toEqual({
      type: 'media_asset',
      known: false,
    });
    expect(mapNotificationType('App\\Notifications\\SystemAlert')).toEqual({
      type: 'SystemAlert',
      known: true,
    });
    expect(mapNotificationType('App\\Notifications\\Nova').known).toBe(false);
  });

  it('auditoria: `token` vira `token_mascarado` (idempotente), chaves sensíveis saem e access_token= em URL é mascarado', () => {
    expect(
      mapAuditProperties({
        provedor: 'google_drive',
        token: 'ya29…gggg',
        password: 'segredo',
        detalhe: {
          url: 'https://graph.instagram.com/me?access_token=IGAA-segredo-muito-longo&x=1',
        },
      }),
    ).toEqual({
      provedor: 'google_drive',
      token_mascarado: 'ya29…gggg',
      detalhe: { url: 'https://graph.instagram.com/me?access_token=IGAA…ongo&x=1' },
    });
    expect(mapAuditProperties({ token: 'IGAA-token-inteiro-que-vazou-123' })).toEqual({
      token_mascarado: 'IGAA…-123',
    });
    expect(
      scrubTokenParams(['refresh_token=abcdefghijklmnop', { a: 'client_secret=qwertyuiopasdf' }]),
    ).toEqual(['refresh_token=abcd…mnop', { a: 'client_secret=qwer…asdf' }]);
  });
});
