# Paridade — métricas e relatórios (coleta, resumo, painéis, PDF white-label, CSV, envio mensal)

> Critério de aceite da reescrita do subsistema **coleta de métricas do
> Instagram, resumo do período, painel de métricas (agência e portal), melhor
> horário, relatório mensal em PDF white-label, exportação CSV, envio mensal
> por e-mail e download de relatórios**. Fonte de verdade: o Laravel na raiz do
> repositório. Todos os caminhos em "fonte" são relativos à raiz do
> repositório (a partir de `webapp/`, prefixe `../`). Cada item só deve ser
> marcado quando houver código **e** teste no webapp que o demonstrem. Textos
> entre aspas são copiados do código; `{x}` indica valor interpolado. Itens
> marcados "comportamento do framework" vêm do Laravel/Livewire/Carbon (a pasta
> `vendor/` não está versionada). Itens que descrevem algo que só existe por
> causa da hospedagem compartilhada estão listados de novo, com o destino no
> webapp, em "Adaptações para a VPS". Itens que outras listas também cobrem
> trazem "ver também" (AUTH = auth-usuarios-permissoes.md, APROVACAO =
> aprovacao-portal-notificacoes.md, CLIENTES = clientes-configuracoes-saude-lgpd.md).

## Visão geral

O sistema coleta todo dia, pela Instagram API with Instagram Login
(`graph.instagram.com`, versão `IG_API_VERSION`, padrão `v23.0`), os números de
cada conta do Instagram conectada — seguidores, seguindo, alcance, impressões,
visitas ao perfil e cliques no site, **uma linha por conta e dia UTC** em
`metrics_account_daily` — e de cada post publicado nos últimos 30 dias —
alcance, impressões, curtidas, comentários, salvos, compartilhamentos,
visualizações de vídeo e taxa de engajamento, **um ponto por post e dia de
coleta** em `metrics_post`. A coleta tolera o catálogo mutável da Meta: se a
API recusa um conjunto de métricas com o código 100, tenta um conjunto menor;
o que não vier fica **nulo** e aparece como **"indisponível"**, nunca como zero.
Token inválido (190) ou permissão negada (10) marcam a conta como `expired` com
a mensagem acionável; os demais erros só vão para o log (sem retry, `tries=1`).
`MetricsSummary` agrega o que foi coletado, só lendo o banco: seguidores no
início e no fim do período, somas que só existem se algum dia informou o dado,
engajamento médio entre os posts com taxa, comparação com o período anterior de
mesma duração, os 5 melhores posts, a série diária e o comparativo dos últimos
6 meses; e sugere no composer os **melhores horários** quando a conta tem 30 ou
mais posts medidos. O mesmo componente de painel serve a agência
(`/painel/relatorios`, denso, com "Exportar CSV" e "Gerar PDF") e o portal do
cliente (`/portal/relatorios`, enxuto e sem nada técnico). O **relatório mensal
em PDF** é white-label (nome, cor primária e logo do cliente; sem logo, o nome
da agência), regerado no lugar quando o mesmo mês é pedido de novo, gerado sob
demanda por qualquer usuário da agência ou automaticamente **no dia 1 às 09:00
UTC** para cada cliente ativo com conta social, e enviado por e-mail (PDF
anexo + notificação in-app) aos `client_admin` e gestores vinculados ao
cliente. O **CSV** sai com BOM UTF-8 e separador `;` para abrir direto no Excel
pt-BR, com célula vazia para indisponível. O PDF fica no disco privado e só sai
pela rota de download, que checa a policy: usuário de outro cliente recebe
**403**.

## Regras de negócio

### Modelo de dados

- [ ] METRICAS-001 — Tabela `metrics_account_daily`: `id`, `social_account_id` (FK `social_accounts`, cascade), `date` (date), `followers`, `follows`, `reach`, `impressions`, `profile_views`, `website_clicks` (todos bigint sem sinal **anuláveis**), `raw` (json anulável), timestamps; único `(social_account_id, date)`. Comentário da migration: colunas anuláveis de propósito, "métrica que a API não devolveu é 'indisponível', nunca zero". — fonte: database/migrations/2026_09_14_190800_create_metrics_tables.php:11-27
- [ ] METRICAS-002 — Tabela `metrics_post`: `id`, `post_id` (FK `posts`, cascade), `collected_at` (timestamp obrigatório), `reach`, `impressions`, `likes`, `comments`, `saves`, `shares`, `video_views` (bigint sem sinal anuláveis), `engagement_rate` (decimal 8,4 anulável), `raw` (json anulável), timestamps; único `(post_id, collected_at)`. — fonte: database/migrations/2026_09_14_190800_create_metrics_tables.php:29-45
- [ ] METRICAS-003 — Tabela `reports`: `id`, `ulid` (único), `client_id` (FK `clients`, cascade), `period_start` e `period_end` (date), `path` (string obrigatória), `size_bytes` (bigint anulável), `generated_by` (FK `users`, null on delete, anulável), `generated_at` (timestamp obrigatório), `sent_at` (timestamp anulável), timestamps; índice `(client_id, period_start)` — **não** único. — fonte: database/migrations/2026_09_22_110000_create_reports_table.php:14-28
- [ ] METRICAS-004 — Índices de apoio criados na Fase 7: `posts_client_published_idx (client_id, status, published_at)` ("métricas e relatórios → posts publicados do cliente no período") e `posts_status_published_idx (status, published_at)` ("metrics:sync-posts → publicados recentes com mídia"). — fonte: database/migrations/2026_09_22_120000_add_phase7_indexes.php:22-25
- [ ] METRICAS-005 — `MetricAccountDaily`: tabela `metrics_account_daily`; preenchíveis `social_account_id`, `date`, `followers`, `follows`, `reach`, `impressions`, `profile_views`, `website_clicks`, `raw`; casts `date` → data, `raw` → array; relação `socialAccount`. Não tem `client_id`, não usa o escopo de tenant nem ULID (nunca aparece em URL). — fonte: app/Models/MetricAccountDaily.php:16-46
- [ ] METRICAS-006 — `MetricPost`: tabela `metrics_post`; preenchíveis `post_id`, `collected_at`, `reach`, `impressions`, `likes`, `comments`, `saves`, `shares`, `video_views`, `engagement_rate`, `raw`; casts `collected_at` → datetime, `engagement_rate` → decimal com 4 casas, `raw` → array; relação `post`. Sem `client_id`, sem escopo de tenant, sem ULID. — fonte: app/Models/MetricPost.php:12-45
- [ ] METRICAS-007 — `Report`: escopo de tenant (`BelongsToClient`) e chave pública `ulid` (`HasUlidKey`); preenchíveis `client_id`, `period_start`, `period_end`, `path`, `size_bytes`, `generated_by`, `generated_at`, `sent_at`; casts `period_start`/`period_end` → data, `size_bytes` → inteiro, `generated_at`/`sent_at` → datetime; relação `generator` (usuário de `generated_by`). — fonte: app/Models/Report.php:19-53
- [ ] METRICAS-008 — `Report::periodLabel()` = nome do mês por extenso em pt-BR com inicial maiúscula + "/" + ano, a partir de `period_start` (ex.: "Setembro/2026"); é o rótulo das listas, do assunto do e-mail e da mensagem de sucesso. — fonte: app/Models/Report.php:55-59
- [ ] METRICAS-009 (corrigido) — `Report::filename()` = `relatorio-{AAAA-MM}-{slug do nome do cliente}.pdf` (ex.: `relatorio-2026-09-padaria-central.pdf`). Quando a relação `client` não veio carregada, ela é buscada na hora (o download recebe o relatório da rota sem o cliente e o nome sai certo); o slug só vira `cliente` quando o cliente não resolve (ex.: cliente excluído por soft delete). É o nome do download e do anexo do e-mail. — fonte: app/Models/Report.php:61-64; app/Http/Controllers/ReportDownloadController.php:20; app/Models/Client.php:29
- [ ] METRICAS-010 — Relações usadas pelo subsistema: `SocialAccount::dailyMetrics()` (hasMany `metrics_account_daily`), `Post::metrics()` (hasMany `metrics_post`), `Post::latestMetric()` (a coleta com o maior `collected_at` — "é o que os painéis e o relatório mostram"), `Client::reports()`. — fonte: app/Models/SocialAccount.php:91-94; app/Models/Post.php:147-156; app/Models/Client.php:92-95
- [ ] METRICAS-011 — Objetos de dados com todos os números anuláveis (nulo = "a API não informou"): `AccountSnapshot(followers, follows, mediaCount, raw)`, `AccountInsights(reach, impressions, profileViews, websiteClicks, raw)`, `MediaInsights(reach, impressions, likes, comments, saves, shares, videoViews, raw)`, `MetricsPeriodSummary(...)`. — fonte: app/Support/DataObjects/AccountSnapshot.php:8-17; app/Support/DataObjects/AccountInsights.php:8-18; app/Support/DataObjects/MediaInsights.php:8-21; app/Support/DataObjects/MetricsPeriodSummary.php:15-40
- [ ] METRICAS-012 — A leitura de métricas fica atrás da interface `SocialInsightsInterface` (`accountSnapshot`, `accountDailyInsights(conta, dia)`, `mediaInsights(conta, post)`), separada da publicação, ligada a `InstagramInsights` no container. — fonte: app/Services/Integrations/SocialInsightsInterface.php:14-26; app/Providers/AppServiceProvider.php:59

### Normalização das métricas vindas da API

- [ ] METRICAS-013 — Conta: `followers` ← `followers_count`, `follows` ← `follows_count`, `mediaCount` ← `media_count` (este só vai para o `raw`; não é gravado em coluna). — fonte: app/Services/Integrations/Instagram/InstagramInsights.php:31-43; app/Jobs/Metrics/SyncAccountMetricsJob.php:63-71
- [ ] METRICAS-014 — Conta, dia: `reach` e `impressions` vêm da consulta de série; `profileViews` e `websiteClicks` vêm da consulta de valor total. — fonte: app/Services/Integrations/Instagram/InstagramInsights.php:59-65
- [ ] METRICAS-015 — Mídia: `likes` ← `like_count`, `comments` ← `comments_count` (da consulta de campos); `reach` ← métrica `reach`, `saves` ← métrica `saved`, `shares` ← métrica `shares` (da consulta de insights). — fonte: app/Services/Integrations/Instagram/InstagramInsights.php:93-101
- [ ] METRICAS-016 — Mídia, impressões: valor da métrica `impressions`; se ausente, para post que **não** é vídeo (imagem no feed, carrossel, story) usa a métrica `views` ("views de imagem entra como impressões"); para Reel e vídeo no feed fica nulo. — fonte: app/Services/Integrations/Instagram/InstagramInsights.php:90-95
- [ ] METRICAS-017 — Mídia, visualizações de vídeo: só para Reel e vídeo no feed = `views` ?? `plays`; para os demais tipos, sempre nulo. — fonte: app/Services/Integrations/Instagram/InstagramInsights.php:90-100
- [ ] METRICAS-018 — Taxa de engajamento = `(curtidas + comentários + salvos + compartilhamentos) / alcance × 100`, arredondada a 4 casas; componente nulo conta como 0; alcance nulo ou ≤ 0 → taxa nula ("indisponível"). Calculada na coleta e gravada em `engagement_rate`. — fonte: app/Support/DataObjects/MediaInsights.php:22-32; app/Jobs/Metrics/SyncPostMetricsJob.php:78
- [ ] METRICAS-019 — Leitura de um valor: procura no `data` o item com `name` igual à métrica; usa `values[0].value` e, na falta, `total_value.value`; só aceita valor numérico (convertido para inteiro), senão nulo. Métrica não encontrada → nulo. — fonte: app/Services/Integrations/Instagram/InstagramInsights.php:147-176
- [ ] METRICAS-020 — Tolerância ao catálogo: cada consulta tenta, em ordem, uma lista de conjuntos de métricas; erro da API com código **100** passa ao próximo conjunto; **qualquer outro erro sobe** para o job decidir (token, rate limit, rede). O primeiro conjunto aceito tem o corpo gravado no `raw` e os itens de `data` (só os que são objetos) devolvidos. — fonte: app/Services/Integrations/Instagram/InstagramInsights.php:107-134
- [ ] METRICAS-021 — Todos os conjuntos recusados com 100: registra log informativo "Instagram: nenhuma métrica aceita para a consulta" (conta, path, mensagem do último erro), grava no `raw` da chave a entrada `{"indisponivel": <mensagem>}` e devolve lista vazia — todas as métricas daquela consulta ficam nulas. — fonte: app/Services/Integrations/Instagram/InstagramInsights.php:136-144
- [ ] METRICAS-022 — `raw` gravado: conta → `{"snapshot": <corpo dos campos>, "serie": <corpo ou indisponivel>, "totais": <corpo ou indisponivel>}`; post → `{"fields": <corpo dos campos>, "insights": <corpo ou indisponivel>}`. — fonte: app/Services/Integrations/Instagram/InstagramInsights.php:54-57, 75-88; app/Jobs/Metrics/SyncAccountMetricsJob.php:70

### Coleta: gravação

- [ ] METRICAS-023 — Métricas de conta são idempotentes por `(social_account_id, date)`: rodar de novo para o mesmo dia **atualiza** a linha existente (todos os campos, inclusive `raw`), nunca duplica. — fonte: app/Jobs/Metrics/SyncAccountMetricsJob.php:19-24, 56-71
- [ ] METRICAS-024 — `followers` e `follows` gravados na linha do dia vêm do **snapshot atual** da conta no momento da coleta (não do fim do dia coletado). — fonte: app/Jobs/Metrics/SyncAccountMetricsJob.php:48, 63-66
- [ ] METRICAS-025 — Coleta de conta bem-sucedida grava `social_accounts.last_synced_at = agora`. — fonte: app/Jobs/Metrics/SyncAccountMetricsJob.php:73
- [ ] METRICAS-026 — Métricas de post: uma linha por post e por dia de coleta, com `collected_at` = início do dia corrente em UTC; rodar de novo no mesmo dia atualiza a linha; no dia seguinte cria o próximo ponto da série. — fonte: app/Jobs/Metrics/SyncPostMetricsJob.php:18-22, 63-80
- [ ] METRICAS-027 — Linha de post gravada com `reach`, `impressions`, `likes`, `comments`, `saves`, `shares`, `video_views`, `engagement_rate` (calculada, METRICAS-018) e `raw`. — fonte: app/Jobs/Metrics/SyncPostMetricsJob.php:70-80
- [ ] METRICAS-028 — Falha de coleta com token inválido (190) ou permissão negada (10), de conta ou de post: a conta social passa a `connection_status = expired` e `last_error` = mensagem acionável do erro (METRICAS-086/087). Outros erros (rate limit, 5xx, rede, 100 fora dos conjuntos) não mudam a conta. — fonte: app/Jobs/Metrics/SyncAccountMetricsJob.php:77-84; app/Jobs/Metrics/SyncPostMetricsJob.php:48-51
- [ ] METRICAS-029 — Em qualquer falha da API nenhuma linha de métrica é gravada (na conta, snapshot e insights do dia estão no mesmo bloco: falhou um, não grava nada) e o job termina sem relançar. — fonte: app/Jobs/Metrics/SyncAccountMetricsJob.php:47-54; app/Jobs/Metrics/SyncPostMetricsJob.php:46-61

