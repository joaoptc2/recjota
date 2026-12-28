import { eq, sql } from 'drizzle-orm';
import { type DbOrTx, getDb } from '@/server/db/client';
import {
  commercialEvents,
  commercialLeads,
  commercialLinks,
  commercialOtpChallenges,
  contractSigners,
  contracts,
  contractVersions,
  quoteAcceptances,
  quoteInstallments,
  quoteItems,
  quotes,
  quoteVersions,
  serviceCatalogItems,
} from '@/server/db/schema';
import { sha256Hex } from '@/server/lib/crypto';
import { commercialEventHash } from '@/server/modules/commercial/events';
import {
  AcceptanceChannel,
  BillingKind,
  CommercialActorKind,
  CommercialLinkPurpose,
  CommercialOtpPurpose,
  ContractStatus,
  ContractVersionStatus,
  InstallmentDueKind,
  InstallmentKind,
  LeadStatus,
  QuoteStatus,
  QuoteVersionStatus,
  ServiceUnit,
  SignerParty,
  SignerStatus,
} from '@/shared/enums';
import { suggestedConditions } from '@/shared/rules/commercial/conditions';
import { defaultContractTerms } from '@/shared/rules/commercial/contract-terms';
import {
  type ContratadaSnapshot,
  emptyParty,
  type PartySnapshot,
} from '@/shared/rules/commercial/party';
import { SITE } from '@/shared/site';
import {
  createClient,
  type FactoryOptions,
  hashToken,
  nextSequence,
  randomAlphanumeric,
} from './factories';
import { TEST_CONTRACTOR_CNPJ } from './quote-document';

/**
 * Fábricas do comercial (ESPEC-FASES-2-4, G.10): gravam direto no banco de teste (ou no `db` de
 * `options`), como as de `factories.ts`, e devolvem as linhas. Colunas internas (número,
 * congelamento, hashes) podem ser passadas, como nas factories do Laravel.
 *
 *   const { quote, version } = await createSentQuote({ clientId: client.id });
 *   const acceptance = await createQuoteAcceptance({ quote, version });
 *   const { contract, signers } = await createContract({ quote, acceptance });
 */

export type CatalogItemRow = typeof serviceCatalogItems.$inferSelect;
export type LeadRow = typeof commercialLeads.$inferSelect;
export type QuoteRow = typeof quotes.$inferSelect;
export type QuoteVersionRow = typeof quoteVersions.$inferSelect;
export type QuoteItemRow = typeof quoteItems.$inferSelect;
export type QuoteInstallmentRow = typeof quoteInstallments.$inferSelect;
export type QuoteAcceptanceRow = typeof quoteAcceptances.$inferSelect;
export type ContractRow = typeof contracts.$inferSelect;
export type ContractVersionRow = typeof contractVersions.$inferSelect;
export type ContractSignerRow = typeof contractSigners.$inferSelect;
export type CommercialLinkRow = typeof commercialLinks.$inferSelect;
export type OtpChallengeRow = typeof commercialOtpChallenges.$inferSelect;
export type CommercialEventRow = typeof commercialEvents.$inferSelect;

function database(options?: FactoryOptions): DbOrTx {
  return options?.db ?? getDb();
}

function first<T>(rows: T[], what: string): T {
  const [row] = rows;
  if (row === undefined) {
    throw new Error(`A factory não conseguiu gravar ${what}.`);
  }
  return row;
}

/** CPF e CNPJ válidos dos testes (dígitos conferidos por `br-document.ts`). */
export const TEST_CPF = '52998224725';
export const TEST_CNPJ = '11222333000181';

/**
 * CNPJ fictício (válido) da contratada nos testes: o mesmo que a ESPEC usa nos exemplos. As
 * configurações nascem sem CNPJ (o dono cadastra o real depois), então quem envia orçamento ou
 * contrato nos testes grava este explicitamente (`configureContratada`). Nunca o número do material
 * da marca, que não fecha o dígito.
 */
export { TEST_CONTRACTOR_CNPJ };

/** Contratante PJ preenchido (Clínica Sol Ltda.). */
export function testContratante(overrides: Partial<PartySnapshot> = {}): PartySnapshot {
  return {
    ...emptyParty('cnpj'),
    name: 'Clínica Sol Ltda.',
    tradeName: 'Clínica Sol',
    document: TEST_CNPJ,
    cityUf: 'Recife/PE',
    email: 'ana@clinica.test',
    representativeName: 'Ana Souza',
    representativeRole: 'Sócia-administradora',
    ...overrides,
  };
}

