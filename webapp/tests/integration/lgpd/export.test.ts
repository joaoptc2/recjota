import { mkdir, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ZipArchive } from 'archiver';
import { and, eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  POST as exportRoute,
  GET as exportRouteGet,
} from '@/app/painel/clientes/[ulid]/exportar-dados/route';
import { ERROR_CONTENT } from '@/components/errors/error-content';
import { inspectRateLimit, RATE_LIMITS } from '@/server/auth/rate-limit';
import { getDb, getPool } from '@/server/db/client';
import { activityLog, clients, mediaAssets, reports } from '@/server/db/schema';
import { activeExportCount } from '@/server/modules/lgpd/export';
import { localStorage } from '@/server/storage';
import { RoleName } from '@/shared/enums';
import {
  EXPORT_FORM_MAX_BYTES,
  EXPORT_NONCE_FIELD,
  EXPORT_PRECHECK_HEADER,
  EXPORT_STARTED_COOKIE,
  exportStartedCookieName,
  LGPD_MESSAGES,
} from '@/shared/rules/lgpd';
import { resetDb, resetRedis } from '../../helpers/db';
import { createClient, createMediaAsset, createUser } from '../../helpers/factories';
import { seedClientWithEverything } from '../../helpers/lgpd';
import { setupTemporaryStorage, signIn } from '../../helpers/media';
import { resetFakeRequest } from '../../helpers/next';
import { readZip } from '../../helpers/zip';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);

/**
 * Exportação LGPD do cliente (`ExportClientData` + `ClientDataController::export` do Laravel;
 * ARQUITETURA §30), com Postgres e Redis reais e arquivos de verdade num STORAGE_PATH temporário.
 * O zip é lido com um leitor mínimo (`tests/helpers/zip.ts`).
 */

const storage = setupTemporaryStorage('rj-lgpd-export-');
const ORIGIN = 'http://localhost:3000';

function exportRequest(
  ulid: string,
  init: { accept?: string; origin?: string | null; precheck?: boolean; nonce?: string } = {},
) {
  const headers: Record<string, string> = {};
  if (init.origin !== null) headers.origin = init.origin ?? ORIGIN;
  if (init.accept !== undefined) headers.accept = init.accept;
  if (init.precheck) headers[EXPORT_PRECHECK_HEADER] = '1';
  const body =
    init.nonce === undefined
      ? undefined
      : new URLSearchParams({ [EXPORT_NONCE_FIELD]: init.nonce });
  return exportRoute(
    new Request(`${ORIGIN}/painel/clientes/${ulid}/exportar-dados`, {
      method: 'POST',
      headers,
      body,
    }),
    { params: Promise.resolve({ ulid }) },
  );
}

/**
 * Corpo em partes de `total` bytes (urlencoded, um campo enorme) que conta quanto o servidor
 * puxou: para provar que a recusa não lê o resto (Fase E, §30).
 */
function countingBody(total: number) {
  const chunk = new Uint8Array(64 * 1024).fill(0x61);
  let pulled = 0;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(`${EXPORT_NONCE_FIELD}=`));
    },
    pull(controller) {
      if (pulled >= total) {
        controller.close();
        return;
      }
      pulled += chunk.byteLength;
      controller.enqueue(chunk);
    },
  });
  return { stream, pulled: () => pulled };
}

/** O envio do formulário com um corpo qualquer (sem JavaScript: a página de erro). */
function rawExportRequest(
  ulid: string,
  body: ReadableStream<Uint8Array>,
  extraHeaders: Record<string, string> = {},
) {
  return exportRoute(
    new Request(`${ORIGIN}/painel/clientes/${ulid}/exportar-dados`, {
      method: 'POST',
      headers: {
        origin: ORIGIN,
        'content-type': 'application/x-www-form-urlencoded',
        ...extraHeaders,
      },
      body,
      duplex: 'half',
    } as RequestInit),
    { params: Promise.resolve({ ulid }) },
  );
}