### Resumo do período (`MetricsSummary::forClient`)

- [ ] METRICAS-030 — Só lê o banco (nada fala com a API). Normaliza o período para dias UTC inteiros: início → 00:00:00 UTC do dia de `from`; fim → 23:59:59 UTC do dia de `to`. — fonte: app/Services/Metrics/MetricsSummary.php:17-35
- [ ] METRICAS-031 — Contas consideradas = **todas** as contas sociais do cliente, sem nenhum escopo global (inclusive contas excluídas por soft delete e de qualquer status). — fonte: app/Services/Metrics/MetricsSummary.php:36
- [ ] METRICAS-032 — Linhas diárias do período = `metrics_account_daily` dessas contas com `date` entre início e fim, ordenadas por data. — fonte: app/Services/Metrics/MetricsSummary.php:38-42
- [ ] METRICAS-033 — Posts do período = posts do cliente com `status = published` e `published_at` entre início e fim (posts excluídos por soft delete ficam fora), com a última coleta, a conta e as mídias carregadas, do mais recente para o mais antigo. "Medidos" = os que têm ao menos uma coleta (`latestMetric`), mesmo com taxa nula. — fonte: app/Services/Metrics/MetricsSummary.php:44-45, 121-132
- [ ] METRICAS-034 — Soma de métrica (`reach`, `impressions`, `profile_views`, `website_clicks`) = soma das linhas em que o valor não é nulo; **nulo quando nenhuma linha informou** (nunca 0). — fonte: app/Services/Metrics/MetricsSummary.php:63-66, 163-169
- [ ] METRICAS-035 — Seguidores no início = soma de `followers` de todas as contas no **primeiro** dia do período que tem algum `followers` não nulo; no fim = idem no **último** dia com dado. Período sem nenhum `followers`: usa o último dia conhecido com dado até o instante (início ou fim), somando as contas daquele dia; sem nenhum dado anterior → nulo. — fonte: app/Services/Metrics/MetricsSummary.php:61-62, 134-161
- [ ] METRICAS-036 — `postsPublished` = quantidade de posts do período; `postsMeasured` = quantidade de posts medidos. — fonte: app/Services/Metrics/MetricsSummary.php:67-68
- [ ] METRICAS-037 — Engajamento médio = média simples das `engagement_rate` não nulas das últimas coletas dos posts medidos, arredondada a 2 casas; sem nenhuma taxa → nulo. — fonte: app/Services/Metrics/MetricsSummary.php:69, 171-180
- [ ] METRICAS-038 — Período anterior: mesma quantidade de dias UTC (`dias = diffInDays(início, fim) + 1`), terminando 1 s antes do início atual e começando à 00:00 do primeiro dia; dele saem `previousReach` (soma ou nulo) e `previousEngagementRate` (média dos posts publicados e medidos nesse período). — fonte: app/Services/Metrics/MetricsSummary.php:47-56, 70-71
- [ ] METRICAS-039 — Melhores posts: os medidos, ordenados por `engagement_rate` decrescente (taxa nula vale −1, ou seja, vai para o fim) e, no empate, por alcance decrescente (nulo vale 0); no máximo **5** (`TOP_POSTS`). Cada post usa a sua **coleta mais recente**. — fonte: app/Services/Metrics/MetricsSummary.php:28, 72-75
- [ ] METRICAS-040 — Série diária: um ponto por data UTC do início ao fim (inclusive), `{date: 'AAAA-MM-DD', reach, followers}`, cada valor = soma das contas naquele dia ou nulo se nenhuma informou. Dia sem coleta tem os dois nulos. — fonte: app/Services/Metrics/MetricsSummary.php:76, 182-203
- [ ] METRICAS-041 — Comparativo mês a mês: os **6** meses que terminam no mês de `fim` (em UTC), do mais antigo para o mais recente; cada um `{month: 'AAAA-MM', label: 'Set/2026' (mês abreviado pt-BR com inicial maiúscula), posts: quantidade publicada no mês, reach: soma ou nulo, followers: soma das contas no último dia do mês com seguidores ou nulo, engagement: média dos posts medidos do mês ou nulo}`. — fonte: app/Services/Metrics/MetricsSummary.php:77, 205-243
- [ ] METRICAS-042 — `hasAnyData` = existe ao menos uma linha diária no período **ou** ao menos um post medido no período. — fonte: app/Services/Metrics/MetricsSummary.php:78
- [ ] METRICAS-043 — Variação de seguidores = fim − início; nula se qualquer ponta for nula. — fonte: app/Support/DataObjects/MetricsPeriodSummary.php:42-49
- [ ] METRICAS-044 — Variação do alcance (%) = `(alcance − alcance anterior) / alcance anterior × 100`, 1 casa; nula se algum for nulo **ou** o anterior for 0. — fonte: app/Support/DataObjects/MetricsPeriodSummary.php:51-59
- [ ] METRICAS-045 — Variação do engajamento em pontos percentuais = engajamento − engajamento anterior, 2 casas; nula se algum for nulo. — fonte: app/Support/DataObjects/MetricsPeriodSummary.php:61-68
- [ ] METRICAS-046 — `hasCollectedAnything(cliente)` = existe linha diária de alguma conta do cliente ou linha de `metrics_post` de post do cliente ("atalho para telas que só precisam saber se já houve coleta"); hoje não é chamado por nenhuma tela. — fonte: app/Services/Metrics/MetricsSummary.php:245-255

### Melhor horário para postar

- [ ] METRICAS-047 — `bestPostingHours(conta, limite = 3)`: usa o fuso do cliente da conta (ou `agency.default_timezone`, padrão `America/Sao_Paulo`); considera **todos** os posts publicados da conta (sem janela de tempo, `published_at` não nulo) cuja última coleta tem `engagement_rate` não nula. — fonte: app/Services/Metrics/MetricsSummary.php:82-99; config/agency.php:32
- [ ] METRICAS-048 — Com menos de **30** posts assim (`MIN_POSTS_FOR_BEST_HOURS`), devolve lista vazia ("sem base para sugerir"). — fonte: app/Services/Metrics/MetricsSummary.php:30, 101-103
- [ ] METRICAS-049 — Agrupa pela hora local de publicação (0–23), calcula o engajamento médio (2 casas) e a quantidade de posts por hora, descarta horas com menos de **2** posts, ordena por engajamento decrescente e devolve as 3 primeiras como `{hour, engagement, posts}`. — fonte: app/Services/Metrics/MetricsSummary.php:105-116
- [ ] METRICAS-050 — Composer: os horários sugeridos só são calculados quando há conta selecionada; a conta é buscada com o escopo de tenant (conta inacessível ou inexistente → nenhuma sugestão). — fonte: app/Livewire/Posts/PostComposer.php:160-176

### Relatório mensal em PDF (`MonthlyReportBuilder`)

- [ ] METRICAS-051 — Período do relatório = mês inteiro **em UTC** (do dia 1 às 00:00 UTC ao último dia às 23:59:59 UTC); o conteúdo é o resumo `forClient` desse intervalo. — fonte: app/Services/Reports/MonthlyReportBuilder.php:30-34
- [ ] METRICAS-052 — Dados da página: cliente, resumo, mês, cor primária (`brand_colors.primary` do cliente ou `agency.primary_color`, padrão `#4F46E5`), logo, nome da agência (`agency.name`, padrão "Recjota") e instante da geração. — fonte: app/Services/Reports/MonthlyReportBuilder.php:36-44; app/Models/Client.php:137-140; config/agency.php:13, 23 (ver também CLIENTES-004, CLIENTES-047)
- [ ] METRICAS-053 — Logo: se `logo_path` do cliente existe no disco privado, vira data URI `data:{mime};base64,{conteúdo}` (MIME detectado pelo armazenamento, `image/png` na falta); senão nulo. Nada no PDF é buscado pela rede. — fonte: app/Services/Reports/MonthlyReportBuilder.php:97-109, 73-77
- [ ] METRICAS-054 — Um relatório por cliente e mês: procura o registro do cliente com `period_start` = dia 1 do mês (sem escopo de tenant); existindo, o arquivo antigo é apagado e o **mesmo registro** é atualizado ("para que a lista do portal não acumule versões"); senão cria um novo. — fonte: app/Services/Reports/MonthlyReportBuilder.php:23-24, 48-56
- [ ] METRICAS-055 — Arquivo gravado no disco privado em `clients/{client_id}/relatorios/{AAAA-MM}-{12 caracteres aleatórios minúsculos}.pdf` (caminho novo a cada geração). — fonte: app/Services/Reports/MonthlyReportBuilder.php:58-59
- [ ] METRICAS-056 — Registro preenchido com `period_start` = dia 1, `period_end` = último dia do mês, `path`, `size_bytes` = tamanho do PDF em bytes, `generated_by` = usuário que pediu (nulo quando gerado pelo job) e `generated_at` = agora; `sent_at` não é alterado. — fonte: app/Services/Reports/MonthlyReportBuilder.php:61-68

### Exportação CSV (`CsvExporter`)

- [ ] METRICAS-057 — Período normalizado para dias UTC inteiros (00:00:00 UTC do dia inicial a 23:59:59 UTC do dia final), como no resumo. — fonte: app/Services/Reports/CsvExporter.php:22-25
- [ ] METRICAS-058 — Seção 1: linha título `# Métricas da conta por dia` + 6 campos vazios; cabeçalho `data;conta;seguidores;alcance;impressoes;visitas_ao_perfil;cliques_no_site`. — fonte: app/Services/Reports/CsvExporter.php:28-29
- [ ] METRICAS-059 — Linhas da seção 1: uma por linha diária das contas do cliente (todas, sem escopo global) no período, ordenadas por data e depois por conta; colunas: data `AAAA-MM-DD`, identificação da conta (`@usuario`, senão nome de exibição, senão "conta"; "conta removida" se a conta não existir), `followers`, `reach`, `impressions`, `profile_views`, `website_clicks`. `follows` não é exportado. — fonte: app/Services/Reports/CsvExporter.php:31-49; app/Models/SocialAccount.php:149-152
- [ ] METRICAS-060 — Entre as seções, uma linha vazia; seção 2: título `# Posts publicados (última coleta)` + 10 campos vazios; cabeçalho `publicado_em;conta;tipo;legenda;link;alcance;curtidas;comentarios;salvos;compartilhamentos;engajamento_pct`. — fonte: app/Services/Reports/CsvExporter.php:51-53
- [ ] METRICAS-061 — Linhas da seção 2: posts do cliente com `status = published` e `published_at` no período, do mais antigo para o mais recente; colunas: `published_at` no fuso do cliente (`dd/mm/AAAA HH:mm`), identificação da conta (ou vazio), rótulo do tipo ("Imagem no feed", "Vídeo no feed", "Carrossel", "Reel", "Story"), legenda com `\r` e `\n` trocados por espaço, `external_permalink`, e da **última coleta**: alcance, curtidas, comentários, salvos, compartilhamentos e engajamento com 2 casas e vírgula decimal, sem separador de milhar (ex.: `9,75`). Impressões e visualizações de vídeo não são exportadas. — fonte: app/Services/Reports/CsvExporter.php:55-79; app/Support/Enums/PostType.php:18-22
- [ ] METRICAS-062 — Formato: começa com o BOM UTF-8 (`EF BB BF`); separador `;`; delimitador `"` (só quando necessário, ex.: campo com espaço); sem caractere de escape (aspas são duplicadas); fim de linha `\n`; valor nulo → célula vazia ("célula vazia = indisponível"). — fonte: app/Services/Reports/CsvExporter.php:13-20, 81-92

### Período do painel e do CSV

- [ ] METRICAS-063 — Períodos do painel: `7` → "7 dias", `30` → "30 dias", `90` → "90 dias", `mes` → "Mês atual"; padrão `30`; valor no query string `?periodo=`; valor desconhecido vira `30` na montagem e a cada troca. — fonte: app/Livewire/Reports/MetricsDashboard.php:27, 33-54
- [ ] METRICAS-064 — Intervalo do painel: "hoje" = fim do dia corrente no fuso do cliente; `mes` = do dia 1 do mês local (00:00) até o fim de hoje; `N` dias = de hoje − (N − 1) às 00:00 locais até o fim de hoje; ambos convertidos para UTC antes do resumo. — fonte: app/Livewire/Reports/MetricsDashboard.php:79-91
- [ ] METRICAS-065 — Resumo do painel em cache por **5 min** (300 s) com chave `metrics-summary:{client_id}:{periodo}:{data UTC do fim}`; trocar o período descarta o valor computado e recalcula. — fonte: app/Livewire/Reports/MetricsDashboard.php:53, 56-66
- [ ] METRICAS-066 — Lista de relatórios do painel: os do cliente, por `period_start` decrescente, no máximo **12**. — fonte: app/Livewire/Reports/MetricsDashboard.php:68-77
- [ ] METRICAS-067 — Opções de mês do PDF: o mês corrente no fuso do cliente e os 11 anteriores (12 opções), valor `AAAA-MM`, rótulo "Setembro/2026". — fonte: app/Livewire/Reports/MetricsDashboard.php:100-112
- [ ] METRICAS-068 — Gráfico (lógica pura `polyline(serie, chave)`): sem nenhum valor conhecido → nenhum segmento; senão `max`/`min` dos conhecidos, amplitude = max(1, max − min), `n` = max(1, pontos − 1); cada ponto `x = round(i / n × 100, 2)`, `y = round(100 − ((v − min) / amplitude) × 90 − 5, 2)` (faixa 5–95); dia nulo **quebra** a linha em segmentos (buraco, não queda a zero); cada segmento é a string `"x,y x,y …"`. — fonte: app/Livewire/Reports/MetricsDashboard.php:114-157
- [ ] METRICAS-069 — Formatação: número nulo → "indisponível", senão separador de milhar `.` sem casas (ex.: "4.290"); percentual nulo → "indisponível", senão 1 casa com vírgula + "%" (ex.: "7,5%"), com "+" à frente só quando pedido e valor > 0. — fonte: app/Livewire/Reports/MetricsDashboard.php:159-171
- [ ] METRICAS-070 — Período do CSV: `dias` aceito só se for 7, 30 ou 90 (qualquer outro → 30); com `mes` no formato `AAAA-MM` exporta o mês inteiro no fuso do cliente (dia 1 00:00 ao último dia 23:59:59 locais, convertidos para UTC); sem `mes`, os últimos `dias` dias até o fim de hoje no fuso do cliente. — fonte: app/Http/Controllers/Agency/ReportController.php:90-105
- [ ] METRICAS-071 — Botão "Exportar CSV" do painel leva `dias` = período escolhido (ou 30 quando "Mês atual") e, quando "Mês atual", `mes` = mês corrente **em UTC**; logo, o CSV de "Mês atual" traz o mês inteiro, não só até hoje. — fonte: resources/views/livewire/reports/metrics-dashboard.blade.php:25

