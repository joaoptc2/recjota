import { describe, expect, it } from 'vitest';
import {
  escapeLike,
  foldForSearch,
  originalRelativePath,
  safeStoredFilename,
  slugify,
} from '@/server/modules/media/rules';
import { MEDIA_ROUTES } from '@/shared/media-routes';
import {
  aspectRatio,
  checkMediaFileBeforeUpload,
  cleanUploadedFilename,
  dimensionsLabel,
  durationLabel,
  emptySearchMessage,
  humanSize,
  isImageMime,
  isVideoMime,
  MEDIA_ACCEPT_ATTRIBUTE,
  parseMediaSearch,
  parseMediaTypeFilter,
} from '@/shared/rules/media';

describe('regras puras da mídia', () => {
  it('humanSize: "—", KB sem casas com ponto de milhar, MB com uma casa (MIDIA-014)', () => {
    expect(humanSize(null)).toBe('—');
    expect(humanSize(48_213)).toBe('47 KB');
    expect(humanSize(1_023_488)).toBe('1.000 KB');
    expect(humanSize(1_048_575)).toBe('1.024 KB');
    expect(humanSize(1_048_576)).toBe('1,0 MB');
    expect(humanSize(1_153_434)).toBe('1,1 MB');
    expect(humanSize(1_200_000_000)).toBe('1.144,4 MB');
  });

  it('dimensionsLabel e aspectRatio (MIDIA-013, MIDIA-014); duração do vídeo', () => {
    expect(dimensionsLabel(1080, 1350)).toBe('1080×1350');
    expect(dimensionsLabel(null, 1350)).toBe('—');
    expect(dimensionsLabel(0, 10)).toBe('—');
    expect(aspectRatio(1080, 1350)).toBe(0.8);
    expect(aspectRatio(1080, 1366)).toBe(0.7906);
    expect(aspectRatio(1080, null)).toBeNull();
    expect(durationLabel(42_400)).toBe('0:42');
    expect(durationLabel(3_723_000)).toBe('1:02:03');
    expect(durationLabel(null)).toBeNull();
  });

  it('vídeo e imagem pelo prefixo do MIME (MIDIA-013)', () => {
    expect(isVideoMime('video/mp4')).toBe(true);
    expect(isVideoMime('video/quicktime')).toBe(true);
    expect(isVideoMime('image/png')).toBe(false);
    expect(isVideoMime(null)).toBe(false);
    expect(isImageMime('image/gif')).toBe(true);
    expect(isImageMime('application/pdf')).toBe(false);
    expect(isImageMime(undefined)).toBe(false);
  });

  it('nome seguro no disco: ASCII, slug, 60 caracteres, 8 aleatórios e extensão pelo MIME (MIDIA-022, MIDIA-345)', () => {
    expect(safeStoredFilename('Promoção de Verão.JPG', 'image/jpeg')).toMatch(
      /^promocao-de-verao-[A-Za-z0-9]{8}\.jpg$/,
    );
    expect(safeStoredFilename('foto.php', 'image/png')).toMatch(/^foto-[A-Za-z0-9]{8}\.png$/);
    // `beforeLast('.')` do Laravel: nome que começa com ponto fica vazio → "arquivo".
    expect(safeStoredFilename('.htaccess', 'image/gif')).toMatch(/^arquivo-[A-Za-z0-9]{8}\.gif$/);
    expect(safeStoredFilename('sem-extensao', 'image/png')).toMatch(
      /^sem-extensao-[A-Za-z0-9]{8}\.png$/,
    );
    // `limit(60, '')` não apara: o corte pode terminar em "-".
    expect(safeStoredFilename(`${'a'.repeat(59)} b.jpg`, 'image/jpeg')).toMatch(
      /^a{59}--[A-Za-z0-9]{8}\.jpg$/,
    );
    expect(safeStoredFilename('日本語.mov', 'video/quicktime')).toMatch(
      /^arquivo-[A-Za-z0-9]{8}\.mov$/,
    );
    expect(safeStoredFilename(`${'b'.repeat(70)}.mp4`, 'video/mp4')).toMatch(
      /^b{60}-[A-Za-z0-9]{8}\.mp4$/,
    );
    expect(slugify('Ação & Reação — Ünïcode')).toBe('acao-reacao-unicode');
    // Nome só de símbolos: slug vazio → "arquivo"; "@" sozinho vira "at" (dicionário do Str::slug).
    expect(safeStoredFilename('!!!.png', 'image/png')).toMatch(/^arquivo-[A-Za-z0-9]{8}\.png$/);
    expect(safeStoredFilename('___.png', 'image/png')).toMatch(/^arquivo-[A-Za-z0-9]{8}\.png$/);
    expect(safeStoredFilename('@.png', 'image/png')).toMatch(/^at-[A-Za-z0-9]{8}\.png$/);
    // Pontuação some antes do corte: o "." do meio não vira "-".
    expect(safeStoredFilename('foto.final.v2.jpeg', 'image/jpeg')).toMatch(
      /^fotofinalv2-[A-Za-z0-9]{8}\.jpg$/,
    );
    // Corte em 60 depois do slug ("_" vira "-"; "@" vira "-at-").
    expect(
      safeStoredFilename(
        'Campanha_Black_Friday_Stories_Reels_2026_v3_aprovado_pelo_cliente_final.png',
        'image/png',
      ),
    ).toMatch(/^campanha-black-friday-stories-reels-2026-v3-aprovado-pelo-cl-[A-Za-z0-9]{8}\.png$/);
    expect(safeStoredFilename(`${'x'.repeat(58)}@y.png`, 'image/png')).toMatch(
      /^x{58}-a-[A-Za-z0-9]{8}\.png$/,
    );
    expect(originalRelativePath(7, '01J0000000000000000000000A', 'x-ab.jpg')).toBe(
      'clients/7/midia/01J0000000000000000000000A-x-ab.jpg',
    );
  });

  it('slugify = Str::slug do Laravel 12 sobre Str::ascii (MIDIA-022): saídas do PHP', () => {
    // Saídas esperadas do Str::slug do Laravel 12.69.2 sobre o Str::ascii (voku/portable-ascii
    // 2.1.1). Não vieram de uma execução em PHP (sem vendor/ no repositório): vieram de uma
    // emulação que segue as regras do Str.php 12.69.2 e do ASCII.php 2.1.1 e lê o mapa mesclado
    // do voku como dado, comparada com o slugify em todos os pontos de código de U+0080 a
    // U+2FFFF e em 20.000 nomes aleatórios.
    const cases: Array<[string, string]> = [
      // Acentos e letras sem decomposição.
      ['Promoção de Verão', 'promocao-de-verao'],
      ['Nº 1ª edição', 'no-1a-edicao'],
      ['Straße Æsir Œuvre øre Łódź Þór', 'strasse-aesir-oeuvre-ore-lodz-thor'],
      ['cafe\u0301', 'cafe'], // nome em NFD (macOS)
      ['x²³', 'x23'],
      ['ﬁle ™ ½', 'file'],
      ['Ștefan Țara Ǻngel Ẁalter', 'stefan-tara-angel-walter'],
      ['Ạnh Đức ẞig', 'anh-duc-ssig'],
      // Letras latinas com decomposição canônica que o mapa do voku não traz: somem (a NFD
      // sozinha deixaria a letra base), inclusive os sinais de Kelvin e de Ångström.
      ['Ḁbc Ȁx Ǧol', 'bc-x-ol'],
      ['ab\u212acd ab\u212bcd', 'abcd-abcd'],
      // "@" → "-at-" e "_" → separador.
      ['contato@agencia', 'contato-at-agencia'],
      ['@', 'at'],
      ['a_b__c', 'a-b-c'],
      ['naïve-café_2024@home', 'naive-cafe-2024-at-home'],
      // Pontuação é removida (não vira "-").
      ['foto.final.v2', 'fotofinalv2'],
      ["Tom's photo", 'toms-photo'],
      ['100% real', '100-real'],
      ['#hashtag', 'hashtag'],
      ['Foto (cópia) — final!!', 'foto-copia-final'],
      ['R$ 10,00 – €5 £3', 'r-1000-eur5-ps3'],
      // Espaços (inclusive Unicode, tabulação e quebra de linha) e "-" em sequência: um "-" só, aparado.
      ['foto   final', 'foto-final'],
      ['  -- foto -- ', 'foto'],
      ['a\u00a0b\u2003c\u200bd', 'a-b-c-d'],
      ['a\tb\nc', 'a-b-c'],
      // Só símbolos: vazio (o nome seguro usa "arquivo").
      ['!!!', ''],
      ['___', ''],
    ];
    for (const [input, expected] of cases) {
      expect(slugify(input), JSON.stringify(input)).toBe(expected);
    }
    // Divergências registradas em MIDIA-022: outros alfabetos e os símbolos de moeda dessas
    // escritas somem aqui (o voku translitera: "Привет" → "privet", "元" → "cny"), e a chave
    // "Aι" do voku dá "ai" lá e "a" aqui. Só muda o nome interno no disco; o exibido é o original.
    expect(slugify('Привет')).toBe('');
    expect(slugify('元')).toBe('');
    expect(slugify('Aι')).toBe('a');
  });

  it('busca: % _ e \\ escapados; acentos e maiúsculas dobrados como no translate do SQL (MIDIA-251)', () => {
    expect(escapeLike('50%_off\\x')).toBe('50\\%\\_off\\\\x');
    expect(foldForSearch('PROMOÇÃO Verão Ñandú')).toBe('promocao verao nandu');
    expect(parseMediaSearch(`  ${'x'.repeat(150)} `)).toHaveLength(100);
    expect(parseMediaSearch(' a\u0000b\u007f\u202e ')).toBe('ab');
    expect(parseMediaSearch(['lista'])).toBe('');
    expect(parseMediaTypeFilter('video')).toBe('video');
    expect(parseMediaTypeFilter('outro')).toBe('todos');
  });

  it('nome enviado: sem pasta e sem caracteres de controle; vazio vira nulo', () => {
    expect(cleanUploadedFilename('C:\\fotos\\praia.jpg')).toBe('praia.jpg');
    expect(cleanUploadedFilename('a/b/c.png')).toBe('c.png');
    expect(cleanUploadedFilename('ok\u0000\u0007.png')).toBe('ok.png');
    // Controles de direção (U+202E disfarçaria "foto\u202egnp.exe" como "fotoexe.png").
    expect(cleanUploadedFilename('../../etc/foto\u202egnp.exe')).toBe('fotognp.exe');
    expect(
      cleanUploadedFilename('a\u202ab\u202bc\u202cd\u202de\u2066f\u2067g\u2068h\u2069i.png'),
    ).toBe('abcdefghi.png');
    expect(cleanUploadedFilename('\u200eRelatório\u200f\u061c.png')).toBe('Relatório.png');
    expect(cleanUploadedFilename('   ')).toBeNull();
    expect(cleanUploadedFilename(null)).toBeNull();
  });

  it('estado vazio da busca: o tipo vira substantivo, com o termo e o lugar (MIDIA-341)', () => {
    expect(emptySearchMessage({ search: '', type: 'video', folderName: null })).toBe(
      'Não há vídeos nesta biblioteca. Limpe a busca ou troque o tipo para ver tudo.',
    );
    expect(emptySearchMessage({ search: 'natal', type: 'imagem', folderName: 'Dezembro' })).toBe(
      'Não há imagens com "natal" no nome na pasta "Dezembro". Limpe a busca ou troque o tipo para ver tudo.',
    );
    expect(emptySearchMessage({ search: 'natal', type: 'todos', folderName: null })).toBe(
      'Não há arquivo com "natal" no nome nesta biblioteca. Limpe a busca ou troque o tipo para ver tudo.',
    );
  });

  it('conferência no navegador antes de enviar: 100 MB e tipo informado (MIDIA-190, Adaptações item 7)', () => {
    expect(MEDIA_ACCEPT_ATTRIBUTE).toBe(
      'image/jpeg,image/png,image/webp,image/gif,video/mp4,video/quicktime',
    );
    expect(checkMediaFileBeforeUpload({ name: 'a.jpg', size: 10, type: 'image/jpeg' })).toBeNull();
    expect(checkMediaFileBeforeUpload({ name: 'a', size: 10, type: '' })).toBeNull();
    expect(
      checkMediaFileBeforeUpload({ name: 'v.mp4', size: 101 * 1024 * 1024, type: 'video/mp4' }),
    ).toBe(
      'O arquivo passa de 100 MB, o máximo aceito. Reduza o arquivo (ou exporte o vídeo com menos qualidade) e envie de novo.',
    );
    expect(checkMediaFileBeforeUpload({ name: 'a.pdf', size: 10, type: 'application/pdf' })).toBe(
      'Tipo de arquivo não aceito (application/pdf). Envie JPEG, PNG, WebP, GIF, MP4 ou MOV.',
    );
  });

  it('endereços da biblioteca e da entrega (MIDIA-015)', () => {
    expect(MEDIA_ROUTES.file('01J0000000000000000000000A', 'miniatura')).toBe(
      '/api/midia/01J0000000000000000000000A/miniatura',
    );
    expect(
      MEDIA_ROUTES.library({ cliente: 'C', pasta: 'P', busca: 'x y', tipo: 'video', pagina: 2 }),
    ).toBe('/painel/biblioteca?cliente=C&pasta=P&busca=x+y&tipo=video&pagina=2');
    expect(MEDIA_ROUTES.library({ tipo: 'todos', pagina: 1 })).toBe('/painel/biblioteca');
    expect(MEDIA_ROUTES.upload('C', null)).toBe('/api/midia/enviar?cliente=C');
  });
});