/** Contratada como sai no congelamento (os dados públicos da RecJota com o CNPJ fictício). */
export function testContratada(): ContratadaSnapshot {
  return {
    legalName: SITE.legalName,
    tradeName: 'RecJota',
    document: TEST_CONTRACTOR_CNPJ,
    address: null,
    cityUf: 'Recife/PE',
    email: SITE.email,
    phone: SITE.phoneDisplay,
    website: 'recjota.com.br',
    signerName: 'Rafael J.',
    signerTitle: 'Sócio-administrador',
  };
}

// ---------------------------------------------------------------------------
// Catálogo e contatos

export async function createCatalogItem(
  attrs: Partial<typeof serviceCatalogItems.$inferInsert> = {},
  options?: FactoryOptions,
): Promise<CatalogItemRow> {
  const n = nextSequence();
  return first(
    await database(options)
      .insert(serviceCatalogItems)
      .values({
        name: `Diária de foto ${n}`,
        description: 'Até 8 horas, fotógrafo e assistente.',
        unit: ServiceUnit.Diaria,
        defaultPriceCents: 250_000,
        billing: BillingKind.Once,
        includedRevisionRounds: 2,
        deliveryBusinessDays: 10,
        ...attrs,
      })
      .returning(),
    'item do catálogo',
  );
}

export async function createLead(
  attrs: Partial<typeof commercialLeads.$inferInsert> = {},
  options?: FactoryOptions,
): Promise<LeadRow> {
  const n = nextSequence();
  return first(
    await database(options)
      .insert(commercialLeads)
      .values({
        contactName: `Dr. Paulo ${n}`,
        organizationName: `Consultório ${n}`,
        email: `contato-${n}@exemplo.test`,
        phone: '5581999990000',
        status: LeadStatus.Open,
        ...attrs,
      })
      .returning(),
    'contato',
  );
}

// ---------------------------------------------------------------------------
// Orçamento

export type QuoteAttrs = Partial<typeof quotes.$inferInsert>;

/** Cabeçalho do orçamento em rascunho, sem número. Sem cliente nem contato, cria um cliente. */
export async function createQuote(
  attrs: QuoteAttrs = {},
  options?: FactoryOptions,
): Promise<QuoteRow> {
  const n = nextSequence();
  const clientId =
    attrs.clientId !== undefined || attrs.leadId !== undefined
      ? (attrs.clientId ?? null)
      : (await createClient({}, options)).id;
  return first(
    await database(options)
      .insert(quotes)
      .values({ title: `Proposta de conteúdo ${n}`, status: QuoteStatus.Draft, ...attrs, clientId })
      .returning(),
    'orçamento',
  );
}

export interface QuoteVersionAttrs {
  quote: Pick<QuoteRow, 'id' | 'title'>;
  version?: number;
  /** Congela como no envio (itens e parcelas gravados antes, documento, hash, validade). */
  frozen?: boolean;
  columns?: Partial<typeof quoteVersions.$inferInsert>;
  /** Itens (padrão: uma diária de R$ 2.500,00). */
  items?: Array<Partial<typeof quoteItems.$inferInsert>>;
  /** Parcelas (padrão: uma, à vista no aceite, com o total). */
  installments?: Array<Partial<typeof quoteInstallments.$inferInsert>>;
}

export interface QuoteVersionBundle {
  version: QuoteVersionRow;
  items: QuoteItemRow[];
  installments: QuoteInstallmentRow[];
}

/** Documento mínimo e o hash dele (o que o envio grava no congelamento). */
export function frozenDocument(title: string): { html: string; sha256: string } {
  const html = `<article class="rj-doc"><h1>${title}</h1></article>`;
  return { html, sha256: sha256Hex(html) };
}