### Geração sob demanda

- [ ] METRICAS-072 — "Gerar PDF": valida `mes`, recusa mês posterior ao mês corrente (comparação em UTC), chama o construtor com o usuário logado como `generated_by` e, em sucesso, redireciona para `/painel/relatorios?cliente={ulid}` com a mensagem de sucesso (METRICAS-079). Mês corrente e passados são aceitos; regerar substitui o arquivo (METRICAS-054). — fonte: app/Http/Controllers/Agency/ReportController.php:64-88
- [ ] METRICAS-073 — Tamanho na mensagem: ≥ 1.048.576 bytes → MB com 1 casa e vírgula (ex.: "1,2 MB"); abaixo → KB sem casas (ex.: "48 KB"); `size_bytes` nulo → "tamanho indisponível". — fonte: app/Http/Controllers/Agency/ReportController.php:107-116

### Envio mensal

- [ ] METRICAS-074 — Destinatários do relatório mensal = usuários **ativos** vinculados ao cliente que são (`type = client` **e** papel no vínculo `client_admin`) **ou** (`type = agency` **e** papel no vínculo `gestor`). Criador, client_viewer e owner/admin sem vínculo de gestor não recebem. — fonte: app/Services/Reports/ReportRecipients.php:13-29 (ver também APROVACAO-177, AUTH-052, AUTH-069)
- [ ] METRICAS-075 — Seleção de clientes do envio automático: `status = active`, não excluídos (soft delete) e com **ao menos uma conta social** não excluída — de qualquer status de conexão —, em ordem de id; um job por cliente. — fonte: app/Console/Commands/SendMonthlyReports.php:35-46

## Validações e mensagens

### Painel da agência, CSV e PDF

- [ ] METRICAS-076 — `mes` do "Gerar PDF": obrigatório e no formato `Y-m` (regras `required`, `date_format:Y-m`); a mensagem é a padrão do framework (não há traduções no repositório: sai em inglês). — fonte: app/Http/Controllers/Agency/ReportController.php:70; config/app.php:81 (comportamento do framework)
- [ ] METRICAS-077 — Mês futuro: erro em `mes` "Esse mês ainda não começou. Escolha o mês atual ou um anterior." e volta para a página anterior. — fonte: app/Http/Controllers/Agency/ReportController.php:73-75
- [ ] METRICAS-078 — Falha ao gerar (qualquer exceção do construtor): a exceção é registrada no log e o erro em `mes` é "Não foi possível gerar o PDF agora. Tente de novo; se persistir, fale com o suporte."; volta para a página anterior. — fonte: app/Http/Controllers/Agency/ReportController.php:77-83
- [ ] METRICAS-079 — Sucesso ao gerar: mensagem de status "Relatório de {Mês/AAAA} gerado ({tamanho})." (ex.: "Relatório de Setembro/2026 gerado (48 KB)."). — fonte: app/Http/Controllers/Agency/ReportController.php:85-87
- [ ] METRICAS-080 — Erros de "Gerar PDF" aparecem no alerta de erro do layout do painel (primeiro erro da sessão) e no `@error('mes')` do componente (texto vermelho abaixo dos controles). — fonte: resources/views/layouts/app.blade.php:95-97; resources/views/livewire/reports/metrics-dashboard.blade.php:44
- [ ] METRICAS-081 — `/painel/relatorios` sem nenhum cliente acessível: redireciona para `/painel/clientes` com erro em `client` "Você precisa de ao menos um cliente atribuído para ver relatórios.". — fonte: app/Http/Controllers/Agency/ReportController.php:32-35
- [ ] METRICAS-082 — Download de relatório cujo arquivo sumiu do disco: 404 com a mensagem "O arquivo deste relatório não está mais no servidor. Gere-o de novo." (a página 404 do sistema não exibe essa mensagem; ver METRICAS-253). — fonte: app/Http/Controllers/ReportDownloadController.php:18
- [ ] METRICAS-083 — Parâmetros inválidos do CSV (`dias` fora de 7/30/90, `mes` fora de `AAAA-MM`) não geram erro: são ignorados e caem no padrão. Período inválido do painel também não gera erro: vira `30`. — fonte: app/Http/Controllers/Agency/ReportController.php:93-100; app/Livewire/Reports/MetricsDashboard.php:42-51

### Textos de dado ausente

- [ ] METRICAS-084 — Em todo o painel, PDF e e-mail, valor ausente é escrito "indisponível" (nunca "0" nem "—"); no CSV, célula vazia. — fonte: app/Livewire/Reports/MetricsDashboard.php:159-171; resources/views/reports/monthly.blade.php:2-3; app/Services/Reports/CsvExporter.php:85
- [ ] METRICAS-085 — Dicas de variação sem base: seguidores → "variação indisponível"; alcance → "sem base de comparação". — fonte: resources/views/livewire/reports/metrics-dashboard.blade.php:61-66; resources/views/reports/monthly.blade.php:69, 79

### Mensagens de erro da coleta (gravadas em `social_accounts.last_error`)

- [ ] METRICAS-086 — Token inválido/expirado (190): "O Instagram não reconhece mais o acesso desta conta. Clique em \"Reconectar\" e autorize novamente." — fonte: app/Services/Integrations/Instagram/InstagramApiException.php:164
- [ ] METRICAS-087 — Permissão negada (10): "A conta do Instagram não concedeu as permissões necessárias. Reconecte e aceite todas as permissões pedidas." — fonte: app/Services/Integrations/Instagram/InstagramApiException.php:165
- [ ] METRICAS-088 — Conta sem token gravado: a leitura lança erro com código 190 e mensagem "A conta {@usuario} não tem token de acesso: reconecte-a." (vai para o log; a conta recebe a mensagem acionável do 190). — fonte: app/Services/Integrations/Instagram/InstagramInsights.php:183-195; app/Jobs/Metrics/SyncAccountMetricsJob.php:79-83

### Logs (não aparecem para o usuário)

- [ ] METRICAS-089 — Aviso "Métricas: coleta da conta falhou" com `conta` (@usuario), `client_id`, `dia`, `permanente` (classificação do erro) e `erro` (mensagem já sem token). — fonte: app/Jobs/Metrics/SyncAccountMetricsJob.php:86-92
- [ ] METRICAS-090 — Aviso "Métricas: coleta do post falhou" com `post_id`, `conta`, `permanente`, `erro`. — fonte: app/Jobs/Metrics/SyncPostMetricsJob.php:53-58
- [ ] METRICAS-091 — Informativo "Relatório mensal gerado" com `client_id`, `mes`, `bytes`; aviso "Relatório mensal sem destinatário" com `client_id`, `mes`. — fonte: app/Jobs/Reports/GenerateMonthlyReportJob.php:47-51, 59-61
- [ ] METRICAS-092 — Nenhum log do subsistema contém token: mensagens de erro do cliente Instagram passam pela máscara de segredos (token e `app_secret`). — fonte: app/Services/Integrations/Instagram/InstagramApiException.php:35-51; app/Services/Integrations/Instagram/InstagramClient.php:230-274

### Saída dos comandos

- [ ] METRICAS-093 — `metrics:sync-accounts`: uma linha por conta "{@usuario}: coleta de {AAAA-MM-DD} enfileirada." e no fim "{n} conta(s) enfileirada(s) para {AAAA-MM-DD}.". — fonte: app/Console/Commands/SyncAccountMetrics.php:40-48
- [ ] METRICAS-094 — `metrics:sync-posts`: "{n} post(s) enfileirado(s) para coleta.". — fonte: app/Console/Commands/SyncPostMetrics.php:50
- [ ] METRICAS-095 — `reports:monthly`: uma linha por cliente "{nome}: relatório de {MM/AAAA} enfileirado com envio." (sem " com envio" quando `--sem-envio`) e no fim "{n} relatório(s) enfileirado(s) para {MM/AAAA}.". — fonte: app/Console/Commands/SendMonthlyReports.php:43-51
- [ ] METRICAS-096 — Descrições dos comandos: "Enfileira a coleta das métricas diárias de cada conta do Instagram conectada"; "Enfileira a coleta das métricas dos posts publicados recentemente"; "Gera e envia o relatório mensal em PDF de cada cliente". — fonte: app/Console/Commands/SyncAccountMetrics.php:24; app/Console/Commands/SyncPostMetrics.php:25; app/Console/Commands/SendMonthlyReports.php:26
- [ ] METRICAS-097 — Mensagem de sucesso exibida na página de relatórios da agência como alerta verde (`role="status"`). — fonte: resources/views/agency/reports.blade.php:17-19; resources/views/layouts/app.blade.php:91-93

## Permissões e isolamento entre clientes

- [ ] METRICAS-098 — Permissão única do subsistema: `reports.view`, presente nos **seis** papéis (owner, admin, gestor, criador, client_admin, client_viewer). — fonte: app/Support/Enums/Permission.php:48, 68-125 (ver também AUTH-061 a AUTH-067)
- [ ] METRICAS-099 — `ReportPolicy`: `viewAny` = usuário ativo com `reports.view`; `view` = ativo **e** alcança o cliente do relatório **e** `reports.view`; `create` = usuário de **agência** com `reports.view` (owner, admin, gestor e **criador** podem gerar PDF); `update`/`delete`/`restore`/`forceDelete` = agência **e** `view`. Não existe rota de edição ou exclusão de relatório. — fonte: app/Policies/ReportPolicy.php:12-53; app/Policies/Concerns/TenantAware.php:19-38 (ver também AUTH-158)
- [ ] METRICAS-100 — `MetricAccountDailyPolicy`: `viewAny` = `reports.view` global; `view` = a conta social existe **e** `allows(reports.view, conta.client_id)`; `create`/`update`/`delete` = sempre falso. — fonte: app/Policies/MetricAccountDailyPolicy.php:16-42 (ver também AUTH-150)
- [ ] METRICAS-101 — `MetricPostPolicy`: `viewAny` = `reports.view` global; `view` = o post existe **e** `allows(reports.view, post.client_id)`; `create`/`update`/`delete` = sempre falso. — fonte: app/Policies/MetricPostPolicy.php:16-42 (ver também AUTH-151)
- [ ] METRICAS-102 — "Alcançar o cliente": usuário inativo nunca alcança; owner e admin (agência) alcançam todos; os demais só os clientes vinculados. — fonte: app/Policies/Concerns/TenantAware.php:19-26; app/Models/User.php:101-106, 135-144
- [ ] METRICAS-103 — `/painel/relatorios`, `/painel/relatorios/{client}/exportar.csv` e `POST /painel/relatorios/{client}/gerar` exigem login e usuário de agência: usuário do portal é redirecionado para `/portal` (302) antes de qualquer policy. — fonte: routes/web.php:141, 156-159; app/Http/Middleware/EnsureAgencyUser.php:16-17
- [ ] METRICAS-104 — Índice da agência: autoriza `viewAny` em Report; a lista de clientes passa pelo escopo de tenant (só os acessíveis; owner/admin veem todos), em ordem de nome; `?cliente={ulid}` que não está nessa lista (inexistente ou de outro cliente) → **404**. — fonte: app/Http/Controllers/Agency/ReportController.php:26-44
- [ ] METRICAS-105 — CSV: autoriza `view` no cliente (`clients.view` + alcance) e `viewAny` em Report; gestor de outro cliente → **403**. — fonte: app/Http/Controllers/Agency/ReportController.php:47-50 (ver também AUTH-175, AUTH-292)
- [ ] METRICAS-106 — Gerar PDF: autoriza `view` no cliente e `create` em Report; usuário de agência que não alcança o cliente → 403. — fonte: app/Http/Controllers/Agency/ReportController.php:65-68 (ver também AUTH-175)
- [ ] METRICAS-107 — `{client}` e `{report}` na URL são resolvidos por `ulid` **sem** o escopo de tenant: ULID inexistente → 404; registro de outro cliente → a policy responde **403**. — fonte: app/Providers/AppServiceProvider.php:121-144 (ver também AUTH-085)
- [ ] METRICAS-108 — Download `/relatorios/{report}/baixar`: exige só login (mesma rota para painel e portal) e autoriza `view` no relatório; client_admin de outro cliente → 403; qualquer papel que alcance o cliente (inclusive client_viewer e criador) baixa. — fonte: routes/web.php:219-220; app/Http/Controllers/ReportDownloadController.php:14-16 (ver também AUTH-092, AUTH-293)
- [ ] METRICAS-109 — Painel de métricas (componente): autoriza `view` no cliente ao montar; gestor de outro cliente → **403**. — fonte: app/Livewire/Reports/MetricsDashboard.php:36-39 (ver também AUTH-291)
- [ ] METRICAS-110 — Portal `/portal/relatorios`: exige login e usuário do tipo cliente (agência é redirecionada para `/painel`); autoriza `viewAny` em Report; o cliente exibido é o **primeiro** cliente vinculado ao usuário (sem seletor). — fonte: routes/web.php:234-239; app/Http/Middleware/EnsureClientUser.php:15-16; app/Http/Controllers/Portal/ReportController.php:14-21
- [ ] METRICAS-111 — "Gerar PDF" só aparece fora do portal e para quem pode `create` em Report; "Exportar CSV" só aparece fora do portal. — fonte: resources/views/livewire/reports/metrics-dashboard.blade.php:8, 23-41
- [ ] METRICAS-112 — Portal nunca mostra nada técnico: sem "Exportar CSV", sem "Gerar PDF", sem o horário "04:10 UTC" e sem mencionar "Integrações" no estado vazio. — fonte: resources/views/livewire/reports/metrics-dashboard.blade.php:23-56 (ver também AUTH-193)
- [ ] METRICAS-113 — A lista de relatórios do painel passa pelo escopo de tenant além de filtrar pelo cliente exibido. — fonte: app/Livewire/Reports/MetricsDashboard.php:68-77
- [ ] METRICAS-114 — Serviços de agregação (`MetricsSummary`, `CsvExporter`, `MonthlyReportBuilder`) consultam posts e relatórios sem o escopo de tenant, filtrando explicitamente por `client_id`: a autorização acontece antes, na entrada (rota/componente/job). — fonte: app/Services/Metrics/MetricsSummary.php:122-131; app/Services/Reports/CsvExporter.php:55-58; app/Services/Reports/MonthlyReportBuilder.php:48-52
- [ ] METRICAS-115 — Jobs e comandos do subsistema rodam com o escopo de tenant suspenso explicitamente (`withoutRestriction`). — fonte: app/Jobs/Metrics/SyncAccountMetricsJob.php:38; app/Jobs/Metrics/SyncPostMetricsJob.php:33; app/Jobs/Reports/GenerateMonthlyReportJob.php:38; app/Console/Commands/SyncAccountMetrics.php:32; app/Console/Commands/SyncPostMetrics.php:32; app/Console/Commands/SendMonthlyReports.php:35
- [ ] METRICAS-116 — Identificadores públicos: relatórios e clientes aparecem em URL, e-mail e notificação só pelo `ulid` (`report_ulid`, `client_ulid`, `?cliente={ulid}`); linhas de métrica não têm identificador público. — fonte: app/Notifications/MonthlyReportReady.php:37, 48-57; resources/views/agency/reports.blade.php:11
- [ ] METRICAS-117 — O link "Ver relatórios" do e-mail leva o usuário de cliente a `/portal/relatorios` e o de agência a `/painel/relatorios?cliente={ulid}`. — fonte: app/Notifications/MonthlyReportReady.php:30, 37 (ver também APROVACAO-178)

