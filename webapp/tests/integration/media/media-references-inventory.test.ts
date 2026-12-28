import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { getDb } from '@/server/db/client';

/**
 * Inventário das FKs para `media_assets` (ESPEC-FASE-5, A.9 e A.10 item 16, trilha G2; revisão
 * SEG-03). O núcleo de apagar fotos de galeria (`mediaStillReferenced` em
 * `src/server/modules/galleries/retention.ts`) só deixa de apagar a mídia que ainda é usada em peça:
 * `post_media` de post não excluído e `gallery_items` de outra galeria não limpa. Toda outra coluna
 * que aponta para `media_assets` precisa estar classificada aqui de propósito: se uma trilha criar
 * FK nova sem decidir se ela segura o apagamento, este teste falha e diz qual coluna é.
 */

type Classification =
  /** Conferida por `mediaStillReferenced`: a mídia fica no servidor. */
  | 'segura'
  /** Não segura: a referência sobrevive sem o arquivo (texto fixo na tela, prova sem a mídia). */
  | 'nao_segura'
  /** É a própria galeria que está sendo limpa (itens dela). */
  | 'propria_galeria';

const MEDIA_REFERENCES: Record<string, Classification> = {
  // Uso em peça: seguram (G5-D13).
  'post_media.media_asset_id': 'segura',
  // A galeria limpa é a dona; de outra galeria ainda não limpa, segura (conferido por galeria).
  'gallery_items.media_asset_id': 'propria_galeria',
  'gallery_items.final_media_asset_id': 'propria_galeria',
  // Comentário de vídeo (V): mostra "vídeo removido do post" (A.9).
  'comments.media_asset_id': 'nao_segura',
  // Termo de imagem (C): continua como prova sem a mídia (A.9, CFM-D19).
  'image_consent_media.media_asset_id': 'nao_segura',
};

async function mediaForeignKeys(): Promise<string[]> {
  const result = await getDb().execute<{ ref: string }>(sql`
    select c.conrelid::regclass::text || '.' || a.attname as ref
      from pg_constraint c
      join pg_attribute a on a.attrelid = c.conrelid and a.attnum = any (c.conkey)
     where c.contype = 'f'
       and c.confrelid = 'media_assets'::regclass
     order by 1
  `);
  return result.rows.map((row) => row.ref);
}

describe('inventário das referências a media_assets (A.9)', () => {
  it('toda FK para media_assets está classificada (segura ou não o apagamento de fotos de galeria)', async () => {
    const found = await mediaForeignKeys();
    const known = new Set(Object.keys(MEDIA_REFERENCES));
    const unclassified = found.filter((ref) => !known.has(ref));
    expect(
      unclassified,
      `FK nova para media_assets sem classificação: ${unclassified.join(', ')}. Decida se ela segura o apagamento das fotos da galeria (mediaStillReferenced em galleries/retention.ts) e registre aqui.`,
    ).toEqual([]);
  });

  it('a lista classificada não tem coluna que não existe mais (o inventário acompanha o schema)', async () => {
    const found = new Set(await mediaForeignKeys());
    const stale = Object.keys(MEDIA_REFERENCES).filter((ref) => !found.has(ref));
    expect(stale).toEqual([]);
  });

  it('as que seguram são exatamente as que mediaStillReferenced confere', () => {
    expect(
      Object.entries(MEDIA_REFERENCES)
        .filter(([, kind]) => kind !== 'nao_segura')
        .map(([ref]) => ref)
        .sort(),
    ).toEqual([
      'gallery_items.final_media_asset_id',
      'gallery_items.media_asset_id',
      'post_media.media_asset_id',
    ]);
  });
});