/** Versão do orçamento com itens e parcelas; com `frozen`, já enviada e imutável. */
export async function createQuoteVersion(
  attrs: QuoteVersionAttrs,
  options?: FactoryOptions,
): Promise<QuoteVersionBundle> {
  const db = database(options);
  const itemRows = attrs.items ?? [{}];
  const total = itemRows.reduce(
    (sum, item) => sum + (item.lineTotalCents ?? item.unitPriceCents ?? 250_000),
    0,
  );
  const version = first(
    await db
      .insert(quoteVersions)
      .values({
        quoteId: attrs.quote.id,
        version: attrs.version ?? 1,
        status: QuoteVersionStatus.Draft,
        title: attrs.quote.title,
        contratante: testContratante(),
        conditions: suggestedConditions(),
        subtotalCents: total,
        totalOnceCents: total,
        ...attrs.columns,
      })
      .returning(),
    'versão do orçamento',
  );
  const items: QuoteItemRow[] = [];
  for (const [index, item] of itemRows.entries()) {
    const price = item.unitPriceCents ?? 250_000;
    items.push(
      first(
        await db
          .insert(quoteItems)
          .values({
            position: index + 1,
            name: `Diária de foto ${index + 1}`,
            description: 'Até 8 horas, fotógrafo e assistente.',
            unit: ServiceUnit.Diaria,
            quantityMilli: 1000,
            unitPriceCents: price,
            lineTotalCents: price,
            billing: BillingKind.Once,
            includedRevisionRounds: 2,
            deliveryBusinessDays: 10,
            ...item,
            quoteVersionId: version.id,
          })
          .returning(),
        'item do orçamento',
      ),
    );
  }
  const installmentRows = attrs.installments ?? (total > 0 ? [{ amountCents: total }] : []);
  const installments: QuoteInstallmentRow[] = [];
  for (const [index, installment] of installmentRows.entries()) {
    installments.push(
      first(
        await db
          .insert(quoteInstallments)
          .values({
            seq: index + 1,
            label: 'À vista na aprovação',
            kind: InstallmentKind.Parcela,
            amountCents: total,
            dueKind: InstallmentDueKind.OnAcceptance,
            ...installment,
            quoteVersionId: version.id,
          })
          .returning(),
        'parcela do orçamento',
      ),
    );
  }
  if (!attrs.frozen) {
    return { version, items, installments };
  }
  const document = frozenDocument(attrs.quote.title);
  const frozen = first(
    await db
      .update(quoteVersions)
      .set({
        status: QuoteVersionStatus.Sent,
        contratada: testContratada(),
        issuedOn: '2026-12-24',
        validUntil: '2027-01-08',
        expiresAt: new Date('2027-01-09T02:59:59.999Z'),
        frozenAt: new Date(),
        templateVersion: 'orcamento-v1',
        snapshot: { title: attrs.quote.title, items: items.map((item) => item.ulid) },
        documentHtml: document.html,
        contentSha256: document.sha256,
        pdfStatus: 'pending',
      })
      .where(eq(quoteVersions.id, version.id))
      .returning(),
    'versão congelada',
  );
  return { version: frozen, items, installments };
}

export type SentQuote = QuoteVersionBundle & { quote: QuoteRow };

/** Orçamento enviado (número 2026/N, v1 congelada com um item e uma parcela). */
export async function createSentQuote(
  attrs: QuoteAttrs & Pick<QuoteVersionAttrs, 'items' | 'installments'> = {},
  options?: FactoryOptions,
): Promise<SentQuote> {
  const { items, installments, ...columns } = attrs;
  const draft = await createQuote(columns, options);
  const bundle = await createQuoteVersion(
    { quote: draft, frozen: true, items, installments },
    options,
  );
  const quote = first(
    await database(options)
      .update(quotes)
      .set({
        status: QuoteStatus.Sent,
        numberYear: columns.numberYear ?? 2026,
        numberSeq: columns.numberSeq ?? 100 + nextSequence(),
        sentAt: new Date(),
        expiresAt: bundle.version.expiresAt,
      })
      .where(eq(quotes.id, draft.id))
      .returning(),
    'orçamento enviado',
  );
  return { quote, ...bundle };
}

/** Aceite pelo link (CPF, e-mail confirmado, IP, navegador, hash do documento); marca o orçamento aceito. */
export async function createQuoteAcceptance(
  attrs: {
    quote: Pick<QuoteRow, 'id' | 'clientId'>;
    version: Pick<QuoteVersionRow, 'id' | 'version' | 'contentSha256'>;
    columns?: Partial<typeof quoteAcceptances.$inferInsert>;
  },
  options?: FactoryOptions,
): Promise<QuoteAcceptanceRow> {
  const db = database(options);
  const acceptance = first(
    await db
      .insert(quoteAcceptances)
      .values({
        quoteId: attrs.quote.id,
        quoteVersionId: attrs.version.id,
        channel: AcceptanceChannel.Link,
        signerName: 'Ana Souza',
        signerDocument: TEST_CPF,
        signerDocumentKind: 'cpf',
        signerRole: 'Sócia-administradora',
        represents: 'Clínica Sol Ltda.',
        signerEmail: 'ana@clinica.test',
        emailVerifiedAt: new Date(),
        ip: '203.0.113.7',
        userAgent: 'Mozilla/5.0 (teste)',
        acceptedAt: new Date(),
        contentSha256: attrs.version.contentSha256 ?? sha256Hex('documento'),
        consentVersion: 'aceite-v1',
        consentTexts: {
          read: 'Li o orçamento e concordo.',
          esign: 'Concordo em aceitar eletronicamente.',
        },
        eventHash: sha256Hex(`aceite-${nextSequence()}`),
        ...attrs.columns,
      })
      .returning(),
    'aceite',
  );
  await db
    .update(quotes)
    .set({
      status: QuoteStatus.Accepted,
      acceptedAt: acceptance.acceptedAt,
      acceptedVersion: attrs.version.version,
    })
    .where(eq(quotes.id, attrs.quote.id));
  return acceptance;
}