## Telas e estados

### Página de relatórios da agência (`/painel/relatorios`)

- [ ] METRICAS-118 — Título "Relatórios", subtítulo = nome do cliente exibido; item "Relatórios" no menu do painel. — fonte: resources/views/agency/reports.blade.php:1-3; resources/views/layouts/app.blade.php:10
- [ ] METRICAS-119 — Seletor de cliente (rótulo acessível "Cliente") só quando o usuário tem mais de um cliente: formulário GET que se envia ao trocar a opção, valor = `ulid`, opções em ordem de nome, cliente atual selecionado; sem `?cliente`, abre o primeiro da lista. — fonte: resources/views/agency/reports.blade.php:6-15; app/Http/Controllers/Agency/ReportController.php:37-39
- [ ] METRICAS-120 — Abaixo, o painel de métricas do cliente em modo agência (recriado ao trocar de cliente). — fonte: resources/views/agency/reports.blade.php:21

### Página de relatórios do portal (`/portal/relatorios`)

- [ ] METRICAS-121 — Título "Relatórios", subtítulo "Como o perfil está indo"; item "Relatórios" no menu do portal. — fonte: resources/views/portal/reports.blade.php:1-3; resources/views/layouts/portal.blade.php:9 (ver também APROVACAO-138)
- [ ] METRICAS-122 — Usuário sem cliente vinculado: cartão com estado vazio "Nenhum perfil vinculado à sua conta" / "Peça à agência para vincular seu usuário ao cliente certo.". — fonte: resources/views/portal/reports.blade.php:6-11
- [ ] METRICAS-123 — Com cliente: o mesmo painel de métricas em modo portal. — fonte: resources/views/portal/reports.blade.php:12-14

### Painel de métricas (componente, agência e portal)

- [ ] METRICAS-124 — Topo: seletor "Período" (7 dias / 30 dias / 90 dias / Mês atual) que recalcula ao vivo; abaixo, "{dd/mm/AAAA} a {dd/mm/AAAA} · fuso {fuso do cliente}" (datas do intervalo no fuso do cliente). — fonte: resources/views/livewire/reports/metrics-dashboard.blade.php:12-21; app/Livewire/Reports/MetricsDashboard.php:93-98
- [ ] METRICAS-125 — Modo agência: botão "Exportar CSV" (link de download) e, para quem pode gerar, formulário com seletor "Mês do PDF" (rótulo só para leitor de tela; 12 meses) e botão "Gerar PDF" (POST comum, com CSRF). — fonte: resources/views/livewire/reports/metrics-dashboard.blade.php:23-41
- [ ] METRICAS-126 — Durante a troca de período mostra "Calculando…". — fonte: resources/views/livewire/reports/metrics-dashboard.blade.php:46
- [ ] METRICAS-127 — Estado vazio (`hasAnyData` falso): cartão "Ainda não há métricas para este período"; portal: "Os números do Instagram chegam aqui todo dia de madrugada, a partir do primeiro dia com a conta conectada."; agência: "A coleta roda diariamente às 04:10 UTC para contas conectadas. Se a conta acabou de ser conectada, os primeiros dados aparecem amanhã; se já faz mais tempo, confira em Integrações se a conta está saudável.". Os cartões, gráficos e tabelas não aparecem; a seção de PDFs aparece. — fonte: resources/views/livewire/reports/metrics-dashboard.blade.php:48-59, 170
- [ ] METRICAS-128 — Cartões (2 colunas no celular, 4 em telas grandes), na ordem: "Seguidores", "Alcance", "Impressões", "Engajamento médio". — fonte: resources/views/livewire/reports/metrics-dashboard.blade.php:60-70
- [ ] METRICAS-129 (corrigido) — "Seguidores": valor = seguidores no fim; dica "{+N} no período" com N em separador de milhar `.` (ex.: "+1.280 no período"; sinal "+" para zero ou positivo, negativo com "-"), ou "variação indisponível". A cor vai no **número grande do cartão** (a dica fica sempre cinza): verde (`emerald`) para variação ≥ 0, vermelha (`rose`) para negativa, neutra sem variação. — fonte: resources/views/livewire/reports/metrics-dashboard.blade.php:61-63; resources/views/components/stat.blade.php:1-18
- [ ] METRICAS-130 (corrigido) — "Alcance": valor = soma do período; dica "{+x,x%} vs. período anterior" ou "sem base de comparação". A cor vai no **número grande do cartão** (dica sempre cinza): verde para variação ≥ 0, âmbar (`amber`) para negativa, neutra sem variação. Os cartões "Impressões" e "Engajamento médio" ficam sempre na cor neutra (a variação de engajamento só aparece no texto da dica). — fonte: resources/views/livewire/reports/metrics-dashboard.blade.php:64-69; resources/views/components/stat.blade.php:4-14
- [ ] METRICAS-131 — "Impressões": valor = soma do período; dica fixa "soma dos dias com dado". — fonte: resources/views/livewire/reports/metrics-dashboard.blade.php:67
- [ ] METRICAS-132 — "Engajamento médio": valor em % com 1 casa; dica "{medidos} de {publicados} posts medidos" e, havendo variação, " · {+x,xx} p.p." (2 casas, "+" para zero ou positivo). — fonte: resources/views/livewire/reports/metrics-dashboard.blade.php:68-69
- [ ] METRICAS-133 — Gráfico "Alcance por dia": SVG `viewBox 0 0 100 100` sem preservar proporção, linha de base em y = 95, uma polilinha por segmento contínuo na **cor primária do cliente**, rótulo acessível "Alcance por dia"; embaixo, datas de início e fim do resumo. Sem dado: "Alcance diário indisponível neste período.". — fonte: resources/views/livewire/reports/metrics-dashboard.blade.php:73-86
- [ ] METRICAS-134 — Gráfico "Seguidores": mesma forma, cor `#059669`, rótulo acessível "Seguidores por dia"; embaixo, seguidores no início e no fim formatados. Sem dado: "Contagem de seguidores indisponível neste período.". — fonte: resources/views/livewire/reports/metrics-dashboard.blade.php:88-101
- [ ] METRICAS-135 — "Melhores posts do período": até 5 linhas com miniatura da primeira mídia (rota autenticada de miniatura, `alt` = texto alternativo da mídia ou nome do arquivo, carregamento preguiçoso), legenda limitada a 70 caracteres (ou "Sem legenda"), "{dd/mm/AAAA} · {tipo}" e, havendo permalink, " · ver no Instagram" (nova aba, `rel="noopener"`); à direita "alcance" e "engaj." da última coleta. — fonte: resources/views/livewire/reports/metrics-dashboard.blade.php:104-132
- [ ] METRICAS-136 — Sem post medido: estado vazio "Nenhum post medido no período" / "Os posts publicados entram aqui no dia seguinte à coleta de métricas.". — fonte: resources/views/livewire/reports/metrics-dashboard.blade.php:133-137
- [ ] METRICAS-137 — "Mês a mês": tabela com rolagem horizontal, colunas "Mês", "Posts", "Alcance", "Seguidores", "Engaj.", 6 linhas do mês mais antigo ao mais recente; posts sempre número; os demais "indisponível" quando nulos. — fonte: resources/views/livewire/reports/metrics-dashboard.blade.php:140-166
- [ ] METRICAS-138 — "Relatórios em PDF": uma linha por relatório com "{Mês/AAAA}", "gerado {dd/mm/AAAA HH:mm}" no fuso do cliente e, se enviado, " · enviado por e-mail"; botão "Baixar PDF". — fonte: resources/views/livewire/reports/metrics-dashboard.blade.php:170-184
- [ ] METRICAS-139 — Sem relatório: estado vazio "Nenhum relatório gerado ainda"; portal: "O relatório do mês chega por e-mail no dia 1 e fica guardado aqui."; agência: "Escolha o mês acima e clique em \"Gerar PDF\". No dia 1 de cada mês o sistema gera e envia sozinho.". — fonte: resources/views/livewire/reports/metrics-dashboard.blade.php:185-193
- [ ] METRICAS-140 — Estados vazios seguem o componente padrão: título + texto com o próximo passo, centralizados. — fonte: resources/views/components/empty-state.blade.php:1-11

### Melhores horários no composer

- [ ] METRICAS-141 — Com sugestões, abaixo do campo "Agendar para": "Melhores horários desta conta pelo histórico: {HHh} ({x,x}% de engajamento), …." — hora com 2 dígitos (ex.: "09h", "18h"), engajamento com 1 casa e vírgula, itens separados por ", " e ponto final. Sem sugestões, nada aparece. — fonte: resources/views/livewire/posts/post-composer.blade.php:154-159

### PDF (`reports/monthly`)

- [ ] METRICAS-142 — Página A4, margens 22 mm × 18 mm, fonte DejaVu Sans 11 px, `lang="pt-BR"`; título do documento "Relatório {mês por extenso minúsculo/AAAA} — {cliente}" (ex.: "Relatório setembro/2026 — Padaria Central"). — fonte: resources/views/reports/monthly.blade.php:9-16; app/Services/Reports/MonthlyReportBuilder.php:79, 91
- [ ] METRICAS-143 — White-label: título `h1` com o nome do cliente na cor primária; filete de 3 px na cor primária sob o cabeçalho e de 2 px sob cada `h2`; subtítulo "Resultados no Instagram · {Mês de AAAA}" (ex.: "Setembro de 2026"); à direita, o logo do cliente (44 px de altura, `alt` = nome do cliente) ou, sem logo, o nome da agência em negrito na cor primária. — fonte: resources/views/reports/monthly.blade.php:17-21, 41-57
- [ ] METRICAS-144 — Rodapé fixo em todas as páginas: "Relatório gerado por {agência} em {dd/mm/AAAA HH:mm no fuso do cliente} · Dados fornecidos pela API do Instagram. \"Indisponível\" = a plataforma não informou o dado.". — fonte: resources/views/reports/monthly.blade.php:32, 37-39
- [ ] METRICAS-145 — Mês sem dado (`hasAnyData` falso): só o parágrafo "Não há métricas coletadas para este mês. A coleta diária começa no dia seguinte à conexão da conta do Instagram.". — fonte: resources/views/reports/monthly.blade.php:59-60
- [ ] METRICAS-146 — "Visão geral do mês": 4 KPIs — "Seguidores" (fim; dica "{+N} no mês" em verde ou vermelho, ou "variação indisponível"), "Alcance" (dica "{+x,x%} vs. mês anterior" em verde/vermelho, ou "sem base de comparação"), "Impressões" (dica "soma dos dias com dado"), "Engajamento médio" (dica "{m} de {n} posts medidos"). — fonte: resources/views/reports/monthly.blade.php:62-95
- [ ] METRICAS-147 — "Comparativo com o mês anterior": colunas "Indicador", rótulo do mês anterior (ex.: "Ago/2026"; na falta "Mês anterior") e do mês (ex.: "Set/2026"; na falta `MM/AAAA`); linhas "Posts publicados", "Alcance", "Seguidores no fim do mês", "Visitas ao perfil", "Cliques no site", "Engajamento médio". — fonte: resources/views/reports/monthly.blade.php:5-6, 97-110
- [ ] METRICAS-148 — No comparativo, "Visitas ao perfil" e "Cliques no site" do mês anterior são sempre "indisponível" (fixo no template: o comparativo de meses não guarda esses números). — fonte: resources/views/reports/monthly.blade.php:106-107
- [ ] METRICAS-149 — "Melhores posts do mês": colunas "Data", "Post", "Alcance", "Curtidas", "Coment.", "Salvos", "Engaj."; legenda limitada a 80 caracteres (ou "Sem legenda") e, na linha de baixo, "{tipo} · {@conta}"; sem posts medidos: "Nenhum post publicado neste mês teve métricas coletadas.". — fonte: resources/views/reports/monthly.blade.php:112-135
- [ ] METRICAS-150 — "Alcance semana a semana": a série diária do mês em blocos de 7 dias a partir do dia 1 (o último bloco pode ser menor); colunas "Semana" ("{dd/mm} a {dd/mm}"), "Alcance" (soma dos dias com dado ou "indisponível"), "Seguidores no fim" (último valor não nulo do bloco ou "indisponível"). — fonte: resources/views/reports/monthly.blade.php:7, 137-153

### Downloads

- [ ] METRICAS-151 — Download do PDF: anexo com o nome de `filename()`, `Content-Type: application/pdf`, `Cache-Control: private, no-store`. — fonte: app/Http/Controllers/ReportDownloadController.php:20-23
- [ ] METRICAS-152 — Download do CSV: `Content-Type: text/csv; charset=UTF-8`, `Content-Disposition: attachment; filename="metricas-{slug do cliente}-{AAAA-MM-DD}-a-{AAAA-MM-DD}.csv"` (datas do início e do fim do intervalo, em UTC), `Cache-Control: no-store`. — fonte: app/Http/Controllers/Agency/ReportController.php:54-61

