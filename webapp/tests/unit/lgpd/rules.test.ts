import { getTableName, is } from 'drizzle-orm';
import { PgTable } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import * as schema from '@/server/db/schema';
import {
  auditEntry,
  EXPORT_SECRET_COLUMNS,
  exportedColumns,
  exportFilename,
  exportReadme,
  exportRow,
  jsonArrayChunks,
  prettyJson,
  reportEntryName,
  thumbnailEntryName,
} from '@/server/modules/lgpd/export-rows';
import { PANEL_NOTICES } from '@/shared/panel-notices';
import {
  CONFIRMATION_MAX,
  clientErasedMessage,
  confirmationMatches,
  deleteConfirmQuestion,
  LGPD_MESSAGES,
  LGPD_TEXTS,
} from '@/shared/rules/lgpd';

/**
 * Regras puras da LGPD (ARQUITETURA §30): colunas que nunca saem no .zip, valores normalizados,
 * nome do arquivo, LEIA-ME, JSON em partes e a confirmação da exclusão.
 */

const tables: PgTable[] = (Object.values(schema) as unknown[]).filter((value): value is PgTable =>
  is(value, PgTable),
);

/** Nome de coluna que parece segredo ou caminho interno. */
const SECRET_LIKE =
  /token|secret|password|p256dh|endpoint|auth|raw|key|hash|path|cipher|encrypted/i;

/**
 * As que batem no padrão e podem sair, uma a uma, com o motivo: datas do token (não o token),
 * o caminho da pasta da biblioteca (o nome que a pessoa vê, não o disco), a lista de hashtags e a
 * chave de um ajuste; das galerias, a data em que o link pessoal saiu (não o link) e o nome de quem
 * comentou (`author_name` bate em "auth"); do comercial, a prova que vai na exportação (A.14): o
 * hash do evento no aceite e na assinatura, a cadeia da trilha (`document_key`, `prev_hash`,
 * `hash`) e quem atestou os direitos de autor (`author_rights_*` bate em "auth").
 */
const ALLOWED_SECRET_LIKE = new Set([
  'gallery_reviewers.token_issued_at',
  'gallery_comments.author_name',
  'quote_acceptances.event_hash',
  'contract_signers.event_hash',
  'contract_versions.author_rights_attested_by',
  'contract_versions.author_rights_attested_at',
  'commercial_events.document_key',
  'commercial_events.prev_hash',
  'commercial_events.hash',
  'cloud_connections.token_expires_at',
  'cloud_connections.token_refreshed_at',
  'social_accounts.token_expires_at',
  'social_accounts.token_refreshed_at',
  'media_folders.path',
  'hashtag_sets.hashtags',
  'settings.key',
  // Financeiro (Fase 4): o `system_key` da categoria-modelo (da agência, nunca exportada) e a chave
  // de acesso da NFS-e (dado fiscal público da nota, que vai na exportação do cliente).
  'finance_categories.system_key',
  'finance_invoices.access_key',
  // Cabeça da trilha (C16, achado C15-02): o `seq` e o `hash` do último evento gravados pelo banco
  // na linha do documento. É prova como a cadeia (quem recebe confere que a trilha termina ali),
  // então sai junto com ela.
  'commercial_leads.trail_hash',
  'quotes.trail_hash',
  'contracts.trail_hash',
  // Guarda das fotos (ESPEC-FASE-5, G.3; migration 0021): as datas de quando os originais da galeria
  // serão e foram apagados (`raw` aqui é "foto crua", não segredo); são colunas novas da galeria
  // que a exportação leva (trilha X1).
  'galleries.raw_purge_after',
  'galleries.raw_purged_at',
]);