/** O texto como a página de erro o escreve (com as aspas e o & escapados). */
function escapeHtmlText(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/** A pré-checagem do botão (download nativo, Fase E): o POST com o cabeçalho, em JSON. */
function precheckRequest(ulid: string) {
  return exportRequest(ulid, { accept: 'application/json', precheck: true });
}

async function zipOf(response: Response) {
  return readZip(Buffer.from(await response.arrayBuffer()));
}

/**
 * Miniaturas que não comprimem (8 × 1 MB) para o cliente: a vaga da exportação só sai quando a
 * montagem do zip termina, e um zip pequeno cabe inteiro nos buffers do archiver (1 MB de
 * `highWaterMark`) e termina sem ninguém ler a resposta — a vaga saía uns 60 ms depois, antes ou
 * depois da conferência conforme a carga da máquina (as falhas intermitentes "429 virou 200/204").
 * Com elas a montagem para na contrapressão até a resposta ser lida ou cancelada.
 */
async function seedIncompressibleThumbs(client: { id: number }, prefix: string) {
  const { randomBytes } = await import('node:crypto');
  const folder = `clients/${client.id}/derivados`;
  await mkdir(path.join(storage.root(), folder), { recursive: true });
  const thumbs = [];
  for (let i = 0; i < 8; i++) {
    thumbs.push({
      clientId: client.id,
      filename: `${prefix}-${i}.jpg`,
      mimeType: 'image/jpeg',
      localThumbPath: `${folder}/${prefix}-${i}.webp`,
    });
    await writeFile(
      path.join(storage.root(), `${folder}/${prefix}-${i}.webp`),
      randomBytes(1024 * 1024),
    );
  }
  await getDb().insert(mediaAssets).values(thumbs);
}

/**
 * Três exportações abertas e não lidas, que ocupam as vagas do processo (EXPORT_MAX_CONCURRENT),
 * conferidas depois de a montagem ter tido tempo de sobra. `close` cancela as três e espera as
 * vagas voltarem; vai num `finally`, para que uma falha no meio não deixe transações abertas
 * travando o `resetDb` dos testes seguintes.
 */
async function holdAllExportSlots(clientUlid: string) {
  const open: Response[] = [];
  const close = async () => {
    for (const response of open.splice(0)) {
      await response.body?.cancel().catch(() => undefined);
    }
    await vi.waitFor(() => expect(activeExportCount()).toBe(0));
  };
  try {
    for (let i = 0; i < 3; i++) {
      const response = await exportRequest(clientUlid);
      open.push(response);
      expect(response.status).toBe(200);
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(activeExportCount()).toBe(3);
  } catch (error) {
    await close();
    throw error;
  }
  return { close };
}

describe('exportação LGPD do cliente', () => {
  beforeEach(async () => {
    await resetDb();
    await resetRedis();
    resetFakeRequest();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('gestor do cliente baixa o .zip com os JSON do Laravel (e os que faltavam), LEIA-ME, miniaturas e PDFs; nome dados-{slug}-{data}.zip, no-store e a auditoria "export" com o arquivo (CLIENTES-023 a CLIENTES-033, CLIENTES-244)', async () => {
    const seeded = await seedClientWithEverything(storage.root(), { name: 'Padaria Central' });
    await signIn(seeded.gestor.id);
    const response = await exportRequest(seeded.client.ulid);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/zip');
    expect(response.headers.get('cache-control')).toBe('no-store');
    const disposition = response.headers.get('content-disposition') ?? '';
    expect(disposition).toMatch(
      /^attachment; filename="dados-padaria-central-\d{8}-\d{6}\.zip"; filename\*=UTF-8''dados-padaria-central-\d{8}-\d{6}\.zip$/,
    );
    const filename = /filename="([^"]+)"/.exec(disposition)?.[1] ?? '';
    const zip = await zipOf(response);

    const laravelFiles = [
      'cliente.json',
      'configuracoes.json',
      'pessoas.json',
      'contas_sociais.json',
      'conexoes_nuvem.json',
      'posts.json',
      'campanhas.json',
      'midias.json',
      'tarefas.json',
      'briefings.json',
      'eventos_de_agenda.json',
      'relatorios.json',
      'metricas_da_conta.json',
      'auditoria.json',
    ];
    const extraFiles = [
      'comentarios_de_briefings.json',
      'links_de_aprovacao_em_lote.json',
      'pastas_de_midia.json',
      'conjuntos_de_hashtags.json',
      'convites.json',
      'ajustes_do_cliente.json',
    ];
    // As galerias (Fase 2, ESPEC A.14): nove JSON, sem arquivo de prévia nem .zip.
    const galleryFiles = [
      'galerias.json',
      'galerias_itens.json',
      'galerias_pessoas.json',
      'galerias_escolhas.json',
      'galerias_sugestoes.json',
      'galerias_comentarios.json',
      'galerias_envios.json',
      'galerias_eventos.json',
      'galerias_downloads.json',
    ];
    for (const name of [...laravelFiles, ...extraFiles, ...galleryFiles, 'LEIA-ME.txt']) {
      expect(zip.has(name), name).toBe(true);
    }
    // Miniaturas pelo ULID, também da mídia na lixeira; o PDF do relatório; nada do outro cliente.
    expect(zip.text(`miniaturas/${seeded.asset.ulid}.webp`)).toBe('MINIATURA-WEBP');
    expect(zip.text(`miniaturas/${seeded.deletedAsset.ulid}.webp`)).toBe('MINIATURA-DA-LIXEIRA');
    expect(zip.text(`relatorios/relatorio-2026-11-${seeded.reportUlid}.pdf`)).toBe(
      '%PDF-1.7 padaria',
    );
    expect(zip.names.filter((name) => name.startsWith('miniaturas/'))).toHaveLength(2);
    expect(zip.names.filter((name) => name.startsWith('relatorios/'))).toHaveLength(1);

    // cliente.json: colunas cruas do cliente (sem o caminho da logo), datas ISO UTC.
    const cliente = zip.json<Record<string, unknown>>('cliente.json');
    expect(cliente.name).toBe('Padaria Central');
    expect(cliente.ulid).toBe(seeded.client.ulid);
    expect(cliente).not.toHaveProperty('logo_path');
    expect(cliente.created_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+00:00$/);
    expect(zip.json<Record<string, unknown>>('configuracoes.json').brand_guidelines).toBe(
      'Tom acolhedor.',
    );

    // pessoas.json: vinculados (agência e portal), com o papel no cliente.
    const pessoas = zip.json<Array<Record<string, unknown>>>('pessoas.json');
    expect(pessoas.find((p) => p.papel_no_cliente === 'client_admin')).toMatchObject({
      nome: 'Aprovadora Exclusiva',
      email: seeded.exclusivePortalUser.email,
      tipo: 'client',
      ativo: true,
    });
    expect(Object.keys(pessoas[0] ?? {}).sort()).toEqual(
      ['ativo', 'criado_em', 'email', 'nome', 'papel_no_cliente', 'tipo'].sort(),
    );

    // posts.json: inclusive o excluído, com os filhos; comentário interno e excluído entram.
    const postsJson = zip.json<Array<Record<string, unknown>>>('posts.json');
    expect(postsJson.map((p) => p.caption)).toEqual(['Post exportado', 'Post na lixeira']);
    const post = postsJson[0] ?? {};
    for (const key of [
      'versoes',
      'midias',
      'aprovacoes',
      'links_de_aprovacao',
      'comentarios',
      'metricas',
      'log_de_publicacao',
    ]) {
      expect(Array.isArray(post[key]), key).toBe(true);
    }
    // Filhos na ordem das relações do `Post` do Laravel (CLIENTES-287): comentários pela data, do
    // mais recente (`latest()`, não pelo id), versões e aprovações da mais nova, registro técnico
    // por id decrescente.
    expect((post.comentarios as Array<{ body: string }>).map((c) => c.body)).toEqual([
      'Comentário apagado',
      'Comentário do cliente',
      'Nota interna da equipe',
    ]);
    expect((post.versoes as Array<{ version: number }>).map((v) => v.version)).toEqual([2, 1]);
    expect((post.aprovacoes as Array<{ post_version: number }>).map((a) => a.post_version)).toEqual(
      [2, 1],
    );
    expect((post.log_de_publicacao as Array<{ stage: string }>).map((l) => l.stage)).toEqual([
      'publish',
      'container',
    ]);
    expect(post).not.toHaveProperty('lock_version');
    expect((post.links_de_aprovacao as Array<Record<string, unknown>>)[0]).not.toHaveProperty(
      'token',
    );
    expect((post.metricas as Array<Record<string, unknown>>)[0]).not.toHaveProperty('raw');
    expect((post.versoes as Array<Record<string, unknown>>)[1]?.snapshot).toEqual({
      caption: 'Post exportado',
    });

    // contas e nuvem sem tokens; mídia sem caminhos do disco, com a da lixeira.
    const contas = zip.json<Array<Record<string, unknown>>>('contas_sociais.json');
    expect(contas.map((c) => c.username)).toEqual(['padaria_oficial']);
    expect(contas[0]).not.toHaveProperty('access_token');
    expect(contas[0]).not.toHaveProperty('refresh_token');
    expect(contas[0]?.scopes).toEqual([
      'instagram_business_basic',
      'instagram_business_content_publish',
      'instagram_business_manage_comments',
      'instagram_business_manage_insights',
    ]);
    const nuvem = zip.json<Array<Record<string, unknown>>>('conexoes_nuvem.json');
    expect(nuvem[0]?.account_email).toBe('drive-da-padaria@exemplo.test');
    expect(nuvem[0]).not.toHaveProperty('access_token');
    const midias = zip.json<Array<Record<string, unknown>>>('midias.json');
    expect(midias.map((m) => m.ulid).sort()).toEqual(
      [seeded.asset.ulid, seeded.deletedAsset.ulid, seeded.cloudAsset.ulid].sort(),
    );
    for (const column of [
      'local_path',
      'local_thumb_path',
      'local_preview_path',
      'public_temp_path',
    ]) {
      expect(midias[0]).not.toHaveProperty(column);
    }
    const relatorios = zip.json<Array<Record<string, unknown>>>('relatorios.json');
    expect(relatorios).toEqual([
      expect.objectContaining({
        ulid: seeded.reportUlid,
        period_start: '2026-11-01',
        arquivo: `relatorios/relatorio-2026-11-${seeded.reportUlid}.pdf`,
      }),
    ]);
    expect(relatorios[0]).not.toHaveProperty('path');
    // Só as métricas das contas não excluídas (a da conta_excluida, 777 seguidores, fica de fora).
    const metricas = zip.json<Array<Record<string, unknown>>>('metricas_da_conta.json');
    expect(metricas).toEqual([expect.objectContaining({ date: '2026-11-30', followers: 1000 })]);

    // Os excluídos (soft delete) ficam de fora, como o Laravel (CLIENTES-030, CLIENTES-290).
    const names = (file: string, key: string) =>
      zip.json<Array<Record<string, unknown>>>(file).map((row) => row[key]);
    expect(names('campanhas.json', 'name')).toEqual(['Campanha de verão']);
    expect(names('tarefas.json', 'title')).toEqual(['Tarefa da padaria']);
    expect(names('briefings.json', 'title')).toEqual(['Briefing de dezembro']);
    expect(names('eventos_de_agenda.json', 'title')).toEqual(['Inauguração']);
    expect(names('pessoas.json', 'nome')).not.toContain('Criadora Desligada');
    expect(names('pessoas.json', 'nome')).toHaveLength(4);
    expect(metricas[0]).not.toHaveProperty('raw');

    // auditoria.json: o cliente e os registros dele (post, conta, nuvem), com `alvo` do Laravel.
    const auditoria = zip.json<Array<Record<string, unknown>>>('auditoria.json');
    const alvos = auditoria.map((a) => a.alvo);
    expect(alvos).toContain(`Client#${seeded.client.id}`);
    expect(alvos).toContain(`Post#${seeded.post.id}`);
    expect(
      auditoria.find(
        (a) => a.evento === 'consent' && String(a.alvo).startsWith('CloudConnection#'),
      ),
    ).toMatchObject({ propriedades: { account_email: 'drive-da-padaria@exemplo.test' } });
    expect(Object.keys(auditoria[0] ?? {}).sort()).toEqual(
      ['alvo', 'descricao', 'evento', 'por', 'propriedades', 'quando'].sort(),
    );
    // A auditoria do usuário (pessoa) não entra.
    expect(alvos).not.toContain(`User#${seeded.exclusivePortalUser.id}`);
    // A própria exportação já está lá (gravada antes do primeiro byte; divergência de CLIENTES-289).
    expect(auditoria.find((a) => a.evento === 'export')).toMatchObject({
      alvo: `Client#${seeded.client.id}`,
      por: seeded.gestor.id,
      propriedades: { arquivo: filename },
    });

    // Extras: comentário do briefing, link de lote sem hash, convite sem hash.
    expect(
      zip.json<Array<{ body: string }>>('comentarios_de_briefings.json').map((c) => c.body),
    ).toEqual(['Comentário no briefing']);
    expect(
      zip.json<Array<Record<string, unknown>>>('links_de_aprovacao_em_lote.json')[0],
    ).not.toHaveProperty('token');
    expect(zip.json<Array<Record<string, unknown>>>('convites.json')[0]).toMatchObject({
      email: 'convidada-da-padaria@exemplo.test',
    });
    expect(zip.json<Array<Record<string, unknown>>>('convites.json')[0]).not.toHaveProperty(
      'token',
    );

    // LEIA-ME: o texto do Laravel, com o nome da agência.
    const readme = zip.text('LEIA-ME.txt').split('\n');
    expect(readme[0]).toMatch(
      /^Exportação de dados do cliente "Padaria Central" — \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} \(UTC\)$/,
    );
    expect(readme.slice(1, 6)).toEqual([
      '',
      'Cada arquivo .json corresponde a uma tabela do sistema. Datas estão em UTC.',
      'Tokens de acesso a redes sociais e nuvens, senhas e hashes de links não são exportados.',
      'A pasta miniaturas/ traz as miniaturas dos arquivos da biblioteca; os originais',
      'vindos de Google Drive/OneDrive continuam na nuvem do cliente.',
    ]);
    expect(readme.at(-1)).toMatch(/^Gerado por .+\.$/);

    // JSON indentado com 4 espaços, sem escapar Unicode nem barras.
    expect(zip.text('cliente.json')).toContain('\n    "name": "Padaria Central"');
    expect(zip.text('conexoes_nuvem.json')).toContain('https://www.googleapis.com/auth/drive.file');

    // Auditoria "export" com o nome do arquivo e quem exportou.
    const [audit] = await getDb()
      .select()
      .from(activityLog)
      .where(and(eq(activityLog.event, 'export'), eq(activityLog.subjectId, seeded.client.id)));
    expect(audit).toMatchObject({
      logName: 'Client',
      description: 'Dados do cliente exportados (LGPD)',
      subjectType: 'client',
      causerId: seeded.gestor.id,
      properties: { arquivo: filename },
    });
    expect(activeExportCount()).toBe(0);
  });

  it('nenhum segredo no zip: tokens das contas e da nuvem (nem cifrados), hashes dos links e do convite, raw das métricas, endereço e chaves do push, e caminhos do disco; nada de outro cliente (CLIENTES-026, APROVACAO-212, METRICAS-272)', async () => {
    const seeded = await seedClientWithEverything(storage.root());
    await signIn(seeded.owner.id);
    const zip = await zipOf(await exportRequest(seeded.client.ulid));
    const everything = zip.allText();
    for (const secret of seeded.secrets) {
      expect(everything, `segredo no zip: ${secret.slice(0, 12)}…`).not.toContain(secret);
    }
    // Cifrados também não: o valor gravado no banco não aparece.
    const [row] = await getDb()
      .execute<{ access_token: string }>(
        sql`select access_token from social_accounts where client_id = ${seeded.client.id}`,
      )
      .then((result) => result.rows);
    expect(everything).not.toContain(row?.access_token ?? 'x');
    // Nenhuma coluna de segredo sai (a chave `access_token` dentro do log de publicação fica, com o
    // valor mascarado, como o PublishLogger gravou).
    expect(everything).not.toContain('"refresh_token"');
    expect(everything).not.toContain('"raw"');
    expect(everything).not.toContain('"p256dh"');
    // Tenancy: legenda, miniatura e PDF do outro cliente ficam fora.
    expect(everything).not.toContain(seeded.otherCaption);
    expect(everything).not.toContain('MINIATURA-DO-OUTRO');
    expect(everything).not.toContain('%PDF-outro');
    expect(zip.has(`miniaturas/${seeded.otherAsset.ulid}.webp`)).toBe(false);
    expect(everything).not.toContain('Outro Cliente Secreto');
  });

  it('autorização como o Laravel: criador 403, gestor de outro cliente 403, usuário do portal 403; cliente arquivado ou inexistente 404; sem sessão 401 (JSON); outra origem 403 — sem auditoria nem zip (CLIENTES-126, AUTH-282)', async () => {
    const client = await createClient({ name: 'Cliente Protegido' });
    const otherClient = await createClient();
    const creator = await createUser({ role: RoleName.Criador, clients: [client] });
    const otherGestor = await createUser({ role: RoleName.Gestor, clients: [otherClient] });
    const portal = await createUser({ role: RoleName.ClientAdmin, clients: [client] });
    const owner = await createUser({ role: RoleName.Owner });

    for (const user of [creator, otherGestor, portal]) {
      resetFakeRequest();
      await signIn(user.id);
      const response = await exportRequest(client.ulid, { accept: 'application/json' });
      expect(response.status, `usuário ${user.role}`).toBe(403);
      expect((await response.json()) as { message: string }).toHaveProperty('message');
    }
    resetFakeRequest();
    await signIn(owner.id);
    // Sem JavaScript: a página de erro em pt-BR, com o link de volta.
    const html = await exportRequest('01J0000000000000000000NADA');
    expect(html.status).toBe(404);
    expect(html.headers.get('content-type')).toContain('text/html');
    expect(await html.text()).toContain('Ir para Clientes');
    await getDb()
      .update(clients)
      .set({ deletedAt: new Date() })
      .where(eq(clients.id, otherClient.id));
    expect((await exportRequest(otherClient.ulid, { accept: 'application/json' })).status).toBe(
      404,
    );
    expect((await exportRequest(client.ulid, { origin: 'https://malicioso.example' })).status).toBe(
      403,
    );
    resetFakeRequest();
    const anonymous = await exportRequest(client.ulid, { accept: 'application/json' });
    expect(anonymous.status).toBe(401);
    const exports = await getDb().select().from(activityLog).where(eq(activityLog.event, 'export'));
    expect(exports).toEqual([]);
  });

  it('limite contra abuso: a 6ª exportação em 10 minutos recebe 429 com o que fazer; a recusa por "outras exportações sendo geradas" não gasta vaga; quem só abre e cancela o download devolve a conexão (CLIENTES-303)', async () => {
    const client = await createClient({ name: 'Limite' });
    const owner = await createUser({ role: RoleName.Owner });
    // Vagas presas até a resposta ser lida ou cancelada (ver seedIncompressibleThumbs).
    await seedIncompressibleThumbs(client, 'limite');
    await signIn(owner.id);
    // Três abertas e não lidas ocupam as vagas do processo (EXPORT_MAX_CONCURRENT).
    const slots = await holdAllExportSlots(client.ulid);
    try {
      // Recusadas por ocupação: não contam no limite por pessoa (antes, cada uma gastava uma das 5).
      for (let i = 0; i < 3; i++) {
        const busy = await exportRequest(client.ulid, { accept: 'application/json' });
        expect(busy.status).toBe(429);
        expect(((await busy.json()) as { message: string }).message).toBe(
          'Há outras exportações sendo geradas agora. Aguarde um ou dois minutos e exporte de novo.',
        );
      }
    } finally {
      await slots.close();
    }
    // Restam 2 das 5: a 4ª e a 5ª saem; a 6ª é barrada pelo limite por pessoa.
    for (let i = 0; i < 2; i++) {
      const response = await exportRequest(client.ulid);
      expect(response.status).toBe(200);
      await response.body?.cancel();
    }
    const limited = await exportRequest(client.ulid, { accept: 'application/json' });
    expect(limited.status).toBe(429);
    expect(((await limited.json()) as { message: string }).message).toMatch(
      /^Muitas exportações em pouco tempo\. Aguarde \d+ minutos? e exporte de novo\.$/,
    );
    await vi.waitFor(() => expect(activeExportCount()).toBe(0));
  });

  it('download nativo (Fase E): a pré-checagem do botão responde 204 sem consumir nada (nem vaga, nem limite, nem auditoria) e recusa como a exportação — 429 do limite e da ocupação, 403, 404 e 401 em JSON; o envio do formulário devolve o valor da página no cookie curto do download começado', async () => {
    const client = await createClient({ name: 'Download Nativo' });
    const owner = await createUser({ role: RoleName.Owner });
    const creator = await createUser({ role: RoleName.Criador, clients: [client] });
    await signIn(owner.id);

    // Passou: 204, e nada foi gasto.
    for (let i = 0; i < 7; i++) {
      const ok = await precheckRequest(client.ulid);
      expect(ok.status).toBe(204);
      expect(ok.headers.get('cache-control')).toBe('no-store');
    }
    expect(activeExportCount()).toBe(0);
    expect((await inspectRateLimit(RATE_LIMITS.clientExport, `user:${owner.id}`)).attempts).toBe(0);
    expect(await getDb().select().from(activityLog).where(eq(activityLog.event, 'export'))).toEqual(
      [],
    );

    // O envio do formulário com o valor da página: o .zip, e o cookie curto com o mesmo valor no
    // nome (um por envio: duas abas exportando juntas não apagam o aviso uma da outra).
    const nonce = 'pagina_Ab-12_cd34EF56';
    const real = await exportRequest(client.ulid, { nonce });
    expect(real.status).toBe(200);
    expect(real.headers.get('content-type')).toBe('application/zip');
    const cookie = real.headers.get('set-cookie') ?? '';
    expect(exportStartedCookieName(nonce)).toBe(`${EXPORT_STARTED_COOKIE}_${nonce}`);
    expect(cookie).toMatch(new RegExp(`^${exportStartedCookieName(nonce)}=1;`));
    expect(cookie).toMatch(/Path=\//);
    expect(cookie).toMatch(/Max-Age=120/);
    expect(cookie).toMatch(/SameSite=Lax/);
    expect(cookie).not.toMatch(/HttpOnly/i);
    expect((await zipOf(real)).has('cliente.json')).toBe(true);
    // Valor fora do formato (o que voltaria no cabeçalho): ignorado, sem cookie.
    const odd = await exportRequest(client.ulid, { nonce: 'x; Path=/; HttpOnly' });
    expect(odd.status).toBe(200);
    expect(odd.headers.get('set-cookie')).toBeNull();
    await odd.body?.cancel();
    await vi.waitFor(() => expect(activeExportCount()).toBe(0));

    // Limite por pessoa esgotado (2 usadas acima + 3): a pré-checagem recusa com o que fazer.
    for (let i = 0; i < 3; i++) {
      const response = await exportRequest(client.ulid);
      expect(response.status).toBe(200);
      await response.body?.cancel();
    }
    await vi.waitFor(() => expect(activeExportCount()).toBe(0));
    const limited = await precheckRequest(client.ulid);
    expect(limited.status).toBe(429);
    expect(((await limited.json()) as { message: string }).message).toMatch(
      /^Muitas exportações em pouco tempo\. Aguarde \d+ minutos? e exporte de novo\.$/,
    );
    expect(limited.headers.get('retry-after')).toMatch(/^\d+$/);

    // Ocupação do processo (outra pessoa, com vaga no limite): 429 sem gastar. As vagas presas
    // num cliente com miniaturas grandes (ver seedIncompressibleThumbs).
    const heavy = await createClient({ name: 'Ocupação Nativa' });
    await seedIncompressibleThumbs(heavy, 'nativo');
    const other = await createUser({ role: RoleName.Admin });
    resetFakeRequest();
    await signIn(other.id);
    const slots = await holdAllExportSlots(heavy.ulid);
    try {
      const busy = await precheckRequest(heavy.ulid);
      expect(busy.status).toBe(429);
      expect(((await busy.json()) as { message: string }).message).toBe(
        'Há outras exportações sendo geradas agora. Aguarde um ou dois minutos e exporte de novo.',
      );
    } finally {
      await slots.close();
    }

    // Permissão, cliente e sessão: as mesmas recusas, em JSON.
    resetFakeRequest();
    await signIn(creator.id);
    expect((await precheckRequest(client.ulid)).status).toBe(403);
    resetFakeRequest();
    await signIn(owner.id);
    expect((await precheckRequest('01J0000000000000000000NADA')).status).toBe(404);
    resetFakeRequest();
    const anonymous = await precheckRequest(client.ulid);
    expect(anonymous.status).toBe(401);
    expect(anonymous.headers.get('content-type')).toContain('application/json');
  });

  it('o corpo do envio só é lido depois da autorização e com teto (Fase E, §30): quem não pode exportar recebe 403 sem que o servidor leia o que mandou; Content-Length acima do teto ou envio em partes que passa dele recebe 413 sem ler o resto, sem auditoria, vaga nem limite gasto', async () => {
    const client = await createClient({ name: 'Corpo Grande' });
    const creator = await createUser({ role: RoleName.Criador, clients: [client] });
    const owner = await createUser({ role: RoleName.Owner });
    const TOTAL = 64 * 1024 * 1024;

    // Criador (sem `update` no cliente) manda 64 MB em partes: 403, e o corpo não foi lido.
    await signIn(creator.id);
    const fromCreator = countingBody(TOTAL);
    const denied = await rawExportRequest(client.ulid, fromCreator.stream);
    expect(denied.status).toBe(403);
    expect(fromCreator.pulled()).toBeLessThan(1024 * 1024);

    // Quem pode exportar, com Content-Length acima do teto: 413 sem ler nada.
    resetFakeRequest();
    await signIn(owner.id);
    const declared = countingBody(TOTAL);
    const tooLargeDeclared = await rawExportRequest(client.ulid, declared.stream, {
      'content-length': String(EXPORT_FORM_MAX_BYTES + 1),
    });
    expect(tooLargeDeclared.status).toBe(413);
    expect(declared.pulled()).toBeLessThan(1024 * 1024);

    // Em partes, sem Content-Length: para de ler assim que passa do teto. A página diz o que
    // aconteceu e o que fazer, com o link de volta ao cliente.
    const chunked = countingBody(TOTAL);
    const tooLarge = await rawExportRequest(client.ulid, chunked.stream);
    expect(tooLarge.status).toBe(413);
    expect(chunked.pulled()).toBeLessThan(1024 * 1024);
    const page = await tooLarge.text();
    expect(page).toContain(LGPD_MESSAGES.exportTooLarge);
    expect(page).toContain(escapeHtmlText(LGPD_MESSAGES.exportTooLargeTodo));
    expect(page).toContain(`/painel/clientes/${client.ulid}`);

    // Nada foi gasto nem registrado.
    expect(activeExportCount()).toBe(0);
    expect((await inspectRateLimit(RATE_LIMITS.clientExport, `user:${owner.id}`)).attempts).toBe(0);
    expect(await getDb().select().from(activityLog).where(eq(activityLog.event, 'export'))).toEqual(
      [],
    );

    // O formulário de verdade (só o valor da página) continua cabendo no teto.
    const nonce = 'pagina_Ab-12_cd34EF56';
    const ok = await exportRequest(client.ulid, { nonce });
    expect(ok.status).toBe(200);
    expect(ok.headers.get('set-cookie') ?? '').toContain(`${exportStartedCookieName(nonce)}=1;`);
    await ok.body?.cancel();
    await vi.waitFor(() => expect(activeExportCount()).toBe(0));
  });

  it('a página do 429 da exportação (sem JavaScript, ou a corrida da pré-checagem com o limite) diz o que fazer com o tempo de espera da própria mensagem, não o "Aguarde um minuto" do 429 genérico (Fase E, §30)', async () => {
    const client = await createClient({ name: 'Limite na Página' });
    const owner = await createUser({ role: RoleName.Owner });
    await signIn(owner.id);
    for (let i = 0; i < 5; i++) {
      const response = await exportRequest(client.ulid);
      expect(response.status).toBe(200);
      await response.body?.cancel();
    }
    await vi.waitFor(() => expect(activeExportCount()).toBe(0));
    const limited = await exportRequest(client.ulid, { nonce: 'pagina_Ab-12_cd34EF56' });
    expect(limited.status).toBe(429);
    expect(limited.headers.get('content-type')).toContain('text/html');
    const html = await limited.text();
    expect(html).toMatch(
      /Muitas exportações em pouco tempo\. Aguarde \d+ minutos? e exporte de novo\./,
    );
    expect(html).toContain(escapeHtmlText(LGPD_MESSAGES.exportWaitTodo));
    expect(html).not.toContain(ERROR_CONTENT[429].whatToDo);
    expect(html).toContain(`/painel/clientes/${client.ulid}`);

    // Ocupação do processo (outra pessoa): a mesma página, com o tempo da mensagem dela. As vagas
    // presas num cliente com miniaturas grandes (ver seedIncompressibleThumbs).
    const heavy = await createClient({ name: 'Ocupação na Página' });
    await seedIncompressibleThumbs(heavy, 'pagina');
    const other = await createUser({ role: RoleName.Admin });
    resetFakeRequest();
    await signIn(other.id);
    const slots = await holdAllExportSlots(heavy.ulid);
    try {
      const busy = await exportRequest(heavy.ulid);
      expect(busy.status).toBe(429);
      const busyHtml = await busy.text();
      expect(busyHtml).toContain(LGPD_MESSAGES.exportBusy);
      expect(busyHtml).toContain(escapeHtmlText(LGPD_MESSAGES.exportWaitTodo));
      expect(busyHtml).not.toContain(ERROR_CONTENT[429].whatToDo);
    } finally {
      await slots.close();
    }
  });

  it('em stream: com muitas mídias, o zip só lê as próximas miniaturas quando as anteriores saíram; fechar a aba no meio aborta o zip, desfaz a transação e devolve a conexão', async () => {
    const client = await createClient({ name: 'Muitas Mídias' });
    const owner = await createUser({ role: RoleName.Owner });
    const total = 450;
    const rows = [];
    for (let i = 0; i < total; i++) {
      rows.push({
        clientId: client.id,
        filename: `foto-${i}.jpg`,
        mimeType: 'image/jpeg',
        localThumbPath: `clients/${client.id}/derivados/t-${i}.webp`,
      });
    }
    await getDb().insert(mediaAssets).values(rows);
    // Miniaturas que não comprimem (aleatórias): 450 × 64 KB ≈ 28 MB de saída.
    const { randomBytes } = await import('node:crypto');
    await mkdir(path.join(storage.root(), `clients/${client.id}/derivados`), { recursive: true });
    for (let i = 0; i < total; i++) {
      await writeFile(
        path.join(storage.root(), `clients/${client.id}/derivados/t-${i}.webp`),
        randomBytes(64 * 1024),
      );
    }
    const opened = vi.spyOn(localStorage, 'openForRead');
    await signIn(owner.id);
    const response = await exportRequest(client.ulid);
    const reader = response.body?.getReader();
    if (reader === undefined) throw new Error('sem corpo');
    let received = 0;
    while (received < 2 * 1024 * 1024) {
      const { value, done } = await reader.read();
      if (done) break;
      received += value.byteLength;
    }
    // Ninguém lê mais: o zip para de pedir arquivos (contrapressão).
    await new Promise((resolve) => setTimeout(resolve, 300));
    const openedWhilePaused = opened.mock.calls.length;
    expect(openedWhilePaused).toBeGreaterThan(0);
    expect(openedWhilePaused).toBeLessThan(total / 2);
    await reader.cancel();
    await vi.waitFor(() => expect(activeExportCount()).toBe(0));
    await vi.waitFor(async () => {
      const idle = await getDb().execute(
        sql`select 1 from pg_stat_activity where datname = current_database() and state like 'idle in transaction%'`,
      );
      expect(idle.rows).toHaveLength(0);
    });
  });

  it('aba fechada no meio do download, num servidor HTTP de verdade com o mesmo encanamento do Next (pipeToNodeResponse): nenhuma exceção solta no processo, a transação desfeita e a conexão devolvida; três vezes seguidas', async () => {
    const client = await createClient({ name: 'Aba Fechada' });
    const owner = await createUser({ role: RoleName.Owner });
    const total = 160;
    const { randomBytes } = await import('node:crypto');
    const folder = `clients/${client.id}/derivados`;
    await mkdir(path.join(storage.root(), folder), { recursive: true });
    const rows = [];
    for (let i = 0; i < total; i++) {
      rows.push({
        clientId: client.id,
        filename: `foto-${i}.jpg`,
        mimeType: 'image/jpeg',
        localThumbPath: `${folder}/t-${i}.webp`,
      });
      // Miniaturas que não comprimem: 160 × 128 KB ≈ 20 MB de saída.
      await writeFile(path.join(storage.root(), `${folder}/t-${i}.webp`), randomBytes(128 * 1024));
    }
    await getDb().insert(mediaAssets).values(rows);
    await signIn(owner.id);

    const { pipeToNodeResponse } = await import('next/dist/server/pipe-readable');
    const http = await import('node:http');
    const loose: unknown[] = [];
    const onLoose = (error: unknown) => loose.push(error);
    process.on('uncaughtException', onLoose);
    process.on('unhandledRejection', onLoose);
    const server = http.createServer((_req, res) => {
      void (async () => {
        const response = await exportRequest(client.ulid);
        res.writeHead(response.status, Object.fromEntries(response.headers));
        if (response.body) await pipeToNodeResponse(response.body, res);
        else res.end();
      })();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;
    try {
      for (let round = 0; round < 3; round++) {
        await new Promise<void>((resolve, reject) => {
          const request = http.request({ port, host: '127.0.0.1', method: 'POST', path: '/' });
          request.on('error', () => resolve());
          request.on('response', (incoming) => {
            let received = 0;
            incoming.on('error', () => undefined);
            incoming.on('data', (chunk: Buffer) => {
              received += chunk.byteLength;
              if (received >= 2 * 1024 * 1024 && !incoming.isPaused()) {
                // A pessoa para de ler (o servidor enche o buffer e espera), e a aba fecha.
                incoming.pause();
                setTimeout(() => {
                  request.destroy();
                  resolve();
                }, 400);
              }
            });
            incoming.on('end', () => reject(new Error('o zip terminou antes de a aba fechar')));
          });
          request.end();
        });
        await vi.waitFor(() => expect(activeExportCount()).toBe(0), { timeout: 10_000 });
      }
      // Dá tempo para um `data` atrasado (agendado antes do cancelamento) aparecer.
      for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
      expect(loose.map((error) => String(error))).toEqual([]);
      await vi.waitFor(async () => {
        const idle = await getDb().execute(
          sql`select 1 from pg_stat_activity where datname = current_database() and state like 'idle in transaction%'`,
        );
        expect(idle.rows).toHaveLength(0);
      });
    } finally {
      process.off('uncaughtException', onLoose);
      process.off('unhandledRejection', onLoose);
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('exportação durante a exclusão definitiva: a exclusão não espera o zip; o zip termina sem erro com a fotografia dos JSON (de antes da exclusão, mesmo os gerados depois dela) e sem os arquivos que ela já apagou (miniaturas e PDF); nada fica do cliente no banco nem no disco', async () => {
    const seeded = await seedClientWithEverything(storage.root());
    await signIn(seeded.gestor.id);
    const { eraseClient } = await import('@/server/modules/lgpd/erase');
    const original = ZipArchive.prototype.append;
    let erased = false;
    // Encadeado no zip (sem relógio): logo depois de posts.json sair, na hora de acrescentar a
    // entrada seguinte (campanhas.json, ainda não lida do banco), a exclusão roda inteira (banco e
    // arquivos). Os JSON seguintes só saem certos porque a leitura é uma fotografia
    // REPEATABLE READ: em READ COMMITTED eles viriam vazios.
    vi.spyOn(ZipArchive.prototype, 'append').mockImplementation(function (
      this: ZipArchive,
      source: Parameters<ZipArchive['append']>[0],
      entry: Parameters<ZipArchive['append']>[1],
    ) {
      if (!erased && entry?.name === 'campanhas.json') {
        erased = true;
        void eraseClient(seeded.client.id, { causerId: seeded.owner.id }).then(
          () => original.call(this, source, entry),
          (error: unknown) => this.destroy(error as Error),
        );
        return this;
      }
      return original.call(this, source, entry);
    });
    const response = await exportRequest(seeded.client.ulid);
    expect(response.status).toBe(200);
    const zip = await zipOf(response);

    expect(erased).toBe(true);
    // A fotografia: os JSON saem completos, como estavam quando a exportação começou — inclusive
    // os gerados depois da exclusão.
    expect(zip.has('LEIA-ME.txt')).toBe(true);
    // 29 do Laravel e da Fase 2 + 11 do comercial (passo C9) + 7 do financeiro (passo F4-9: o
    // gestor não vê as notas fiscais, sem financeiro_notas.json).
    expect(zip.names.filter((name) => name.endsWith('.json'))).toHaveLength(47);
    expect(zip.json<Array<{ caption: string }>>('posts.json').map((p) => p.caption)).toEqual([
      'Post exportado',
      'Post na lixeira',
    ]);
    expect(zip.json<unknown[]>('campanhas.json').length).toBeGreaterThan(0);
    expect(zip.json<unknown[]>('midias.json').length).toBeGreaterThan(0);
    expect(zip.json<unknown[]>('relatorios.json').length).toBeGreaterThan(0);
    expect(zip.json<unknown[]>('auditoria.json').length).toBeGreaterThan(0);
    // Os arquivos que a exclusão apagou ficam de fora, sem erro; o relatorios.json, escrito
    // depois que o PDF saiu do disco, não cita entrada que o zip não tem (arquivo null).
    expect(zip.names.filter((name) => name.startsWith('miniaturas/'))).toEqual([]);
    expect(zip.names.filter((name) => name.startsWith('relatorios/'))).toEqual([]);
    expect(
      zip.json<Array<{ arquivo: string | null }>>('relatorios.json').map((r) => r.arquivo),
    ).toEqual([null]);
    // E a exclusão aconteceu de fato: nada do cliente no banco (nem a auditoria "export") nem
    // no disco.
    expect(await getDb().select().from(clients).where(eq(clients.id, seeded.client.id))).toEqual(
      [],
    );
    expect(await getDb().select().from(activityLog).where(eq(activityLog.event, 'export'))).toEqual(
      [],
    );
    for (const relative of Object.values(seeded.files)) {
      await expect(localStorage.stat(relative), relative).resolves.toBeNull();
    }
    await vi.waitFor(() => expect(activeExportCount()).toBe(0));
  });

  it('o zip inteiro com muitas mídias e um PDF grande sai completo, sem segurar o arquivo todo (cada entrada lida em partes)', async () => {
    const client = await createClient({ name: 'Arquivo Grande' });
    const owner = await createUser({ role: RoleName.Owner });
    const { randomBytes, createHash } = await import('node:crypto');
    const big = randomBytes(24 * 1024 * 1024);
    const pdfPath = `clients/${client.id}/relatorios/2026-10-grande.pdf`;
    await mkdir(path.join(storage.root(), path.dirname(pdfPath)), { recursive: true });
    await writeFile(path.join(storage.root(), pdfPath), big);
    const [report] = await getDb()
      .insert(reports)
      .values({
        clientId: client.id,
        periodStart: '2026-10-01',
        periodEnd: '2026-10-31',
        path: pdfPath,
        generatedAt: new Date('2026-11-01T09:00:00Z'),
      })
      .returning();
    for (let i = 0; i < 30; i++) {
      await createMediaAsset({ clientId: client.id });
    }
    await signIn(owner.id);
    const zip = await zipOf(await exportRequest(client.ulid));
    const pdf = zip.read(`relatorios/relatorio-2026-10-${report?.ulid}.pdf`);
    expect(createHash('sha256').update(pdf).digest('hex')).toBe(
      createHash('sha256').update(big).digest('hex'),
    );
    expect(zip.json<unknown[]>('midias.json')).toHaveLength(30);
  });

  it('miniatura que é link simbólico para fora do armazenamento fica de fora (sem seguir o link)', async () => {
    const client = await createClient({ name: 'Link Simbólico' });
    const owner = await createUser({ role: RoleName.Owner });
    const outside = path.join(storage.root(), '..', `fora-${client.id}.txt`);
    await writeFile(outside, 'CONTEUDO-DE-FORA-DO-STORAGE');
    const asset = await createMediaAsset({ clientId: client.id });
    const thumb = `clients/${client.id}/derivados/${asset.ulid}-thumb.webp`;
    await mkdir(path.join(storage.root(), path.dirname(thumb)), { recursive: true });
    await symlink(outside, path.join(storage.root(), thumb));
    await getDb()
      .update(mediaAssets)
      .set({ localThumbPath: thumb })
      .where(eq(mediaAssets.id, asset.id));
    await signIn(owner.id);
    const zip = await zipOf(await exportRequest(client.ulid));
    expect(zip.has(`miniaturas/${asset.ulid}.webp`)).toBe(false);
    expect(zip.allText()).not.toContain('CONTEUDO-DE-FORA-DO-STORAGE');
    // Cliente sem configuração salva: `configuracoes.json` é `null`, como no Laravel (CLIENTES-027).
    expect(zip.json('configuracoes.json')).toBeNull();
  });

  it('o banco recusa antes do primeiro byte: 503 com o que fazer (JSON para o botão, página em pt-BR sem JavaScript), sem zip; aberta pela barra de endereços (GET), volta para a página do cliente (CLIENTES-097, CLIENTES-114, TELAS-403)', async () => {
    const client = await createClient({ name: 'Banco Recusa' });
    const owner = await createUser({ role: RoleName.Owner });
    await signIn(owner.id);
    const pool = getPool();
    await pool.query(`create or replace function zz_recusa_auditoria() returns trigger language plpgsql as $$
      begin raise exception 'auditoria recusada no teste'; end; $$`);
    await pool.query(
      'create trigger zz_recusa_auditoria before insert on activity_log for each row execute function zz_recusa_auditoria()',
    );
    try {
      const json = await exportRequest(client.ulid, { accept: 'application/json' });
      expect(json.status).toBe(503);
      expect(json.headers.get('content-type')).toContain('application/json');
      expect(await json.json()).toEqual({
        message:
          'Não foi possível começar a exportação agora (o banco ou a fila do servidor não respondeu). Aguarde alguns instantes e tente de novo; se continuar, avise o responsável pelo servidor.',
      });
      const page = await exportRequest(client.ulid);
      expect(page.status).toBe(503);
      expect(page.headers.get('content-type')).toContain('text/html');
      const html = await page.text();
      expect(html).toContain('Não foi possível começar a exportação agora');
      // Título e "O que fazer" próprios da exportação, não os da página de manutenção do
      // Caddy (que fala em atualização e em posts na fila; CLIENTES-114).
      expect(html).toContain(`<h1>${LGPD_MESSAGES.exportUnavailableTitle}</h1>`);
      expect(html).toContain(escapeHtmlText(LGPD_MESSAGES.exportUnavailableTodo));
      expect(html).not.toContain(ERROR_CONTENT[503].title);
      expect(html).not.toContain('Posts agendados');
      expect(activeExportCount()).toBe(0);
    } finally {
      await pool.query('drop trigger if exists zz_recusa_auditoria on activity_log');
      await pool.query('drop function if exists zz_recusa_auditoria()');
    }

    const viaGet = await exportRouteGet(
      new Request(`${ORIGIN}/painel/clientes/${client.ulid}/exportar-dados`),
      { params: Promise.resolve({ ulid: client.ulid }) },
    );
    expect(viaGet.status).toBe(303);
    expect(viaGet.headers.get('location')).toBe(`/painel/clientes/${client.ulid}`);
    expect(await getDb().select().from(activityLog).where(eq(activityLog.event, 'export'))).toEqual(
      [],
    );
  });
});