## Jobs, agendamentos e e-mails

### Agendamentos (UTC)

- [ ] METRICAS-153 — `coletar-metricas-contas`: diário às **04:10** (`10 4 * * *`), roda `metrics:sync-accounts`, sem sobreposição (trava de 30 min). — fonte: routes/console.php:91-96
- [ ] METRICAS-154 — `coletar-metricas-posts`: diário às **04:40** (`40 4 * * *`), roda `metrics:sync-posts`, sem sobreposição (30 min). Os horários são espaçados "para não concentrar CPU"; cada comando só enfileira. — fonte: routes/console.php:91-101
- [ ] METRICAS-155 — `relatorios-mensais`: dia **1** às **09:00** (`0 9 1 * *`, 06:00 em Brasília), roda `reports:monthly`, sem sobreposição (60 min). — fonte: routes/console.php:103-107

### Coleta de contas

- [ ] METRICAS-156 — `metrics:sync-accounts [--dia=AAAA-MM-DD]`: dia em UTC; padrão **ontem** (UTC), "o único já fechado". — fonte: app/Console/Commands/SyncAccountMetrics.php:14-30
- [ ] METRICAS-157 — Enfileira um job por conta com `platform = instagram`, `connection_status = connected` e não excluída, em ordem de id, com o id da conta e a data `AAAA-MM-DD`. — fonte: app/Console/Commands/SyncAccountMetrics.php:32-45; app/Models/SocialAccount.php:102-105
- [ ] METRICAS-158 — `SyncAccountMetricsJob(socialAccountId, date)`: uma tentativa; conta inexistente ou que precisa reconectar (status diferente de `connected`) → termina sem fazer nada. — fonte: app/Jobs/Metrics/SyncAccountMetricsJob.php:29-43; app/Models/SocialAccount.php:129-132
- [ ] METRICAS-159 — Faz 3 chamadas à API (campos da conta, série do dia e valores totais do dia; mais as tentativas de fallback do código 100) e grava/atualiza a linha do dia (METRICAS-023 a METRICAS-025). — fonte: app/Jobs/Metrics/SyncAccountMetricsJob.php:45-73

### Coleta de posts

- [ ] METRICAS-160 — `metrics:sync-posts [--dias=30] [--limite=200]`: ambos com mínimo 1; enfileira posts com `status = published`, `external_post_id` preenchido, `published_at` ≥ agora − `dias` (instante exato, não início do dia), conta social `connected` e não excluída, post não excluído; do mais recente para o mais antigo; no máximo `limite` por execução ("protege a cota horária da API"). — fonte: app/Console/Commands/SyncPostMetrics.php:14-48
- [ ] METRICAS-161 — `SyncPostMetricsJob(postId)`: uma tentativa; termina sem fazer nada se o post não existe (ou foi excluído), não está `published`, não tem `external_post_id`, ou a conta não existe/precisa reconectar. — fonte: app/Jobs/Metrics/SyncPostMetricsJob.php:27-44
- [ ] METRICAS-162 — Faz 2 chamadas à API (campos da mídia e insights; mais os fallbacks do código 100) e grava/atualiza o ponto do dia (METRICAS-026/027). — fonte: app/Jobs/Metrics/SyncPostMetricsJob.php:46-80

### Relatório mensal

- [ ] METRICAS-163 — `reports:monthly [--mes=AAAA-MM] [--sem-envio]`: mês padrão = **mês anterior** (UTC); `--sem-envio` só gera o PDF. — fonte: app/Console/Commands/SendMonthlyReports.php:22-33
- [ ] METRICAS-164 — Enfileira `GenerateMonthlyReportJob(clientId, 'AAAA-MM', enviar)` para cada cliente selecionado (METRICAS-075). — fonte: app/Console/Commands/SendMonthlyReports.php:43-45
- [ ] METRICAS-165 — `GenerateMonthlyReportJob`: uma tentativa; cliente inexistente (ou excluído) → termina; gera o PDF do mês com `generated_by` nulo e registra "Relatório mensal gerado"; sem envio pedido, termina aí. — fonte: app/Jobs/Reports/GenerateMonthlyReportJob.php:24-55
- [ ] METRICAS-166 — Com envio: sem destinatário → aviso "Relatório mensal sem destinatário" e nada é enviado (`sent_at` continua como estava); com destinatários → envia `MonthlyReportReady` a todos e grava `sent_at = agora`. — fonte: app/Jobs/Reports/GenerateMonthlyReportJob.php:57-66 (ver também APROVACAO-177)

### E-mail e notificação "Relatório do mês" (`MonthlyReportReady`)

- [ ] METRICAS-167 — Notificação enfileirada, canais `mail` e `database`. — fonte: app/Notifications/MonthlyReportReady.php:15-25 (ver também APROVACAO-149)
- [ ] METRICAS-168 — Assunto "Relatório de {Mês/AAAA} — {cliente}"; título do e-mail igual ao assunto. — fonte: app/Notifications/MonthlyReportReady.php:33; resources/views/mail/monthly-report-ready.blade.php:2 (ver também APROVACAO-178)
- [ ] METRICAS-169 — Corpo: "O relatório mensal de resultados no Instagram está pronto. O PDF vai em anexo e também fica disponível para download a qualquer momento."; botão "Ver relatórios" (METRICAS-117); "Os números vêm direto da API do Instagram. Quando um dado não é informado pela plataforma, o relatório mostra \"indisponível\" em vez de estimar."; assinatura = nome da agência. — fonte: resources/views/mail/monthly-report-ready.blade.php:1-15
- [ ] METRICAS-170 — Anexo: o PDF do relatório, com o nome de `filename()` e MIME `application/pdf`, **só se o arquivo existir** no disco (senão o e-mail sai sem anexo). — fonte: app/Notifications/MonthlyReportReady.php:40-42
- [ ] METRICAS-171 — Registro in-app: `{tipo: 'relatorio_mensal', report_ulid, cliente: nome, client_ulid, periodo: 'Mês/AAAA'}`. — fonte: app/Notifications/MonthlyReportReady.php:47-57 (ver também APROVACAO-179)

## Integrações externas

### Instagram API with Instagram Login (`graph.instagram.com`)

- [ ] METRICAS-172 — Base das chamadas: `https://graph.instagram.com/{IG_API_VERSION}/{caminho}` (versão padrão `v23.0`); `access_token` no query string; `GET` com `Accept: application/json`, `User-Agent: Recjota/1.0 (+{APP_URL})`, tempo limite de 8 s por chamada e 3 s de conexão. — fonte: app/Services/Integrations/Instagram/InstagramClient.php:192-200, 277-296, 439-449; config/services.php:38-56
- [ ] METRICAS-173 — Snapshot da conta: `GET /{ig-user-id}?fields=followers_count,follows_count,media_count` (`ig-user-id` = `social_accounts.external_id`; token = `access_token` decifrado da conta). — fonte: app/Services/Integrations/Instagram/InstagramInsights.php:30-43, 178-195
- [ ] METRICAS-174 — Série do dia: `GET /{ig-user-id}/insights?metric=reach,impressions&period=day&since={00:00:00 UTC do dia, epoch}&until={23:59:59 UTC do dia, epoch}`; recusado com 100 → `metric=reach`. — fonte: app/Services/Integrations/Instagram/InstagramInsights.php:50-56
- [ ] METRICAS-175 — Valores totais do dia: `GET /{ig-user-id}/insights?metric=profile_views,website_clicks&period=day&since=…&until=…&metric_type=total_value` (a API só entrega essas métricas com `metric_type=total_value`); recusado com 100 → `metric=profile_views`. — fonte: app/Services/Integrations/Instagram/InstagramInsights.php:45-57
- [ ] METRICAS-176 — Campos da mídia: `GET /{media-id}?fields=like_count,comments_count,media_type,media_product_type` (`media-id` = `posts.external_post_id`). — fonte: app/Services/Integrations/Instagram/InstagramInsights.php:68-80
- [ ] METRICAS-177 — Insights da mídia: `GET /{media-id}/insights?metric=…` sem `period`, conjuntos em ordem — Reel e vídeo no feed: `reach,saved,shares,views,plays` → `reach,saved,shares,views` → `reach,saved`; Story: `reach,views,impressions` → `reach`; demais (imagem no feed, carrossel): `reach,saved,shares,views,impressions` → `reach,saved,shares,views` → `reach,saved`. — fonte: app/Services/Integrations/Instagram/InstagramInsights.php:82-88
- [ ] METRICAS-178 — Formato de resposta lido: `{"data": [{"name": …, "values": [{"value": N}]}]}` (série e mídia) ou `{"data": [{"name": …, "total_value": {"value": N}}]}` (valor total); campos da conta/mídia como chaves de primeiro nível. — fonte: app/Services/Integrations/Instagram/InstagramInsights.php:147-171; tests/Fixtures/instagram/account_insights_series.json; tests/Fixtures/instagram/account_insights_total_value.json
- [ ] METRICAS-179 — Erros: resposta HTTP de falha vira erro de domínio com `code`, `error_subcode`, `type`, status HTTP, `fbtrace_id` e `error_user_msg` do corpo `{"error": {...}}` (mensagem "Instagram API: {message}" ou "HTTP {status} sem corpo de erro reconhecível"); falha de rede (inclusive tempo esgotado) vira erro de rede "Falha de rede ao falar com o Instagram ({classe}): {detalhe}"; corpo que não é JSON vira "Resposta inesperada do Instagram: corpo não é JSON (…)". — fonte: app/Services/Integrations/Instagram/InstagramApiException.php:53-104; app/Services/Integrations/Instagram/InstagramClient.php:230-274
- [ ] METRICAS-180 — Classificação usada no log (`permanente`): 190, 10, 100, 24, 36 permanentes; 1, 2, 4, 17, 32, 613, HTTP ≥ 500 e rede transitórios; código desconhecido → transitório. Na coleta, só 190 e 10 têm efeito (METRICAS-028) e 100 dispara o fallback (METRICAS-020). — fonte: app/Services/Integrations/Instagram/InstagramApiException.php:12-33, 106-154
- [ ] METRICAS-181 — Cabeçalhos de uso `X-App-Usage` e `X-Business-Use-Case-Usage` registrados em log a cada resposta; qualquer bucket acima de 80% vira aviso. — fonte: app/Services/Integrations/Instagram/InstagramClient.php:298-335
- [ ] METRICAS-182 — Fixtures reais usadas pelos testes do subsistema: `account_fields`, `account_insights_series`, `account_insights_total_value`, `error_100_metric`, `media_fields`, `media_insights_feed`, `media_insights_reels`, `error_190` (já copiadas para `webapp/tests/fixtures/instagram/`; `media_insights_minimal`, `error_10_permission` e `error_4` existem e não são usadas por estes testes). — fonte: tests/Feature/Reports/MetricsCollectionTest.php:66-214; tests/Fixtures/instagram/

### Geração de PDF

- [ ] METRICAS-183 — HTML → PDF com Dompdf (PHP puro): acesso remoto desligado (tudo o que o PDF usa vai embutido), parser HTML5, fonte padrão DejaVu Sans, papel A4; o resultado começa com `%PDF`. — fonte: app/Services/Reports/MonthlyReportBuilder.php:73-95; composer.json:13

## Casos de borda

