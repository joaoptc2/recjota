import { eq } from 'drizzle-orm';
import type pg from 'pg';
import { beforeEach, describe, expect, it } from 'vitest';
import { getDb, getPool } from '@/server/db/client';
import {
  clients,
  commercialEvents,
  commercialLeads,
  commercialOtpChallenges,
  commercialSettings,
  contractSigners,
  contracts,
  contractVersions,
  quoteAcceptances,
  quoteInstallments,
  quoteItems,
  quotes,
  quoteVersions,
  serviceCatalogItems,
  users,
} from '@/server/db/schema';
import { chainEventOf } from '@/server/modules/commercial/events';
import { RoleName } from '@/shared/enums';
import { suggestedConditions } from '@/shared/rules/commercial/conditions';
import { verifyChain } from '@/shared/rules/evidence';
import {
  createCatalogItem,
  createCommercialEvent,
  createCommercialLink,
  createContract,
  createLead,
  createOtpChallenge,
  createQuote,
  createQuoteAcceptance,
  createQuoteVersion,
  createSentQuote,
  testContratante,
} from '../../helpers/commercial';
import { resetDb } from '../../helpers/db';
import { createClient, createUser } from '../../helpers/factories';
import { sqlState } from '../../helpers/locks';

/**
 * Imutabilidade do comercial no banco real (ESPEC-FASES-2-4, G.3.3, A.3 e A.6): os triggers
 * (`lock_version`, versão congelada, itens e parcelas, aceite, signatários, trilha), as funções
 * genéricas `recjota_forbid_update()`/`recjota_forbid_delete()` e cada CHECK de integridade violado
 * por SQL direto. A cascata da exclusão (cliente, orçamento, usuário removido, desafio limpo) passa.
 */

async function rejected(promise: Promise<unknown>): Promise<Error & { code?: string }> {
  try {
    await promise;
  } catch (error) {
    return error as Error & { code?: string };
  }
  throw new Error('esperava que o banco recusasse');
}

async function expectState(promise: Promise<unknown>, code: string): Promise<Error> {
  const error = await rejected(promise);
  expect(sqlState(error), error.message).toBe(code);
  return error;
}

const q = (text: string, values: unknown[] = []) => getPool().query(text, values);