describe('colunas exportadas', () => {
  it('nenhuma tabela do schema exporta coluna de segredo; toda coluna com cara de segredo ou caminho interno está fora ou liberada com motivo (CLIENTES-026, CLIENTES-304)', () => {
    expect(tables.length).toBeGreaterThan(30);
    const offending: string[] = [];
    for (const table of tables) {
      const name = getTableName(table);
      for (const column of exportedColumns(table)) {
        expect(EXPORT_SECRET_COLUMNS).not.toContain(column);
        if (SECRET_LIKE.test(column) && !ALLOWED_SECRET_LIKE.has(`${name}.${column}`)) {
          offending.push(`${name}.${column}`);
        }
      }
    }
    expect(offending).toEqual([]);
  });

  it('as colunas do Laravel (access_token, refresh_token, password, remember_token, token_hash, raw) e as do webapp (two_factor_*, push) estão na lista', () => {
    for (const column of [
      'access_token',
      'refresh_token',
      'password',
      'remember_token',
      'token_hash',
      'raw',
      'two_factor_secret',
      'two_factor_recovery_codes',
      'endpoint',
      'p256dh',
      'auth',
    ]) {
      expect(EXPORT_SECRET_COLUMNS).toContain(column);
    }
    expect(exportedColumns(schema.socialAccounts)).not.toContain('access_token');
    expect(exportedColumns(schema.cloudConnections)).not.toContain('refresh_token');
    expect(exportedColumns(schema.approvalLinks)).not.toContain('token');
    expect(exportedColumns(schema.mediaAssets)).not.toContain('local_path');
    expect(exportedColumns(schema.clients)).not.toContain('logo_path');
    expect(exportedColumns(schema.reports)).not.toContain('path');
  });

  it('galerias: PIN cifrado, cópia cifrada e hash do link, hash da marca, versões e caminhos internos ficam fora (ESPEC-FASES-2-4 A.14)', () => {
    const galleries = exportedColumns(schema.galleries);
    for (const column of [
      'pin_encrypted',
      'watermark_hash',
      'lock_version',
      'selection_version',
      'release_version',
    ]) {
      expect(galleries).not.toContain(column);
    }
    expect(galleries).toEqual(expect.arrayContaining(['title', 'status', 'contains_patients']));
    const items = exportedColumns(schema.galleryItems);
    for (const column of ['proof_path', 'grid_path', 'proof_watermark_hash']) {
      expect(items).not.toContain(column);
    }
    expect(items).toEqual(expect.arrayContaining(['original_filename', 'position']));
    const reviewers = exportedColumns(schema.galleryReviewers);
    expect(reviewers).not.toContain('token_encrypted');
    expect(reviewers).not.toContain('token_hash');
    expect(reviewers).toEqual(expect.arrayContaining(['name', 'email', 'token_issued_at']));
    expect(exportedColumns(schema.galleryDownloads)).not.toContain('path');
    // O comprovante sai inteiro, com IP, navegador e o SHA-256 do retrato.
    expect(exportedColumns(schema.gallerySubmissions)).toEqual(
      expect.arrayContaining(['ip', 'user_agent', 'items', 'snapshot_sha256']),
    );
  });

  it('linha: chaves snake_case, datas ISO 8601 UTC com +00:00, JSON das respostas da API mascarado, colunas proibidas fora', () => {
    const row = exportRow(schema.publishLogs, {
      id: 7,
      postId: 3,
      stage: 'container',
      request: { image_url: 'https://x.test/m/a', access_token: 'IGAAsegredo123' },
      response: { id: 'c-1' },
      succeeded: true,
      createdAt: new Date('2026-12-01T10:00:00.000Z'),
    });
    expect(row.post_id).toBe(3);
    expect(row.created_at).toBe('2026-12-01T10:00:00+00:00');
    expect(JSON.stringify(row)).not.toContain('IGAAsegredo123');
    expect(row).not.toHaveProperty('postId');

    const account = exportRow(schema.socialAccounts, {
      id: 1,
      clientId: 2,
      accessToken: 'cifrado',
      refreshToken: 'cifrado',
      username: 'padaria',
      tokenExpiresAt: new Date('2027-01-01T00:00:00Z'),
    });
    expect(account).not.toHaveProperty('access_token');
    expect(account).not.toHaveProperty('refresh_token');
    expect(account.username).toBe('padaria');
    expect(account.token_expires_at).toBe('2027-01-01T00:00:00+00:00');
  });

  it('auditoria: alvo como Classe#id, propriedades com segredos mascarados', () => {
    const entry = auditEntry({
      createdAt: new Date('2026-12-01T10:00:00Z'),
      event: 'consent',
      description: 'Consentimento registrado',
      subjectType: 'cloud_connection',
      subjectId: 12,
      causerId: 3,
      properties: { access_token: 'ya29.segredo', account_email: 'a@b.test' },
    });
    expect(entry).toMatchObject({
      quando: '2026-12-01T10:00:00+00:00',
      evento: 'consent',
      alvo: 'CloudConnection#12',
      por: 3,
    });
    expect(JSON.stringify(entry)).not.toContain('ya29.segredo');
    expect(auditEntry({ ...entryBase(), subjectType: null, subjectId: null }).alvo).toBe('#');
  });
});

function entryBase() {
  return {
    createdAt: new Date('2026-12-01T10:00:00Z'),
    event: 'erase',
    description: 'x',
    subjectType: 'client',
    subjectId: 1,
    causerId: null,
    properties: null,
  };
}