- [ ] METRICAS-184 — Fuso negativo (ex.: São Paulo) no painel: o intervalo local é convertido para UTC e depois ampliado para dias UTC inteiros; "30 dias" em 22/09 (12:00 local) vira 24/08 00:00 UTC a 23/09 23:59:59 UTC — a série diária tem **31** pontos (o último, "amanhã" em UTC, normalmente vazio) e entram posts publicados até o fim do dia UTC seguinte. — fonte: app/Livewire/Reports/MetricsDashboard.php:80-91; app/Services/Metrics/MetricsSummary.php:34-35, 186-203
- [ ] METRICAS-185 — Os rótulos de data sob o gráfico "Alcance por dia" mostram `from`/`to` do resumo (00:00 e 23:59:59 UTC) convertidos para o fuso do cliente: em São Paulo aparecem o dia **anterior** ao início pedido e a data UTC final (ex.: "23/08/2026" e "23/09/2026"), diferente do texto do topo ("24/08/2026 a 22/09/2026"). — fonte: resources/views/livewire/reports/metrics-dashboard.blade.php:84; app/Livewire/Reports/MetricsDashboard.php:93-98
- [ ] METRICAS-186 — CSV com fuso negativo: o fim do intervalo vira o dia seguinte em UTC, então o nome do arquivo termina na data de amanhã (ex.: `…-2026-08-24-a-2026-09-23.csv`) e, com `mes`, o CSV inclui as linhas e posts do **dia 1 do mês seguinte** em UTC (ex.: setembro → até 01/10 23:59:59 UTC). — fonte: app/Http/Controllers/Agency/ReportController.php:54-55, 96-104; app/Services/Reports/CsvExporter.php:24-25
- [ ] METRICAS-187 — "Exportar CSV" em "Mês atual" usa o mês em UTC (`now()`), que nas primeiras horas do dia 1 (UTC) já é o mês seguinte para o cliente em fuso negativo — enquanto o painel mostra o mês local. — fonte: resources/views/livewire/reports/metrics-dashboard.blade.php:25
- [ ] METRICAS-188 — `Carbon::createFromFormat('Y-m', …)` sem `!` preenche o dia com o dia corrente: nos dias 29, 30 e 31, escolher um mês com menos dias transborda para o mês seguinte (ex.: em 31/10, "2026-09" vira 01/10 → relatório de **outubro**; também no CSV com `mes`). Comportamento do PHP, não intencional — **não replicar**: o webapp deve interpretar `AAAA-MM` como o mês informado. — fonte: app/Http/Controllers/Agency/ReportController.php:71, 97 (comportamento do framework)
- [ ] METRICAS-189 — A recusa de mês futuro compara com o mês corrente em UTC, e as opções do seletor usam o mês do fuso do cliente: no fim do último dia do mês (após 21:00 em São Paulo) o POST aceita o mês seguinte, que o seletor ainda não oferece. — fonte: app/Http/Controllers/Agency/ReportController.php:73; app/Livewire/Reports/MetricsDashboard.php:101-112
- [ ] METRICAS-190 — O POST de geração aceita qualquer mês passado (inclusive anterior aos 12 do seletor e anterior à conexão da conta); sem dados, o PDF sai com o parágrafo de mês vazio. — fonte: app/Http/Controllers/Agency/ReportController.php:70-75; resources/views/reports/monthly.blade.php:59-60
- [ ] METRICAS-191 — O PDF usa o mês em UTC: um post publicado entre 00:00 e 03:00 UTC do dia 1 entra no mês novo, mas aparece com data do último dia do mês anterior (exibida no fuso do cliente). — fonte: app/Services/Reports/MonthlyReportBuilder.php:32-34; resources/views/reports/monthly.blade.php:124
- [ ] METRICAS-192 — Seguidores gravados no dia D vêm do snapshot tirado na coleta (por padrão às ~04:10 UTC de D+1); `--dia` para um dia antigo grava os seguidores **de hoje** naquele dia (e sobrescreve o que havia). — fonte: app/Jobs/Metrics/SyncAccountMetricsJob.php:48, 63-66; app/Console/Commands/SyncAccountMetrics.php:28-30
- [ ] METRICAS-193 — Dia perdido (job falhou por rate limit, 5xx ou rede) não é recoletado automaticamente: o agendamento sempre pede "ontem"; só `--dia` recupera. — fonte: app/Console/Commands/SyncAccountMetrics.php:28-30; app/Jobs/Metrics/SyncAccountMetricsJob.php:29, 50-53
- [ ] METRICAS-194 — Cliente com várias contas: seguidores no início/fim e no comparativo somam só as contas que têm dado **naquela data**; conta sem coleta no dia escolhido fica de fora da soma. — fonte: app/Services/Metrics/MetricsSummary.php:139-145, 226-235
- [ ] METRICAS-195 — Métricas de contas excluídas (soft delete) continuam no resumo e no CSV (com o @ da conta); "conta removida" só aparece se a linha da conta não existir mais. — fonte: app/Services/Metrics/MetricsSummary.php:36; app/Services/Reports/CsvExporter.php:31, 42
- [ ] METRICAS-196 — Posts recebem coleta diária enquanto estiverem nos últimos 30 dias (até ~30 pontos por post); depois, a última coleta fica congelada e é a usada em painéis, PDF e CSV. — fonte: app/Console/Commands/SyncPostMetrics.php:22, 37; app/Models/Post.php:152-156
- [ ] METRICAS-197 — Com mais de 200 posts publicados nos últimos 30 dias (somando todos os clientes), os mais antigos ficam sem coleta naquele dia (limite por execução, ordem do mais recente). — fonte: app/Console/Commands/SyncPostMetrics.php:23, 39-40
- [ ] METRICAS-198 — `metrics:sync-posts` não filtra pela plataforma da conta (só `metrics:sync-accounts` exige `instagram`). — fonte: app/Console/Commands/SyncPostMetrics.php:33-41; app/Console/Commands/SyncAccountMetrics.php:35
- [ ] METRICAS-199 — Um post com coleta mas taxa nula conta como "medido" (entra em `postsMeasured` e na lista de melhores, no fim), mas não entra na média de engajamento: "3 de 4 posts medidos" com média de 2 posts. — fonte: app/Services/Metrics/MetricsSummary.php:45, 69, 72-73, 171-180
- [ ] METRICAS-200 — Com o mesmo engajamento, desempata o maior alcance; taxa nula vai para depois de qualquer taxa (inclusive 0). — fonte: app/Services/Metrics/MetricsSummary.php:73
- [ ] METRICAS-201 — Alcance anterior igual a 0 → variação do alcance "sem base de comparação" (não divide por zero). — fonte: app/Support/DataObjects/MetricsPeriodSummary.php:52-59
- [ ] METRICAS-202 — Variação zero aparece com sinal: seguidores "+0 no período"/"+0 no mês"; engajamento "+0,00 p.p."; já o alcance com variação 0 sai "0,0%" (o "+" só para valor > 0). — fonte: resources/views/livewire/reports/metrics-dashboard.blade.php:62, 69; app/Livewire/Reports/MetricsDashboard.php:170; resources/views/reports/monthly.blade.php:70
- [ ] METRICAS-203 (corrigido) — Período sem nenhum `followers` não nulo (sem linha diária, ou só linhas com `followers` nulo): as duas pontas caem no **mesmo** dia — o último dia com seguidores anterior ao período (a busca vai até o fim do primeiro dia e até o fim do último, mas dentro do período não há dado) —, então início = fim e a variação sai **0** ("+0 no período", "+0 no mês"), nunca uma variação real; só sai "variação indisponível" quando não existe nenhum dado anterior. O painel mostra o estado vazio só se também não houver linha diária nem post medido (METRICAS-042); fora disso os cartões aparecem com esse "+0". — fonte: app/Services/Metrics/MetricsSummary.php:61-62, 135-161; resources/views/livewire/reports/metrics-dashboard.blade.php:61-63
- [ ] METRICAS-204 — Gráfico com todos os valores iguais: amplitude 1, a linha fica em y = 95 (na base). Segmento de um ponto só (dia isolado entre buracos) gera polilinha de um ponto (invisível). — fonte: app/Livewire/Reports/MetricsDashboard.php:130-150
- [ ] METRICAS-205 — Melhor horário usa todo o histórico da conta (posts de qualquer idade) e ignora horas com um único post; com 30 posts mas todos em horas distintas, a lista sai vazia. — fonte: app/Services/Metrics/MetricsSummary.php:92-116
- [ ] METRICAS-206 — Na leitura de série só o primeiro valor (`values[0]`) é usado, mesmo que a API devolva mais de um. — fonte: app/Services/Integrations/Instagram/InstagramInsights.php:155-157
- [ ] METRICAS-207 — Story: impressões caem para `views` quando `impressions` não vem; Reel e vídeo no feed nunca têm impressões (só visualizações de vídeo). — fonte: app/Services/Integrations/Instagram/InstagramInsights.php:84, 95
- [ ] METRICAS-208 — Campos coletados e nunca exibidos: `follows` (conta), `impressions` e `video_views` (post) não aparecem no painel, no PDF nem no CSV; `media_count` só fica no `raw`; `last_synced_at` não aparece em nenhuma tela. — fonte: app/Jobs/Metrics/SyncAccountMetricsJob.php:63-73; app/Jobs/Metrics/SyncPostMetricsJob.php:70-79; app/Services/Reports/CsvExporter.php:29, 53
- [ ] METRICAS-209 — Regerar um mês (manual ou pelo job do dia 1) reaproveita o registro: `generated_by` passa a ser quem gerou por último (nulo se foi o job), `generated_at` muda, `sent_at` **permanece** o do envio anterior, o caminho do arquivo muda e o arquivo antigo é apagado. — fonte: app/Services/Reports/MonthlyReportBuilder.php:48-68
- [ ] METRICAS-210 — `sent_at` marca o momento em que a notificação foi **enfileirada**, não a entrega do e-mail. — fonte: app/Jobs/Reports/GenerateMonthlyReportJob.php:65-66; app/Notifications/MonthlyReportReady.php:15
- [ ] METRICAS-211 — O envio automático escolhe clientes com qualquer conta social não excluída, mesmo `expired`/`revoked` (o comentário diz "com conta conectada"); clientes `paused` ou `churned` ficam de fora. — fonte: app/Console/Commands/SendMonthlyReports.php:15-19, 36-41; app/Support/Enums/ClientStatus.php:9-11
- [ ] METRICAS-212 — Cliente ativo sem `client_admin` nem gestor vinculado: o PDF é gerado e fica disponível no painel, mas ninguém recebe e `sent_at` fica nulo. — fonte: app/Jobs/Reports/GenerateMonthlyReportJob.php:57-63
- [ ] METRICAS-213 — Falha do construtor dentro do job (ex.: erro ao renderizar) não tem retry (uma tentativa) nem aviso ao usuário. — fonte: app/Jobs/Reports/GenerateMonthlyReportJob.php:28, 45
- [ ] METRICAS-214 — `--mes` de `reports:monthly` não é validado: valor fora de `AAAA-MM` gera erro de interpretação de data no comando. — fonte: app/Console/Commands/SendMonthlyReports.php:30-32
- [ ] METRICAS-215 — Usuário do portal vinculado a mais de um cliente vê só o primeiro vínculo (sem ordem definida) em `/portal/relatorios`. — fonte: app/Http/Controllers/Portal/ReportController.php:19
- [ ] METRICAS-216 — A mensagem de sucesso da geração aparece **duas vezes** na página da agência: no alerta do layout e no alerta da própria página. — fonte: resources/views/layouts/app.blade.php:91-93; resources/views/agency/reports.blade.php:17-19
- [ ] METRICAS-217 — O topo do painel mostra o identificador IANA do fuso ("fuso America/Sao_Paulo"), inclusive no portal. — fonte: resources/views/livewire/reports/metrics-dashboard.blade.php:20
- [ ] METRICAS-218 — O cache de 5 min não é invalidado por coleta nova, geração de PDF ou troca de dados: o painel pode mostrar números de até 5 min atrás. — fonte: app/Livewire/Reports/MetricsDashboard.php:56-66
- [ ] METRICAS-219 — A página da agência abre no primeiro cliente por ordem alfabética quando não há `?cliente`; o link do e-mail e o redirecionamento após gerar sempre levam `?cliente={ulid}`. — fonte: app/Http/Controllers/Agency/ReportController.php:37-39, 85-86; app/Notifications/MonthlyReportReady.php:37
- [ ] METRICAS-220 — `back()` após erro de geração volta à página de origem (normalmente `/painel/relatorios?cliente=…`); sem página de origem, volta à raiz. — fonte: app/Http/Controllers/Agency/ReportController.php:74, 82 (comportamento do framework)
- [ ] METRICAS-221 — O nome da agência no PDF e na assinatura do e-mail vem do `.env` quando gerado pelo job (as configurações salvas na tela só valem em requisições web); na geração sob demanda vale o nome salvo. — fonte: app/Services/Reports/MonthlyReportBuilder.php:42; app/Http/Middleware/ApplyAgencySettings.php:14-35 (ver também CLIENTES-202)
- [ ] METRICAS-222 — Os escopos pedidos no OAuth do Instagram são `instagram_business_basic`, `instagram_business_content_publish` e `instagram_business_manage_comments` (sem um escopo específico de insights). Se a API recusar insights com permissão negada (10), a coleta marca a conta como `expired` com a mensagem de permissões. Conferir na reescrita se a coleta funciona com esses escopos. — fonte: config/services.php:47-51; app/Jobs/Metrics/SyncAccountMetricsJob.php:79-83
- [ ] METRICAS-223 — Conta marcada `expired` pela coleta para de ser coletada (comandos e jobs só olham contas `connected`) e também deixa de publicar até ser reconectada. — fonte: app/Console/Commands/SyncAccountMetrics.php:36; app/Console/Commands/SyncPostMetrics.php:38; app/Models/SocialAccount.php:129-132
- [ ] METRICAS-224 — Coleta de post com conta expirada no meio do lote: os demais jobs da mesma conta, ao rodarem, encontram a conta `expired` e terminam sem chamar a API. — fonte: app/Jobs/Metrics/SyncPostMetricsJob.php:40-44
- [ ] METRICAS-225 — Post despublicado/excluído entre o enfileiramento e a execução: o job termina sem gravar. — fonte: app/Jobs/Metrics/SyncPostMetricsJob.php:34-38
- [ ] METRICAS-226 — Valor não numérico vindo da API (ex.: string vazia, objeto) é tratado como indisponível (nulo), não como zero. — fonte: app/Services/Integrations/Instagram/InstagramInsights.php:173-176
- [ ] METRICAS-227 — A dica "{m} de {n} posts medidos" conta só posts publicados **no período**; um post antigo coletado dentro do período não entra. — fonte: app/Services/Metrics/MetricsSummary.php:44-45, 67-68
- [ ] METRICAS-228 — No comparativo do PDF, "Posts publicados" do mês anterior usa `indisponível` só se o mês não estiver na lista de 6 meses (na prática sempre está, e aparece o número, inclusive 0). — fonte: resources/views/reports/monthly.blade.php:5, 103
- [ ] METRICAS-229 — O comparativo de 6 meses do painel termina no mês do fim do intervalo em UTC; em fuso negativo, durante todo o último dia do mês local o fim já cai no dia 1 seguinte (UTC), então o comparativo mostra o mês seguinte (vazio) e perde o mês mais antigo. — fonte: app/Services/Metrics/MetricsSummary.php:210-216; app/Livewire/Reports/MetricsDashboard.php:82-90
- [ ] METRICAS-230 — Legenda vazia aparece como "Sem legenda" no painel e no PDF, e como célula vazia no CSV. — fonte: resources/views/livewire/reports/metrics-dashboard.blade.php:118; resources/views/reports/monthly.blade.php:125; app/Services/Reports/CsvExporter.php:70
- [ ] METRICAS-231 — Logo cadastrado mas ausente do disco: o PDF cai para o nome da agência, sem erro. — fonte: app/Services/Reports/MonthlyReportBuilder.php:99-103
- [ ] METRICAS-232 — Download de relatório com arquivo apagado do disco responde 404 (o registro continua listado no painel com "Baixar PDF"). — fonte: app/Http/Controllers/ReportDownloadController.php:18; resources/views/livewire/reports/metrics-dashboard.blade.php:174-184
- [ ] METRICAS-233 — Exclusão LGPD do cliente apaga os arquivos PDF de todos os relatórios (sem escopo) antes de apagar os registros; a exportação LGPD inclui `relatorios`, as métricas de cada post (`metricas`) e `metricas_da_conta`. — fonte: app/Actions/Clients/DeleteClientData.php:48-52; app/Actions/Clients/ExportClientData.php:91-109 (ver também CLIENTES-029, CLIENTES-030, CLIENTES-035)

## Comportamentos cobertos por testes

### tests/Feature/Reports/MetricsCollectionTest.php

Ambiente: cliente com fuso `America/Sao_Paulo`, conta com `external_id` `17841405793187218` e token fictício; mídia `17895695668004550`; API `v23.0`; respostas por `Http::fake` com as fixtures reais.