// ---------------------------------------------------------------------------
// Contrato

export interface ContractBundle {
  contract: ContractRow;
  version: ContractVersionRow;
  signers: ContractSignerRow[];
}

/**
 * Contrato em rascunho a partir de um orçamento aceito de cliente (padrão: cria o orçamento
 * enviado e o aceite), com a v1 e os dois signatários (RecJota 1, contratante 2).
 */
export async function createContract(
  attrs: {
    clientId?: number;
    quote?: Pick<QuoteRow, 'id' | 'clientId' | 'title'>;
    acceptance?: Pick<QuoteAcceptanceRow, 'id'>;
    columns?: Partial<typeof contracts.$inferInsert>;
    versionColumns?: Partial<typeof contractVersions.$inferInsert>;
  } = {},
  options?: FactoryOptions,
): Promise<ContractBundle> {
  const db = database(options);
  let quote = attrs.quote;
  let acceptance = attrs.acceptance;
  if (quote === undefined) {
    const sent = await createSentQuote(
      attrs.clientId === undefined ? {} : { clientId: attrs.clientId },
      options,
    );
    quote = sent.quote;
    acceptance ??= await createQuoteAcceptance(
      { quote: sent.quote, version: sent.version },
      options,
    );
  }
  if (acceptance === undefined) {
    throw new Error('createContract: passe o aceite junto com o orçamento.');
  }
  if (quote.clientId === null) {
    throw new Error('createContract: o orçamento precisa ser de um cliente.');
  }
  const contract = first(
    await db
      .insert(contracts)
      .values({
        clientId: quote.clientId,
        quoteId: quote.id,
        quoteAcceptanceId: acceptance.id,
        title: quote.title,
        status: ContractStatus.Draft,
        ...attrs.columns,
      })
      .returning(),
    'contrato',
  );
  const version = first(
    await db
      .insert(contractVersions)
      .values({
        contractId: contract.id,
        version: 1,
        status: ContractVersionStatus.Draft,
        terms: defaultContractTerms({
          contratanteKind: 'cnpj',
          items: [],
          installmentKinds: ['parcela'],
          settings: {
            lateFeeBpsPj: 200,
            interestMonthlyBpsPj: 100,
            correctionIndex: 'IPCA',
            incidentNoticeBusinessDays: 2,
            suboperators: null,
            forumCityUf: 'Recife/PE',
          },
        }),
        contratante: testContratante(),
        ...attrs.versionColumns,
      })
      .returning(),
    'versão do contrato',
  );
  const signers = [
    await createContractSigner(
      {
        version,
        party: SignerParty.Contratada,
        columns: { name: 'Rafael J.', email: 'rafael@recjota.test', document: TEST_CPF },
      },
      options,
    ),
    await createContractSigner({ version, party: SignerParty.Contratante }, options),
  ];
  return { contract, version, signers };
}

export async function createContractSigner(
  attrs: {
    version: Pick<ContractVersionRow, 'id'>;
    party?: SignerParty;
    columns?: Partial<typeof contractSigners.$inferInsert>;
  },
  options?: FactoryOptions,
): Promise<ContractSignerRow> {
  const party = attrs.party ?? SignerParty.Contratante;
  return first(
    await database(options)
      .insert(contractSigners)
      .values({
        contractVersionId: attrs.version.id,
        party,
        signOrder: SignerParty.signOrder(party),
        name: 'Ana Souza',
        document: TEST_CPF,
        documentKind: 'cpf',
        roleTitle: 'Sócia-administradora',
        email: 'ana@clinica.test',
        status: SignerStatus.Pending,
        ...attrs.columns,
      })
      .returning(),
    'signatário',
  );
}