describe('comercial: imutabilidade e integridade no banco', () => {
  beforeEach(async () => {
    await resetDb();
  });

  describe('lock_version (commercial_bump_lock_version e guardas de versão)', () => {
    it('todo UPDATE soma 1, venha de onde vier, e o valor gravado à mão é ignorado', async () => {
      const lead = await createLead();
      const item = await createCatalogItem();
      const { quote, version } = await createSentQuote();
      const { contract, version: contractVersion } = await createContract();
      await getDb().insert(commercialSettings).values({
        contractorLegalName: 'RecJota Comunicação Ltda.',
        contractorDocument: '12345678000195',
        defaultConditions: suggestedConditions(),
      });
      const targets: Array<[string, number]> = [
        ['commercial_leads', lead.id],
        ['service_catalog_items', item.id],
        ['quotes', quote.id],
        ['quote_versions', version.id],
        ['contracts', contract.id],
        ['contract_versions', contractVersion.id],
        ['commercial_settings', 1],
      ];
      for (const [table, id] of targets) {
        const before = await q(`select lock_version from ${table} where id = $1`, [id]);
        const start = Number(before.rows[0]?.lock_version);
        await q(`update ${table} set lock_version = 99, updated_at = now() where id = $1`, [id]);
        await q(`update ${table} set updated_at = now() where id = $1`, [id]);
        const { rows } = await q(`select lock_version from ${table} where id = $1`, [id]);
        expect(rows[0]?.lock_version, table).toBe(start + 2);
      }
    });
  });

  describe('quote_versions_guard', () => {
    it('versão enviada: documento, partes, condições, totais, validade e congelamento não mudam', async () => {
      const { version } = await createSentQuote();
      const attempts: Array<[string, string]> = [
        ['document_html', "'<p>outro</p>'"],
        ['content_sha256', "'00'"],
        ['snapshot', `'{"a":1}'::jsonb`],
        ['contratante', `'{"name":"Outro"}'::jsonb`],
        ['contratada', `'{"legalName":"Outra"}'::jsonb`],
        ['conditions', "'[]'::jsonb"],
        ['total_once_cents', '1'],
        ['subtotal_cents', '1'],
        ['valid_until', "'2030-01-01'"],
        ['expires_at', 'now()'],
        ['issued_on', "'2030-01-01'"],
        ['frozen_at', 'null'],
        ['title', "'Outro título'"],
      ];
      for (const [column, value] of attempts) {
        const error = await expectState(
          q(`update quote_versions set ${column} = ${value} where id = $1`, [version.id]),
          'P0001',
        );
        expect(error.message, column).toContain('Versão de orçamento enviada não muda');
        expect(error.message, column).toContain(column);
      }
      const [kept] = await getDb()
        .select()
        .from(quoteVersions)
        .where(eq(quoteVersions.id, version.id));
      expect(kept?.documentHtml).toBe(version.documentHtml);
      expect(kept?.frozenAt).not.toBeNull();
    });

    it('versão enviada: situação, substituição e PDF (caminho e hash uma vez só) mudam', async () => {
      const { version } = await createSentQuote();
      await q(
        `update quote_versions set status = 'superseded', superseded_at = now(),
           pdf_status = 'failed', pdf_error = 'timeout' where id = $1`,
        [version.id],
      );
      await q(
        `update quote_versions set pdf_status = 'ready', pdf_error = null,
           pdf_path = 'clients/1/comercial/orcamentos/x/v1-aa.pdf', pdf_sha256 = 'aa' where id = $1`,
        [version.id],
      );
      for (const column of ['pdf_path', 'pdf_sha256']) {
        await expectState(
          q(`update quote_versions set ${column} = 'bb' where id = $1`, [version.id]),
          'P0001',
        );
        await expectState(
          q(`update quote_versions set ${column} = null where id = $1`, [version.id]),
          'P0001',
        );
      }
      const [row] = await getDb()
        .select()
        .from(quoteVersions)
        .where(eq(quoteVersions.id, version.id));
      expect(row).toMatchObject({ status: 'superseded', pdfStatus: 'ready', pdfSha256: 'aa' });
    });

    it('quem enviou pode virar nulo (usuário removido), nunca outra pessoa', async () => {
      const sender = await createUser({ role: RoleName.Gestor });
      const other = await createUser({ role: RoleName.Gestor });
      const { version } = await createQuoteVersion({
        quote: await createQuote(),
        frozen: true,
        columns: { sentBy: sender.id, createdBy: sender.id },
      });
      for (const column of ['sent_by', 'created_by']) {
        await expectState(
          q(`update quote_versions set ${column} = $1 where id = $2`, [other.id, version.id]),
          'P0001',
        );
      }
      await getDb().delete(users).where(eq(users.id, sender.id));
      const [row] = await getDb()
        .select()
        .from(quoteVersions)
        .where(eq(quoteVersions.id, version.id));
      expect(row).toMatchObject({ sentBy: null, createdBy: null });
    });

    it('rascunho muda livremente (título, contratante, totais)', async () => {
      const { version } = await createQuoteVersion({ quote: await createQuote() });
      await q(
        `update quote_versions set title = 'Novo', subtotal_cents = 10, total_once_cents = 10,
           contratante = $1::jsonb where id = $2`,
        [JSON.stringify(testContratante({ name: 'Outra Ltda.' })), version.id],
      );
      const [row] = await getDb()
        .select()
        .from(quoteVersions)
        .where(eq(quoteVersions.id, version.id));
      expect(row?.title).toBe('Novo');
    });
  });

  describe('quote_version_children_guard (itens e parcelas)', () => {
    it('versão congelada: item e parcela não entram, não mudam e não saem', async () => {
      const { version, items, installments } = await createSentQuote();
      const item = items[0];
      const installment = installments[0];
      expect(item).toBeDefined();
      expect(installment).toBeDefined();
      const attempts: Array<() => Promise<unknown>> = [
        () =>
          q(
            `insert into quote_items (ulid, quote_version_id, position, name, unit, quantity_milli,
               unit_price_cents, line_total_cents)
             values ('01JTESTEITEMNOVO0000000001', $1, 9, 'X', 'peca', 1000, 1, 1)`,
            [version.id],
          ),
        () => q(`update quote_items set name = 'Outro' where id = $1`, [item?.id]),
        () => q(`delete from quote_items where id = $1`, [item?.id]),
        () =>
          q(
            `insert into quote_installments (ulid, quote_version_id, seq, label, kind, amount_cents, due_kind)
             values ('01JTESTEPARCELANOVA0000001', $1, 9, 'X', 'parcela', 1, 'on_acceptance')`,
            [version.id],
          ),
        () => q(`update quote_installments set amount_cents = 1 where id = $1`, [installment?.id]),
        () => q(`delete from quote_installments where id = $1`, [installment?.id]),
      ];
      for (const attempt of attempts) {
        const error = await expectState(attempt(), 'P0001');
        expect(error.message).toContain('de versão de orçamento enviada não muda');
      }
    });

    it('rascunho: itens e parcelas entram, mudam e saem', async () => {
      const { version, items, installments } = await createQuoteVersion({
        quote: await createQuote(),
      });
      await q(`update quote_items set name = 'Outro' where id = $1`, [items[0]?.id]);
      await q(`update quote_installments set label = 'Sinal' where id = $1`, [installments[0]?.id]);
      await q(`delete from quote_items where quote_version_id = $1`, [version.id]);
      await q(`delete from quote_installments where quote_version_id = $1`, [version.id]);
      const left = await getDb()
        .select()
        .from(quoteItems)
        .where(eq(quoteItems.quoteVersionId, version.id));
      expect(left).toEqual([]);
    });

    it('o item do catálogo apagado vira nulo mesmo na versão congelada; a cascata da exclusão passa', async () => {
      const catalog = await createCatalogItem();
      const client = await createClient();
      const { quote, items } = await createSentQuote({
        clientId: client.id,
        items: [{ catalogItemId: catalog.id }],
      });
      await getDb().delete(serviceCatalogItems).where(eq(serviceCatalogItems.id, catalog.id));
      const [item] = await getDb()
        .select()
        .from(quoteItems)
        .where(eq(quoteItems.id, items[0]?.id ?? 0));
      expect(item?.catalogItemId).toBeNull();
      // Exclusão do cliente (LGPD): a cascata leva orçamento, versões, itens e parcelas.
      await getDb().delete(clients).where(eq(clients.id, client.id));
      expect(await getDb().select().from(quotes).where(eq(quotes.id, quote.id))).toEqual([]);
      expect(await getDb().select().from(quoteInstallments)).toEqual([]);
    });
  });

  describe('quote_acceptances_guard', () => {
    it('o aceite não muda; só o comprovante em PDF (caminho e hash uma vez só)', async () => {
      const { quote, version } = await createSentQuote();
      const acceptance = await createQuoteAcceptance({ quote, version });
      for (const [column, value] of [
        ['signer_name', "'Outra pessoa'"],
        ['signer_document', "'12345678909'"],
        ['accepted_at', 'now()'],
        ['content_sha256', "'00'"],
        ['ip', "'198.51.100.1'"],
        ['consent_texts', `'{}'::jsonb`],
        ['event_hash', "'00'"],
      ] as const) {
        const error = await expectState(
          q(`update quote_acceptances set ${column} = ${value} where id = $1`, [acceptance.id]),
          'P0001',
        );
        expect(error.message, column).toContain('comprovante imutável');
      }
      await q(
        `update quote_acceptances set receipt_pdf_status = 'ready', receipt_pdf_path = 'a.pdf',
           receipt_pdf_sha256 = 'aa' where id = $1`,
        [acceptance.id],
      );
      await expectState(
        q(`update quote_acceptances set receipt_pdf_sha256 = 'bb' where id = $1`, [acceptance.id]),
        'P0001',
      );
    });

    it('o desafio limpo (30 dias) e a pessoa do portal removida viram nulo sem travar a limpeza', async () => {
      const portalUser = await createUser({ role: RoleName.ClientAdmin });
      const { quote, version } = await createSentQuote();
      const { link } = await createCommercialLink({ quote, version });
      const challenge = await createOtpChallenge({ link, version });
      const acceptance = await createQuoteAcceptance({
        quote,
        version,
        columns: { linkId: link.id, otpChallengeId: challenge.id, portalUserId: portalUser.id },
      });
      await getDb()
        .delete(commercialOtpChallenges)
        .where(eq(commercialOtpChallenges.id, challenge.id));
      await getDb().delete(users).where(eq(users.id, portalUser.id));
      const [row] = await getDb()
        .select()
        .from(quoteAcceptances)
        .where(eq(quoteAcceptances.id, acceptance.id));
      expect(row).toMatchObject({ otpChallengeId: null, portalUserId: null, linkId: link.id });
      // Trocar a referência por outro valor continua proibido.
      const other = await createOtpChallenge({ link, version });
      await expectState(
        q(`update quote_acceptances set otp_challenge_id = $1 where id = $2`, [
          other.id,
          acceptance.id,
        ]),
        'P0001',
      );
    });
  });

  describe('contract_versions_guard', () => {
    it('versão enviada: termos e cláusulas não mudam; PDF final e conclusão uma vez só', async () => {
      const { version } = await createContract();
      await q(
        `update contract_versions set status = 'sent', frozen_at = now(), sent_at = now(),
           document_html = '<article>c</article>', content_sha256 = 'cc', verification_code = 'ABCD1234EFGH5678'
         where id = $1`,
        [version.id],
      );
      for (const [column, value] of [
        ['terms', `'{}'::jsonb`],
        ['clauses', `'[]'::jsonb`],
        ['document_html', "'x'"],
        ['verification_code', "'ZZZZ1234EFGH5678'"],
        ['special_conditions', "'outra'"],
      ] as const) {
        const error = await expectState(
          q(`update contract_versions set ${column} = ${value} where id = $1`, [version.id]),
          'P0001',
        );
        expect(error.message, column).toContain('Versão de contrato enviada não muda');
      }
      await q(
        `update contract_versions set status = 'signed', completed_at = now(),
           final_pdf_status = 'ready', final_pdf_path = 'f.pdf', final_pdf_sha256 = 'ff' where id = $1`,
        [version.id],
      );
      for (const column of ['final_pdf_sha256', 'final_pdf_path', 'completed_at']) {
        await expectState(
          q(`update contract_versions set ${column} = null where id = $1`, [version.id]),
          'P0001',
        );
      }
    });
  });

  describe('contract_signers_guard', () => {
    it('antes de assinar muda (trocar e-mail); depois só anula, e a assinatura fica', async () => {
      const signerUser = await createUser({ role: RoleName.ClientAdmin });
      const { signers } = await createContract();
      const signer = signers[1];
      await q(
        `update contract_signers set email = 'nova@clinica.test', user_id = $1 where id = $2`,
        [signerUser.id, signer?.id],
      );
      await q(
        `update contract_signers set status = 'signed', signed_at = now(), ip = '203.0.113.7',
           event_hash = 'ee' where id = $1`,
        [signer?.id],
      );
      for (const [column, value] of [
        ['email', "'outra@clinica.test'"],
        ['signed_at', 'null'],
        ['ip', "'198.51.100.1'"],
        ['event_hash', "'00'"],
        ['status', "'pending'"],
        ['status', "'declined'"],
      ] as const) {
        const error = await expectState(
          q(`update contract_signers set ${column} = ${value} where id = $1`, [signer?.id]),
          'P0001',
        );
        expect(error.message, `${column} = ${value}`).toContain('Assinatura registrada não muda');
      }
      // A pessoa removida vira nulo; a anulação (correção) passa uma vez.
      await getDb().delete(users).where(eq(users.id, signerUser.id));
      await q(`update contract_signers set status = 'voided', voided_at = now() where id = $1`, [
        signer?.id,
      ]);
      await expectState(
        q(`update contract_signers set voided_at = now() + interval '1 day' where id = $1`, [
          signer?.id,
        ]),
        'P0001',
      );
      await expectState(
        q(`update contract_signers set status = 'signed' where id = $1`, [signer?.id]),
        'P0001',
      );
      const [row] = await getDb()
        .select()
        .from(contractSigners)
        .where(eq(contractSigners.id, signer?.id ?? 0));
      expect(row).toMatchObject({ status: 'voided', userId: null, ip: '203.0.113.7' });
      expect(row?.signedAt).not.toBeNull();
    });
  });

  describe('commercial_events (recjota_forbid_update)', () => {
    it('a trilha não aceita UPDATE; o autor removido vira nulo e a cadeia continua íntegra', async () => {
      const author = await createUser({ role: RoleName.Gestor });
      const { quote } = await createSentQuote();
      const first = await createCommercialEvent({ quote, actorUserId: author.id });
      const second = await createCommercialEvent({
        quote,
        type: 'quote.sent',
        actorUserId: author.id,
      });
      for (const [column, value] of [
        ['hash', "'00'"],
        ['data', `'{"x":1}'::jsonb`],
        ['seq', '9'],
        ['occurred_at', 'now()'],
        ['actor_user_id', String(author.id + 1000)],
      ] as const) {
        const error = await expectState(
          q(`update commercial_events set ${column} = ${value} where id = $1`, [first.id]),
          'P0001',
        );
        expect(error.message, column).toContain('Registro só de inclusão');
      }
      await getDb().delete(users).where(eq(users.id, author.id));
      const rows = await getDb()
        .select()
        .from(commercialEvents)
        .where(eq(commercialEvents.quoteId, quote.id))
        .orderBy(commercialEvents.seq);
      expect(rows.map((row) => row.actorUserId)).toEqual([null, null]);
      expect(second.prevHash).toBe(first.hash);
      // O hash não depende do autor: remontado das colunas que ficam (`chainEventOf`, o mesmo
      // payload que `appendCommercialEvent` grava), a cadeia confere.
      const chain = rows.map(chainEventOf);
      expect(verifyChain(chain)).toEqual({ ok: true, length: 2, lastHash: second.hash });
    });

    it('a exclusão do orçamento leva a trilha (sem trigger de DELETE)', async () => {
      const lead = await createLead();
      const quote = await createQuote({ leadId: lead.id });
      await createCommercialEvent({ quote });
      await getDb().delete(commercialLeads).where(eq(commercialLeads.id, lead.id));
      expect(await getDb().select().from(commercialEvents)).toEqual([]);
    });
  });

  describe('funções genéricas recjota_forbid_update() e recjota_forbid_delete()', () => {
    async function inTempTable(fn: (conn: pg.PoolClient) => Promise<void>): Promise<void> {
      const conn = await getPool().connect();
      try {
        await conn.query('begin');
        await conn.query(
          'create temp table sonda_trilha (id int primary key, autor int, valor text)',
        );
        await conn.query("insert into sonda_trilha values (1, 7, 'a')");
        await fn(conn);
      } finally {
        await conn.query('rollback');
        conn.release();
      }
    }

    it('sem argumento: todo UPDATE é recusado, inclusive o que não muda nada', async () => {
      await inTempTable(async (conn) => {
        await conn.query(
          'create trigger t before update on sonda_trilha for each row execute function recjota_forbid_update()',
        );
        await conn.query('savepoint s');
        const error = await rejected(conn.query("update sonda_trilha set valor = 'a'"));
        expect(sqlState(error)).toBe('P0001');
        expect(error.message).toContain('sonda_trilha não aceita alteração');
        await conn.query('rollback to savepoint s');
      });
    });

    it('com argumento: só a coluna indicada pode virar nula', async () => {
      await inTempTable(async (conn) => {
        await conn.query(
          "create trigger t before update on sonda_trilha for each row execute function recjota_forbid_update('autor')",
        );
        await conn.query('update sonda_trilha set autor = null');
        for (const statement of [
          'update sonda_trilha set autor = 8',
          "update sonda_trilha set valor = 'b'",
        ]) {
          await conn.query('savepoint s');
          const error = await rejected(conn.query(statement));
          expect(sqlState(error), statement).toBe('P0001');
          await conn.query('rollback to savepoint s');
        }
      });
    });

    it('recjota_forbid_delete(): nenhuma linha sai (pronta para a trilha financeira da Fase 4)', async () => {
      await inTempTable(async (conn) => {
        await conn.query(
          'create trigger t before delete on sonda_trilha for each row execute function recjota_forbid_delete()',
        );
        await conn.query('savepoint s');
        const error = await rejected(conn.query('delete from sonda_trilha'));
        expect(sqlState(error)).toBe('P0001');
        expect(error.message).toContain('sonda_trilha não aceita exclusão');
        await conn.query('rollback to savepoint s');
      });
    });
  });

  describe('CHECKs de integridade (INTEGRITY_CHECKS) violados por SQL direto', () => {
    /** Cada CHECK que não é de enum, com o comando que o viola numa linha válida. */
    const VIOLATIONS: Record<string, (ids: Fixture) => [string, unknown[]]> = {
      commercial_settings_singleton_check: () => [
        `insert into commercial_settings (id, contractor_legal_name, contractor_document, default_conditions)
           values (2, 'X', '12345678000195', '[]')`,
        [],
      ],
      commercial_settings_validity_days_check: () => [
        'update commercial_settings set quote_validity_days = 91',
        [],
      ],
      service_catalog_items_price_check: (f) => [
        'update service_catalog_items set default_price_cents = -1 where id = $1',
        [f.catalogItemId],
      ],
      quotes_party_check: (f) => [
        'update quotes set client_id = null, lead_id = null where id = $1',
        [f.draftQuoteId],
      ],
      // No rascunho (sem número): o número já emitido não muda (gatilho
      // quotes_number_guard, migration 0013), então o par é testado antes.
      quotes_number_pair_check: (f) => [
        'update quotes set number_year = 2026 where id = $1',
        [f.draftQuoteId],
      ],
      quote_versions_totals_check: (f) => [
        'update quote_versions set total_once_cents = -1 where id = $1',
        [f.draftVersionId],
      ],
      quote_versions_monthly_due_day_range_check: (f) => [
        'update quote_versions set monthly_due_day = 29 where id = $1',
        [f.draftVersionId],
      ],
      quote_versions_frozen_check: (f) => [
        'update quote_versions set frozen_at = now() where id = $1',
        [f.draftVersionId],
      ],
      quote_items_quantity_check: (f) => [
        'update quote_items set quantity_milli = 0 where id = $1',
        [f.draftItemId],
      ],
      quote_items_price_check: (f) => [
        'update quote_items set unit_price_cents = -1 where id = $1',
        [f.draftItemId],
      ],
      quote_installments_amount_check: (f) => [
        'update quote_installments set amount_cents = 0 where id = $1',
        [f.draftInstallmentId],
      ],
      quote_installments_due_check: (f) => [
        "update quote_installments set due_kind = 'fixed_date', due_date = null where id = $1",
        [f.draftInstallmentId],
      ],
      commercial_links_target_check: (f) => [
        "update commercial_links set purpose = 'contract_signature', contract_signer_id = null where id = $1",
        [f.linkId],
      ],
      quote_acceptances_document_check: (f) => [
        `insert into quote_acceptances (ulid, quote_id, quote_version_id, channel, signer_name,
           accepted_at, content_sha256, consent_version, consent_texts, event_hash)
         values ('01JTESTEACEITESEMDOCUMENT1', $1, $2, 'portal', 'Ana', now(), 'aa', 'aceite-v1', '{}', 'ee')`,
        // Da versão enviada do orçamento enviado: o aceite de outra versão nem chega ao CHECK
        // (`quote_acceptances_version_guard`, migration 0016).
        [f.sentQuoteId, f.sentVersionId],
      ],
      // Fase 5 (ESPEC-FASE-5, G; migration 0021): pacote de fotos; também em
      // tests/integration/db/schema.test.ts.
      service_catalog_items_photo_package_check: (f) => [
        'update service_catalog_items set photos_included = 10 where id = $1',
        [f.catalogItemId],
      ],
      quote_items_photo_package_check: (f) => [
        'update quote_items set photos_included = 10 where id = $1',
        [f.draftItemId],
      ],
    };

    interface Fixture {
      catalogItemId: number;
      draftQuoteId: number;
      sentQuoteId: number;
      sentVersionId: number;
      draftVersionId: number;
      draftItemId: number;
      draftInstallmentId: number;
      linkId: number;
    }

    async function fixture(): Promise<Fixture> {
      await getDb().insert(commercialSettings).values({
        contractorLegalName: 'RecJota Comunicação Ltda.',
        contractorDocument: '12345678000195',
        defaultConditions: suggestedConditions(),
      });
      const catalog = await createCatalogItem();
      const draftQuote = await createQuote();
      const draft = await createQuoteVersion({ quote: draftQuote });
      const sent = await createSentQuote();
      const { link } = await createCommercialLink({ quote: sent.quote, version: sent.version });
      return {
        catalogItemId: catalog.id,
        draftQuoteId: draftQuote.id,
        sentQuoteId: sent.quote.id,
        sentVersionId: sent.version.id,
        draftVersionId: draft.version.id,
        draftItemId: draft.items[0]?.id ?? 0,
        draftInstallmentId: draft.installments[0]?.id ?? 0,
        linkId: link.id,
      };
    }

    it('cada CHECK de integridade do comercial tem um caso aqui (nenhum fica sem teste)', async () => {
      const { rows } = await q(
        `select c.conname, c.conrelid::regclass::text as tabela
           from pg_constraint c
          where c.contype = 'c' and c.connamespace = 'public'::regnamespace
            and c.conrelid::regclass::text = any($1::text[])`,
        [
          [
            'commercial_settings',
            'document_sequences',
            'service_catalog_items',
            'commercial_leads',
            'quotes',
            'quote_versions',
            'quote_items',
            'quote_installments',
            'commercial_links',
            'commercial_otp_challenges',
            'quote_acceptances',
            'contracts',
            'contract_versions',
            'contract_signers',
            'commercial_events',
          ],
        ],
      );
      const { rows: columns } = await q(
        `select table_name, column_name from information_schema.columns where table_schema = 'public'`,
      );
      const enumChecks = new Set(
        columns.map(
          (row: { table_name: string; column_name: string }) =>
            `${row.table_name}_${row.column_name}_check`,
        ),
      );
      const integrity = rows
        .map((row: { conname: string }) => row.conname)
        .filter((name: string) => !enumChecks.has(name))
        .sort();
      expect(integrity).toEqual(Object.keys(VIOLATIONS).sort());
    });

    it.each(Object.keys(VIOLATIONS))('%s recusa a linha que o viola (23514)', async (name) => {
      const ids = await fixture();
      const violation = VIOLATIONS[name];
      expect(violation).toBeDefined();
      const [statement, values] = violation?.(ids) ?? ['', []];
      const error = await expectState(q(statement, values), '23514');
      expect(error.message).toContain(name);
    });
  });

  it('contrato e orçamento de cliente saem em cascata com o cliente (exclusão LGPD)', async () => {
    const client = await createClient();
    const { contract, signers } = await createContract({ clientId: client.id });
    const contratante = signers[1];
    expect(contratante).toBeDefined();
    await createCommercialLink({ signer: { id: contratante?.id ?? 0 } });
    await getDb().delete(clients).where(eq(clients.id, client.id));
    expect(await getDb().select().from(contracts).where(eq(contracts.id, contract.id))).toEqual([]);
    expect(await getDb().select().from(contractVersions)).toEqual([]);
    expect(await getDb().select().from(contractSigners)).toEqual([]);
    expect(await getDb().select().from(quoteAcceptances)).toEqual([]);
  });
});