- [ ] METRICAS-234 — `test_insights_da_conta_usam_serie_e_total_value_e_toleram_metrica_recusada`: campos → `account_fields`; `metric=reach,impressions` → `error_100_metric` (400); `metric=reach` → `account_insights_series`; `metric=profile_views,website_clicks` → `account_insights_total_value`. Resultado: seguidores 4321, seguindo 210, alcance 1530, impressões **nulas** ("impressions recusada pela API vira indisponível, não zero"), visitas ao perfil 87, cliques 12; alguma requisição levou `metric_type=total_value` e `period=day`. — fonte: tests/Feature/Reports/MetricsCollectionTest.php:66-87
- [ ] METRICAS-235 — `test_insights_de_midia_mapeiam_views_conforme_o_tipo_e_calculam_engajamento`: imagem no feed — conjunto com `impressions` recusado (100), `reach,saved,shares,views` → `media_insights_feed`: alcance 3200, curtidas 240, comentários 18, salvos 45, compartilhamentos 9, impressões 4100 (vindas de `views`), visualizações de vídeo nulas, engajamento `round((240+18+45+9)/3200×100, 4)` = 9,75; Reel — `reach,saved,shares,views,plays` → `media_insights_reels`: alcance 9800, visualizações de vídeo 15400 (de `views`), impressões nulas. — fonte: tests/Feature/Reports/MetricsCollectionTest.php:89-117
- [ ] METRICAS-236 — `test_sem_alcance_o_engajamento_e_indisponivel`: todos os insights recusados com 100 → alcance nulo, curtidas 240 (dos campos), engajamento nulo e `raw['insights']` contém `indisponivel`. — fonte: tests/Feature/Reports/MetricsCollectionTest.php:119-133
- [ ] METRICAS-237 — `test_comandos_enfileiram_so_contas_conectadas_e_posts_publicados_recentes`: com uma conta expirada e posts recente (3 dias), antigo (45 dias), sem `external_post_id`, de conta expirada e agendado: `metrics:sync-accounts` imprime "1 conta(s) enfileirada(s) para {ontem}" e despacha 1 job, da conta conectada; `metrics:sync-posts` imprime "1 post(s) enfileirado(s)" e despacha só o post recente. — fonte: tests/Feature/Reports/MetricsCollectionTest.php:135-161
- [ ] METRICAS-238 — `test_job_da_conta_grava_uma_linha_por_dia_e_atualiza_ao_repetir`: o job rodado 2× para ontem deixa **uma** linha com a data de ontem, seguidores 4321, alcance 1530, impressões nulas (a série não trouxe), visitas 87, e preenche `last_synced_at`. — fonte: tests/Feature/Reports/MetricsCollectionTest.php:163-182
- [ ] METRICAS-239 — `test_job_do_post_grava_a_coleta_do_dia_e_token_revogado_marca_a_conta`: 2× no mesmo dia → uma linha (alcance 3200, curtidas 240, engajamento ≈ 9,75, `collected_at` = hoje 00:00); um dia depois → 2 linhas e `latestMetric` com alcance 3200; outro post cujas chamadas dão `error_190` → conta `expired` e `last_error` contendo "Reconectar". — fonte: tests/Feature/Reports/MetricsCollectionTest.php:184-214
- [ ] METRICAS-240 — `test_agendamentos_de_metricas_e_relatorio_estao_registrados_sem_schedule_command`: existem `coletar-metricas-contas` (`10 4 * * *`), `coletar-metricas-posts` (`40 4 * * *`) e `relatorios-mensais` (`0 9 1 * *`), cada um como `Schedule::call` (não `Schedule::command`) e com `withoutOverlapping`. — fonte: tests/Feature/Reports/MetricsCollectionTest.php:216-228

### tests/Feature/Reports/ReportsTest.php

Ambiente: relógio congelado em **2026-09-22 15:00 UTC**; disco `local` falso; cliente "Padaria Central", fuso `America/Sao_Paulo`, cor primária `#B45309`; gestor vinculado. Massa `seedMetrics`: dias −29 a −1 com coleta, exceto −10 e −11 (27 linhas), seguidores `4000 + (30 − i) × 10` (4010 a 4290), alcance `100 + i`, impressões nulas, visitas 5, cliques nulos; "Post campeão do mês" (há 5 dias; coletas há 4 dias: alcance 1000, taxa 12 — e há 1 dia: alcance 1500, taxa 12), "Post mediano" (há 8 dias; alcance 800, taxa 3), "Post sem alcance" (há 2 dias; alcance e taxa nulos, 5 curtidas, 0 nos demais) e "Post ainda sem coleta" (há 1 dia).

- [ ] METRICAS-241 — `test_resumo_agrega_soma_so_o_que_existe_e_ordena_os_melhores_posts`: `forClient(agora − 29 dias, agora)` → `hasAnyData`, seguidores 4010 → 4290 (variação 280), impressões e cliques **nulos**, visitas 135 (5 × 27), 4 publicados, 3 medidos, engajamento 7,5 ("(12 + 3) / 2"), melhores = campeão, mediano, sem alcance; o campeão usa a coleta mais recente (alcance 1500); série com 30 pontos e o dia −10 com alcance nulo; 6 meses, o último `2026-09`; alcance anterior nulo e variação nula. Período de 7 dias há 2 anos → `hasAnyData` falso e seguidores no fim nulos. — fonte: tests/Feature/Reports/ReportsTest.php:95-123
- [ ] METRICAS-242 — `test_melhor_horario_so_existe_com_trinta_posts_medidos`: 29 posts às 21:00 UTC com taxa 8 → lista vazia; mais 2 posts às 12:00 UTC (há 40 e 41 dias) com taxa 1 → primeiro horário 18 ("21h UTC = 18h em Brasília") com 8,0, segundo 9; o composer com a conta selecionada mostra "Melhores horários desta conta" e "18h". — fonte: tests/Feature/Reports/ReportsTest.php:125-152
- [ ] METRICAS-243 — `test_painel_da_agencia_mostra_indisponivel_e_troca_de_periodo`: `/painel/relatorios?cliente={ulid}` → 200 com "Relatórios", "4.290", "+280 no período", "indisponível", "Post campeão do mês", "Exportar CSV", "Gerar PDF"; componente começa em `30`; em `7` mostra o campeão (5 dias) e não o mediano (8 dias); `invalido` volta para `30`; gestor de outro cliente → 403 ao montar. — fonte: tests/Feature/Reports/ReportsTest.php:154-181
- [ ] METRICAS-244 — `test_portal_mostra_o_painel_enxuto_sem_exportar_nem_gerar`: client_admin em `/portal/relatorios` → 200 com "Como o perfil está indo" e "4.290", sem "Exportar CSV", "Gerar PDF" e "04:10 UTC". — fonte: tests/Feature/Reports/ReportsTest.php:183-196
- [ ] METRICAS-245 — `test_csv_traz_as_duas_secoes_com_celulas_vazias_para_indisponivel`: CSV de 30 dias → 200, `Content-Type: text/csv; charset=UTF-8`; começa com BOM + `"# Métricas da conta por dia"`; contém o cabeçalho da seção 1, a linha `{ontem};{@conta};4290;101;;5;`, "# Posts publicados", "Post campeão do mês" e casa com `"Post sem alcance";;;5;0;0;0;\n`; gestor de outro cliente → 403. — fonte: tests/Feature/Reports/ReportsTest.php:198-218
- [ ] METRICAS-246 — `test_gerar_pdf_sob_demanda_grava_o_relatorio_white_label_e_o_download_respeita_a_policy`: com logo PNG 120×40 do cliente, POST `mes=2026-09` → redireciona para `/painel/relatorios?cliente={ulid}` com status contendo "Setembro/2026"; um relatório com `period_start` 2026-09-01, `generated_by` = gestor, arquivo existente começando com `%PDF` e `size_bytes` > 1000. Regerar → continua 1 registro e o arquivo antigo some. `mes=2026-12` → erro em `mes`. client_admin do cliente baixa (200, `application/pdf`, nome = `filename()`); client_admin de outro cliente → 403. Portal lista "Setembro/2026" e "Baixar PDF"; client_admin fazendo POST de geração → 302 e nada é criado. — fonte: tests/Feature/Reports/ReportsTest.php:220-262
- [ ] METRICAS-247 — `test_html_do_relatorio_mostra_indisponivel_em_vez_de_zero`: o HTML do relatório do mês corrente contém "Padaria Central", "#B45309", "Post campeão do mês", "indisponível" e "Setembro de 2026". — fonte: tests/Feature/Reports/ReportsTest.php:264-284
- [ ] METRICAS-248 — `test_reports_monthly_enfileira_um_job_por_cliente_ativo_com_conta_e_o_job_envia_o_pdf`: com um cliente sem conta e um pausado com conta, `reports:monthly` imprime "1 relatório(s) enfileirado(s) para 08/2026" e despacha 1 job (cliente certo, mês `2026-08`, envio ligado). O job de `2026-09` com envio grava `sent_at` e manda `MonthlyReportReady` (canal `mail`, 1 anexo com o nome de `filename()`) ao client_admin e ao gestor, não ao client_viewer nem ao criador; o e-mail do client_admin contém a URL de `/portal/relatorios` e o do gestor contém `cliente={ulid}`. — fonte: tests/Feature/Reports/ReportsTest.php:286-328

### Testes de outros subsistemas que exercitam relatórios

- [ ] METRICAS-249 — `PolicyCoverageTest`: `MetricAccountDaily`, `MetricPost` e `Report` têm policy registrada com `viewAny`, `view`, `create`, `update`, `delete`. — fonte: tests/Feature/PolicyCoverageTest.php:21-50
- [ ] METRICAS-250 — `Phase7HardeningTest::test_exclusao_lgpd_exige_owner_e_o_nome_digitado_e_apaga_tudo`: após a exclusão definitiva, não resta relatório do cliente e o arquivo `clients/{id}/relatorios/r.pdf` some do disco. — fonte: tests/Feature/System/Phase7HardeningTest.php:196-246 (ver também CLIENTES-245)
- [ ] METRICAS-251 — `Phase2PagesTest::test_menu_nao_marca_mais_calendario_biblioteca_e_tarefas_como_em_breve`: o painel tem link para `/painel/relatorios` e nada marcado "em breve". — fonte: tests/Feature/Posts/Phase2PagesTest.php:41-51 (ver também CLIENTES-259)
- [ ] METRICAS-252 — `DashboardRenderingTest::test_portal_nao_expoe_nada_tecnico_ao_cliente`: o menu do portal mostra "Relatórios". — fonte: tests/Feature/DashboardRenderingTest.php:68-84 (ver também APROVACAO-247)

### Observações sobre o que os testes não cobrem

- [ ] METRICAS-253 — A página 404 do sistema não exibe a mensagem passada ao `abort` (o parâmetro `mensagem` é nulo no 404), então "O arquivo deste relatório não está mais no servidor. Gere-o de novo." nunca chega ao usuário — no webapp, mostrar essa mensagem na página de erro do download. — fonte: resources/views/errors/404.blade.php:1-9; app/Http/Controllers/ReportDownloadController.php:18
- [ ] METRICAS-254 — Nenhum teste cobre: a mensagem de falha ao gerar PDF, o CSV com `mes`, a ordem do comparativo do PDF, o caso "sem destinatário", conta sem token, nem rate limit/5xx na coleta. Escrever testes no webapp para esses fluxos (eles estão descritos acima). — fonte: tests/Feature/Reports/ReportsTest.php; tests/Feature/Reports/MetricsCollectionTest.php

## Itens acrescentados pela revisão

### Coleta

- [ ] METRICAS-255 — O tipo que escolhe os conjuntos de insights (METRICAS-177) e decide impressões/visualizações de vídeo (METRICAS-016/017) é o `posts.type` local. `media_type` e `media_product_type`, pedidos no GET de campos, só ficam guardados em `raw.fields` e não influenciam nada: um post gravado como imagem que o Instagram trate como Reel usa o conjunto de imagem. — fonte: app/Services/Integrations/Instagram/InstagramInsights.php:77-100
- [ ] METRICAS-256 — Os GETs de campos (snapshot da conta e `like_count,comments_count,…` da mídia) **não** têm o fallback do código 100: um erro neles interrompe a coleta daquela conta ou daquele post sem gravar nada e sem mudar a conta, e fica só o aviso de METRICAS-089/090 (com `permanente: true`). Caso típico: a mídia foi apagada no Instagram (a Graph API costuma responder código 100 para objeto inexistente). O post continua `published` e dentro da janela de 30 dias, então o job falha e registra o aviso **todo dia** até sair da janela, e a última coleta antiga continua sendo a exibida. — fonte: app/Services/Integrations/Instagram/InstagramInsights.php:31-43, 72-80, 117-134; app/Jobs/Metrics/SyncPostMetricsJob.php:140-155; app/Console/Commands/SyncPostMetrics.php:33-41
- [ ] METRICAS-257 — Conversão numérica (`is_numeric` + `(int)`), igual para campos e insights: string numérica é aceita ("12" → 12), decimal é **truncado** em direção a zero (12.7 ou "12.7" → 12, não arredondado), notação exponencial é aceita ("1e3" → 1000), e booleano, nulo, lista ou objeto viram nulo. No webapp: truncar (`Math.trunc`) número ou string numérica completa, sem aceitar prefixo numérico como "12abc". — fonte: app/Services/Integrations/Instagram/InstagramInsights.php:38-40, 96-97, 155-161, 173-176
- [ ] METRICAS-258 — Logs do cliente HTTP durante a coleta: cada conjunto recusado com 100 gera antes o aviso "Instagram: erro da API" (`http`, `codigo`, `subcodigo`, `tipo`, `trace`, `permanente` — `true` para 100 —, `mensagem`). Por isso uma conta cujo catálogo não tem `impressions` produz um aviso por dia mesmo quando a coleta dá certo. Falha de rede gera "Instagram: falha de rede" (`erro` mascarado). Esses avisos se somam aos do job (METRICAS-089/090) e ao informativo de METRICAS-021. — fonte: app/Services/Integrations/Instagram/InstagramClient.php:230-262; app/Services/Integrations/Instagram/InstagramApiException.php:110-133
- [ ] METRICAS-259 — Marcar a conta como `expired` na coleta (METRICAS-028) é **silencioso**: não sai notificação, e-mail nem alerta (não há observer em `SocialAccount`, e o comentário do job diz que "o motor de publicação já avisa o gestor"). A conta só aparece como "Token expirado" (semáforo âmbar) na saúde das integrações, ou quando uma publicação falhar. Com o código 10 o status também vira `expired` ("Token expirado"), embora a causa seja permissão; o texto sobre permissões fica só em `last_error`. No webapp, decidir (e registrar) se a coleta deve disparar o mesmo aviso de conta expirada da publicação. — fonte: app/Jobs/Metrics/SyncAccountMetricsJob.php:19-24, 77-84; app/Jobs/Metrics/SyncPostMetricsJob.php:143-145; app/Support/Enums/ConnectionStatus.php:14-27, 30-36

### Resumo, painel e PDF