// ---------------------------------------------------------------------------
// Links, desafios e trilha

/**
 * Link público (só o SHA-256 do token vai ao banco). Do aceite: passe `quote` e `version`; da
 * assinatura: `signer`. Devolve o token em claro.
 */
export async function createCommercialLink(
  attrs: {
    quote?: Pick<QuoteRow, 'id'>;
    version?: Pick<QuoteVersionRow, 'id'>;
    signer?: Pick<ContractSignerRow, 'id'>;
    columns?: Partial<typeof commercialLinks.$inferInsert>;
  },
  options?: FactoryOptions,
): Promise<{ link: CommercialLinkRow; token: string }> {
  const token = randomAlphanumeric(64);
  const link = first(
    await database(options)
      .insert(commercialLinks)
      .values({
        tokenHash: hashToken(token),
        purpose:
          attrs.signer !== undefined && attrs.quote === undefined
            ? CommercialLinkPurpose.ContractSignature
            : CommercialLinkPurpose.QuoteAcceptance,
        quoteId: attrs.quote?.id ?? null,
        quoteVersionId: attrs.version?.id ?? null,
        contractSignerId: attrs.signer?.id ?? null,
        recipientName: 'Ana Souza',
        recipientEmail: 'ana@clinica.test',
        expiresAt: new Date(Date.now() + 30 * 86_400_000),
        ...attrs.columns,
      })
      .returning(),
    'link comercial',
  );
  return { link, token };
}

/** Desafio do código por e-mail (o HMAC é fictício: o núcleo `email-otp` chega no C2). */
export async function createOtpChallenge(
  attrs: {
    link?: Pick<CommercialLinkRow, 'id'>;
    version?: Pick<QuoteVersionRow, 'id'>;
    signer?: Pick<ContractSignerRow, 'id'>;
    columns?: Partial<typeof commercialOtpChallenges.$inferInsert>;
  } = {},
  options?: FactoryOptions,
): Promise<OtpChallengeRow> {
  return first(
    await database(options)
      .insert(commercialOtpChallenges)
      .values({
        purpose: CommercialOtpPurpose.QuoteAcceptance,
        linkId: attrs.link?.id ?? null,
        quoteVersionId: attrs.version?.id ?? null,
        contractSignerId: attrs.signer?.id ?? null,
        payload: { name: 'Ana Souza', document: TEST_CPF },
        email: 'ana@clinica.test',
        codeHmac: sha256Hex(`desafio-${nextSequence()}`),
        expiresAt: new Date(Date.now() + 10 * 60_000),
        ...attrs.columns,
      })
      .returning(),
    'desafio do código',
  );
}

/**
 * Evento encadeado da trilha de um orçamento: lê o último da mesma chave e grava `seq + 1` com o
 * mesmo hash de `appendCommercialEvent` (`commercialEventHash`, C2): fora do hash ficam o autor e as
 * FKs, que podem virar nulo.
 */
export async function createCommercialEvent(
  attrs: {
    quote: Pick<QuoteRow, 'id' | 'ulid'>;
    type?: (typeof commercialEvents.$inferInsert)['type'];
    actorUserId?: number | null;
    data?: Record<string, unknown>;
  },
  options?: FactoryOptions,
): Promise<CommercialEventRow> {
  const db = database(options);
  const documentKey = `quote:${attrs.quote.ulid}`;
  const [last] = await db
    .select({ seq: commercialEvents.seq, hash: commercialEvents.hash })
    .from(commercialEvents)
    .where(eq(commercialEvents.documentKey, documentKey))
    .orderBy(sql`${commercialEvents.seq} desc`)
    .limit(1);
  const seq = (last?.seq ?? 0) + 1;
  const type = attrs.type ?? 'quote.created';
  const occurredAt = new Date();
  const prev = last?.hash ?? null;
  const hash = commercialEventHash(prev, {
    documentKey,
    seq,
    type,
    actorKind: CommercialActorKind.User,
    actorLabel: 'Equipe',
    ip: null,
    userAgent: null,
    data: attrs.data ?? {},
    occurredAt,
  });
  return first(
    await db
      .insert(commercialEvents)
      .values({
        quoteId: attrs.quote.id,
        documentKey,
        seq,
        type,
        actorKind: CommercialActorKind.User,
        actorUserId: attrs.actorUserId ?? null,
        actorLabel: 'Equipe',
        data: attrs.data ?? {},
        occurredAt,
        prevHash: prev,
        hash,
      })
      .returning(),
    'evento comercial',
  );
}