describe('nome do .zip e LEIA-ME', () => {
  const now = new Date('2026-12-11T13:05:09.987Z');

  it('dados-{slug}-{AAAAMMDD-HHMMSS}.zip em UTC, com o slug do Str::slug (CLIENTES-024, CLIENTES-270)', () => {
    expect(exportFilename('Padaria Central', now)).toBe(
      'dados-padaria-central-20261211-130509.zip',
    );
    expect(exportFilename('Café & Cia.', now)).toBe('dados-cafe-cia-20261211-130509.zip');
    expect(exportFilename('Ótica São João', now)).toBe('dados-otica-sao-joao-20261211-130509.zip');
    expect(exportFilename('@@@', now)).toBe('dados-at-at-at-20261211-130509.zip');
    expect(exportFilename('!!!', now)).toBe('dados--20261211-130509.zip');
    // Nada de caminho no nome, mesmo com barras no nome do cliente.
    expect(exportFilename('../../etc/passwd', now)).toBe('dados-etcpasswd-20261211-130509.zip');
  });

  it('LEIA-ME com o nome do cliente, a data UTC, o que não sai, as pastas e a agência (CLIENTES-098)', () => {
    const text = exportReadme('Padaria Central', 'Agência Exemplo', now);
    expect(text.split('\n')[0]).toBe(
      'Exportação de dados do cliente "Padaria Central" — 2026-12-11 13:05:09 (UTC)',
    );
    expect(text).toContain(
      'Tokens de acesso a redes sociais e nuvens, senhas e hashes de links não são exportados.',
    );
    expect(text).toContain('A pasta miniaturas/');
    expect(text).toContain('A pasta relatorios/');
    expect(text.endsWith('Gerado por Agência Exemplo.')).toBe(true);
  });

  it('entradas de arquivo só com ULID conferido (sem zip-slip pelo nome)', () => {
    expect(thumbnailEntryName('01JABCDEFGHJKMNPQRSTVWXYZ0')).toBe(
      'miniaturas/01JABCDEFGHJKMNPQRSTVWXYZ0.webp',
    );
    expect(thumbnailEntryName('../../segredo')).toBeNull();
    expect(reportEntryName('01JABCDEFGHJKMNPQRSTVWXYZ0', '2026-11-01')).toBe(
      'relatorios/relatorio-2026-11-01JABCDEFGHJKMNPQRSTVWXYZ0.pdf',
    );
    expect(reportEntryName('01JABCDEFGHJKMNPQRSTVWXYZ0', '../x')).toBeNull();
  });
});

describe('JSON em partes', () => {
  async function* batches(...lists: unknown[][]) {
    for (const list of lists) yield list;
  }

  async function collect(source: AsyncIterable<string>) {
    let text = '';
    for await (const chunk of source) text += chunk;
    return text;
  }

  it('igual ao JSON indentado da lista inteira; vazio vira [] (o json_encode PRETTY_PRINT do Laravel)', async () => {
    const items = [{ id: 1, nome: 'Ação' }, { id: 2, lista: [1, 2] }, { id: 3 }];
    expect(await collect(jsonArrayChunks(batches(items.slice(0, 2), [], items.slice(2))))).toBe(
      prettyJson(items),
    );
    expect(await collect(jsonArrayChunks(batches()))).toBe('[]');
    expect(await collect(jsonArrayChunks(batches([])))).toBe(prettyJson([]));
  });
});

describe('confirmação da exclusão', () => {
  it('só o nome exato (maiúsculas contam); vazio nunca confirma; o máximo é o tamanho do nome (255)', () => {
    expect(confirmationMatches('Padaria Central', 'Padaria Central')).toBe(true);
    expect(confirmationMatches('padaria central', 'Padaria Central')).toBe(false);
    expect(confirmationMatches('Padaria Central ', 'Padaria Central')).toBe(false);
    expect(confirmationMatches('', '')).toBe(false);
    expect(CONFIRMATION_MAX).toBe(255);
  });

  it('textos da tela e mensagens (Blade + o que fazer)', () => {
    expect(LGPD_TEXTS.confirmLabel).toBe('Digite o nome do cliente para confirmar');
    expect(LGPD_TEXTS.deleteButton).toBe('Excluir definitivamente');
    expect(LGPD_TEXTS.exportButton).toBe('Exportar dados (.zip)');
    expect(deleteConfirmQuestion('Padaria Central')).toBe(
      'Excluir Padaria Central e TODOS os seus dados? Não há como desfazer.',
    );
    expect(clientErasedMessage('Padaria Central', 8, 1)).toBe(
      'Cliente "Padaria Central" excluído definitivamente: 8 arquivo(s) e 1 usuário(s) do portal removidos. Isto não pode ser desfeito.',
    );
    expect(LGPD_MESSAGES.confirmMismatch).toBe(
      'Digite o nome do cliente exatamente como aparece para confirmar a exclusão definitiva.',
    );
    expect(PANEL_NOTICES['cliente-excluido']).toContain('não pode ser desfeito');
    expect(PANEL_NOTICES['cliente-ja-excluido']).toBe(LGPD_MESSAGES.alreadyDeleted);
  });
});