- [ ] METRICAS-260 — Melhores posts, terceiro critério: com engajamento e alcance iguais, a ordenação é estável e mantém a ordem da consulta, ou seja, o publicado **mais recentemente** vem primeiro. — fonte: app/Services/Metrics/MetricsSummary.php:72-75, 130
- [ ] METRICAS-261 — No PDF, a dica "{+x,x%} vs. mês anterior" do KPI Alcance compara com o período anterior de **mesma quantidade de dias** (METRICAS-038), não com o mês civil anterior. Setembro (30 dias) compara com 02/08–31/08, outubro (31) com 31/08–30/09, e março (31) inclui 29–31/01. Já a tabela "Comparativo com o mês anterior" usa o mês civil inteiro (`months`). Por isso o percentual do KPI pode não bater com os dois números de "Alcance" da tabela. — fonte: app/Services/Metrics/MetricsSummary.php:47-56, 70; resources/views/reports/monthly.blade.php:5, 78-80, 104
- [ ] METRICAS-262 — Corte de legenda (`Str::limit`, 70 no painel e 80 no PDF): mede a largura de exibição (`mb_strwidth`, em que caractere largo como CJK vale 2), corta, remove espaços no fim e acrescenta "..." (três pontos, não "…") só quando passa do limite. No painel a linha ainda tem `truncate` (reticências visuais quando não cabe). A legenda `"0"` também vira "Sem legenda" (por causa do `?:`). — fonte: resources/views/livewire/reports/metrics-dashboard.blade.php:118; resources/views/reports/monthly.blade.php:125 (comportamento do framework)
- [ ] METRICAS-263 — Miniatura dos melhores posts: é a primeira mídia por `position`. O `alt` vem de `post_media.alt_text` (do vínculo entre post e mídia, não do arquivo) e só cai para `media_assets.filename` quando é nulo (texto vazio fica vazio). Mídia excluída por soft delete não carrega e fica só o quadrado cinza de 48 px. — fonte: resources/views/livewire/reports/metrics-dashboard.blade.php:110-116; app/Models/Post.php:122-125; app/Models/MediaAsset.php:26, 105-108
- [ ] METRICAS-264 — Posts de conta social excluída (soft delete) continuam contando e aparecendo, mas sem a conta: coluna `conta` vazia na seção 2 do CSV e linha "{tipo} · " sem @ no PDF. O carregamento de `socialAccount` respeita o soft delete, ao contrário da seção 1 do CSV e do resumo, que usam `withoutGlobalScopes` (METRICAS-195). — fonte: app/Services/Reports/CsvExporter.php:31, 60, 68; app/Services/Metrics/MetricsSummary.php:36, 129; resources/views/reports/monthly.blade.php:125
- [ ] METRICAS-265 — Com várias contas, o mesmo efeito de METRICAS-194 vale para a série: o ponto diário de seguidores (gráfico "Seguidores") e "Seguidores no fim" da tabela semanal do PDF somam só as contas coletadas naquele dia. Um dia em que a coleta de uma conta falhou aparece como **queda** de seguidores, não como buraco. O alcance diário também é soma parcial. — fonte: app/Services/Metrics/MetricsSummary.php:186-203; resources/views/reports/monthly.blade.php:141-149

### Telas, rotas e geração

- [ ] METRICAS-266 — Clientes de qualquer status (ativo, pausado, encerrado) aparecem no seletor de `/painel/relatorios` e aceitam CSV e "Gerar PDF" sob demanda pelas rotas `{client}`. Só o cliente excluído (soft delete) fica de fora (404). Apenas o envio automático filtra `active` (METRICAS-075). — fonte: app/Http/Controllers/Agency/ReportController.php:30; app/Providers/AppServiceProvider.php:133-144; app/Console/Commands/SendMonthlyReports.php:144
- [ ] METRICAS-267 — Depois de "Gerar PDF" com sucesso, o redirecionamento leva só `?cliente=` e o período escolhido no painel (`?periodo=`) volta para 30 dias. No erro, `back()` volta à URL anterior (com `periodo`). — fonte: app/Http/Controllers/Agency/ReportController.php:74, 82, 85-86; app/Livewire/Reports/MetricsDashboard.php:33-34
- [ ] METRICAS-268 — O `mes` do CSV só passa por uma regex `\d{4}-\d{2}`: "2026-13" e "2026-00" são aceitos e o PHP transborda o mês (janeiro/2027, dezembro/2025) em vez de cair no padrão. O "Gerar PDF" recusa esses valores (`date_format:Y-m`). Não replicar: aceitar só mês 01–12 e tratar o resto como ausente (METRICAS-083). — fonte: app/Http/Controllers/Agency/ReportController.php:70, 96-97 (comportamento do framework)
- [ ] METRICAS-269 — Ordem no construtor do PDF: (1) renderiza o PDF, (2) apaga o arquivo antigo, (3) grava o novo, (4) atualiza o registro. Uma falha na renderização (METRICAS-078) deixa o PDF e o registro anteriores intactos. Uma falha entre (2) e (4) deixaria o registro apontando para um arquivo apagado. No webapp, gravar o novo arquivo antes de trocar `path` e só então apagar o antigo. — fonte: app/Services/Reports/MonthlyReportBuilder.php:34-68
- [ ] METRICAS-270 — `GenerateMonthlyReportJob` não confere de novo o status do cliente nem as contas: um job enfileirado para cliente ativo que foi pausado antes de rodar ainda gera e envia. Só o cliente excluído (soft delete) interrompe. — fonte: app/Jobs/Reports/GenerateMonthlyReportJob.php:38-45; app/Console/Commands/SendMonthlyReports.php:142-150
- [ ] METRICAS-271 — Destinatários (METRICAS-074): usuário excluído (soft delete) também não recebe. O papel considerado é o do vínculo (`client_user.role`) junto com `users.type`, não o papel global: um owner vinculado como `gestor` recebe, e um usuário de agência vinculado como `client_admin` (vínculo incoerente) não recebe. — fonte: app/Services/Reports/ReportRecipients.php:13-29; app/Models/User.php:32; app/Models/Client.php:70-75
- [ ] METRICAS-272 — Exportação LGPD das métricas: `metricas` (por post) e `metricas_da_conta` saem **sem a coluna `raw`** (removida junto com tokens e senhas). Além disso, `metricas_da_conta` traz só as contas não excluídas: as métricas diárias de conta excluída por soft delete, que continuam no painel e no CSV, ficam fora da exportação. — fonte: app/Actions/Clients/ExportClientData.php:71-75, 89-109 (ver também CLIENTES-030)

## Adaptações para a VPS

O que no Laravel existe só por causa da hospedagem compartilhada (sem worker,
fila drenada pelo cron em janelas de 45 s, requisição de ~10 s, sem
`proc_open`, só PHP puro, cache e fila no MySQL) e como deve ficar no webapp
segundo `docs/ARQUITETURA.md`:

1. **Agendador `Schedule::call(fn () => Artisan::call(...))` com
   `->name()` e `->withoutOverlapping(N)`** (porque `Schedule::command()` usa
   `proc_open`, desabilitado na hospedagem) → agendadores do BullMQ
   (`upsertJobScheduler`, lista declarativa em `src/server/jobs/schedulers.ts`,
   `tz: 'UTC'`) com os **mesmos nomes e horários**: `coletar-metricas-contas`
   (`10 4 * * *` → job `dispatch-account-metrics`, fila `metrics`),
   `coletar-metricas-posts` (`40 4 * * *` → `dispatch-post-metrics`, fila
   `metrics`) e `relatorios-mensais` (`0 9 1 * *` → `send-monthly-reports`,
   fila `default`) — os nomes de job já estão em `src/server/jobs/queues.ts`.
   O teste METRICAS-240 vira um teste da lista `schedulers` (id, padrão cron,
   job). A garantia de "não sobrepor" deixa de ser trava de cache por N
   minutos: os despachantes são rápidos e idempotentes; se for preciso,
   concorrência 1 para eles.
2. **Fila drenada pelo cron em janelas de 45 s ("cada job faz três chamadas
   curtas e a fila os drena nas janelas de 45s")** → worker BullMQ permanente.
   Mantém-se o desenho de **um job por conta** (`sync-account-metrics`,
   payload `{socialAccountId, date}`) e **um job por post**
   (`sync-post-metrics`, `{postId}`), com `attempts: 1` (sem retry da fila,
   como `tries=1`). O limite de **200 posts por execução** continua: ele
   protege a cota da API da Meta, não é limitação da hospedagem.
3. **Opções de linha de comando (`--dia`, `--dias`, `--limite`, `--mes`,
   `--sem-envio`)**, usadas só por Artisan → os agendadores disparam com
   payload vazio (`tickPayload` estrito) e os padrões (ontem, 30 dias, 200
   posts, mês anterior, com envio); recoleta manual de um dia ou geração de um
   mês sem envio viram CLI no container (ARQUITETURA §1: "CLI no container")
   que enfileira `sync-account-metrics` com a data ou `generate-monthly-report`
   com `send: false`.
4. **Tempo limite de 8 s por chamada ao Instagram ("a hospedagem derruba
   requisições > ~10s")** → no worker não há esse teto, mas cada chamada
   continua com tempo limite (`fetch` com `AbortSignal.timeout`), conexão
   curta e o mesmo tratamento de erro (rede → transitório). Os 8 s podem ser
   mantidos; o que importa é nunca esperar indefinidamente.
5. **PDF com Dompdf (PHP puro, "sem wkhtmltopdf, sem extensão fora da lista
   da hospedagem", diretório temporário e de fontes em `storage/app/dompdf`,
   `chroot`, fonte DejaVu Sans)** → **Playwright (`playwright-core`) com o
   Chromium do sistema, no worker** (ARQUITETURA §9), renderizando uma página
   HTML interna com o mesmo conteúdo, A4, margens 22 mm × 18 mm e rodapé em
   toda página. Mantém-se "sem acesso remoto": o logo vai como data URI e a
   página não busca nada na rede (bloquear requisições externas no
   Playwright). A imagem Docker já instala `chromium` e fontes Noto/Liberation
   (Dockerfile:49); a família DejaVu Sans não precisa ser mantida, mas o CSS
   deve cair numa fonte com acentuação presente na imagem. Os testes continuam
   exigindo PDF começando com `%PDF` e com mais de 1000 bytes.
6. **Geração sob demanda síncrona na requisição** (cabia porque Dompdf é
   rápido; a requisição tem ~10 s) → como o PDF passa a ser renderizado pelo
   worker, o "Gerar PDF" vira uma Server Action fina que autoriza (`view` no
   cliente + `create` em Report), valida o mês e enfileira
   `generate-monthly-report` com `send: false`. Para manter o fluxo
   (redirecionar com "Relatório de {Mês/AAAA} gerado ({tamanho})." ou com o
   erro "Não foi possível gerar o PDF agora…"), a action pode aguardar o fim do
   job com tempo limite; se não esperar, a decisão e o texto do estado
   intermediário devem ser registrados em ARQUITETURA.md. **Atenção:** o
   payload atual de `generate-monthly-report` (`clientId`, `month`, `send`) não
   tem quem gerou; é preciso levar o usuário para preservar `generated_by`
   (METRICAS-056).
7. **Interpretação de `AAAA-MM` com `Carbon::createFromFormat` (transborda
   nos dias 29–31)** → com date-fns/`@date-fns/tz` (`src/server/lib/dates`),
   interpretar explicitamente ano e mês; não replicar o transbordo
   (METRICAS-188). Os testes rodam com `TZ=America/Manaus`: todo cálculo de
   intervalo deve usar UTC ou o fuso do cliente explicitamente, nunca o fuso da
   máquina.
8. **Disco `local` (`storage/app/private`, `serve => false`) e
   `Storage::download`** → arquivo em `STORAGE_PATH` com o **mesmo caminho
   relativo** `clients/<id>/relatorios/<AAAA-MM>-<12 aleatórios>.pdf` (a
   importação copia os arquivos e a coluna `path` continua válida), entregue
   por route handler que autoriza `view` no relatório e responde em stream com
   `Content-Type: application/pdf`, `Cache-Control: private, no-store` e
   `Content-Disposition` com `filename()`.
9. **Cache do resumo no banco (`CACHE_STORE=database`, 5 min)** → Redis com o
   mesmo TTL (300 s) e a mesma chave lógica
   `metrics-summary:{client_id}:{periodo}:{data do fim}` (com o prefixo do
   Redis do ambiente).
10. **Componente Livewire com `#[Url(as: 'periodo')]`, `#[Computed]` e
    `wire:loading`** → página RSC que lê `?periodo=` (no Next 16
    `searchParams` é assíncrono), com seletor em componente cliente que troca o
    query string e estado de carregamento "Calculando…" (Suspense). A lógica
    pura (`polyline`, formatação "indisponível", variações) vai para código
    puro com teste unitário; agregação em `src/server/modules/metrics`.
11. **Notificação `ShouldQueue` com anexo lido do disco** → envio pela fila
    `mail` (nodemailer, template JSX pt-BR) e linha in-app em `notifications`
    com o mesmo `data`; o payload do job de e-mail leva a referência do
    relatório (id/caminho), não os bytes do PDF, e o anexo é lido de
    `STORAGE_PATH` na hora do envio (ver também APROVACAO, Adaptações item 15).
12. **SQLite nos testes / MySQL em produção** (`whereDate` porque "o SQLite
    dos testes compara strings e o cast grava com hora zerada"; `decimal:4`
    vira string no PHP; ler-depois-gravar para o upsert) → PostgreSQL:
    `date` lido como `'AAAA-MM-DD'`, `engagement_rate` como `numeric(8,4)` em
    modo número, e gravação idempotente com `INSERT … ON CONFLICT
    (social_account_id, date) DO UPDATE` e `ON CONFLICT (post_id,
    collected_at) DO UPDATE` (as restrições únicas já existem em
    `src/server/db/schema/metrics.ts`), sem corrida entre leitura e escrita.
13. **`TenantContext::withoutRestriction` em jobs e comandos** →
    `systemContext()` explícito nos processadores do worker; as consultas de
    agregação continuam filtrando por `client_id` explícito depois da
    autorização na entrada.
14. **Branding do `.env` em jobs (CLIENTES-202)** → no worker, ler o nome e a
    cor da agência das configurações salvas, como nas telas, para o PDF e o
    e-mail gerados no dia 1.
15. **Mensagens de validação do framework em inglês** (sem traduções no
    repositório) → mensagens pt-BR próprias no schema zod do mês, dizendo o
    que aconteceu e o que fazer.
16. **`Log::info/warning` e `report($e)`** → pino com `redact` de tokens,
    mesmas mensagens e campos (METRICAS-089 a METRICAS-091).
