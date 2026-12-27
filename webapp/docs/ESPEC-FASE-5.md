# Especificação integrada da Fase 5 (aprofundamento) e das decisões do dono de 27/12/2026

Documento do integrador. Ele junta os desenhos de seis frentes, desenha uma vez só o que cruza as
frentes, resolve as contradições entre elas e ordena a implementação em trilhas de um agente cada.
Foi escrito em leitura, em 27/12/2026: nada no código mudou. As Fases 1 a 4 estão feitas; as
migrations vão até `drizzle/0016_aceite_congelado_e_cliente_do_titulo.sql`.

**As frentes.**

| Frente | Assunto | Decisões do dono que cobre |
|---|---|---|
| P | Permissões por módulo, por usuário | 1 |
| G | Galerias: pacotes, prazo vencido, tempo de guarda, extras pelo financeiro | 3, 4, 5, 6 |
| C | Conferência CFM antes do envio e autorização de imagem de paciente | 2 |
| V | Revisão de vídeo (comentário no segundo, V1/V2/V3, rodadas) | — (Fase 5) |
| A | Aprovadores com papel, pauta aprovada e pedido de material | padrão "qualquer decisor aprova" |
| D | CNPJ como padrão, Simples Nacional, Sicoob, registro das respostas | 7, 8 |

**Como ler.**

| Parte | O que tem | Quem precisa ler |
|---|---|---|
| 0 | O que o dono decidiu, o escopo e o estado do repositório | todos |
| A | Decisões globais: módulos, permissões, nomes, travas, padrões e contradições resolvidas | todos |
| B | Migrations, papel de runtime, gatilhos, trilhas, donos de arquivo e ordem de integração | orquestrador e cada agente |
| P, G, C, V, A, D | Os seis desenhos, revisados para casar com as Partes A e B | o agente de cada trilha |
| F | Critérios de aceite, plano de testes, documentação e perguntas para o dono | orquestrador, revisão, docs |

**Regra de precedência.** Quando um desenho de frente disser uma coisa e as Partes A ou B disserem
outra, valem A e B. Cada frente começa com a caixa "Ajustes da integração", que lista o que mudou em
relação ao desenho recebido. O texto da frente já foi reescrito nos pontos principais; a caixa é a
referência.

**Prefixos das decisões.** P-D (permissões), G5-D (galerias desta rodada), CFM-D (conferência e
autorizações; era C-D, que já existe na Fase 3), V-D (vídeo), A-D (aprovadores, pauta e pedidos), D-D
(CNPJ e financeiro; o desenho usava P-D, que colidia com a frente P).

**Palavras deste documento.** "Trilha" é o trabalho de um agente. "Onda" é um grupo de trilhas que
roda em paralelo; uma onda só começa depois que a anterior foi integrada. "Passagem" é um arquivo
que muda de dono de uma onda para outra.

---

## Parte 0. O que o dono decidiu e o escopo

### 0.1 As oito decisões, literais

| # | O dono disse | O que isso quer dizer no sistema | Frente |
|---|---|---|---|
| 1 | "Vamos fazer as permissões de forma que eu possa selecionar o que cada usuário tem acesso, com uma lógica de módulos." | Cada usuário ganha a lista de módulos que pode abrir. O papel continua dizendo o que a pessoa faz; o módulo só corta. | P |
| 2 | "Deixe a escolha de crm para cada cliente" | A identificação do médico (CRM com a palavra MÉDICO, RQE) vai "em cada peça" ou "basta na bio do perfil", escolhido por cliente. Padrão: "em cada peça". | C |
| 3 | "Vai ser possível criar pacotes de foto personalizados com valor, quantidade e extra" | Pacote = nome, valor total, fotos incluídas e preço da foto extra. Mora no catálogo do Comercial e pode ser escolhido ou personalizado na galeria. | G |
| 4 | "O link não funciona mais mas as fotos permanecem no servidor até que eu exclua" | Prazo de escolha vencido sem escolha enviada = link expirado. Nada é apagado. A agência prorroga, registra a escolha, encerra ou exclui. | G |
| 5 | "O tempo de guardar vai ser configurável" | Tempo de guarda de fotos não entregues e entregues, em Configurações › Galerias. Padrão: "Até eu excluir". | G |
| 6 | "A foto extra é cobrada pelo financeiro" | Sem Pix na galeria. A escolha com extras vira conta a receber no Financeiro na mesma transação. | G |
| 7 | "Clientes mais cnpj" | A maioria é PJ (clínicas). CNPJ é o padrão onde há escolha; CPF continua aceito. | D |
| 8 | "Regime simples nacional, banco sicob" | Simples Nacional (o imposto aparece como DAS) e banco PJ Sicoob (primeira conta já vem sugerida). A alíquota efetiva do DAS ainda não foi informada: nenhum número é inventado. | D |

### 0.2 O que ficou com o padrão e o que o dono já tinha dito

- **Quem aprova em cada clínica:** fica o padrão já adotado. Qualquer decisor aprova; a primeira
  decisão vale para todos; não há aprovação em sequência. A frente A acrescenta o papel de cada
  pessoa (decide, revisa, acompanha), por cliente.
- **CNPJ da agência:** o dono vai cadastrar depois (decisão C-D16 da Fase 3, em
  `docs/ESPEC-FASES-2-4.md`, E.1). Nada nesta fase inventa ou pré-preenche CNPJ. Orçamento e contrato
  continuam travados até o cadastro, como hoje.
- **Alíquota do DAS:** não informada. A tela mostra "não informada" e a provisão fica
  "indisponível" (D-D7).

### 0.3 Escopo da Fase 5

Da Fase 5 do `docs/PRODUTO.md` ("Fase 5: Aprofundamento"):

1. **Checklist CFM** antes de enviar para aprovação: identificação CRM/RQE (pela escolha do cliente),
   paciente identificável, antes e depois, preço ou promoção, termos de risco ("garantido", "100%").
   Frente C.
2. **Autorização de uso de imagem de paciente** ligada à mídia. Post com paciente não sai para
   aprovação sem ela. Peça com paciente reconhecível fica bloqueada mesmo com o termo, em cliente da
   área médica (Código de Ética Médica, Res. CFM 2.217/2018, art. 75; Res. CFM 2.336/2023, art. 14,
   conforme `docs/PESQUISA-CAMPO.md`). Frente C.
3. **Revisão de vídeo:** comentário preso ao segundo, entregas V1/V2/V3, contador de rodadas pelo
   limite do contrato. Frente V.
4. **Aprovadores com papel:** decisor final, revisor que só comenta, quem só acompanha. Frente A.
5. **Pauta aprovada antes da produção** e **pedido de material** ao cliente com checklist. Frente A.

Das decisões do dono: permissões por módulo (P); pacotes, prazo vencido, guarda e extras (G); CNPJ
padrão, Simples e Sicoob (D); registro das respostas nos documentos (D, trilha R).

### 0.4 Fora do escopo (de propósito)

| Item | Por quê | Onde fica |
|---|---|---|
| Pix ou link de pagamento dentro da galeria | decisão 6 | — |
| Apagar foto sem a agência decidir | decisão 4; a guarda só apaga se a agência escolher um prazo | G5-D11 |
| Aprovação em sequência | o dono manteve "qualquer decisor" | PENDENCIAS ("descartada") |
| Aprovação tácita | a pesquisa manda nunca valer para post com marcação CFM; hoje não existe | — |
| Lista de médicos por clínica | depende da pergunta 1 ao dono | Parte F.4 |
| Repostagem de depoimento de paciente | conflita com o bloqueio de paciente reconhecível; depende da pergunta 2 | Parte F.4 |
| Leitura do texto da arte (OCR) | o sistema não lê imagem; a caixa "Conferi o texto da arte" cobre | PENDENCIAS |
| Clínica odontológica (CFO) | a pesquisa não cobriu; marca-se "fora da área médica" | PENDENCIAS |
| Comparar duas versões de vídeo lado a lado, marcadores na barra, legenda `.vtt` | v1 com seletor de entrega | PENDENCIAS |
| Transcodificação de vídeo | regra do produto ("O que o sistema não faz") | — |
| Envio de material sem login (link pelo WhatsApp) | padrão: só pelo portal | PENDENCIAS |
| PDF e vetor no pedido de material | a biblioteca não aceita | PENDENCIAS |
| Importação de OFX do Sicoob | o dono não pediu; falta conferir um extrato real | PENDENCIAS |
| Emitir NFS-e, calcular imposto oficial | regra do produto | — |
| Cobrança automática da rodada extra e do pacote sem orçamento | lançamento à mão no Financeiro | PENDENCIAS |

### 0.5 Estado do repositório (conferido em 27/12/2026)

- Migrations `drizzle/0000_init.sql` a `drizzle/0016_aceite_congelado_e_cliente_do_titulo.sql`;
  `drizzle/meta/_journal.json` termina em `idx: 16`. Nenhuma migration existente muda.
- Contagem de tabelas: `tests/unit/authz/policy-coverage.test.ts:58` (`TABLES_BEFORE_PHASE_2 = 33` mais
  os dois registros do webapp, `WEBAPP_POLICIES_BY_TABLE` e `WEBAPP_TABLES_WITHOUT_POLICY`,
  `src/server/authz/policies/index.ts:168` e `:203`).
- Permissões: `src/shared/enums/permission.ts` (matriz do Laravel, intocável) e
  `src/shared/enums/webapp-permission.ts` (`MATRIX` e `FINANCE_MATRIX`). Ponto único de decisão:
  `hasPermission` em `src/server/authz/policy.ts:31`.
- Papel de runtime: grupo `recjota_runtime`, login `app_recjota` no compose
  (`src/server/db/runtime-role.ts:37`). O GRANT é em bloco a cada subida (`grantRuntimePrivileges`), não
  em migration. Tabelas só de inclusão em `APPEND_ONLY_TABLES` (`runtime-role.ts:45`).
- Gatilhos de prova e guarda nas migrations 0006, 0008 a 0016 (lista na Parte B.3).
- E-mails registrados por grupo em `src/server/mail/templates/definitions.ts` e mapeados em
  `src/server/mail/render.tsx` (mapa exaustivo por nome de template).
- `docs/ARQUITETURA.md` termina na §38. `docs/MANUAL.md` termina na seção 20.
- O padrão de notas por trilha já foi usado nas Fases 3 e 4 (`docs/_notas/<trilha>.md`, apagadas no
  fim). A pasta não existe hoje.

### 0.6 Regras de convivência

1. **Ondas com barreira.** Uma onda só começa depois que todas as trilhas da onda anterior foram
   integradas e as checagens passaram. Dentro de uma onda, cada arquivo de código tem um dono só.
2. **Migrations:** só três trilhas geram migration, cada uma numa onda diferente (P1, F0, G1). As
   outras não tocam em `drizzle/`. Procedimento na Parte B.4.
3. **Documentos:** a `docs/ARQUITETURA.md`, a `docs/PRODUTO.md`, a `docs/PENDENCIAS.md`, a
   `docs/DEPLOY.md`, a `docs/PESQUISA-CAMPO.md` e a `docs/ESPEC-FASES-2-4.md` só são escritas pelas
   trilhas R (onda 1) e X3 (onda 8). As trilhas de funcionalidade escrevem as decisões e os textos que
   querem ver nos documentos em `docs/_notas/f5-<trilha>.md` (arquivo próprio). A exceção é o
   `docs/MANUAL.md`: o teste `tests/unit/docs/implantacao-manual.test.ts` exige que todo `submitLabel`
   novo apareça no manual, então cada trilha escreve **só na seção reservada a ela naquela onda**
   (Parte A.12).
4. Nenhum agente faz commit ou push; quem integra é o agente principal.
5. Toda trilha termina com `npm run typecheck`, `npm run lint` e `npm test`. Trilha com schema roda
   também `npx drizzle-kit check`; trilha que toca o worker roda `npm run worker:build`; trilha com
   tela roda os e2e que criou ou tocou (`npm run e2e -- <spec>`) nos projetos de celular (390 px) e
   desktop.
6. Toda trilha confere a versão instalada antes de usar API de Next.js, Drizzle, BullMQ, Zod ou Vitest
   (CLAUDE.md do webapp). Em especial: `text('...').array()` e `check(...)` do Drizzle (P1, F0).

---

## Parte A. Decisões globais

### A.1 Catálogo único de módulos

Um catálogo só, com a mesma chave na agência e no portal; muda só o rótulo. Ele é a fonte do CHECK do
banco (`users_modules_valid_check`), da tela "Editar acesso", do menu e do mapa de permissões. As
outras frentes encaixam as suas telas nele (A.4). A frente P desenhou; as mudanças da integração estão
marcadas com **(Fase 5)**.

| Chave | Rótulo na agência | Rótulo no portal | O que abre |
|---|---|---|---|
| `clientes` | Clientes | — | lista e página do cliente: dados (CNPJ ou CPF), pessoas com acesso, **pessoas da aprovação**, configuração de aprovação (**rodadas por peça, pauta obrigatória**), **publicidade médica (CFM)**, LGPD |
| `conteudo` | Calendário e posts | Calendário | calendário, posts, composer, eventos, hashtags; **conferência CFM, autorizações de imagem, revisão de vídeo (player, comentário no segundo, "Marcar como feito"), pauta do mês (montar, criar post do tema)**; no portal: calendário, **histórico da pauta** e comentários |
| `aprovacoes` | Aprovações | Aprovações | fila, enviar post e **pauta** para aprovação, links (**com acesso**), decidir, **entregas V1/V2/V3 e rodadas**; no portal: decidir post e **pauta** |
| `biblioteca` | Biblioteca | — | arquivos, pastas, importar da nuvem, **marcação de paciente (selo e filtro)** |
| `galerias` | Galerias | Fotos | galerias de prova e entrega; **pacote, prazo e prorrogação, guarda da galeria, apagar fotos, situação da cobrança das extras** |
| `tarefas` | Tarefas | — | quadro de tarefas |
| `campanhas` | Campanhas | — | campanhas |
| `briefings` | **Briefings e pedidos** | **Pedidos** | briefings; **pedidos de material (Fase 5)**; no portal: pedidos de material (e "Solicitações", quando existir) |
| `comercial` | Comercial | Contratos | orçamentos, contratos, contatos, catálogo (**com pacotes de fotos**); **valor da rodada extra** |
| `financeiro` | Financeiro | Pagamentos | a receber (**com fotos extras**), a pagar, fee, fluxo (**provisão do DAS**), notas, contas (**Sicoob**), **regime e imposto** |
| `relatorios` | Relatórios | Relatórios | métricas, PDF mensal, CSV |
| `integracoes` | Integrações | — | saúde das conexões, conectar contas |
| `configuracoes` | Configurações e equipe | — | `/painel/configuracoes`: agência, equipe, convites, **"Editar acesso" (papel e módulos), Galerias (tempo de guarda, vencimento das extras), Conferência CFM (termos de atenção)**, Saúde do sistema |

"Painel" e "Seu painel" não são módulos: todo mundo vê, com só os blocos dos seus módulos.

### A.2 Dependências e teto por papel

- **Dependências (P-D3):** `aprovacoes` e `campanhas` exigem `conteudo`, na agência e no portal.
  Nenhuma dependência nova na Fase 5.
- **Teto por papel (P-D4), revisto:** o portal ganha `briefings` agora, porque os pedidos de material
  entram nesta fase (a P deixava para depois).

| Papel | Módulos que o papel permite |
|---|---|
| owner, admin | os 13 |
| gestor | todos menos `configuracoes` (12) |
| criador | `clientes`, `conteudo`, `aprovacoes`, `biblioteca`, `galerias`, `tarefas`, `campanhas`, `briefings`, `relatorios` (9) |
| client_admin | `conteudo`, `aprovacoes`, `galerias`, `briefings`, `comercial`, `financeiro`, `relatorios` (7) |
| client_viewer | `conteudo`, `aprovacoes`, `galerias`, `briefings`, `relatorios` (5) |

O teste que deriva o teto rodando `CAN_OPEN`/`PORTAL_CAN_OPEN` com todos os módulos (P-D4) passa a
incluir os itens "Pedidos" (trilha A2) e "Pauta" (trilha A3) quando eles existirem; até lá, `briefings`
no teto do portal não abre nada além do que já existe.

### A.3 Permissões novas e áreas das permissões compartilhadas

**Permissões novas**, todas no catálogo do webapp (`src/shared/enums/webapp-permission.ts`, trilha P1).
O catálogo do Laravel (`permission.ts`) não muda.

| Permissão | Rótulo | owner | admin | gestor | criador | client_admin | client_viewer | Módulo |
|---|---|---|---|---|---|---|---|---|
| `galleries.purge` | "Apagar do servidor as fotos de galerias encerradas e decidir o que guardar" | sim | sim | — | — | — | — | `galerias` |
| `compliance.check` | "Confirmar a conferência de publicidade médica (CFM) antes do envio" | sim | sim | sim | — | — | — | `conteudo` |
| `consents.view` | "Ver autorizações de imagem e baixar o termo (dado de saúde)" | sim | sim | sim | — | — | — | `conteudo` |
| `consents.manage` | "Cadastrar, ligar, revogar e excluir autorizações de imagem" | sim | sim | sim | — | — | — | `conteudo` |

- O gestor só age nos clientes vinculados (as policies usam `allows(..., clientId)`).
- Rótulo de `galleries.deliver` muda de "Liberar downloads e marcar extras como pagas" para "Liberar
  downloads e lançar no financeiro a cobrança das extras" ("Marcar extras como pagas" sai, G5-D24).
- `consents.*` e `compliance.check` nunca vão para papel de cliente. As policies exigem `isAgency()`
  além da permissão (CFM-D14).

**Permissões compartilhadas (P-D5), com as áreas da Fase 5.** Continuam 7. Quem chama diz a área.

| Permissão | Áreas |
|---|---|
| `clients.create` | `clientes` (Novo cliente) · `comercial` (converter contato) |
| `clients.manage_team` | `clientes` (Pessoas com acesso, **Pessoas da aprovação**) · `comercial` (conversão) |
| `approvals.decide` | `aprovacoes` (post, lote, "Aprovar todos", **tema da pauta**) · `galerias` (escolha no portal, galeria com paciente) |
| `media.upload` | `biblioteca` · `conteudo` (composer; **marcar paciente pela conferência**) · `galerias` (`?galeria=`) · **`briefings` (`?pedido=`, área nova)** |
| `comments.create` | `conteudo` (post, fila, portal, **link, tema da pauta**) · `galerias` |
| `users.invite` | `configuracoes` · `clientes` |
| `users.manage` | `configuracoes` · `clientes` |

O parâmetro de upload de P-D6 passa a ser `?origem=biblioteca|post|galeria|pedido`. Com `galeria=`, a
origem é `galeria` à força; com `pedido=`, é `pedido` à força.

### A.4 Mapa: cada tela ou ação nova → permissão → módulo

Regra da P-D6: **lista ou página de uma área checa o módulo da área; ler o nome de um registro de outra
área (cliente, campanha, arquivo, item do catálogo) não checa.** Casos de uso públicos (link mágico,
link da galeria) não passam por módulo: o link é a credencial (A.9).

| Frente | Tela ou ação | Policy · ação | Permissão (área) | Módulo |
|---|---|---|---|---|
| P | "Editar acesso" (`/painel/configuracoes/equipe/[ulid]`) | `userPolicy.update` + `canEditModulesOf` | `users.manage` (`configuracoes`) | `configuracoes` |
| P | Convite com módulos (equipe / pessoa do cliente) | `invitationPolicy.create` | `users.invite` (`configuracoes` / `clientes`) | idem |
| P | Mudar papel (`changeUserRole`) | `canChangeRoleOf` + `grantableRoleChange` (P-D11) | `users.manage` (`configuracoes`) | `configuracoes` |
| P | Exportação LGPD do cliente | `clientPolicy.open` + `update` + `hasFullCeiling(ctx)` (revisão adversarial) | `clients.update` (`clientes`) | `clientes` **e** todos os módulos do teto do papel de quem exporta (o .zip junta dados de todas as áreas) |
| D | Documento do cliente (cadastro, edição, detalhe) | `clientPolicy.create` / `update` / `open` | `clients.create` (`clientes`), `clients.update` | `clientes` |
| D | Contratante PJ no orçamento; contato | `quotePolicy` / `commercialLeadPolicy` | `commercial.manage` | `comercial` |
| D | Regime, alíquota e dia do DAS | `settingPolicy.manageFinance` | `billing.manage` | `financeiro` |
| D | Primeira conta (sugestão Sicoob) | `financeAccountPolicy.create` | `finance.manage` | `financeiro` |
| G | Pacote de fotos no catálogo | `serviceCatalogItemPolicy` | `commercial.configure` | `comercial` |
| G | Campo "Pacote" na Nova galeria | `galleryPolicy.create` | `galleries.manage` | `galerias` (ler o nome do pacote não checa `comercial`) |
| G | Prorrogar prazo | `galleryPolicy.extendDeadline` (= `share`) | `galleries.share` | `galerias` |
| G | "Guardar até eu excluir", "Apagar fotos agora", excluir galeria apagando fotos | `galleryPolicy.purgeMedia` | `galleries.purge` | `galerias` |
| G | Configurações › Galerias: vencimento das extras | `settingPolicy` | `settings.manage` | `configuracoes` |
| G | Configurações › Galerias: tempo de guarda (prévia e salvar) | `settingPolicy.update` **e** `galleryPolicy.purgeMedia` global | `settings.manage` (`configuracoes`) **e** `galleries.purge` (`galerias`) | `configuracoes` + `galerias` (revisão adversarial: o prazo apaga fotos sozinho; sem `galleries.purge`, o campo aparece só para leitura com "Só quem pode apagar fotos de galerias muda o tempo de guarda. Peça ao proprietário.") |
| G | Bloco de extras na aba Escolha | `galleryPolicy.view` | `galleries.view` | `galerias`; "Ver no financeiro" só com `financeEntryPolicy.view` (módulo `financeiro`) |
| G | "Lançar cobrança no financeiro" (escolha antiga) | `gallerySubmissionPolicy.billExtras` + `financeEntryPolicy.create` | `galleries.deliver` + `finance.manage` | `galerias` + `financeiro` |
| G | Título "Origem: galeria" e "Abrir galeria" | `financeEntryPolicy.view` (+ `galleryPolicy.view` para o link) | `finance.*` | `financeiro` (+ `galerias`) |
| G | Escolha enviada cria o título | efeito do caso de uso (sem policy própria) | — | — (P-D18) |
| C | Cartão e edição "Publicidade médica (CFM)"; área no cadastro | `clientCompliancePolicy` | `clients.update` | `clientes` |
| C | Conferência do post: preencher | `postCompliancePolicy.fill` | `posts.update` | `conteudo` |
| C | Conferência do post: confirmar | `postCompliancePolicy.confirm` | `compliance.check` | `conteudo` |
| C | Autorizações de imagem (lista, nova, detalhe, arquivo) | `imageConsentPolicy` | `consents.view` / `consents.manage` | `conteudo` |
| C | Marcar paciente na mídia (subir a marcação) | `mediaAssetPolicy.classifyPatient` (**só agência**, revisão adversarial) | `media.upload` (`biblioteca` na Biblioteca; `conteudo` na conferência) | `biblioteca` / `conteudo` |
| C | Tirar a marcação de paciente (baixar) | `mediaAssetPolicy.lowerPatientFlag` | `consents.manage` | `conteudo` |
| C | Selo e filtro de paciente na Biblioteca | `mediaAssetPolicy.browse` | `media.view` (base) + módulo | `biblioteca` |
| C | Termos de atenção (lista da agência) | `settingPolicy.update` | `settings.manage` | `configuracoes` |
| C | Resumo da conferência e declaração do decisor (portal e link) | `postPolicy.view` / `decide` | `posts.view`; `approvals.decide` (`aprovacoes`) | `aprovacoes` |
| V | Player e comentário com tempo (painel e portal) | `commentPolicy.create` | `comments.create` (`conteudo`) | `conteudo` |
| V | "Marcar como feito" | `commentPolicy.resolve` | `posts.view` + agência | `conteudo` |
| V | Entregas e rodadas (fila e página do post) | `postPolicy.view` | `posts.view` | `aprovacoes` (fila) / `conteudo` (post) |
| V | "Não contar esta rodada" | `approvalPolicy.manageRounds` | `approvals.request` | `aprovacoes` |
| V | Valor da rodada extra | `hasPermission(commercial.view)` | `commercial.view` | `comercial` |
| V/A | "Rodadas de ajuste por peça" e "Pauta obrigatória" do cliente | `clientSettingPolicy.update` | `clients.update` | `clientes` |
| A | Pessoas da aprovação (com e sem conta) | `approvalGuestPolicy` / `clientPolicy.manageTeam` | `clients.manage_team` (`clientes`) | `clientes` |
| A | "Gerar link" com acesso | links de aprovação | `approvals.request` | `aprovacoes` |
| A | Decidir post e tema no portal | `postPolicy.decide` / `contentIdeaPolicy.decide` | `approvals.decide` (`aprovacoes`) + papel "Decide" | `aprovacoes` |
| A | Comentar no portal | `postPolicy.comment` | `comments.create` (`conteudo`) + papel diferente de "Acompanha" | `conteudo` |
| A | Pauta: montar, editar, criar post do tema | `contentIdeaPolicy.create` / `update` / `createPost` | `posts.create` | `conteudo` |
| A | Pauta: enviar ao cliente | `contentIdeaPolicy.send` | `approvals.request` | `aprovacoes` |
| A | Histórico da pauta no portal | `contentIdeaPolicy.view` | `posts.view` | `conteudo` |
| A | Pedidos de material (agência: criar, enviar, conferir, cancelar, registrar em nome) | `materialRequestPolicy` | `briefs.manage` | `briefings` |
| A | Pedidos (ver, agência e portal) | `materialRequestPolicy.view` | `briefs.view` | `briefings` |
| A | Marcar item no portal | `materialRequestItemPolicy.mark` | `briefs.create` | `briefings` |
| A | Enviar arquivo do item (`?pedido=`) | upload | `media.upload` (`briefings`) | `briefings` |
| A | "Levar para a pauta" (no briefing) | `briefPolicy.view` + `contentIdeaPolicy.create` | `briefs.view` + `posts.create` | `briefings` + `conteudo` (botão só com os dois) |

Os papéis que têm `briefs.manage`, `briefs.view` e `briefs.create` são exatamente os que o desenho da
frente A dava a `approvals.request`, `media.view` e `media.upload` nesse uso (A.10, item 3).

### A.5 Avisos → módulo

Regra da P-D14: quem não tem o módulo não recebe e-mail, push nem notificação daquele módulo. A tabela
amplia a da P com os tipos da Fase 5 (todos fora de `LARAVEL_NOTIFICATION_TYPES`).

| Aviso | Módulo |
|---|---|
| `PostAwaitingApproval`, `ApprovalDeadlineApproaching`, `ApprovalDecided`, e-mail com link mágico, push do portal, **e-mails "revise" e "acompanhe" (A1)** | `aprovacoes` |
| **`ContentPlanAwaiting`, `ContentPlanDecided`, e-mails da pauta** | `aprovacoes` |
| `PostPublished`, `PostPublishFailed`, `PostRescheduledByQuota` | `conteudo` |
| **`ImageConsentRevoked`, `ImageConsentExpiring`, `ImageConsentExpired`** | `conteudo` (e só para quem tem `consents.manage` no cliente) |
| `SocialAccountExpired`, `CloudConnectionExpired` | `integracoes` |
| `MonthlyReportReady` | `relatorios` |
| `GallerySelectionSubmitted`, `GalleryDeadlinePassed`, convites e lembretes de galeria, **`GalleryPurgeScheduled`, `GalleryExtrasPaid`, e-mail de prazo prorrogado** | `galerias` |
| `Quote*`, `LeadConversionNeeded`, `Contract*` | `comercial` |
| `FinancePayerNotified`, `FinanceRecurrenceAlert`, `FinancePixKeyChanged` | `financeiro` |
| **`MaterialRequested`, `MaterialItemMarked`, `MaterialRequestReady`, lembretes de pedido** | `briefings` |
| `SystemAlert` | só owners (`activeOwners`), sem mudança |

Ponto único para "outras pessoas": `peopleWhoCan(permissão, área)` e `moduleGrantedSql(coluna, módulo)`
em `src/server/authz/modules.ts` (trilha P1). Toda consulta de destinatário ou candidato, nova ou
antiga, passa por eles.

**Endereços que não são conta (revisão adversarial).** E-mail mandado a um endereço cadastrado fora de
uma conta não passa por módulo, porque o endereço é a própria configuração: pagador da régua de
cobrança, contratante e assinante do orçamento e do contrato, pessoa da galeria sem conta, pessoa da
aprovação sem conta. Quando o mesmo endereço é de uma conta do cliente, vale a conta: a P-D13 revoga os
links daquela área ao tirar o módulo, e o envio novo pela conta segue o módulo. Isso fica escrito no
MANUAL §2 ("Módulos") para o dono não esperar que tirar "Pagamentos" pare a régua do pagador.

### A.6 Papel na aprovação × módulo

São duas coisas diferentes, e as duas valem:

1. **O módulo** diz se a pessoa entra na área (`aprovacoes`, `conteudo`).
2. **O papel na aprovação** (A-D1: Decide, Revisa, Acompanha) diz o que ela faz em cada pedido, por
   cliente. Mora em `client_user.approval_role` (pessoa com conta) ou em `approval_guests.role` (pessoa
   sem conta).
3. **Teto:** `effectiveApprovalRole` (A-D3). `client_viewer` nunca decide; nulo reproduz o
   comportamento de hoje.
4. **Destinatário** de e-mail, push e lembrete de aprovação, com conta = papel efetivo (A-D4) **e**
   "Recebe e-mail" **e** módulo `aprovacoes`. Pessoa sem conta não tem módulos: vale o papel e o
   `receives_email` dela.
5. Decisor com conta e sem o módulo `aprovacoes` não recebe nada e não decide pelo portal **nem pelo
   link**. A lista "Pessoas da aprovação" mostra: "Sem o módulo Aprovações: não recebe pedidos nem
   decide. Para ele decidir, libere Aprovações em Editar acesso." (revisão adversarial) "Gerar link
   para {pessoa}" e a reemissão recusam essa pessoa (409, "{nome} não tem o módulo Aprovações. Libere o
   módulo em Editar acesso e gere o link de novo."). `decideByMagicLink` e `commentByMagicLink`, com
   destinatário que tem conta, conferem também o módulo atual dele (defesa em profundidade, além da
   revogação da P-D13).
6. Tirar o módulo `aprovacoes` (P-D13) e rebaixar o papel (A-D9) revogam os links do e-mail pelo mesmo
   `revokeValidLinksOfEmail` (`src/server/modules/approvals/links.ts:151`).
7. **Contexto:** `RequestContext` nasce com `modules` e `approvalRoles` na trilha P1 (as colunas de papel
   entram na 0017). `postPolicy.decide` e `postPolicy.comment` já usam o papel desde a P1; com tudo nulo,
   nada muda para quem usa hoje.
8. **Agência decidindo pela fila:** continua como hoje (owner e admin, paridade com o Laravel, A-D5),
   **exceto em cliente da área médica**, onde a fila da agência não decide post (CFM-D16a, novo,
   trilha C2). Motivo: a declaração de responsabilidade (CFM-D16) é do decisor da clínica; com a área
   `unset`, nada muda. Pergunta 3 ao dono (Parte F.4).

### A.7 Nomes (tabelas, colunas, enums, chaves e rotinas)

**Tabelas novas (9).**

| Tabela | Frente | Policy |
|---|---|---|
| `approval_guests` | A | `approvalGuestPolicy` |
| `content_ideas` | A | `contentIdeaPolicy` |
| `material_requests` | A | `materialRequestPolicy` |
| `material_request_items` | A | `materialRequestItemPolicy` |
| `client_compliance_profiles` | C | `clientCompliancePolicy` |
| `post_compliance_checks` | C | `postCompliancePolicy` |
| `image_consents` | C | `imageConsentPolicy` |
| `image_consent_media` | C | sem policy: "vínculo; ImageConsentPolicy.link e MediaAssetPolicy.view" |
| `image_consent_post_takedowns` | C | sem policy: "registro; ImageConsentPolicy.acknowledgeTakedown" |

**Colunas novas em tabelas existentes.**

| Tabela | Colunas | Frente | Migration |
|---|---|---|---|
| `users` | `modules text[]` | P | 0017 |
| `invitations` | `modules text[]` | P | 0017 |
| `client_user` | `approval_role`, `approval_emails` | A | 0017 |
| `approval_links` | `access` | A | 0018 |
| `posts` | `content_idea_id` | A | 0018 |
| `client_settings` | `content_plan_required` (A, 0018); `revision_rounds_limit` (V, 0019) | A, V | 0018, 0019 |
| `media_assets` | `material_request_item_id` (A, 0018); `patient_presence`, `patient_presence_set_by`, `patient_presence_set_at` (C, 0020) | A, C | 0018, 0020 |
| `comments` | CHECK `commentable_type` + `content_idea` (A, 0018); `ulid`, `media_asset_id`, `timecode_ms` (V, 0019) | A, V | 0018, 0019 |
| `approvals` | `round_excluded_at`, `round_excluded_by`, `round_excluded_reason` (V, 0019); `declaration_text` (C, 0020) | V, C | 0019, 0020 |
| `service_catalog_items`, `quote_items` | `photos_included`, `extra_photo_cents` | G | 0021 |
| `galleries` | `package_source`, `package_catalog_item_id`, `package_contract_id`, `package_name`, `package_price_cents`, `retention_hold`, `raw_purge_after`, `delivered_purge_after`, `purge_notice_stage`, `raw_purged_at`, `delivered_purged_at` (0021); sai `deadline_rule` (0022) | G | 0021, 0022 |
| `gallery_events` | `kind` + `deadline_extended`, `extras_billed`, `media_purged` | G | 0021 |
| `finance_entries` | `gallery_id`, `gallery_submission_id` | G | 0021 |
| `finance_events` | `event` + `materialized_from_gallery`; `source` + `galeria` | G | 0021 |

**Enums novos (código; no banco, CHECK por `enumCheck`, nunca enum SQL):** `AppModule`, `ApprovalRole`
(P1); `ApprovalLinkAccess`, `ContentIdeaStatus`, `MaterialRequestStatus`, `MaterialItemKind`,
`MaterialItemStatus`, `ComplianceArea`, `ComplianceIdentityKind`, `IdentificationPlacement`,
`ComplianceCheckStatus`, `PatientPresence`, `ImageSubjectKind`, `ConsentChannel`,
`GalleryPackageSource`, `FinanceTaxRegime` (F0). Todos só do webapp, fora do `parity.test.ts`.

**Enums alterados:** `ServiceUnit` (+ `pacote_fotos`), `GalleryEventKind` (+3), `FinanceEventType`
(+ `materialized_from_gallery`), `FinanceEventSource` (+ `galeria`), `NotificationType` (+10, A.5),
`MorphType` (+ `ImageConsent`, `PostComplianceCheck`, `ClientComplianceProfile`, `ApprovalGuest`,
`ContentIdea`, `MaterialRequest`, todos fora de `LARAVEL_MORPH_CLASSES`). **Removido:**
`GalleryDeadlineRule` (G1).

**Chaves em `settings` (sem migration):** `galleries.retention`, `galleries.extras_billing` (G);
`compliance.risk_terms` (C); campo novo `regime` dentro de `finance.tax` (D). Todas na linha da agência
(`client_id` nulo).

**Rotinas:** novas `conferir-autorizacoes` (job `run-consent-check`, 09:23 UTC, fila `default`) e
`lembrar-pedidos` (job `remind-material-requests`, de hora em hora no minuto 40, `40 * * * *`; revisão
adversarial: diário às 12:40 UTC perderia o estágio das 09:00 em fusos como o do Acre). Passos novos em
`galerias-rotina`, `galerias-limpeza` (G) e `lembrar-aprovacoes` (pauta, A).

**Limites novos (`RATE_LIMITS`):** `magicLinkComment` (60 por hora por IP) e `magicLinkCommentPerLink`
(100 por dia por link), da V.

**Rotas novas:** `/painel/configuracoes/equipe/[ulid]` (P); `/painel/posts/[ulid]/conferencia`,
`/painel/clientes/[ulid]/autorizacoes`, `/nova`, `/[consentUlid]`, `GET /api/autorizacoes/[ulid]/arquivo`
(C); `/painel/pauta`, `/painel/pauta/[cliente]/[mes]`, `/portal/pauta`, `/portal/pauta/[mes]` (A3);
`/painel/pedidos`, `/painel/pedidos/novo`, `/painel/pedidos/[ulid]`, `/portal/pedidos`,
`/portal/pedidos/[ulid]` (A2). A variante `v` da mídia do link mágico (V) usa a rota que já existe.

### A.8 Ordem global das travas

Todo caso de uso que trava mais de uma destas tabelas segue esta ordem (uma subsequência dela). Dentro
de uma tabela, por id crescente. O recebimento de título nunca trava a galeria (G).

1. `posts`
2. pessoas da aprovação, **nesta ordem: `users` → `client_user` → `approval_guests`** (`FOR SHARE` na
   decisão e na emissão de links; `FOR UPDATE` quando a pessoa muda). Revisão adversarial: o desenho
   dizia `client_user` antes de `users`, mas `changeUserRole` já grava `users` e depois `client_user`
   (`src/server/modules/users/actions/change-user-role.ts:117` e `:120-124`), e `setUserModules`
   trava `users`; a decisão que travasse `client_user` primeiro entraria em impasse (`40P01`) com a
   troca de papel. Teste de corrida: decisão × troca de papel × `setUserModules`, sem `40P01`.
3. `approval_links`
4. `approvals`
5. `post_compliance_checks`
6. `content_ideas`
7. `galleries` → `gallery_items` → `gallery_reviewers` → `gallery_downloads`
8. `material_requests` → `material_request_items`
9. `media_folders` → `media_assets`
10. `image_consents` → `image_consent_media` (→ `image_consent_post_takedowns` **nunca com `FOR
    UPDATE`/`FOR SHARE` pelo papel de runtime**: a tabela fica sem UPDATE para o grupo, B.2, e o
    Postgres exige UPDATE para travar linha; quem precisa serializar trava o termo dono da linha)
11. `gallery_submissions`
12. `finance_entries` → `document_sequences`

Casos que exigem cuidado: apagar tema da pauta com post ligado trava os posts antes do tema (o SET NULL
de `posts.content_idea_id` trava `posts`, e `posts` vem antes); revogar termo lê os posts afetados sem
trava, trava os posts e só depois o termo (CFM-D13); **marcar a mídia como paciente
(`setMediaPatientPresence`) e desligar termo seguem o mesmo molde**: lê sem trava os posts que usam a
mídia, trava os posts (por id), depois a mídia e os termos, e relê os vínculos (revisão adversarial: o
desenho travava a mídia antes dos posts, contra o item 9 depois do 1); a exclusão LGPD segue
`CLIENT_ROWS_LOCK_ORDER` revisto na trilha X1 (Parte B.6), coerente com esta ordem.

### A.9 Padrões adotados que cruzam frentes

- **Fuso.** Banco em UTC. Prazo que o cliente vê (pauta, pedido de material, validade do termo, prazo
  da galeria) no fuso do cliente. Aviso interno da agência (guarda das galerias, vencimento das extras)
  no fuso da agência (America/Recife, I4).
- **Link público é a credencial.** Casos de uso de link (`decideByMagicLink`, `commentByMagicLink`, os
  da galeria) usam `clientRestrictedContext` e conferem o próprio link (situação, acesso, papel atual do
  destinatário, pendente da versão atual); não chamam `hasPermission` com módulo.
- **Texto livre nunca vai ao portal nem ao link quando pode ter dado de paciente:** justificativas da
  conferência, nome da pessoa do termo, motivo de "Não contar esta rodada", notas internas. O portal vê
  valores fixos ("Autorização registrada").
- **Nome de paciente nunca** em log, auditoria, notificação, e-mail ou dado de job (CFM-D11, CFM-D14).
- **Respostas de erro.** 404 para ULID malformado ou inexistente; **403 pela policy** para registro de
  outro cliente carregado por ULID; 409 para concorrência e estado; 410 para link vencido; 422 para
  validação; 503 quando uma dependência falha e nada foi gravado. Toda mensagem diz o que aconteceu e o
  que fazer.
- **Dinheiro em centavos** (`bigint`). **ULID** em URL; id inteiro nunca sai do servidor.
- **Idempotência** por UPDATE condicional ("reivindicar") e índice único parcial. Rotina rodada duas
  vezes não repete aviso, cobrança nem apagamento.
- **Dado ausente aparece como "indisponível"**, nunca zero (provisão do DAS, espaço em disco).
- **Sem aprovação tácita.** **Sem Pix na galeria.** **Nenhum número de alíquota** e **nenhum CNPJ**
  inventados.
- **Guarda configurável só toca mídia de galeria.** Termos de imagem, conferências e arquivos em
  `clients/<id>/autorizacoes/` ficam fora (CFM-D19).
- **Mídia que segura o apagamento** (`mediaStillReferenced`, G): `post_media` de post não excluído e
  `gallery_items` de outra galeria ainda não limpa. `comments.media_asset_id` (V) e `image_consent_media`
  (C) **não seguram**: o comentário mostra "vídeo removido do post"; o termo continua como prova sem a
  mídia. Um teste de inventário falha se surgir FK nova para `media_assets` sem classificação (G2).
- **Citações do CFM:** só os artigos confirmados pela pesquisa (CFM-D18).

### A.10 Contradições entre as frentes e como ficaram

| # | Tema | O que cada frente dizia | Decisão | Motivo |
|---|---|---|---|---|
| 1 | Nome dos módulos | V: "Conteúdo e aprovação"; C: termos em "Biblioteca"; A: "Biblioteca › Pedir material", "Clientes › Equipe" | Catálogo da P (A.1), 13 chaves | Um catálogo só, já casado com o menu e com o CHECK do banco |
| 2 | Módulo e nome das permissões do termo | C: `consents.view`/`consents.manage` em `biblioteca`; P: `patients.consents` em `conteudo` | Nomes da C, módulo da P (`conteudo`) | A trava mora no fluxo do post; separar "ver" de "cuidar" dá controle fino; o criador continua sem acesso pelo papel |
| 3 | Pedido de material | A: `approvals.request`, `media.view`, `media.upload`, módulo "Biblioteca"; P: módulo `briefings` | Módulo `briefings` com `briefs.manage`/`briefs.view`/`briefs.create`; upload com `media.upload` área nova `briefings` | Mesmas pessoas da A; "pedido ao cliente" é o inverso do briefing e mora na mesma área; o portal não vira biblioteca |
| 4 | `briefings` no teto do portal | P: "quando Solicitações existir" | Entra agora (A.2) | Os pedidos chegam nesta fase |
| 5 | `commentByMagicLink` | V e A desenharam o mesmo caso de uso | Um só, dono V; regras da V-D12 mais o acesso da A-D6 (`view` recusa; destinatário que virou "Acompanha" recusa); A3 estende para tema da pauta | Evita dois caminhos de escrita para a mesma tabela |
| 6 | Comentário pelo link consome uso? | V: não; A: sim | Não consome | Uso conta abertura; o lote tem 50 usos e uma sessão de revisão esgotaria; os limites por IP e por link seguram abuso |
| 7 | Onde nascem as colunas de papel | A: migration própria depois da P | Na 0017, com os módulos (P1) | O contexto já nasce com `modules` e `approvalRoles`; uma trilha só mexe no contexto |
| 8 | Número das migrations | Todas pediam 0017 | P1 0017; F0 0018 a 0021; G1 0022 (Parte B.1) | Só três trilhas geram migration, em ondas diferentes |
| 9 | Campo "Rodadas de ajuste por peça" | V: na própria trilha | Na A3, junto de "Pauta obrigatória", no mesmo formulário; V só lê a coluna | Um dono para `save-client-settings.ts` e para o cartão da configuração de aprovação |
| 10 | Seção nova da ARQUITETURA | P, C, V e A pediam "§39" | §39 P (com papel na aprovação), §40 C, §41 V, §42 A; G em subseção da §36; D em subseções da §35, §37 e §38 | Uma seção por frente, sem colisão |
| 11 | Prefixos | C-D já existe na Fase 3; a frente D usava P-D, como a P | CFM-D e D-D | Busca sem ambiguidade nos documentos |
| 12 | Agência aprova pela fila | A-D5: sim (paridade); pesquisa e CFM-D16: a decisão e a declaração são do médico | Paridade, exceto cliente da área médica (CFM-D16a) | A declaração de responsabilidade não pode ser da agência; com `unset`, nada muda |
| 13 | Pauta pré-preenche a conferência | C citava; A cria `involves_patient` e `mentions_price` | Sim, só como rascunho, na C2 | Menos atrito; quem confirma continua sendo o gestor |
| 14 | Pedido de material recebe o termo assinado | C citava | Fora desta fase | Dois fluxos com dado de saúde num passo só aumentam o risco; PENDENCIAS |
| 15 | Guarda × termos | G5-D11 apaga mídia; CFM-D19 guarda termos | Guarda só toca mídia de galeria | Cabe ao controlador provar o consentimento (LGPD art. 8º); a clínica é a controladora e a agência, a operadora que guarda a prova por ela (art. 39, `docs/PESQUISA-CAMPO.md`, "LGPD") |
| 16 | FKs novas para `media_assets` × `mediaStillReferenced` | G pedia que cada frente acrescentasse a sua tabela | `comments.media_asset_id` e `image_consent_media` não seguram (A.9), com teste de inventário | Nenhuma das duas é uso da mídia em peça |
| 17 | Destinatários | P-D14: por módulo; A-D4: por papel | Os dois (A.6) | São perguntas diferentes |
| 18 | Trilhas | Cada frente propôs as suas | Parte B substitui todas | Donos de arquivo sem conflito entre frentes |
| 19 | Filtro de módulo em arquivos de outras frentes | P-D14 tocava `approvals/records.ts`, `approvals/queue.ts`, `galleries/routines.ts` | Quem é dono desses arquivos na onda aplica o filtro (A1 e G1) | Um dono por arquivo |
| 20 | Onde guardar a escolha do CRM | V previa colunas de outras frentes em `client_settings` | `client_compliance_profiles.identification_placement` (C) | `client_settings` é tabela do Laravel; o perfil CFM é tabela nova |
| 21 | Tipos de notificação e textos de push | G, C e A mexiam em `NotificationType` e `src/shared/rules/push.ts` | F0 acrescenta todos de uma vez | Evita conflito em mapa exaustivo |
| 22 | `contract-terms.ts` e `actions/quotes.ts` | G (pacote nos termos) e D (mensagem do prazo, contratante) | G1 na onda 3, D2 na onda 4 | Passagem simples |
| 23 | Valor da rodada extra | V: "só com o módulo Comercial" | `hasPermission(commercial.view)`, que já corta pelo módulo | Sem regra paralela |
| 24 | Revisor da A comenta pelo link | Dependia do comentário pelo link da V | Ordem A1 → V | O fluxo do revisor fecha quando a V entra |
| 25 | Retirada do post (CFM-D13) × rodadas (V) | — | Retirada não é decisão do cliente: não conta rodada | V-D5 conta só decisões |
| 26 | Pauta obrigatória × conferência CFM | A-D17 e CFM-D5 bloqueiam o mesmo envio | Os dois convivem: prontidão do post → pauta → CFM, cada um com a sua função | Mensagens na ordem em que a pessoa resolve |
| 27 | Extras no portal | G5-D19: "visível ao cliente no portal" | Só para quem vê Pagamentos (módulo `financeiro` no portal) | Coerente com P-D2 |
| 28 | Seções da P-D17 (guarda) e LGPD de todas as frentes | Cada frente editava `lgpd/*` e `restore-guard*` | Trilha X1, com funções que cada trilha entrega na própria pasta | Os arquivos de LGPD e guarda são os mais disputados |

### A.11 Seções novas dos documentos

- **ARQUITETURA:** §39 "Fase 5: permissões por módulo e papel na aprovação" (P e a parte de papéis da
  A); §40 "Fase 5: conferência CFM e autorizações de imagem" (C); §41 "Fase 5: revisão de vídeo" (V);
  §42 "Fase 5: pessoas da aprovação, pauta e pedidos de material" (A); subseção "Rodada Fase 5" na §36
  (G); subseções "Decisões de 27/12/2026" na §35, §37 e §38 (D). Escritas só pela X3, a partir das notas.
- **MANUAL:** seção 21 "Publicidade médica: conferência CFM e autorizações de imagem"; seção 22
  "Revisão de vídeo"; seção 23 "Pauta do mês e pedidos de material"; subseção "Módulos: o que cada
  pessoa abre" na seção 2.

### A.12 Seções do MANUAL reservadas por onda

Cada trilha só escreve na sua seção; a X3 faz a revisão final. Todo `submitLabel` novo e todo rótulo
entre aspas precisam existir no código e no manual (`tests/unit/docs/implantacao-manual.test.ts`).

| Onda | Trilha | Seções |
|---|---|---|
| 3 | P2 | §2 (subseção "Módulos"), §14 (equipe, "Editar acesso") |
| 3 | D1 | §20 (regime, alíquota em branco, primeira conta) |
| 3 | A1 | §4 ("Pessoas da aprovação"), §9 (papéis e acesso do link), §16 (portal por papel) |
| 3 | A2 | §23 (nova; cria com "Pedidos de material") |
| 3 | G1 | §17 (pacote, prazo, "Prorrogar prazo"), §19 (pacote no catálogo) |
| 3 | C1 | §21 (nova; cria com autorizações), §5 (selo de paciente) |
| 4 | V | §9 (entregas e rodadas), §16 (portal: V2 e comentários), §22 (nova) |
| 4 | G2 | §14 (Configurações › Galerias), §17 (guarda e extras), §20 (fotos extras) |
| 4 | D2 | §4 (dica do CNPJ), §19 ("Empresa (CNPJ)" primeiro) |
| 5 | C2 | §4 (cartão CFM), §6 ("Conferir e enviar"), §9 (declaração), §14 (termos de atenção), §16 (resumo no portal), §21 (completa) |
| 6 | A3 | §4 (configuração de aprovação), §6 ("Tema da pauta"), §8 ("Levar para a pauta"), §9, §16, §23 (completa) |
| 7 | X1, X2 | §15 (LGPD) para X1; §14 (Saúde) para X2 |
| 8 | X3 | todas (revisão final) |

---

## Parte B. Migrations, trilhas e ordem de integração

### B.1 Plano de migrations

Nenhuma migration entre 0000 e 0016 muda. Cada número abaixo é fixo porque só uma trilha gera
migration em cada onda.

| Nº | Arquivo | Trilha (onda) | Frente | O que cria |
|---|---|---|---|---|
| 0017 | `0017_modulos_e_papeis.sql` | P1 (1) | P, A | `users.modules text[]` e `invitations.modules text[]`, com os seis CHECKs da P (`users_modules_valid_check`, `users_modules_audience_check`, `users_modules_owner_check` e os três de `invitations`); `client_user.approval_role text null` (CHECK de enum `client_user_approval_role_check`) e `client_user.approval_emails boolean null`. Sem índice, sem gatilho, sem dado. |
| 0018 | `0018_aprovacao_pauta_pedidos.sql` | F0 (2) | A | tabela `approval_guests` (índices `approval_guests_client_email_active_unique` em `(client_id, lower(email)) where removed_at is null` e `approval_guests_email_lower_index`); `approval_links.access text not null default 'decide'` (CHECK de enum); tabela `content_ideas` (4 CHECKs de integridade); `posts.content_idea_id` (FK set null, índice); `client_settings.content_plan_required boolean not null default false`; `comments_commentable_type_check` recriado com `content_idea`; tabelas `material_requests` (2 CHECKs) e `material_request_items` (1 CHECK); `media_assets.material_request_item_id` (FK set null, índice). Sem dado. |
| 0019 | `0019_revisao_video.sql` | F0 (2) | V | `comments.ulid` (índice único parcial `comments_ulid_unique` onde não nulo), `comments.media_asset_id` (FK set null, índice `comments_media_asset_id_index`), `comments.timecode_ms` (CHECK `comments_timecode_check`, 0 a 10.800.000); `approvals.round_excluded_at`, `round_excluded_by` (FK set null, índice), `round_excluded_reason`, CHECK `approvals_round_excluded_check`; `client_settings.revision_rounds_limit smallint null`, CHECK `client_settings_revision_rounds_limit_check` (0 até o valor literal de `QUOTE_LIMITS.revisionRoundsMax`, `src/shared/schemas/commercial.ts:461`). Sem dado. |
| 0020 | `0020_cfm_autorizacoes.sql` | F0 (2) | C | tabelas `client_compliance_profiles`, `post_compliance_checks`, `image_consents`, `image_consent_media`, `image_consent_post_takedowns`; `media_assets.patient_presence text not null default 'unknown'` (CHECK de enum), `patient_presence_set_by` (FK set null, índice), `patient_presence_set_at`, índice `media_assets_client_patient_idx`; `approvals.declaration_text text null`; os 7 CHECKs de integridade da C; índice único parcial `post_compliance_checks_one_draft_unique`; gatilhos `post_compliance_checks_frozen` e `image_consent_media_same_client` (SQL à mão no fim). |
| 0021 | `0021_galerias_pacotes_guarda_extras.sql` | F0 (2) | G | só aditiva: `service_catalog_items` e `quote_items` + `photos_included`, `extra_photo_cents` e CHECKs `*_photo_package_check`; `ServiceUnit` + `pacote_fotos` (recria `service_catalog_items_unit_check` e `quote_items_unit_check`); `galleries` + 11 colunas (G.3) e índices parciais `galleries_raw_purge_due_index` e `galleries_delivered_purge_due_index`; `gallery_events.kind` + 3; `finance_entries.gallery_id` e `gallery_submission_id` (FKs set null, índices, único parcial `finance_entries_gallery_submission_id_unique`, único parcial `finance_entries_gallery_open_extras_unique`, CHECK `finance_entries_gallery_check`); `finance_events.event` e `source` + 1 valor cada. Sem dado. |
| 0022 | `0022_galerias_prazo_unico.sql` | G1 (3) | G | **UPDATE da G5-D10 primeiro** (galeria aberta, seleção, `keep_open`, prazo vencido ganha +7 dias, nunca além da validade, lembretes zerados), depois `DROP` de `galleries_deadline_rule_check` e da coluna `deadline_rule`. |

Observações:

- **Colunas com padrão em tabela grande** (`media_assets.patient_presence`, `approval_links.access`):
  no Postgres 16, `ADD COLUMN ... DEFAULT <constante>` não reescreve a tabela.
- **Linhas existentes não mudam de sentido:** `modules` nulo = todos os módulos que o papel permite;
  `approval_role` nulo = papel derivado de hoje; `access = 'decide'` = link de hoje;
  `patient_presence = 'unknown'` = sem classificação; colunas de galeria e financeiro nulas.
- **Ordem com dados:** só a 0022 mexe em dados, e o UPDATE vem antes do DROP no mesmo arquivo.

### B.2 Papel de runtime e GRANTs

- **Nenhuma migration tem GRANT.** O papel de runtime (grupo `recjota_runtime`, login `app_recjota`)
  recebe as permissões em bloco a cada subida, em `ensureRuntimeRole` (`runtime-role.ts`,
  `grantRuntimePrivileges`: `grant select, insert, update, delete on all tables` e privilégios padrão).
  As 9 tabelas novas e suas sequências entram sozinhas. Uma migration com GRANT seria desfeita pelo
  GRANT em bloco seguinte (comentário em `runtime-role.ts:27-33`).
- **Tabelas só de inclusão novas** (`APPEND_ONLY_TABLES`, trilha F0):
  - `post_compliance_checks: 'delete'` (a conferência confirmada é prova; o rascunho muda por UPDATE);
  - `image_consent_post_takedowns: 'update, delete'` (registro de retirada à mão).
  As demais tabelas novas mudam pelo app (`approval_guests` sai por `removed_at`; `image_consents` e
  `image_consent_media` saem por DELETE na exclusão do termo e no "desligar").
- **Trava em tabela só de inclusão (revisão adversarial).** O Postgres exige UPDATE para `SELECT … FOR
  UPDATE/SHARE`. Sem UPDATE, o papel de runtime recebe "permission denied" ao travar
  `image_consent_post_takedowns` (e, como hoje, `commercial_events` e `finance_events`). Por isso
  nenhuma lista de travas (A.8, `CLIENT_ROWS_LOCK_ORDER` da X1, casos de uso da C1) trava essa tabela: a
  serialização vem do termo (`image_consents`) e do post. O teste do papel restrito roda a exclusão
  LGPD e a retirada com o papel de runtime e falha se alguém acrescentar a tabela numa trava.
- **Cascatas** (exclusão do cliente, do termo, do post) rodam como dono da tabela e continuam
  funcionando com o papel restrito.
- **Testes do papel restrito** (`tests/integration/db/runtime-role.test.ts`): o papel do app não apaga
  conferência nem altera retirada (F0); a exclusão LGPD de um cliente com conferências, termos e
  retiradas passa com o papel restrito (F0); enviar escolha com extras e excluir o cliente passa (G2).
  O e2e inteiro roda com o papel restrito ao fim das ondas 2, 4, 7 e 8.

### B.3 Gatilhos

**Novos (SQL à mão no fim da 0020, depois de `--> statement-breakpoint`):**

- `post_compliance_checks_frozen` (BEFORE UPDATE): com `OLD.status = 'confirmed'`, qualquer mudança
  fora de `confirmed_by` e `created_by` (que viram nulo pela FK) lança `P0001`. Usa
  `recjota_frozen_row_changes` (criada em `drizzle/0009_comercial.sql:560`). Confirmada não volta a
  rascunho.
- `image_consent_media_same_client` (BEFORE INSERT OR UPDATE): termo, mídia e linha do mesmo
  `client_id`; senão `P0001`.

**Existentes que as mudanças encostam (conferir com teste, sem alterar):**

| Gatilho | Migration | O que conferir |
|---|---|---|
| `gallery_submissions_immutable` | 0008 | a G grava só `extras_paid_*` e `reopened_*`, que ele aceita |
| `quote_items_guard` (`quote_version_children_guard`) | 0009 | congela as colunas novas de `quote_items` depois do envio (desejado) |
| `finance_entries_bump_lock_version`, `finance_entries_anonymization_guard`, `finance_entries_client_guard` | 0010, 0015, 0016 | o SET NULL de `gallery_id`/`gallery_submission_id` (exclusão da galeria) dispara os BEFORE UPDATE; teste: excluir galeria com título pago e com título anonimizado (F0) |
| `clients_finance_entries_erase`, `clients_finance_events_erase` | 0015, 0014 | o título de extras segue a mesma anonimização na exclusão do cliente (X1) |
| `posts_bump_lock_version` | 0006 | o SET NULL de `posts.content_idea_id` sobe `lock_version` (um composer aberto recebe 409; aceito; A3 trava os posts antes de apagar o tema) |

### B.4 Como as migrations são geradas e renumeradas

1. Só P1 (0017), F0 (0018 a 0021) e G1 (0022) tocam em `drizzle/`. As três estão em ondas diferentes.
2. Para cada migration, na ordem: editar o schema TS → `npm run db:generate -- --name <nome>` →
   acrescentar o SQL à mão no fim (gatilhos), separado por `--> statement-breakpoint`. Na 0022, o UPDATE
   entra **antes** do `ALTER TABLE ... DROP COLUMN` gerado. Editar a migration recém-gerada é permitido
   enquanto ela não foi integrada; depois, nunca.
3. Checagens da trilha: `npx drizzle-kit check`; `npm run db:migrate` num banco vazio (0000 até o fim)
   e num banco parado na 0016 com dados (fixture com galeria `keep_open` vencida, clientes, posts,
   comentários, convites, links); `tests/integration/db/schema.test.ts`.
4. **Se a árvore principal ganhar outra migration antes da integração** (uma correção urgente), a
   trilha apaga as suas não integradas (`.sql`, snapshot em `drizzle/meta/` e a entrada do
   `_journal.json`), regenera em cima do journal novo com o mesmo nome e reaplica o SQL à mão. Migration
   integrada nunca é editada nem renumerada.
5. O integrador confere: `_journal.json` com `idx` em sequência e sem buraco, `drizzle-kit check` limpo,
   `db:migrate` em banco vazio e na cópia de teste.

### B.5 Ondas e trilhas

```
Onda 1   R ─────────────┐   P1 ───────────────┐
Onda 2                  │   F0 ◄──────────────┘
Onda 3   P2   D1   A1   A2   G1   C1           (todas dependem de P1 e F0)
Onda 4   V (A1)   G2 (G1)   D2 (G1)
Onda 5   C2 (V, C1, D2, G2)
Onda 6   A3 (C2, A2)
Onda 7   X1   X2                               (todas as anteriores)
Onda 8   X3                                    (todas as anteriores)
```

| Trilha | Nome | Onda | Depende de | Entrega (resumo) |
|---|---|---|---|---|
| R | Registro das respostas | 1 | — | respostas do dono nos documentos (só docs) |
| P1 | Módulos e papéis: base de autorização | 1 | — | 0017; `AppModule`, `ApprovalRole`; `hasPermission` com módulo e área; contexto com `modules` e `approvalRoles`; policies com área; P-D6 (Clientes, Biblioteca, fila, campanhas, painel, portal); permissões novas |
| F0 | Dados da Fase 5 | 2 | P1 | 0018 a 0021; schema, enums, policies novas e ações novas, registros, auditoria, notificações, e-mails por grupo, fábricas, inventários |
| P2 | Módulos: usuários, telas e avisos | 3 | P1, F0 | "Editar acesso", convite com módulos, `setUserModules`, P-D9 a P-D16, destinatários por módulo (fora de aprovações e galerias) |
| D1 | Simples Nacional e Sicoob | 3 | F0 | regime e alíquota opcional, nome do imposto, provisão "indisponível", primeira conta Sicoob |
| A1 | Pessoas da aprovação | 3 | P1, F0 | papel por pessoa e cliente, pessoa sem conta, acesso do link, envio e lembrete por papel, filtro de módulo nas aprovações |
| A2 | Pedidos de material | 3 | P1, F0 | pedidos com checklist, envio pelo portal com `?pedido=`, menu "Pedidos", função da rotina `lembrar-pedidos` |
| G1 | Galerias: pacotes e prazo | 3 | P1, F0 | pacote no catálogo e na galeria, contrato com `photoPackage`, prazo vencido = link expirado, prorrogar, 0022 |
| C1 | Autorizações de imagem | 3 | P1, F0 | termo com arquivo, ligação com mídia, marcação de paciente, revogação e retirada, função da rotina `conferir-autorizacoes` |
| V | Revisão de vídeo | 4 | A1 | player, comentário no segundo (painel, portal e link), entregas V1/V2/V3, rodadas, "Feito" |
| G2 | Galerias: guarda e extras | 4 | G1, P2, D1 | tempo de guarda, apagar fotos, extras como título a receber, reabrir com crédito, Saúde da galeria |
| D2 | CNPJ como padrão | 4 | G1 | documento validado e normalizado, `BrDocumentInput`, CNPJ primeiro no comercial |
| C2 | Conferência CFM | 5 | V, C1, D2, G2 | perfil CFM do cliente, conferência do post, trava no envio, termos de atenção, resumo no portal, declaração, CFM-D16a |
| A3 | Pauta do mês | 6 | C2, A2 | pauta, decisão por item, criar post do tema, pauta obrigatória e rodadas por peça no cliente, cartões no painel e no portal |
| X1 | LGPD e guarda de restauração | 7 | todas da 1 a 6 | exportação, exclusão e ordem das travas; guarda de restauração e `laravel-rollback` |
| X2 | Rotinas, Saúde e fiação final | 7 | todas da 1 a 6 | agendadores e worker das rotinas novas; linhas da Saúde; linha do documento e resumo de módulos na página do cliente |
| X3 | Documentação | 8 | X1, X2 | ARQUITETURA §39 a §42 e subseções; MANUAL final; PRODUTO, PENDENCIAS, DEPLOY, PESQUISA-CAMPO, paridade; apaga as notas |

### B.6 As trilhas em detalhe

Em todas: o caso de uso segue `(ctx, input)` → Zod → policy → transação → auditoria; listas com
`tenantScope`; registro por ULID sem escopo e 403 pela policy. Cada trilha escreve
`docs/_notas/f5-<trilha>.md` com as decisões tomadas na implementação e os trechos que quer ver na
ARQUITETURA, PENDENCIAS e DEPLOY. **"Dona"** = só ela edita o arquivo naquela onda. Arquivos novos estão
marcados com (novo).

**Regra para arquivos de apoio.** Quando uma trilha precisa mexer no `form-actions.ts` de um módulo ou no
`src/app/_actions/<módulo>.ts` que serve a tela dela, ela é a dona desse arquivo na onda, desde que nenhuma
outra trilha da mesma onda mexa no mesmo módulo; os casos conhecidos estão na lista de cada trilha e na B.7.
Se aparecer um arquivo fora das listas, a trilha para e avisa o integrador antes de editar.

#### Trilha R — Registro das respostas (onda 1)

- **Entrega:** as oito decisões e o padrão de aprovação registrados nos documentos, sem apagar o
  histórico (D-D13).
- **Dona de (seções):** `docs/PESQUISA-CAMPO.md` ("Perguntas em aberto para a RecJota": abertura e uma
  "**Resposta (27/12/2026):**" embaixo de cada pergunta, textos da D-D13); `docs/PRODUTO.md` (seção nova
  "Decisões do dono (27/12/2026)" antes de "O que o sistema não faz"; uma linha "Decidido em 27/12/2026"
  nas Fases 2, 3 e 4; "Perguntas para a RecJota"); `docs/ESPEC-FASES-2-4.md` (E.5: "(respondida em
  27/12/2026: veja ESPEC-FASE-5, Parte 0)" nos itens 4, 5, 6, 7, 15, 16, 25 e 29); `docs/PENDENCIAS.md`
  (itens: alíquota efetiva do DAS; revisão do advogado na versão PJ do `contrato-v1`; OFX do Sicoob a
  conferir num extrato real; Emissor Nacional em Recife; conferir os art. 4º, 5º, 6º e 9º da Res.
  2.336/2023 e o manual da Codame antes de citar em tela).
- **Não toca:** MANUAL (nenhum rótulo novo existe ainda) nem código.
- **Testes:** `npx vitest run tests/unit/docs`.

#### Trilha P1 — Módulos e papéis: base de autorização (onda 1)

- **Entrega:** P-D1 a P-D8, P-D12, P-D19, P-D20 e o papel na aprovação no contexto (A.6, itens 3 e 7).
  - Migration 0017 (B.1).
  - Regras puras: `AppModule` com rótulos por público, `ROLE_MODULE_CEILING` (A.2), dependências,
    `effectiveModules`, `normalizeModules`, `modulesSignature`, `grantableChange`, `removedModules`,
    `moduleChangeKey`; `ApprovalRole` e `effectiveApprovalRole` (A-D3).
  - `PERMISSION_MODULE` exaustivo (A.3), `hasModule`, `moduleGrantedSql`, `peopleWhoCan`.
  - `hasPermission(ctx, p, área?)` com sobrecarga; `allows` e `allowsGlobally` repassam a área.
  - `RequestContext` com `modules` (`'all'` no sistema, vazio no `clientRestrictedContext`) e
    `approvalRoles` (`ReadonlyMap<clientId, ApprovalRole>`, vazio para agência e sistema).
  - Todas as policies existentes que usam permissão compartilhada passam a área; P-D6
    (`clientPolicy.viewAny`/`open`/`linkLeadOwner`, `mediaAssetPolicy.browse`, fila, campanhas, painel,
    portal); `postPolicy.decide` com papel "Decide" e `postPolicy.comment` (nova).
  - As 4 permissões novas na matriz (A.3) e o rótulo novo de `galleries.deliver`.
  - Upload com `?origem=` (inclui `pedido`, que só a A2 vai usar).
  - Texto novo do 403 (P-D19), com versão do portal sem a palavra "módulo".
  - Revisão adversarial: regra pura `grantableRoleChange` (P-D11, usada pela P2 em `changeUserRole`);
    `hasFullCeiling(ctx)` (efetivo = teto do papel; usada pela X1 na exportação LGPD); entrega de mídia
    ao usuário do cliente só do que ele vê pelos módulos (P-D6, último item).
- **Dona de:** `drizzle/0017_modulos_e_papeis.sql` (novo) e `drizzle/meta/*`;
  `src/server/db/schema/users.ts`; `src/server/db/schema/clients.ts` (só `client_user`);
  `src/shared/enums/app-module.ts` (novo); `src/shared/enums/approval-role.ts` (novo);
  `src/shared/enums/webapp-permission.ts`; `src/shared/rules/modules.ts` (novo);
  `src/shared/rules/approval-roles.ts` (novo); `src/server/authz/modules.ts` (novo);
  `src/server/authz/{policy,context,tenancy,permissions}.ts`; `src/server/auth/auth-user.ts`; as policies
  existentes em `src/server/authz/policies/*.ts` que precisarem de área ou de ação nova (no mínimo
  `client`, `post`, `approval`, `comment`, `gallery`, `gallery-comment`, `commercial-lead`, `invitation`,
  `user`, `media-asset`, `media-folder`, `campaign`); `src/shared/navigation.ts`;
  `src/server/modules/shell/navigation.ts`; `src/server/modules/dashboard/queries.ts`;
  `src/app/painel/page.tsx`; `src/server/modules/portal/{queries,calendar}.ts`;
  `src/app/portal/(inicio)/page.tsx`; os chamadores diretos `src/server/modules/approvals/actions/decide.ts`,
  `src/server/modules/approvals/queue.ts`, `src/server/modules/galleries/viewer.ts`,
  `src/server/modules/commercial/actions/convert-lead.ts`; `src/server/modules/clients/queries.ts`;
  `src/server/modules/media/{access,form-actions,queries,picker,delivery}.ts`; `src/server/modules/posts/queries.ts`
  (se precisar). Testes: `tests/unit/rules/modules.test.ts` (novo), `tests/unit/rules/approval-roles.test.ts`
  (novo), `tests/unit/authz/modules.test.ts` (novo), `tests/unit/authz/policy-base.test.ts`,
  `tests/unit/ui/shell-navigation.test.ts`, `tests/unit/ui/route-inventory.test.ts`,
  `tests/unit/enums/webapp-permission.test.ts`, `tests/integration/authz/module-enforcement.test.ts`
  (novo), `tests/integration/db/schema.test.ts` (CHECKs da 0017), `tests/unit/import/tables.test.ts`
  (colunas da 0017), `tests/helpers/factories.ts` (opções `modules` e `approvalRole`), testes que
  comparam o texto do 403.
- **Depende de:** nada.
- **Aceite:** Parte F.1, frente P (itens de base) e A (contexto).

#### Trilha F0 — Dados da Fase 5 (onda 2)

- **Entrega:** todo o banco e os contratos de dados das frentes A, V, C e G, de uma vez, para as trilhas
  seguintes não disputarem os arquivos de schema e de registro.
  - Migrations 0018 a 0021 (B.1), geradas uma a uma, com os gatilhos da 0020.
  - Schema Drizzle de tudo (com `check()` e `enumCheck`), relações e `index.ts`.
  - Enums novos e alterados (A.7), inclusive `FinanceTaxRegime` (D-D6), e `src/shared/enums/index.ts`.
  - Policies novas (7 arquivos, A.7) com as ações desenhadas pelas frentes, registradas em
    `WEBAPP_POLICIES_BY_TABLE`; as 2 tabelas sem policy em `WEBAPP_TABLES_WITHOUT_POLICY`.
  - Ações novas em policies existentes: `galleryPolicy.purgeMedia` e `extendDeadline`;
    `gallerySubmissionPolicy.billExtras` (igual a `markPaid`, que fica até a G2 tirar);
    `mediaAssetPolicy.classifyPatient` e `lowerPatientFlag`; `approvalPolicy.manageRounds`.
  - `WEBAPP_AUDITABLE_ATTRIBUTES` (perfil CFM: todas as colunas; termo: sem nome nem finalidade;
    conferência: `status`, `post_version`, `confirmed_at`; galeria: colunas novas; pessoa sem conta,
    tema e pedido); `MorphType` (A.7).
  - `NotificationType` + 10 (A.5) e os textos de push em `src/shared/rules/push.ts`.
  - `SENSITIVE_KEYS` do logger + `subject_name`, `guardian_name` e, revisão adversarial, `purpose`,
    `revocation_note` e `justification` (texto livre que pode ter nome de paciente; o
    `isSensitiveKey` já pega `subjectName` e `subject_name_encrypted` pela normalização).
  - Revisão adversarial nas policies: `mediaAssetPolicy.classifyPatient` exige `isAgency()` (o
    `client_admin` tem `media.upload` e `conteudo`; sem isso, marcaria mídia como reconhecível e
    tiraria posts aprovados do fluxo); `materialRequestItemPolicy.removeFile` (A2, A-D22).
  - `APPEND_ONLY_TABLES` (B.2).
  - Importador: `finalize` de `comments` gera `ulid` (`src/server/modules/import/tables.ts:848`); seed
    preenche `comments.ulid`.
  - **E-mails por grupo:** `definitions.ts` e `render.tsx` passam a juntar grupos (`...xxxTemplates` e
    `...xxxMailComponents`), e F0 cria os grupos vazios que as trilhas vão preencher: `approval-role-*`
    (A1), `consent-*` (C1), `material-*` (A2), `content-plan-*` (A3). Assim nenhuma trilha da mesma onda
    edita `definitions.ts` ou `render.tsx`.
  - Fábricas para todas as tabelas e colunas novas.
- **Dona de:** `drizzle/0018_*.sql` a `drizzle/0021_*.sql` (novos) e `drizzle/meta/*`;
  `src/server/db/schema/{clients,approvals,comments,posts,media,galleries,commercial,finance,notifications,morph,index,relations}.ts`;
  `src/server/db/schema/{compliance,consents,content-plan,material-requests}.ts` (novos); enums
  `src/shared/enums/{approval-link-access,content-idea-status,material-request-status,material-item-kind,material-item-status,compliance-area,compliance-identity-kind,identification-placement,compliance-check-status,patient-presence,image-subject-kind,consent-channel,gallery-package-source,finance-tax-regime}.ts`
  (novos), `src/shared/enums/{service-unit,gallery-event-kind,finance-event-type,finance-event-source,index}.ts`;
  `src/server/authz/policies/{client-compliance,post-compliance,image-consent,approval-guest,content-idea,material-request,material-request-item}.ts`
  (novos), `src/server/authz/policies/{index,gallery,gallery-submission,media-asset,approval}.ts`;
  `src/server/audit/webapp.ts`; `src/server/lib/logger.ts`; `src/server/db/runtime-role.ts`;
  `src/shared/rules/push.ts`; `src/server/modules/import/tables.ts`; `src/server/db/seed.ts`;
  `src/server/mail/templates/definitions.ts`; `src/server/mail/render.tsx`;
  `src/server/mail/templates/{approval-role,consent,material,content-plan}-definitions.ts` e
  `*-mails.tsx` (novos, vazios). Testes: `tests/integration/db/schema.test.ts` (`EXPECTED_TABLES` +9,
  `ENUM_COLUMNS`, `INTEGRITY_CHECKS` com teste de violação para cada CHECK novo, `IMMUTABLE_TRIGGERS` +
  `post_compliance_checks_frozen`, teste do gatilho de mesmo cliente), `tests/unit/import/tables.test.ts`
  (`WEBAPP_ONLY_TABLES` + 9, `WEBAPP_ONLY_COLUMNS` com todas as colunas novas em tabelas do Laravel),
  `tests/unit/authz/policy-coverage.test.ts`, `tests/unit/authz/policies-fase5.test.ts` (novo),
  `tests/integration/db/runtime-role.test.ts`, `tests/integration/db/migrations-fase5.test.ts` (novo:
  0018 a 0021 sobre base 0016 com dados), `tests/helpers/factories.ts`, `tests/unit/enums/*` (listas
  de enums só do webapp).
- **Depende de:** P1 (as policies novas usam `hasPermission` com área e as permissões novas).

#### Trilha P2 — Módulos: usuários, telas e avisos (onda 3)

- **Entrega:** P-D9 a P-D11, P-D13, P-D14 (fora de aprovações e galerias), P-D16; `setUserModules`;
  página "Acesso de {nome}"; convite com módulos; resumo de módulos na lista da equipe; destinatários e
  candidatos por módulo em notificações, financeiro e comercial.
- **Dona de:** `src/server/modules/users/actions/set-user-modules.ts` (novo),
  `src/server/modules/users/module-edit.ts` (novo),
  `src/server/modules/users/actions/{change-user-role,invite-user,accept-invitation}.ts` (e o reenvio,
  onde estiver), `src/server/modules/users/{queries,form-actions,rules}.ts`,
  `src/shared/schemas/{users,auth}.ts`, `src/app/_actions/users.ts`, `src/app/painel/configuracoes/page.tsx`,
  `src/app/painel/configuracoes/equipe/[ulid]/page.tsx` (novo),
  `src/components/users/{invite-form,modules-form,modules-fieldset}.tsx` (as duas últimas novas),
  `src/server/modules/notifications/recipients.ts`,
  `src/server/modules/finance/{recurrence-alerts,charge-public}.ts`,
  `src/server/modules/commercial/{actions/leads,actions/settings,queries/leads,queries/settings,notify}.ts`.
  Testes: `tests/integration/users/user-modules.test.ts` (novo), `tests/integration/users/invitations.test.ts`,
  `tests/integration/users/user-management.test.ts`, `tests/integration/notifications/module-recipients.test.ts`
  (novo; casos de notificações, financeiro e comercial), `tests/e2e/modulos.spec.ts` (novo). MANUAL §2 e §14.
- **Não toca:** a página do cliente (o resumo e o link "Editar acesso" em "Pessoas com acesso" entram
  na X2, com os dados de `getClientPeople` que a P2 entrega).

#### Trilha D1 — Simples Nacional e Sicoob (onda 3)

- **Entrega:** D-D6 a D-D10 e D-D12 (parte do financeiro).
- **Dona de:** `src/server/modules/finance/{settings,cashflow,pages}.ts`, `src/shared/schemas/finance.ts`,
  `src/shared/rules/{finance,finance-core}.ts`, `src/shared/{finance-screens,finance-view}.ts`,
  `src/components/finance/{finance-forms,projection-view}.tsx`,
  `src/app/painel/financeiro/configuracoes/page.tsx`, `src/app/painel/financeiro/fluxo/page.tsx`,
  `src/app/_actions/finance.ts` e `src/server/modules/finance/form-actions.ts` (se precisar).
  Testes: `tests/unit/finance/tax-regime.test.ts` (novo), `tests/integration/finance/{settings,cashflow,pages}.test.ts`,
  casos novos em `tests/e2e/financeiro.spec.ts`. MANUAL §20.

#### Trilha A1 — Pessoas da aprovação (onda 3)

- **Entrega:** A-D1 a A-D12 (sem o comentário pelo link, que é da V), com o filtro de módulo nas
  consultas de aprovadores (P-D14).
- **Dona de:** `src/server/modules/approvals/people.ts` (novo), `src/server/modules/approvals/actions/people.ts`
  (novo), `src/server/modules/approvals/{records,links,magic-link,notify,reminders,queue,queries,form-actions}.ts`,
  `src/server/modules/approvals/actions/{submit,decide,links,comment}.ts` (em `comment.ts`, só a troca para
  `postPolicy.comment`), `src/shared/rules/{approval-roles,approvals}.ts`, `src/shared/schemas/approvals.ts`,
  `src/server/modules/portal/queries.ts`, `src/components/approvals/*` (painel de aprovação, link do post,
  link do lote, fila), `src/components/clients/approval-people-section.tsx` (novo),
  `src/app/painel/clientes/[ulid]/page.tsx`, `src/app/aprovar/[token]/page.tsx`,
  `src/app/aprovar/lote/[token]/page.tsx`, `src/app/portal/aprovacoes/page.tsx`, `src/app/_actions/approvals.ts`,
  `src/server/mail/templates/approval-role-definitions.ts` e `approval-role-mails.tsx`. Testes:
  `tests/integration/approvals/{approval-people,approval-links-access,approval-roles-races,module-recipients}.test.ts`
  (novos), `tests/e2e/aprovadores-papel.spec.ts` (novo). MANUAL §4, §9 e §16.
- **Entrega para a X1:** em `approvals/people.ts`, `exportApprovalPeopleRows(tx, clientId)` e
  `collectApprovalPeopleRevocations(tx, since)` / `reapplyApprovalPeopleRevocations(tx, list)`.
- **Gancho para a A3 (revisão adversarial):** `issueBatchLink` e o link do post
  (`src/server/modules/approvals/links.ts:86`) ganham o parâmetro `access`; a A3 (onda 6) só chama, não
  edita `links.ts`. A emissão, a reemissão e "Gerar link para {pessoa}" recusam pessoa com conta sem o
  módulo `aprovacoes` (A.6, item 5).

#### Trilha A2 — Pedidos de material (onda 3)

- **Entrega:** A-D19 a A-D26 (o cartão "Pedidos abertos" e o bloco "Esperando o cliente" ficam com a A3);
  rótulos de módulo da A.1 para `briefings`; função da rotina (a X2 agenda).
- **Dona de:** `src/server/modules/material-requests/*` (novo, inclusive `reminders.ts` com
  `remindMaterialRequests(now)` e `lgpd.ts` com `exportMaterialRequestRows`),
  `src/shared/rules/material-requests.ts` (novo), `src/shared/schemas/material-requests.ts` (novo),
  `src/components/material-requests/*` (novo), `src/app/painel/pedidos/**` (novo),
  `src/app/portal/pedidos/**` (novo), `src/app/_actions/material-requests.ts` (novo),
  `src/server/modules/media/actions/delete-media.ts` (revisão adversarial: só extrai o núcleo de
  `deleteMediaAsset`, linhas 49 a 85, para uma função sem `assertAgencyLibrary` e sem a policy de
  `media.delete`, que `removeMaterialFile` chama depois da policy própria; passa à G2 na onda 4),
  `src/server/modules/media/form-actions.ts` (`?pedido=`), `src/server/modules/media/delivery.ts` (o
  item de pedido na regra de entrega ao usuário do cliente, P-D6), `src/shared/navigation.ts` e
  `src/server/modules/shell/navigation.ts` (itens "Pedidos"),
  `src/server/mail/templates/material-definitions.ts` e `material-mails.tsx`. Testes:
  `tests/unit/rules/material-requests.test.ts` (novo), `tests/integration/material-requests/*.test.ts`
  (novos), `tests/e2e/pedidos-material.spec.ts` (novo). MANUAL §23.

#### Trilha G1 — Galerias: pacotes e prazo (onda 3)

- **Entrega:** G5-D1 a G5-D10, com o filtro de módulo em `galleries/routines.ts:312` (P-D14) e a 0022.
- **Dona de:** `drizzle/0022_galerias_prazo_unico.sql` (novo) e `drizzle/meta/*`;
  `src/server/db/schema/galleries.ts` (sai `deadline_rule`); `src/shared/enums/gallery-deadline-rule.ts`
  (apagado) e `src/shared/enums/index.ts`; `tests/integration/db/schema.test.ts` (sai a coluna de enum);
  `src/shared/rules/galleries.ts`; `src/shared/galleries-view.ts`; `src/shared/schemas/{galleries,commercial}.ts`;
  `src/shared/rules/commercial/{gallery-package,contract-terms,contract-flow,contract-clauses,contract-editor,catalog}.ts`;
  `src/server/modules/commercial/{actions/catalog,actions/quotes,billing}.ts` e
  `src/server/modules/commercial/documents/*`; `src/server/modules/galleries/{access,viewer,queries,pages,routines,notify,form-actions}.ts`
  (`form-actions.ts` para "Prorrogar prazo" e o pacote; passa à G2 na onda 4);
  `src/server/modules/galleries/actions/{create,settings,lifecycle}.ts`;
  `src/server/mail/templates/{gallery-definitions.ts,gallery-mails.tsx}`; `src/app/_actions/galleries.ts`;
  `src/app/painel/galerias/nova/page.tsx`; `src/app/painel/galerias/[ulid]/page.tsx`;
  `src/app/painel/galerias/[ulid]/_abas/configuracoes.tsx`; `src/app/painel/comercial/catalogo/**`;
  `src/app/galeria/[token]/page.tsx`; `src/app/portal/galerias/**`;
  `src/components/galleries/admin/{gallery-form,extend-deadline-dialog}.tsx` (o segundo novo);
  `src/components/galleries/viewer/*`; `src/components/commercial/catalog-form.tsx`;
  `src/components/commercial/quote/quote-editor.tsx` (fotos incluídas no item do rascunho). Testes:
  `tests/unit/galleries/*`, `tests/unit/commercial/*`, `tests/integration/galleries/{agency,viewer-pages,routines,pages}.test.ts`,
  `tests/integration/commercial/*`, `tests/integration/db/migration-0022.test.ts` (novo),
  `tests/e2e/{galerias-pacotes,galeria-prazo}.spec.ts` (novos), `tests/e2e/cache-cabecalhos.spec.ts`.
  MANUAL §17 e §19.

#### Trilha C1 — Autorizações de imagem (onda 3)

- **Entrega:** CFM-D9 a CFM-D15 (parte do termo), CFM-D19; marcação de paciente; Biblioteca; arquivo do
  termo; revogação, desligamento, exclusão e retirada; função da rotina (a X2 agenda).
- **Dona de:** `src/server/modules/consents/*` (novo: `queries`, `records`, `withdraw`, `files`, `routine`
  com `runConsentCheck(now)`, `lgpd` com as linhas de exportação, `restore` com
  `collectConsentRevocations`/`reapplyConsentRevocations`, `form-actions`, `actions/*`),
  `src/server/modules/media/actions/patient-presence.ts` (novo), `src/server/modules/media/queries.ts`,
  `src/server/modules/posts/actions/mark-published.ts` (revisão adversarial: "Marcar como publicado"
  confere a cobertura de termos na hora, para todo cliente; termo vencido ou revogado → 409 "A
  autorização de imagem de {arquivo} venceu ou foi revogada. Atualize a autorização ou troque a mídia
  antes de marcar como publicado."),
  `src/shared/rules/consents.ts` (novo), `src/shared/schemas/consents.ts` (novo),
  `src/components/consents/*` (novo), `src/components/media/{media-grid,library-filters}.tsx`,
  `src/app/painel/biblioteca/page.tsx`, `src/app/painel/clientes/[ulid]/autorizacoes/**` (novo),
  `src/app/api/autorizacoes/[ulid]/arquivo/route.ts` (novo), `src/app/_actions/consents.ts` (novo),
  `src/server/lib/attachments.ts`, `src/server/mail/templates/consent-definitions.ts` e `consent-mails.tsx`.
  Testes: `tests/unit/rules/consents.test.ts` (novo), `tests/integration/consents/*.test.ts` (novos),
  `tests/e2e/autorizacoes.spec.ts` (novo). MANUAL §21 e §5.
- **Não toca:** a página do cliente (o link "Autorizações de imagem (N)" entra na C2, com a contagem
  que a C1 entrega).

#### Trilha V — Revisão de vídeo (onda 4)

- **Entrega:** V-D1 a V-D15 com os ajustes da Parte A (comentário pelo link com o acesso da A1; campo
  do cliente na A3).
- **Dona de:** `src/shared/rules/video-review.ts` (novo), `src/shared/rules/approvals.ts`,
  `src/shared/schemas/approvals.ts`, `src/shared/approvals-view.ts`,
  `src/server/modules/approvals/{comments-view,media,magic-link,queries,form-actions,notify,queue,rounds}.ts`
  (`rounds.ts` novo), `src/server/modules/approvals/actions/{comment,decide,rounds}.ts` (`rounds.ts` novo),
  `src/server/modules/posts/queries.ts`, `src/server/modules/portal/queries.ts`, `src/server/auth/rate-limit.ts`,
  `src/app/_actions/approvals.ts`, `src/app/painel/posts/[ulid]/page.tsx`, `src/app/portal/posts/[ulid]/page.tsx`,
  `src/components/video/{video-review-player,timecode-button}.tsx` (novos),
  `src/components/approvals/{magic-link-post,magic-link-batch,post-comment-form,post-approval-panel,approval-queue}.tsx`.
  Testes: `tests/unit/rules/video-review.test.ts` (novo),
  `tests/integration/approvals/{video-comments,magic-link-comments,revision-rounds,approval-media-video}.test.ts`
  (novos), `tests/e2e/revisao-video.spec.ts` (novo). MANUAL §9, §16 e §22.

#### Trilha G2 — Galerias: guarda e extras pelo financeiro (onda 4)

- **Entrega:** G5-D11 a G5-D25; linhas da Saúde das galerias (consulta; a X2 mostra); teste de
  inventário das FKs para `media_assets`.
- **Dona de:** `src/server/modules/galleries/{retention,routines,health,form-actions,export}.ts`
  (`retention.ts` novo, com `collectPurgedGalleries`/`reapplyPurgedGalleries` para a X1),
  `src/server/modules/galleries/actions/{selection,review,release,lifecycle}.ts`,
  `src/server/modules/finance/{from-gallery,payments,entries,defaults}.ts` (`from-gallery.ts` novo),
  `src/server/modules/finance/queries.ts` (só o detalhe do título: "Origem: galeria"; revisão
  adversarial, a lista não tinha dono para esse dado) e `src/server/modules/finance/pages.ts` (se o
  detalhe passar por ele; D1 → G2),
  `src/shared/rules/{galleries,finance}.ts`, `src/shared/galleries-view.ts`,
  `src/shared/schemas/{galleries,settings}.ts`, `src/server/modules/media/actions/delete-media.ts`,
  `src/server/authz/policies/gallery-submission.ts` (sai `markPaid`),
  `src/server/mail/templates/{gallery-definitions.ts,gallery-mails.tsx}`, `src/app/_actions/galleries.ts`,
  `src/app/painel/galerias/[ulid]/page.tsx`, `src/app/painel/galerias/[ulid]/_abas/{escolha,configuracoes,entrega}.tsx`,
  `src/app/painel/configuracoes/page.tsx` (seção Galerias), a página do título a receber no financeiro
  (`src/app/painel/financeiro/**`, só o detalhe do título),
  `src/components/galleries/admin/{release-dialog,retention-form,retention-box}.tsx` (as duas últimas
  novas). Testes: `tests/unit/galleries/*`, `tests/unit/finance/*`,
  `tests/integration/galleries/{submission,release,routines,selection-race,retention,extras-billing,pages}.test.ts`
  (`retention` e `extras-billing` novos), `tests/integration/finance/{from-gallery,races}.test.ts`
  (`from-gallery` novo), `tests/integration/db/runtime-role.test.ts` (caso das extras),
  `tests/integration/media/media-references-inventory.test.ts` (novo),
  `tests/e2e/{galerias-guarda,galeria-extras-financeiro}.spec.ts` (novos). MANUAL §14, §17 e §20.

#### Trilha D2 — CNPJ como padrão (onda 4)

- **Entrega:** D-D1 a D-D5 e D-D12 (documento formatado no "Dados para copiar" já foi na D1; aqui, os
  dados para a linha do cliente).
- **Dona de:** `src/shared/rules/br-document.ts`, `src/components/ui/br-document-input.tsx` (novo),
  `src/shared/schemas/clients.ts`, `src/server/modules/clients/{rules,queries}.ts`,
  `src/server/modules/clients/actions/{create-client,update-client}.ts`, `src/components/clients/client-form.tsx`,
  `src/components/commercial/{lead-form,lead-convert-form}.tsx`,
  `src/components/commercial/quote/{quote-editor,reported-acceptance-form}.tsx`,
  `src/server/modules/commercial/actions/{quotes,convert-lead}.ts`,
  `src/shared/rules/commercial/{contract-terms,agency-screens}.ts`, `src/app/_actions/clients.ts` e
  `src/server/modules/clients/form-actions.ts` (se precisar). Testes:
  `tests/unit/shared/br-document.test.ts`, `tests/unit/commercial/{contract-terms,contract-clauses}.test.ts`,
  `tests/integration/clients/clients.test.ts`, `tests/integration/commercial/{leads,drafts,acceptance}.test.ts`,
  casos novos em `tests/e2e/clientes.spec.ts`. MANUAL §4 e §19.
- **Não toca:** a página do cliente (a linha "Pessoa jurídica · CNPJ …" entra na X2, com os campos que
  `getClientDetail` passa a devolver).

#### Trilha C2 — Conferência CFM (onda 5)

- **Entrega:** CFM-D1 a CFM-D8, CFM-D16 a CFM-D18, CFM-D16a (novo), CFM-D16b (novo, revisão
  adversarial) e CFM-D20; pré-preenchimento pela pauta (A.10, item 13); link "Autorizações de imagem
  (N)" no cliente; declaração em todo caminho de decisão do cliente médico (post, lote, portal e
  "Aprovar todos").
- **Dona de:** `src/server/modules/compliance/*` (novo, inclusive `lgpd.ts`),
  `src/shared/rules/{compliance,risk-terms}.ts` (novos), `src/shared/schemas/compliance.ts` (novo),
  `src/shared/compliance-view.ts` (novo), `src/components/compliance/*` (novo), `src/app/_actions/compliance.ts`
  (novo), `src/app/painel/posts/[ulid]/conferencia/page.tsx` (novo), `src/app/painel/posts/[ulid]/page.tsx`,
  `src/app/portal/posts/[ulid]/page.tsx`, `src/app/painel/clientes/[ulid]/page.tsx`,
  `src/app/painel/clientes/[ulid]/editar/page.tsx`, `src/app/painel/clientes/novo/page.tsx`,
  `src/components/clients/client-form.tsx`, `src/server/modules/clients/actions/create-client.ts`,
  `src/shared/schemas/clients.ts`, `src/server/modules/approvals/actions/{submit,decide}.ts`,
  `src/server/modules/approvals/{queue,magic-link}.ts`, `src/server/modules/posts/approval-readiness.ts`,
  `src/server/modules/portal/queries.ts`, `src/components/posts/post-composer.tsx`,
  `src/components/approvals/{post-approval-panel,magic-link-post,magic-link-batch}.tsx`,
  `src/app/portal/aprovacoes/page.tsx` (declaração acima de "Aprovar todos"; revisão adversarial, a
  página não tinha a C2 na sequência de donos), `src/app/painel/configuracoes/page.tsx`
  (seção "Conferência CFM"). Testes: `tests/unit/rules/{compliance,risk-terms}.test.ts` (novos),
  `tests/integration/compliance/*.test.ts` (novos), `tests/e2e/conferencia-cfm.spec.ts` (novo).
  MANUAL §4, §6, §9, §14, §16 e §21.

#### Trilha A3 — Pauta do mês (onda 6)

- **Entrega:** A-D13 a A-D18; campo "Rodadas de ajuste por peça" (V-D6) e "Pauta obrigatória" na
  configuração de aprovação; cartões "Pauta esperando você" e "Pedidos abertos" no portal; bloco
  "Esperando o cliente" no painel; comentário pelo link e pelo portal em tema da pauta.
- **Dona de:** `src/server/modules/content-plan/*` (novo, inclusive `lgpd.ts`),
  `src/shared/rules/content-plan.ts` (novo), `src/shared/schemas/content-plan.ts` (novo),
  `src/components/content-plan/*` (novo), `src/app/painel/pauta/**` (novo), `src/app/portal/pauta/**` (novo),
  `src/app/portal/aprovacoes/page.tsx`, `src/app/portal/(inicio)/page.tsx`, `src/server/modules/portal/queries.ts`,
  `src/app/painel/page.tsx`, `src/server/modules/dashboard/queries.ts`,
  `src/server/modules/posts/{approval-readiness,actions/save-post}.ts`, `src/components/posts/post-composer.tsx`,
  `src/server/modules/approvals/{magic-link,reminders,queue}.ts`, `src/server/modules/approvals/actions/comment.ts`,
  `src/components/approvals/magic-link-batch.tsx`, `src/app/aprovar/lote/[token]/page.tsx`,
  `src/shared/navigation.ts`, `src/server/modules/shell/navigation.ts`, `src/server/modules/briefs/form-actions.ts`,
  `src/app/painel/briefings/**` (botão "Levar para a pauta"), `src/server/modules/clients/actions/save-client-settings.ts`,
  `src/shared/schemas/clients.ts`, `src/app/painel/clientes/[ulid]/page.tsx`,
  `src/server/mail/templates/content-plan-definitions.ts` e `content-plan-mails.tsx`. Testes:
  `tests/unit/rules/content-plan.test.ts` (novo), `tests/integration/content-plan/*.test.ts` (novos),
  `tests/integration/clients/client-settings.test.ts`, `tests/e2e/pauta.spec.ts` (novo).
  MANUAL §4, §6, §8, §9, §16 e §23.

#### Trilha X1 — LGPD e guarda de restauração (onda 7)

- **Entrega:** liga as funções que as trilhas entregaram e aplica o que as frentes pediram:
  - **Exportação:** "Módulos do portal" nas pessoas do cliente (P); `pessoas_da_aprovacao.json` (A1);
    `pedidos_de_material.json` (A2); `pauta.json` e comentários de `content_idea` (A3);
    `cfm_perfil.json`, `cfm_conferencias.json` (C2); `autorizacoes_imagem.json`,
    `autorizacoes_midias.json`, `autorizacoes_retiradas.json` e a pasta `autorizacoes/` (C1; termos só
    com `consents.view` de quem exporta, senão o `LEIA-ME.txt` explica); `timecode_ms`, ULID do
    comentário e da mídia, `round_excluded_reason` (V); colunas novas da galeria e ULIDs do título de
    extras (G); `patient_presence` em `midias.json` (C1).
  - **Exclusão:** `CLIENT_ROWS_LOCK_ORDER` = `posts`, `approvalGuests`, `approvalLinks`, `approvals`,
    `postComplianceChecks`, `contentIdeas`, (as já existentes entre elas), `galleries…`, `materialRequests`,
    `materialRequestItems`, `mediaFolders`, `mediaAssets`, `imageConsents`, `imageConsentMedia`,
    `tasks`, `briefs`, `campaigns`, (financeiro como hoje); título de extras sem recebimento apagado,
    com recebimento anonimizado (G). Revisão adversarial: `imageConsentPostTakedowns` fica fora da
    lista (é só de inclusão, sem UPDATE para o papel de runtime, e `select … for update` exige UPDATE;
    some pela cascata do dono, como `finance_events`, A.8 item 10).
  - **Guarda de restauração:** `RevokedAccess` + `moduleChanges` (P-D17), `approvalGuests` e
    `approvalRoleChanges` (A), `imageConsents` e `mediaPatientFlags` (C), `purgedGalleries` (G), todos
    opcionais e em `WEBAPP_ONLY_REVOKED_KINDS` quando forem só do webapp; `currentDatabaseIsEmpty` olha as
    tabelas novas; `laravel-rollback` recusa com módulos restritos (P-D17, `--ignorar-modulos`).
- **Exportação e módulos (revisão adversarial):** a exportação exige `hasFullCeiling(ctx)` além de
  `clientPolicy.open` + `update`: um admin ou gestor com módulos restritos não leva, pelo .zip, dados de
  Financeiro, Comercial ou Galerias que não abre. O botão fica desabilitado com o motivo: "A exportação
  junta dados de todas as áreas do cliente. Peça a quem tem todos os módulos do seu papel, ou ao
  proprietário." A exclusão continua só do owner (nunca restrito).
- **Dona de:** `src/server/modules/lgpd/{export,export-rows,erase,queries,records}.ts`,
  `src/components/clients/client-data-section.tsx` (os avisos e o botão da seção LGPD; a página do
  cliente continua da X2, que só repassa os dados), `src/server/modules/finance/lgpd.ts`,
  `src/server/modules/publishing/{restore-guard,restore-list}.ts`, `src/shared/rules/restore-guard.ts`,
  `src/server/modules/cli/commands.ts`. Testes: `tests/integration/lgpd/{export,erase,erase-lock-order}.test.ts`,
  `tests/integration/publishing/restore-guard*.test.ts`, `tests/integration/galleries/{lgpd,restore-guard}.test.ts`,
  `tests/integration/finance/lgpd.test.ts`, testes do CLI. MANUAL §15.
- **Corridas a cobrir:** exclusão × decisão da pauta, × envio de material, × revogação de termo, ×
  conferência, × escolha com extras, × apagamento de fotos.

#### Trilha X2 — Rotinas, Saúde e fiação final (onda 7)

- **Entrega:** agenda `conferir-autorizacoes` (C1) e `lembrar-pedidos` (A2) com batimento em
  `system_heartbeats`, nome e trava como `financeiro-diario`; atualiza as descrições de `galerias-rotina`,
  `galerias-limpeza` e `lembrar-aprovacoes`; classifica as rotinas (`withoutClientText`, fora de
  `INSTAGRAM_ROUTINES`); linhas da Saúde: "Autorizações de imagem (diária)", "Pedidos de material
  (de hora em hora)", "Guarda das galerias", "Extras sem cobrança", "Fotos de galerias encerradas" (dados da G2);
  na página do cliente, a linha do documento (D2) e o resumo e o link "Editar acesso" em "Pessoas com
  acesso" (P2).
- **Dona de:** `src/server/jobs/{schedulers,queues}.ts`, `src/worker/{main,processors}.ts`,
  `src/server/modules/system/*`, `src/components/settings/system-health-section.tsx`,
  `src/app/painel/clientes/[ulid]/page.tsx`. Testes: `tests/unit/jobs/*`, `tests/integration/system/*`, o
  teste "toda rotina agendada está classificada", casos novos em `tests/e2e/saude.spec.ts`,
  `tests/e2e/fase5-cliente.spec.ts` (novo). MANUAL §14 (Saúde). Roda `npm run worker:build`.

#### Trilha X3 — Documentação (onda 8)

- **Entrega:** Parte F.3 inteira, a partir das notas `docs/_notas/f5-*.md`, que ela apaga no fim.
- **Dona de:** `docs/ARQUITETURA.md`, `docs/MANUAL.md` (revisão final), `docs/PRODUTO.md`,
  `docs/PENDENCIAS.md`, `docs/DEPLOY.md`, `docs/PESQUISA-CAMPO.md`, `docs/ESPEC-FASES-2-4.md` (notas de
  remissão), `docs/paridade/auth-usuarios-permissoes.md`, `docs/ESPEC-FASE-5.md` (marca o que mudou na
  implementação), `docs/_notas/f5-*.md` (apaga). Testes: `npx vitest run tests/unit/docs`.

### B.7 Arquivos que mudam de dono entre ondas

Nenhum arquivo tem dois donos na mesma onda. Estes passam de uma trilha para outra, sempre depois da
integração da anterior.

| Arquivo | Sequência de donos |
|---|---|
| `src/server/db/schema/clients.ts` | P1 (`client_user`) → F0 (`client_settings`) |
| `src/server/db/schema/galleries.ts`, `src/shared/enums/index.ts` | F0 → G1 |
| `tests/integration/db/schema.test.ts` | P1 → F0 → G1 |
| `tests/unit/import/tables.test.ts`, `tests/helpers/factories.ts` | P1 → F0 |
| `tests/integration/db/runtime-role.test.ts` | F0 → G2 |
| `src/server/authz/policies/{gallery,media-asset,approval}.ts` | P1 → F0 |
| `src/server/authz/policies/gallery-submission.ts` | F0 → G2 |
| `src/shared/rules/approval-roles.ts` | P1 → A1 |
| `src/shared/navigation.ts`, `src/server/modules/shell/navigation.ts` | P1 → A2 → A3 |
| `src/server/modules/media/form-actions.ts`, `src/server/modules/media/delivery.ts` | P1 → A2 |
| `src/server/modules/media/actions/delete-media.ts` | A2 → G2 (revisão adversarial) |
| `src/server/modules/media/queries.ts` | P1 → C1 |
| `src/server/modules/approvals/actions/decide.ts` | P1 → A1 → V → C2 |
| `src/server/modules/approvals/queue.ts` | P1 → A1 → V → C2 → A3 |
| `src/server/modules/approvals/magic-link.ts` | A1 → V → C2 → A3 |
| `src/server/modules/approvals/actions/comment.ts` | A1 → V → A3 |
| `src/server/modules/approvals/actions/submit.ts` | A1 → C2 |
| `src/server/modules/approvals/{queries,form-actions,notify}.ts`, `src/shared/rules/approvals.ts`, `src/shared/schemas/approvals.ts`, `src/app/_actions/approvals.ts` | A1 → V |
| `src/server/modules/approvals/reminders.ts` | A1 → A3 |
| `src/server/modules/portal/queries.ts` | P1 → A1 → V → C2 → A3 |
| `src/app/painel/page.tsx`, `src/server/modules/dashboard/queries.ts`, `src/app/portal/(inicio)/page.tsx` | P1 → A3 |
| `src/app/painel/clientes/[ulid]/page.tsx` | A1 → C2 → A3 → X2 |
| `src/app/painel/posts/[ulid]/page.tsx`, `src/app/portal/posts/[ulid]/page.tsx` | V → C2 |
| `src/components/approvals/{post-approval-panel,magic-link-post}.tsx` | A1 → V → C2 |
| `src/components/approvals/magic-link-batch.tsx` | A1 → V → C2 → A3 (revisão adversarial: a C2 põe a declaração no lote) |
| `src/app/aprovar/lote/[token]/page.tsx` | A1 → A3 |
| `src/app/portal/aprovacoes/page.tsx` | A1 → C2 → A3 (revisão adversarial: declaração acima de "Aprovar todos") |
| `src/app/aprovar/[token]/page.tsx` | A1 → V → C2 (V e C2 só se a página precisar; o normal é mudar só os componentes) |
| `src/server/modules/posts/queries.ts` | P1 → V |
| `src/server/modules/posts/approval-readiness.ts`, `src/components/posts/post-composer.tsx` | C2 → A3 |
| `src/shared/schemas/clients.ts` | D2 → C2 → A3 |
| `src/components/clients/client-form.tsx`, `src/server/modules/clients/actions/create-client.ts` | D2 → C2 |
| `src/app/_actions/clients.ts`, `src/server/modules/clients/form-actions.ts` | D2 → C2 → A3 |
| `src/shared/rules/finance.ts`, `src/server/modules/finance/pages.ts`, `src/app/_actions/finance.ts` (só se a G2 precisar) | D1 → G2 |
| `src/server/modules/clients/queries.ts` | P1 → D2 |
| `src/app/painel/configuracoes/page.tsx` | P2 → G2 → C2 |
| `src/server/modules/galleries/viewer.ts` | P1 → G1 |
| `src/shared/rules/galleries.ts`, `src/shared/galleries-view.ts`, `src/shared/schemas/galleries.ts`, `src/server/modules/galleries/routines.ts`, `src/server/modules/galleries/form-actions.ts`, `src/server/modules/galleries/actions/lifecycle.ts`, `src/app/_actions/galleries.ts`, `src/app/painel/galerias/[ulid]/page.tsx`, `src/app/painel/galerias/[ulid]/_abas/configuracoes.tsx`, `src/server/mail/templates/gallery-*` | G1 → G2 |
| `src/server/modules/commercial/actions/convert-lead.ts` | P1 → D2 |
| `src/server/modules/commercial/actions/quotes.ts`, `src/shared/rules/commercial/contract-terms.ts`, `src/components/commercial/quote/quote-editor.tsx` | G1 → D2 |
| `docs/MANUAL.md` | por seção em cada onda (A.12) → X3 |
| `docs/PRODUTO.md`, `docs/PENDENCIAS.md`, `docs/PESQUISA-CAMPO.md`, `docs/ESPEC-FASES-2-4.md` | R → X3 |

### B.8 Ordem de integração e checagens por onda

1. **Onda 1:** P1 primeiro (maior risco), depois R. Checagens completas + `drizzle-kit check`.
2. **Onda 2:** F0. Checagens completas + `drizzle-kit check` + migração sobre a cópia na 0016 + e2e
   inteiro com o papel restrito.
3. **Onda 3:** em qualquer ordem; sugestão do menor para o maior: D1, P2, A2, C1, G1, A1. Depois de
   cada uma: typecheck, lint, `npm test`. No fim da onda: e2e das specs novas e vizinhas (aprovação,
   portal, galerias, financeiro, clientes).
4. **Onda 4:** D2, G2, V. No fim: e2e inteiro com o papel restrito.
5. **Onda 5:** C2. **Onda 6:** A3. No fim de cada uma: e2e de aprovação, portal, composer e link mágico.
6. **Onda 7:** X1 e X2 (paralelas). No fim: checagens completas, `worker:build`, e2e inteiro com o
   papel restrito.
7. **Onda 8:** X3. No fim: `tests/unit/docs`, checagens completas, `git status` limpo (sem
   `docs/_notas`).

### B.9 Ganchos criados cedo para não haver conflito

| Gancho | Quem cria | Quem usa |
|---|---|---|
| Contexto com `modules` e `approvalRoles`; `peopleWhoCan`, `moduleGrantedSql`, `hasModule` | P1 | todas |
| Permissões novas e o mapa `PERMISSION_MODULE` | P1 | F0, G2, C1, C2 |
| Upload com `?origem=` (inclui `pedido`) | P1 | A2 |
| Schema, enums, policies, fábricas e inventários de todas as frentes | F0 | todas |
| Grupos de e-mail vazios (`approval-role`, `consent`, `material`, `content-plan`) já registrados | F0 | A1, C1, A2, A3 |
| Tipos de notificação e textos de push | F0 | todas |
| Funções de exportação e guarda em cada pasta de módulo | cada trilha | X1 |
| Funções das rotinas (`runConsentCheck`, `remindMaterialRequests`) e consultas da Saúde | C1, A2, G2 | X2 |
| Campos novos em `getClientPeople` e `getClientDetail` | P2, D2 | X2 |
| Contagem de autorizações por cliente | C1 | C2 |

---

## Frente P — Permissões por módulo, por usuário (decisão 1)

> "Vamos fazer as permissões de forma que eu possa selecionar o que cada usuário tem acesso, com uma
> lógica de módulos."

> **Ajustes da integração**
> 1. O catálogo, o teto por papel e o mapa de permissões novas ficam na Parte A (A.1 a A.4), que é a
>    referência. `briefings` passa a se chamar "Briefings e pedidos" na agência e "Pedidos" no portal, e
>    entra agora no teto do `client_admin` e do `client_viewer`.
> 2. `media.upload` ganha a área `briefings` (`?origem=pedido`, `?pedido=`).
> 3. As colunas `client_user.approval_role` e `approval_emails` (frente A) entram na mesma migration,
>    renomeada para `0017_modulos_e_papeis.sql`; o `RequestContext` nasce com `approvalRoles`; a P1 já
>    ajusta `postPolicy.decide` e cria `postPolicy.comment` (A.6).
> 4. Permissões da autorização de imagem: `consents.view` e `consents.manage` (nomes da frente C), no
>    módulo `conteudo` (P-D18 revisto).
> 5. Implementação em duas trilhas: **P1** (onda 1: dados, regras, `authz`, policies, áreas, menu, painel,
>    portal) e **P2** (onda 3: telas e casos de uso de usuários, destinatários fora de aprovações e
>    galerias). O filtro de módulo em `approvals/records.ts` e `approvals/queue.ts` é da A1; em
>    `galleries/routines.ts`, da G1. Guarda de restauração, `laravel-rollback` e LGPD vão para a X1.
>    A linha de módulos na página do cliente vai para a X2.
> 6. As duas perguntas da frente viram padrão adotado (Parte F.4).

Resumo: o **papel** continua dizendo **o que** a pessoa faz (a matriz do Laravel fica intacta). Cada
usuário ganha a lista de **módulos** onde pode entrar. O que vale é o teto **papel ∩ módulos**. Quem já
usa o sistema não perde nada: lista nula no banco quer dizer "todos os módulos que o papel permite".

### P.1 Estado atual

**Onde mora a regra hoje**

- Papel global único em `users.role` (`src/server/db/schema/users.ts:41`). Não existe noção de módulo.
- Matriz do Laravel: `MATRIX`, `Permission.forRole()` e `Permission.roleHas()`
  (`src/shared/enums/permission.ts:59`, `:139`, `:144`). Paridade testada em
  `tests/unit/enums/permission.test.ts` (AUTH-061 a AUTH-067). **Não muda.**
- Matriz do webapp: `MATRIX` + `FINANCE_MATRIX` → `FULL_MATRIX` (`src/shared/enums/webapp-permission.ts:65`,
  `:108`, `:126`), `WebappPermission.roleHas` (`:144`).
- `rolesHavePermission` (`src/server/authz/permissions.ts:34`). `permissionsFor` (`:21`) não tem chamador
  fora do arquivo.
- **Ponto único de hoje:** `hasPermission(ctx, permission)` (`src/server/authz/policy.ts:31`) =
  `ctx.system || rolesHavePermission(ctx.roles, permission)`. `allows` (`:36`) e `allowsGlobally` (`:45`)
  chamam ele.
- Contexto por requisição: `RequestContext` (`src/server/authz/context.ts:22`), `buildRequestContext`
  (`:31`), `getRequestContext` com `cache` do React (`:58`). O usuário vem de `validateSessionToken`, que
  lê a linha de `users` a cada requisição (`src/server/auth/session.ts:139-146`, colunas em
  `src/server/auth/auth-user.ts:9-21`). **Não há cache de permissão no Redis.**
- Menu: `CAN_OPEN` (`src/server/modules/shell/navigation.ts:29-52`) e `PORTAL_CAN_OPEN` (`:85-97`), que
  chamam as policies. Itens em `AGENCY_NAV` (`src/shared/navigation.ts:10`) e `PORTAL_NAV` (`:48`);
  "Solicitações" está "em breve" (`:73`).
- Usuários: "Usuários da agência" e "Convites pendentes" em `/painel/configuracoes`
  (`src/app/painel/configuracoes/page.tsx:176` e `:238`). Mudar papel: `changeUserRole`
  (`src/server/modules/users/actions/change-user-role.ts:42`), com `canChangeRoleOf`
  (`src/server/modules/users/role-change.ts:18`). Convite: `inviteUser`
  (`src/server/modules/users/actions/invite-user.ts:72`), `inviteFormOptions`
  (`src/server/modules/users/queries.ts:275`). Aceite: `acceptInvitation`
  (`src/server/modules/users/actions/accept-invitation.ts:49`, insere em `:91`). Pessoas do cliente:
  `getClientPeople` (`src/server/modules/users/queries.ts:334`).
- Auditoria de papel: `recordActivity` com `event: 'role_changed'` (`change-user-role.ts:134-144`); `role`
  não está em `AUDITABLE_ATTRIBUTES.User` (`src/server/audit/index.ts:25`).

**Inventário: todo lugar que decide permissão**

| Local | O que decide | Passa por `hasPermission`? |
|---|---|---|
| `src/server/authz/policy.ts:31` `hasPermission` | papel tem a permissão | é o ponto único |
| `policy.ts:36` `allows`, `:45` `allowsGlobally` | alcance + permissão | sim |
| 52 policies em `src/server/authz/policies/*.ts` | toda ação de registro | sim (via `allows`/`allowsGlobally`) |
| `shell/navigation.ts:29-52` `CAN_OPEN` | menu e entrada da área | sim (via `can(policy)`) |
| `shell/navigation.ts:85-97` `PORTAL_CAN_OPEN` | menu do portal | sim (`payments` usa `allowsGlobally`, `:96`) |
| `posts/actions/save-post.ts:50`, `:265`; `posts/queries.ts:329-330` | editar, datar, pedir aprovação | sim (`allows` direto) |
| `finance/queries.ts:724`, `:1021`, `:1044`, `:1125` | botões do financeiro | sim (`allows` direto) |
| `approvals/actions/decide.ts:499` (`approveAllPending`), `approvals/queue.ts:377`, `portal/queries.ts:131`, `portal/calendar.ts:103`, `galleries/viewer.ts:334`, `:544` | quem decide (`approvals.decide`) | sim (`allowsGlobally` direto) |
| `galleries/notify.ts:151-155` | quem recebe aviso da galeria | sim (monta o contexto do destinatário) |
| `finance/recurrence-alerts.ts:49-51` `financeManagers` | aviso do fee | **não**: `rolesHavePermission([role])` + `inArray(users.role)` |
| `finance/charge-public.ts:361-362` `clientManagers` | "Já paguei" | **não** |
| `commercial/actions/leads.ts:44-66` `resolveOwner`; `commercial/queries/leads.ts:200-212` | responsável por contato | **não**: `WebappPermission.roleHas` direto |
| `commercial/queries/settings.ts:81`; `commercial/actions/settings.ts:38`; `commercial/actions/leads.ts:295-305` | quem assina / quem é avisado | **não**: lista fixa owner/admin |
| `notifications/recipients.ts:37`, `:84`, `:106`, `:125`; `commercial/notify.ts:61`; `galleries/routines.ts:312` | destinatários | **não** |
| `approvals/records.ts:174`, `:201`, `:236`, `:261`, `:355`, `:380`; `approvals/queue.ts:272` | aprovadores, push, equipe | **não**: papel do vínculo |
| `users/queries.ts:387-399`; `commercial/actions/convert-lead.ts:225-236` | quem pode ganhar vínculo | **não** |
| `policy.ts:62` `seesEveryClient` e usos | alcance (owner/admin da agência) | não, e não precisa: é tenancy |
| `ctx.accessibleClientIds === 'all'` em várias consultas | rótulo "Todos os clientes" | não (só texto) |
| `roles.ts:51`, `:65`; `users/queries.ts:114`; `change-user-role.ts:87-115`; `toggle-user-active.ts:110`; `cli/commands.ts:520` | regras de papel | não, e não precisa |

Conclusão: para **quem age**, tudo já passa por `hasPermission`; o módulo entra lá. Para **outras
pessoas** (destinatários e candidatos), a decisão está espalhada em cerca de 20 consultas por papel e
ganha um ponto único novo (P-D14).

**Acoplamentos que o inventário mostrou**

- `clientPolicy.view` (`policies/client.ts:15`) é usada em 28 arquivos como "alcança este cliente e pode
  ver o nome". `clientPolicy.viewAny` (`:14`) só em `CAN_OPEN.clients` e `listClients`
  (`clients/queries.ts:129`). `getClientDetail` usa `view` (`clients/queries.ts:187`).
- `mediaAssetPolicy.view` (`policies/media-asset.ts:9`) decide a entrega de qualquer arquivo
  (`media/delivery.ts:63`), inclusive miniatura de post.
- `postPolicy.decide` (`policies/post.ts:37`) só olha `approvals.decide`. A galeria usa a mesma permissão
  para decidir e para ver galeria com paciente (`policies/gallery.ts:32`, `:62-65`;
  `gallery-comment.ts:24-29`).
- `commentPolicy.create` (`policies/comment.ts:29`) só olha `comments.create`; a galeria usa a mesma para
  sugerir (`gallery.ts:66-67`).
- Upload da galeria passa pelo upload da biblioteca (`media/form-actions.ts:93-108`,
  `media/access.ts:37-41`, `media.upload`). O portal não tem biblioteca (`media/access.ts:14-18`).
- Conversão de contato usa `clients.create` (`policies/commercial-lead.ts:40`) e
  `clientPolicy.manageTeam` (`commercial/actions/convert-lead.ts:237`).
- `clientPolicy.manageTeam` aceita `users.manage` (`policies/client.ts:23-25`), que o `client_admin` tem.
- A fila de aprovações e as campanhas abrem com `posts.view` (`CAN_OPEN.approvals` `:33`,
  `campaignPolicy.viewAny` `policies/campaign.ts:8`).
- O painel calcula os números de posts sem perguntar à policy (`dashboard/queries.ts:385-440`).

### P.2 Decisões

**P-D1. Papel + módulos; teto = papel ∩ módulos.** O papel e as duas matrizes não mudam. O módulo só
**corta**: nunca dá permissão que o papel não tem. Motivo: o teste de paridade com o PHP continua
valendo, e ninguém ganha poder por módulo.

**P-D2. Catálogo único de 13 módulos, com rótulo por público.** Tabela na Parte A.1 (referência). A
chave é a mesma na agência e no portal; muda só o rótulo. Motivo: "não conceder o que não tem" (P-D9)
funciona igual para quem convida alguém do cliente.

**P-D3. Dependências.** `aprovacoes` e `campanhas` exigem `conteudo`, na agência e no portal. Motivo: a
fila e as campanhas são listas de posts (`posts.view`). Padrão adotado.

**P-D4. Teto de módulos por papel, explícito.** `ROLE_MODULE_CEILING` em regra pura, com a tabela da
Parte A.2. O teto é o que cada papel **abre hoje** (o criador já vê Clientes, Aprovações e Campanhas só
para ler). Um teste deriva o teto rodando `CAN_OPEN`/`PORTAL_CAN_OPEN` com todos os módulos para cada
papel e compara com a tabela.

**P-D5. O módulo entra no ponto único `hasPermission`, com área explícita nas permissões
compartilhadas.** Cada permissão tem uma regra em `PERMISSION_MODULE` (exaustivo por tipo: permissão nova
sem regra não compila):

- **base** (sem corte por módulo): 2 permissões (`clients.view`, `media.view`);
- **um módulo**: as demais exclusivas, inclusive as 4 novas da Fase 5 (A.3);
- **compartilhada**: 7 permissões; quem chama **tem de dizer a área** (A.3). Sem área, ou com área fora da
  lista, é erro de programação (o tipo recusa; em tempo de execução lança `Error`).

Não usamos "basta ter um dos módulos". Motivo: `postPolicy.decide` só olha `approvals.decide`; com
"qualquer um", um aprovador com só "Fotos" aprovaria todos os posts por `approveAllPending`.

Mapa do Laravel (32):

| Permissão | Regra | Por quê / onde |
|---|---|---|
| `clients.view` | **base** | `clientPolicy.view` responde "alcança e vê o nome" em 28 arquivos. Cortar quebraria as outras áreas. A área Clientes exige o módulo em `clientPolicy.viewAny` e na ação nova `open` (P-D6). |
| `clients.create` | compartilhada: `clientes` · `comercial` | |
| `clients.update` | `clientes` | inclui a configuração de aprovação, as rodadas por peça, a pauta obrigatória, o perfil CFM e o documento |
| `clients.delete` | `clientes` | exclusão LGPD |
| `clients.manage_team` | compartilhada: `clientes` (Pessoas com acesso, Pessoas da aprovação) · `comercial` | |
| `posts.view`, `posts.create`, `posts.update`, `posts.delete`, `posts.schedule`, `posts.publish`, `posts.review_internal` | `conteudo` | inclui pauta, conferência e revisão de vídeo |
| `approvals.decide` | compartilhada: `aprovacoes` (post, lote, "Aprovar todos", tema da pauta) · `galerias` | |
| `approvals.request` | `aprovacoes` | inclui enviar a pauta e "Não contar esta rodada" |
| `media.view` | **base** | entrega de qualquer arquivo. A tela Biblioteca exige o módulo em `mediaAssetPolicy.browse` (P-D6). |
| `media.upload` | compartilhada: `biblioteca` · `conteudo` · `galerias` · `briefings` | parâmetro `origem` (P-D6) |
| `media.delete` | `biblioteca` | |
| `campaigns.manage` | `campanhas` | |
| `tasks.view`, `tasks.manage` | `tarefas` | |
| `calendar.manage` | `conteudo` | |
| `briefs.view`, `briefs.create`, `briefs.manage` | `briefings` | inclui pedidos de material |
| `comments.create` | compartilhada: `conteudo` · `galerias` | |
| `comments.internal` | `conteudo` | |
| `reports.view` | `relatorios` | |
| `integrations.manage` | `integracoes` | |
| `settings.manage` | `configuracoes` | inclui Saúde, backups, tempo de guarda das galerias e termos de atenção |
| `billing.manage` | `financeiro` | chave Pix, alíquota, regime, régua (só owner) |
| `users.invite` | compartilhada: `configuracoes` · `clientes` | |
| `users.manage` | compartilhada: `configuracoes` · `clientes` | |

Mapa do webapp (17): `galleries.view|manage|share|deliver|purge` → `galerias`;
`commercial.view|manage|configure`, `contracts.sign_for_agency`, `commercial.portal` → `comercial`;
`finance.view|manage|receivables`, `finance.portal` → `financeiro`; `compliance.check`, `consents.view`,
`consents.manage` → `conteudo`.

**P-D6. Áreas cuja entrada usa permissão de base ou de outro módulo checam o módulo de forma
explícita**, com `hasModule(ctx, módulo)` dentro da policy (não só no menu), para valer também na URL
direta e na Server Action:

- `clientPolicy.viewAny` = `allowsGlobally(clients.view) && hasModule('clientes')`; ação nova
  `clientPolicy.open(ctx, client)` = `view && hasModule('clientes')`, usada por `getClientDetail`
  (`clients/queries.ts:187`), pela LGPD e pela página de editar. `clientPolicy.view` continua base.
- `mediaAssetPolicy.browse` = `viewAny && hasModule('biblioteca')`: lista da Biblioteca, pastas, mover,
  excluir, importar da nuvem. O seletor de mídia do composer (`media/picker.ts:105`) usa
  `viewAny && hasModule('conteudo')`. Pastas (`mediaFolderPolicy`) → área `biblioteca`.
- Upload: `?origem=biblioteca|post|galeria|pedido` (Zod; padrão `biblioteca`; com `galeria=` a origem é
  `galeria`; com `pedido=` é `pedido`) escolhe a área de `media.upload`. O envio pelo portal só existe com
  `pedido=` (frente A, A-D22).
- Fila de aprovações (agência e portal): `CAN_OPEN.approvals`, `PORTAL_CAN_OPEN.approvals` e a consulta da
  fila exigem `hasModule('aprovacoes')`.
- `campaignPolicy.viewAny` = `allowsGlobally(posts.view) && hasModule('campanhas')`.
  `campaignPolicy.view` (rótulo da campanha no calendário) fica sem o módulo.
- Painel (`getAgencyDashboard`, `dashboard/queries.ts:82`): números e listas de posts só com
  `can(postPolicy, 'viewAny')`. Portal (`getPortalHome`, `portal/queries.ts:124`): cada cartão só com o
  módulo dele. Os blocos de galerias, comercial e financeiro do painel (`src/app/painel/page.tsx:54-59`)
  já passam por `galleryPolicy.viewAny`, `quotePolicy.viewAny` e `financeAccountPolicy.viewAny`
  (`galleries/queries.ts:934`, `commercial/queries/dashboard.ts:183`, `finance/dashboard.ts:50`) e cortam
  sozinhos; o teste de módulos confere os três.
- **Entrega de mídia ao usuário do cliente (revisão adversarial).** `media.view` é base, e
  `resolveMediaFile` (`src/server/modules/media/delivery.ts:49-66`) entrega qualquer mídia do cliente
  por ULID ao usuário do cliente (só barra a de galeria não liberada). Sem corte, quem perdeu "Fotos"
  ainda baixaria por ULID a foto liberada que já conhecia. Regra: para usuário do cliente, a mídia só sai
  se estiver num post que ele vê (`postPolicy.view`, módulo `conteudo`) ou numa galeria que ele vê
  (`galleryPolicy.view`, módulo `galerias`); a A2 acrescenta "ou num item de pedido de material que ele
  vê" (`briefs.view`, módulo `briefings`), porque a coluna `media_assets.material_request_item_id` só
  nasce na F0. Fora disso, 404 (como a de galeria não liberada). A agência continua como hoje.

Regra para quem implementa: **lista ou página de uma área checa o módulo da área; ler o nome de um
registro de outra área não checa.**

**P-D7. Armazenamento: coluna `users.modules text[]`, nula = padrão.** O mesmo em `invitations.modules`.
Motivo: a linha de `users` já é lida a cada requisição (`session.ts:139-146`), então a mudança vale na
próxima página sem cache. Sem tabela nova. Nulo também faz um módulo novo de uma fase futura chegar
sozinho a quem nunca foi restringido, e não chegar a quem foi (mais seguro).

**P-D8. Proprietário sempre tem todos e não pode ser restringido.** CHECK (`role` owner ⇒ `modules IS
NULL`). "Sobrar ao menos um owner com acesso a Configurações" vira a regra que já existe do último owner
ativo (`change-user-role.ts:96-115`, `toggle-user-active.ts:110`).

**P-D9. Quem edita módulos e como.** `canEditModulesOf(ctx, alvo)` = agência que vê todos os clientes
(`seesEveryClient`) **e** `userPolicy.update` no alvo (pede `users.manage`, área `configuracoes`) **e**
`hasModule('configuracoes')`. Na prática: owner e admin com o módulo Configurações. Recusas:

- o próprio usuário: nunca (422);
- alvo owner: nunca (422);
- gestor e `client_admin`: não (403);
- **sem escalada:** o autor só liga ou desliga módulos que ele mesmo tem. Os outros ficam como estão e
  aparecem travados. "Todos que o papel permite" (nulo) só se o autor tem todos os do teto do alvo.

**P-D10. Convite com módulos.** Quem pode editar módulos (P-D9) escolhe no convite. Quem não pode (o
gestor) não vê a escolha; o convite nasce assim: autor sem restrição ⇒ nulo; autor restrito ⇒ teto do
papel ∩ módulos do autor (vazio ⇒ recusa com mensagem). Convite de owner ⇒ sempre nulo. O aceite copia a
lista. Reenviar mantém a lista.

**P-D11. Mudar o papel não mexe nos módulos.** O efetivo é recalculado (∩ teto). Exceção: virar owner
grava nulo na mesma atualização (CHECK). Se o efetivo ficar vazio ou perder módulos, a mensagem de
sucesso avisa e oferece "Revisar módulos".

**Sem escalada pela troca de papel (revisão adversarial).** Com a lista nula, subir o papel faz o
efetivo crescer sozinho (nulo = teto do papel novo). Um admin sem Financeiro que promovesse um criador
a gestor daria Financeiro e Comercial a ele, contornando a P-D9. Regra pura `grantableRoleChange({
actorEffective, targetModules, targetEffectiveBefore, newCeiling })`: o efetivo depois da troca não
pode ganhar módulo que o autor não tem. Se o autor não tem todos os módulos do teto novo e o alvo está
com nulo, a troca grava, no mesmo `UPDATE`, `modules = teto novo ∩ (efetivo antes ∪ efetivo do autor)`
(a lista explícita, nunca nulo); com lista já explícita, o ∩ teto basta, porque a lista não cresce. Autor
sem restrição (owner, admin com todos) segue a regra de cima. A mensagem de sucesso diz: "{nome} agora
é {papel}, com os módulos que você pode dar ({lista}). Para liberar outros, peça ao proprietário." O
`role_changed` registra também `modules` antes e depois quando mudarem. Teste: admin sem Financeiro
promove criador nulo a gestor → gestor sem Financeiro; owner faz o mesmo → nulo.

**P-D12. Vale na próxima requisição.** Não há cache a invalidar. O cache de navegação do Next pode
mostrar por alguns segundos um item de menu velho; ao clicar, o servidor nega. Pedidos de e-mail e push
que já estavam na fila ainda saem; os links mágicos deles param de valer (P-D13).

**P-D13. Tirar módulo de usuário do cliente revoga os links públicos daquela área**, na mesma transação:
`aprovacoes` ⇒ `revokeValidLinksOfEmail`; `galerias` ⇒ `revokeGalleryLinksOfEmail`; `comercial` ⇒
`revokeCommercialLinksOfEmail` (as três que `revokePublicLinksOfEmail` junta, `public-links/revoke.ts:22`),
em todos os clientes vinculados. Motivo: o link é a credencial.

**P-D14. Avisos seguem o módulo, com um ponto único para "outras pessoas".** Tabela de avisos na Parte
A.5. Funções `moduleGrantedSql(usersTable, módulo)` (`modules IS NULL OR módulo = ANY(modules)`) e
`peopleWhoCan(permissão, área)` (papéis da matriz + módulo), usadas por todas as consultas de
destinatário e candidato. O owner nunca é cortado, então a "reserva owner/admin" de `publishingManagers`
nunca fica vazia enquanto houver owner ativo. Candidatos também filtram: responsável por contato e
representante que assina pela RecJota precisam de `comercial`. Destinatários de aprovação seguem também o
papel na aprovação (A.6).

**P-D15. Jobs não mudam de contexto.** Continuam com `systemContext()` (passa em tudo). Só a escolha de
destinatários muda (P-D14). Nenhuma fila nova.

**P-D16. Auditoria.** Registro explícito como o `role_changed`: `logName 'User'`, `event
'modules_changed'`, `description 'Módulos alterados'`, `subject` o usuário, `causerId` quem mudou,
`properties: { attributes: { modules }, old: { modules } }` (nulo = "todos"). `modules` não entra em
`AUDITABLE_ATTRIBUTES.User` (evita registro dobrado).

**P-D17. Guarda de restauração.** Restrição feita depois do ponto é reaplicada no `after-restore`;
ampliação vai para a lista "a refazer pela tela". **Ordem e owner (revisão adversarial):** o
`after-restore` reaplica primeiro os papéis (`restore-guard.ts:1036`) e só depois os módulos; se a
pessoa continua owner no banco restaurado (por exemplo, a volta do papel foi recusada por ser o último
owner ativo), os módulos dela não são gravados (o CHECK `users_modules_owner_check` recusaria a
transação inteira) e a linha vai para "a refazer pela tela". `laravel-rollback`: o Laravel não tem módulos; o comando
recusa enquanto houver usuário restrito e lista as pessoas, com o que fazer (rebaixar o papel ou
desativar no Laravel depois da volta), a menos que se passe `--ignorar-modulos`. Implementação na X1.

**P-D18. Onde ficam as novidades da Fase 5.** Ver Parte A.4 (mapa completo). Em resumo: conferência CFM,
autorizações de imagem, revisão de vídeo e montagem da pauta em **Calendário e posts**; envio da pauta,
entregas e rodadas em **Aprovações**; perfil CFM, pessoas da aprovação, rodadas por peça e pauta
obrigatória em **Clientes**; pedidos de material em **Briefings e pedidos** (portal: "Pedidos"); pacotes
em **Comercial** e **Galerias**; tempo de guarda e termos de atenção em **Configurações**; regime, DAS e
Sicoob em **Financeiro**. A conta a receber das extras nasce como efeito do caso de uso da galeria, sem
exigir o módulo Financeiro de quem libera.

**P-D19. Texto do 403.** `FORBIDDEN_MESSAGE` (`policy.ts:119`) passa a citar o módulo: "Você não tem acesso
a isto: a sua conta não tem permissão para esta ação, este módulo não está liberado para você ou o
registro pertence a outro cliente. Se acha que deveria ter acesso, peça a quem cuida da equipe na agência
para revisar o seu papel e os seus módulos." **No portal** (revisão adversarial: o portal nunca diz
"módulo" nem "permissão", F.1), o texto é outro, escolhido pelo tipo do usuário na página de acesso
negado: "Você não tem acesso a esta área. Se acha que deveria ter, fale com a agência." O teste compara
os dois textos e falha se o do portal tiver "módulo" ou "permissão".

**P-D20. Divergência registrada.** O `client_admin` tem `users.invite` e `users.manage` na matriz. Com
módulos, as áreas `clientes` e `configuracoes` não existem no portal, então essas permissões nunca passam
para usuário do cliente. Antes, `users.manage` deixava o `client_admin` chamar à mão "dar/remover acesso"
(`policies/client.ts:23-25`); não havia tela. É endurecimento, não perda de uso. A matriz não muda.

### P.3 Modelo de dados

Migration `drizzle/0017_modulos_e_papeis.sql` (trilha P1; as colunas de `client_user` estão na frente A,
A-D2):

```sql
ALTER TABLE users ADD COLUMN modules text[];
ALTER TABLE invitations ADD COLUMN modules text[];

-- catálogo, não vazio e dependências
ALTER TABLE users ADD CONSTRAINT users_modules_valid_check CHECK (
  modules IS NULL OR (
    cardinality(modules) >= 1
    AND modules <@ ARRAY['clientes','conteudo','aprovacoes','biblioteca','galerias','tarefas',
      'campanhas','briefings','comercial','financeiro','relatorios','integracoes','configuracoes']::text[]
    AND (NOT ('aprovacoes' = ANY(modules)) OR 'conteudo' = ANY(modules))
    AND (NOT ('campanhas' = ANY(modules)) OR 'conteudo' = ANY(modules))
  )
);
-- usuário do cliente só com módulos do portal
ALTER TABLE users ADD CONSTRAINT users_modules_audience_check CHECK (
  modules IS NULL OR type = 'agency'
  OR modules <@ ARRAY['conteudo','aprovacoes','galerias','comercial','financeiro','relatorios','briefings']::text[]
);
-- proprietário nunca restrito
ALTER TABLE users ADD CONSTRAINT users_modules_owner_check CHECK (role IS DISTINCT FROM 'owner' OR modules IS NULL);

-- as mesmas três em invitations (invitations_modules_valid_check, invitations_modules_audience_check,
-- invitations_modules_owner_check com role <> 'owner')

-- papel na aprovação (frente A, A-D2/A-D3)
ALTER TABLE client_user ADD COLUMN approval_role text;      -- CHECK de enum ApprovalRole: decider, reviewer, follower
ALTER TABLE client_user ADD COLUMN approval_emails boolean;
```

- Nulo = padrão. Todo usuário, convite e vínculo existentes ficam nulos: nada muda.
- Sem índice, sem gatilho. O app normaliza (ordem do catálogo, sem repetição) antes de gravar.
- Nomes dos CHECKs seguem `<tabela>_<regra>_check` (o `<tabela>_<coluna>_check` é reservado a enum).
- Drizzle: `modules: text('modules').array()` em `users` e `invitations` (`src/server/db/schema/users.ts`),
  com os três `check(...)` em cada tabela. Conferir a API de array e de `check` na versão instalada.
- `AuthUser` ganha `modules: readonly AppModule[] | null` (`auth-user.ts:9-21`, `:23`, `:38`).
- `RequestContext` ganha `modules: ReadonlySet<AppModule> | 'all'` (`'all'` só no `systemContext()`;
  conjunto vazio no `clientRestrictedContext()`; para usuário, `effectiveModules(user)`) e `approvalRoles`
  (A.6).

### P.4 Casos de uso e policies

**Regras puras** (`src/shared/rules/modules.ts`, sem `server-only`, com unit test, trilha P1):
`AppModule` (enum em `src/shared/enums/app-module.ts`, com `agencyLabel`, `portalLabel`, `description`);
`MODULE_AUDIENCE`, `MODULE_DEPENDENCIES`, `ROLE_MODULE_CEILING`; `moduleCeiling(type, role)`;
`effectiveModules({ type, role, modules })` (owner = todos da agência; nulo = teto; lista = lista ∩ teto,
sem os que perderam a dependência); `normalizeModules(list)`; `modulesSignature(list | null)` (`'*'` ou lista
em ordem); `grantableChange({ actorEffective, targetCurrent, requested, ceiling })`;
`removedModules(antes, depois)`; `moduleChangeKey(userUlid, noPonto, atual)`.

**Autorização** (`src/server/authz/`, trilha P1):

- `modules.ts` (novo, `server-only`): `PERMISSION_MODULE: Record<AnyPermission, 'base' | AppModule |
  readonly AppModule[]>`; tipos `SharedPermission` e `AreasOf<P>`; `hasModule(ctx, m)`;
  `moduleGrantedSql(coluna, m)`; `peopleWhoCan(db, permissão, área)` (usuários ativos, não excluídos, com
  papel que tem a permissão e com o módulo).
- `policy.ts`: `hasPermission(ctx, p)` para base e exclusivas; `hasPermission(ctx, p, área)` para
  compartilhadas (sobrecarga). Corpo: `ctx.system || (rolesHavePermission(ctx.roles, p) &&
  moduleAllows(ctx, p, área))`. `allows(ctx, p, clientId, área?)` e `allowsGlobally(ctx, p, área?)` repassam.
- `permissions.ts`: remover `permissionsFor` (sem uso) ou marcá-lo "só papel, sem módulo".
- `context.ts` e `tenancy.ts`: `buildRequestContext` calcula `modules` e `approvalRoles` (a leitura de
  `linkedClientIds` passa a trazer `role` e `approval_role` do vínculo).

**Policies alteradas** (área entre parênteses; trilha P1):

- `client.ts`: `viewAny` + `hasModule('clientes')`; `open` nova; `create` (`clientes`); `manageTeam`
  (`clientes`, com `users.manage` área `clientes`); ação nova `linkLeadOwner` (`clients.manage_team` área
  `comercial`) para `convert-lead.ts:237`.
- `post.ts:37` `decide` (`aprovacoes`) e papel "Decide" para usuário do cliente; `comment` nova
  (`comments.create` área `conteudo` e papel diferente de "Acompanha" para usuário do cliente);
  `approval.ts:12`, `:16` (`aprovacoes`).
- `gallery.ts:32`, `:62-67` e `gallery-comment.ts:24-29` (`galerias`).
- `comment.ts:29` `create` (`conteudo`).
- `commercial-lead.ts:40` `convert` (`comercial`).
- `invitation.ts`: área `configuracoes` para convite sem cliente ou de papel de agência; `clientes` para
  papel de cliente. `user.ts:39`, `:43`, `:48-50` (`configuracoes`).
- `media-asset.ts`: `create`/`update` recebem a área da origem; `browse` nova. `media-folder.ts`
  (`biblioteca`).
- `campaign.ts:8` `viewAny` + `hasModule('campanhas')`.
- Chamadas diretas: `decide.ts:499`, `queue.ts:377`, `portal/queries.ts:131`, `portal/calendar.ts:103`
  (`aprovacoes`); `galleries/viewer.ts:334`, `:544` (`galerias`).

**Caso de uso novo `setUserModules(ctx, targetUlid, input, now = new Date())`** em
`src/server/modules/users/actions/set-user-modules.ts` (trilha P2). Retorno `{ message, changed, revoked:
RevokedPublicLinks | null }`.

1. `requireContextUser`; ULID malformado → 404 `MESSAGES.userNotFound`.
2. Zod `setUserModulesSchema` (`src/shared/schemas/users.ts`): `{ mode: 'all' | 'custom', modules:
   AppModule[] (máx. 13, sem repetição), expected: string (assinatura mostrada, máx. 400) }`.
3. `withTransaction`: `SELECT … FOR UPDATE` do alvo (não excluído); não achou → 404.
4. `canEditModulesOf(ctx, alvo)` (novo `src/server/modules/users/module-edit.ts`) → senão 403
   `FORBIDDEN_MESSAGE`.
5. Alvo = autor → 422 `cannot_change_own_modules`. Alvo owner → 422 `owner_has_all_modules`.
6. `modulesSignature(alvo.modules) !== expected` → 409 `modules_changed_meanwhile`.
7. `grantableChange(...)` → erros de campo (422).
8. Igual ao atual → `{ changed: false }` com "Nada mudou".
9. `UPDATE users SET modules`.
10. Alvo do cliente: revoga os links das áreas removidas (P-D13), nos clientes vinculados.
11. `recordActivity` `modules_changed`.

O CHECK é a última barreira (ex.: promoção a owner no meio).

**Casos de uso alterados** (trilha P2): `changeUserRole` (virar owner grava `modules: null` no mesmo
`UPDATE`, `change-user-role.ts:117`; mensagem avisa se o efetivo ficou vazio ou menor); `inviteUser`
(`inviteUserSchema`, `src/shared/schemas/auth.ts:147`, ganha `modules` opcional, honrado só se o autor pode
editar módulos; senão P-D10; grava `invitations.modules`); `acceptInvitation` (copia `modules`);
reenvio (mantém). `commercial/actions/convert-lead.ts:237` usa `clientPolicy.linkLeadOwner` (trilha P1).

**Consultas** (trilha P2): `getUserAccess(ctx, ulid)` (nova, em `users/queries.ts`): nome, papel, tipo,
módulos por linha `{ key, label, description, checked, state: 'livre' | 'fora-do-papel' |
'autor-nao-tem' | 'precisa-de', reason }`, `mode`, `signature`, `canEdit`, `isOwner`, `isSelf`.
`listAgencyUsers` (`:160`) e `getClientPeople` (`:334`): `modulesSummary` ("Todos os módulos" ou "4 de 12
módulos") e `accessHref` (só com `canEditModulesOf`). `inviteFormOptions` (`:275`): `modules` no mesmo
formato, por papel.

**Destinatários e candidatos** (P-D14): trilha P2 em `notifications/recipients.ts:37`, `:84`, `:106`;
`commercial/notify.ts:61`; `commercial/actions/leads.ts:44-66`, `:295-305`; `commercial/queries/leads.ts:200-212`;
`commercial/queries/settings.ts:81`; `commercial/actions/settings.ts:38`; `finance/recurrence-alerts.ts:49`;
`finance/charge-public.ts:361`, `:382`. Trilha A1 em `approvals/records.ts:174`, `:201`, `:236`, `:261`,
`:355`, `:380` e `approvals/queue.ts:272`. Trilha G1 em `galleries/routines.ts:312`. `galleries/notify.ts:151`
já fica certo sozinho.

Tenancy: nada muda. `tenantScope` continua decidindo **quais clientes**; o módulo decide **quais áreas**.

### P.5 Telas e textos

**Lista da equipe** (`/painel/configuracoes`, "Usuários da agência"): cada linha mostra, depois do papel,
"Todos os módulos" ou "4 de 12 módulos", e o link **"Editar acesso"** (só para quem pode editar). Na
própria linha: "(você)" sem link.

**Página nova `/painel/configuracoes/equipe/[ulid]`** — título "Acesso de {nome}". Celular primeiro: uma
coluna; no desktop, papel à esquerda e módulos à direita.

- Cabeçalho: nome, e-mail, papel atual, situação (Ativo/Desativado). "Voltar para a equipe".
- **"Papel"**: o `RoleForm` que já existe ("Mudar papel").
- **"Módulos"**: "Escolha as áreas que {nome} pode abrir. O papel continua decidindo o que a pessoa faz
  dentro de cada área."
  - Rádio 1: "Todos os módulos que o papel permite" (nulo).
  - Rádio 2: "Escolher módulos", que mostra as caixas.
  - Uma caixa por módulo, com rótulo do público certo e uma linha de descrição.
  - Caixa desabilitada, com o motivo ligado por `aria-describedby`: "O papel {Criador de conteúdo} não
    abre {Comercial}."; "Você não tem este módulo. Só quem tem pode dar ou tirar."; "Precisa de
    Calendário e posts." (desmarcar Calendário e posts desmarca Aprovações e Campanhas e avisa).
  - Botão "Salvar módulos" (pendente: "Salvando…").
- Proprietário: "O proprietário sempre tem todos os módulos." Sem botão.
- A própria pessoa: "Você não pode mudar os próprios módulos. Peça a outro administrador." Sem botão.
- Usuário do cliente: a mesma página, com os rótulos do portal e o cliente vinculado no cabeçalho; aviso:
  "Ao tirar Aprovações, Fotos ou Contratos, os links enviados por e-mail a esta pessoa para essa área
  deixam de valer."

Mensagens (em `users/rules.ts` `MESSAGES`):

- Sucesso: "Módulos de {nome} salvos. A mudança vale na próxima página que a pessoa abrir." Com links
  revogados: "… Os {links de aprovação e de galeria} enviados a essa pessoa deixaram de valer."
- Nada mudou: "{nome} já tinha esses módulos. Nada mudou."
- Vazio: "Escolha pelo menos um módulo. Para tirar todo o acesso, use Desativar na lista da equipe."
- Dependência: "Aprovações precisa de Calendário e posts. Marque os dois ou desmarque Aprovações." (e o
  mesmo com Campanhas).
- Fora do papel: "O papel {papel} não abre {módulo}. Mude o papel antes ou desmarque o módulo."
- Autor não tem: "Você não tem o módulo {módulo}: só quem tem pode dar ou tirar. Peça ao proprietário."
- "Todos" sem ter todos: "Você não tem todos os módulos que o papel permite. Escolha só os que você tem,
  ou peça ao proprietário."
- Mudou no meio (409): "Os módulos de {nome} mudaram enquanto você editava. Atualize a página e confira
  antes de salvar."
- Depois de mudar papel, se perdeu módulos: "{nome} agora é {papel}. Com este papel, a pessoa fica com
  {n} módulos. Revisar módulos." (link). Se ficou com zero: "… fica sem nenhum módulo e só vê o painel.
  Revisar módulos."

**Convite** (Configurações e página do cliente), para quem pode editar módulos: bloco recolhido
(`details`) "Acesso: todos os módulos que o papel permite" com "Escolher módulos". As caixas mudam com o
papel escolhido. Para o gestor, sem caixas, com a nota: "A pessoa recebe os módulos do portal que o papel
permite. Quem cuida da equipe pode ajustar depois." Convite pendente mostra o resumo ("Fotos e
Aprovações").

**Página do cliente, "Pessoas com acesso"** (fiação na X2): resumo dos módulos e "Editar acesso" na linha
de quem é do cliente (e da equipe, para owner/admin).

**Menu, painel e portal** (trilha P1):

- Menu e barra de baixo do celular mostram só as áreas abertas (`agencyNavigationFor` /
  `portalNavigationFor`).
- Painel sem nenhum bloco: "Seu acesso não inclui nenhuma área com resumo aqui. Use o menu para abrir
  {Galerias}." Sem nenhum módulo: "Você ainda não tem nenhum módulo liberado. Peça a quem cuida da equipe
  na agência."
- Portal: só os cartões dos módulos da pessoa. Sem nenhum: "A agência ainda não liberou nenhuma área para
  você. Fale com a agência." Sem tela técnica: nada de "módulo", "permissão" ou chave.
- URL direta de área fechada: a página de acesso negado, com o texto de P-D19.

Acessibilidade: caixas em `fieldset`/`legend`; foco no aviso depois de salvar (padrão
`PageFeedbackProvider`); alvos de 44 px; sem rolagem lateral em 320 e 390 px.

### P.6 Rotinas e jobs

Nenhum job novo. As rotinas que avisam filtram destinatários pelo módulo (P-D14): lembrete de aprovação,
relatório do dia 1, rotinas das galerias, `lembrar-comercial` e `expirar-orcamentos` (via `quoteTeam`),
`financeiro-diario`, avisos da publicação e da nuvem. O contexto continua `systemContext()`.

### P.7 Efeitos em LGPD, guarda, importador, Saúde e inventários

- **LGPD, exportação** (X1): a lista de pessoas do cliente ganha "Módulos do portal" ("Todos que o papel
  permite" ou a lista em rótulos do portal).
- **LGPD, exclusão:** nada novo. A auditoria `modules_changed` dos usuários removidos sai com a regra que
  já apaga a auditoria deles (`lgpd/erase.ts:479-490`).
- **Guarda de restauração** (X1): `before-restore` junta `moduleChanges` (`moduleChangeKey`, a partir do
  primeiro `modules_changed` depois do ponto); `after-restore` grava `noPonto ∩ atual` quando o atual é
  mais restrito; lista antiga sem o campo = vazia; `laravel-rollback`: P-D17.
- **Importador:** usuários, convites e vínculos importados ficam com as colunas novas nulas
  (`tests/unit/import/tables.test.ts`: `users` + `modules`, `invitations` + `modules`, `client_user` +
  `approval_role`, `approval_emails`).
- **Saúde:** nada. **PolicyCoverage:** nada (sem tabela nova). **Papel de runtime:** nada.
- **`tests/integration/db/schema.test.ts`:** os seis CHECKs novos e o de `approval_role`, cada um com
  teste de violação por SQL direto.

### P.8 Testes a escrever

**Unit (P1):** `tests/unit/rules/modules.test.ts` (catálogo e rótulos por público; `effectiveModules`;
`normalizeModules`; `modulesSignature`; `grantableChange` em todos os erros; `moduleChangeKey`);
`tests/unit/authz/modules.test.ts` (toda `AnyPermission` tem regra; só `clients.view` e `media.view` são
base; as 7 compartilhadas exatas com as áreas da A.3; corte por módulo; compartilhada sem área lança;
`systemContext` passa; contexto do link nega); teto derivado; matrizes sem mudança fora das 4 permissões
novas; `tests/unit/ui/shell-navigation.test.ts` com módulos cortados.

**Integração:**

- P2: `tests/integration/users/user-modules.test.ts` (owner restringe gestor; admin restringe criador;
  próprio 422; alvo owner 422; gestor e `client_admin` 403; admin sem Financeiro não mexe em Financeiro;
  "todos" por autor restrito recusado; cliente com módulo de agência recusado por Zod e CHECK;
  dependência; vazio; 409; auditoria; revogação só das áreas tiradas; **efeito na próxima requisição**;
  promover zera; rebaixar mantém e o efetivo encolhe; corrida promover × salvar).
- P2: `tests/integration/users/invitations.test.ts` (convite com módulos; autor restrito; gestor
  restrito; owner sempre nulo; aceite copia; reenvio mantém).
- P1: `tests/integration/authz/module-enforcement.test.ts`: para cada módulo, sem ele, 403 na lista, no
  detalhe por ULID e numa Server Action. Bordas: `approveAllPending` de `client_admin` só com Fotos
  aprova zero; `client_admin` só com Aprovações (+ Calendário) não decide galeria; criador com Calendário
  e sem Biblioteca vê a miniatura e não abre `/painel/biblioteca`; Galerias sem Clientes cria galeria
  escolhendo o cliente pelo nome e recebe 403 em `/painel/clientes/<ulid>`; upload `origem=galeria` sem
  Biblioteca passa, `origem=biblioteca` dá 403; tenancy continua.
- P1: inventário por rota (`tests/unit/ui/route-inventory.test.ts` com o mapa rota → módulo).
- P2: `tests/integration/notifications/module-recipients.test.ts` (relatório sem Relatórios; reserva
  owner/admin; `financeManagers`; responsável por contato e assinante precisam de Comercial; botão "Avisos
  neste aparelho" some quando a pessoa não recebe nada). Os casos de aprovadores ficam na A1.
- X1: guarda (`modules_changed` no `before`/`after`/`laravel-rollback`).
- P1: `schema.test.ts` (violação de cada CHECK).

**E2E (P2, celular 390 e desktop)** — `tests/e2e/modulos.spec.ts`: owner deixa um gestor só com Galerias;
o gestor vê só "Painel" e "Galerias"; `/painel/financeiro` à mão dá acesso negado com o texto novo; o owner
volta "Todos" e o menu volta; tirar "Pagamentos" de um `client_admin` some o cartão e o menu; convite com
"Escolher módulos" e aceite; teclado, motivo das caixas travadas, foco no aviso, contraste, 320 e 390 px.

### P.9 Documentação a atualizar (X3, a partir das notas)

ARQUITETURA §5 e §5.1, §39 (nova), §8, §16, §30, §32; MANUAL §2 ("Módulos: o que cada pessoa abre"), §14,
§4, §16; PRODUTO (Fase 5: "Permissões por módulo, por usuário"); PENDENCIAS ("permissão por cliente além
do módulo" em "Depois"); DEPLOY (a migration nova; ninguém perde acesso; `laravel-rollback` com módulos
restritos); `docs/paridade/auth-usuarios-permissoes.md` (nota em AUTH-068 e AUTH-066; AUTH-061 a AUTH-067
seguem [x]).

### P.10 Arquivos

Lista autoritativa nas trilhas P1 e P2 (Parte B.6). Partes que estavam nesta frente e mudaram de trilha:
`approvals/records.ts` e `approvals/queue.ts` (A1); `galleries/routines.ts` (G1);
`publishing/restore-guard.ts`, `shared/rules/restore-guard.ts`, `cli/commands.ts`, `lgpd/export.ts` (X1);
linha de módulos na página do cliente (X2); documentos (X3).

### P.11 Riscos

- **Esquecer o módulo numa área com entrada por permissão de base:** coberto pelo inventário por rota e
  por `module-enforcement.test.ts`.
- **Texto do 403 mudou:** testes que comparam o texto exato precisam de ajuste (P1).
- **Menu velho no navegador por alguns segundos** depois da mudança; o servidor nega. Aceito.
- **Toda permissão nova** de fase futura precisa entrar em `PERMISSION_MODULE` (o tipo obriga).

---

## Frente G — Galerias: pacotes, prazo vencido, tempo de guarda e extras pelo financeiro (decisões 3, 4, 5 e 6)

> **Ajustes da integração**
> 1. Migrations: a parte aditiva é a `0021_galerias_pacotes_guarda_extras.sql`, gerada pela F0 (onda 2);
>    o UPDATE da G5-D10 e o DROP de `deadline_rule` são a `0022_galerias_prazo_unico.sql`, gerada pela G1
>    (onda 3). O UPDATE vem antes do DROP no mesmo arquivo.
> 2. Duas trilhas: **G1** (pacotes e prazo, onda 3) e **G2** (guarda e extras, onda 4). Schema, enums,
>    `NotificationType`, textos de push, auditoria, `galleryPolicy.purgeMedia`/`extendDeadline` e
>    `gallerySubmissionPolicy.billExtras` ficam prontos na F0; `galleries.purge` entra na matriz pela P1.
> 3. Módulos: tudo em `galerias`; pacote no catálogo em `comercial`; tempo de guarda e vencimento das
>    extras em `configuracoes`; o título de extras só aparece para quem tem `financeiro` (A.4). O filtro
>    de módulo em `galleries/routines.ts:312` é da G1.
> 4. `mediaStillReferenced`: `comments.media_asset_id` (V) e `image_consent_media` (C) não seguram o
>    apagamento; o teste de inventário de FKs para `media_assets` é da G2 (A.9, A.10 item 16).
> 5. Exportação, exclusão LGPD (`finance/lgpd.ts`) e guarda de restauração (`purgedGalleries`) são ligadas
>    pela X1, com as funções que a G2 entrega em `galleries/retention.ts`. Agendadores e as linhas da
>    Saúde na tela são da X2 (a G2 entrega a consulta em `galleries/health.ts`).
> 6. As três perguntas da frente viram padrão adotado (Parte F.4).

> Prefixo das decisões: **G5-D** (para não colidir com G-D1 a G-D18 da Parte E.2 da
> `ESPEC-FASES-2-4.md`). As decisões 7 e 8 (clientes PJ, Simples Nacional, Sicoob) só encostam aqui pelo
> título a receber; nenhum número de DAS é usado.

### G.1 Estado atual

**Pacote.**
- Hoje o "pacote" são três campos soltos da galeria: `included_count`, `allow_extras`,
  `extra_price_cents` (`src/server/db/schema/galleries.ts:78-81`). A regra "preço exigido com extras" está
  no Zod (`src/shared/schemas/galleries.ts:207-306`).
- Atalho do contrato (C12): `contractGalleryPackage` (`src/shared/rules/commercial/gallery-package.ts:38`),
  oferecido por `contractOffersOf` (`src/server/modules/galleries/pages.ts:205`) a partir de
  `activeCommercialTermsOfClients` (`src/server/modules/commercial/billing.ts:299`) e
  `entitlementsFromTerms` (`src/shared/rules/commercial/contract-flow.ts:385-396`).
- Limite do atalho: as fotos incluídas só existem dentro de `terms.monthly`
  (`src/shared/rules/commercial/contract-terms.ts:51-60`, `:176`, `:197-198`). Contrato de projeto nunca
  oferece o atalho, e o "preço da extra" é o preço unitário do item "foto tratada" (aproximação).
- Catálogo: `service_catalog_items` (`src/server/db/schema/commercial.ts:124-155`), sem unidade de pacote
  (`src/shared/enums/service-unit.ts`). Só `commercial.configure` cadastra
  (`src/server/authz/policies/service-catalog-item.ts:14-21`). O item do orçamento copia os dados
  (`quote_items`, `commercial.ts:360-398`; `actions/quotes.ts:285-305`) e congela no envio
  (`quote_items_guard`, `drizzle/0009_comercial.sql:676-712`).

**Prazo de escolha.**
- `GalleryDeadlineRule` = `keep_open` | `lock` (`src/shared/enums/gallery-deadline-rule.ts:4-14`); coluna
  `deadline_rule` com CHECK (`galleries.ts:85-87`, `:134`).
- Trava calculada: `galleryTimeState` e `isSelectionLocked` (`src/shared/rules/galleries.ts:322-347`). O
  estado do link (`visitorAccessState`, `:481-505`) só conhece a validade (`expires_at`).
- Rotina: `handleDeadlinesPassed` (`src/server/modules/galleries/routines.ts:268`) avisa a equipe uma vez
  (`deadline_handled_at`); lembretes −3, 0 e +2 dias (`galleries.ts:401-405`; `routines.ts:165`); validade
  vencida → `closeExpired` (`routines.ts:452`) e a tela "ficou disponível até" (`GALLERY_MESSAGES.expired`,
  `galleries.ts:1101`).
- Portal: `portalGalleryActor` (`src/server/modules/galleries/access.ts:398-420`) confere só validade e
  situação.

**Guarda.**
- Hoje nada apaga foto. `purgeClosedProofs` apaga só prova e grade 90 dias depois de encerrada
  (`routines.ts:668`; `GALLERY_LIMITS.proofRetentionDays`, `galleries.ts:61`); .zip em 7 dias; eventos em
  365/90 dias.
- `deleteGallery` (`src/server/modules/galleries/actions/lifecycle.ts:147`) deixa as fotos na biblioteca;
  `deleteMediaAsset` recusa foto que está em galeria (`src/server/modules/media/actions/delete-media.ts:74-80`).
  Não há caminho para tirar do disco as fotos de uma galeria.
- `docs/PENDENCIAS.md:30` e `:36` já listam retenção configurável e "excluir a galeria apagando da
  Biblioteca as fotos que não estão em post". Não há prazo legal para o prestador guardar (VID-09,
  `docs/PESQUISA-CAMPO.md:525`).

**Extras.**
- A submissão congela `extra_count`, `extra_unit_price_cents`, `extra_total_cents` e tem `extras_paid_*`
  (`galleries.ts:389-405`); o gatilho `gallery_submissions_immutable` só aceita mudar `reopened_*` e
  `extras_paid_*` (`galleries.ts:358-363`).
- `submitSelection` (`actions/selection.ts:502`, insert em `:591`) e `registerSelectionOnBehalf`
  (`actions/review.ts:145`, insert em `:213`) não falam com o financeiro.
- "Marcar extras como pagas": `markExtrasPaid` (`review.ts:298`); botão em
  `src/app/painel/galerias/[ulid]/_abas/escolha.tsx:140-148`; atalho "Marcar extras como pagas e liberar"
  (`src/components/galleries/admin/release-dialog.tsx:237`; `galleries/form-actions.ts:548-566`).
- `releaseDownloads` usa `lastExtrasPaid` (`actions/release.ts:60`, `:136-147`).
- **Não existe Pix nem cobrança dentro da galeria.** O único texto é "cobradas pela {agência}"
  (`extrasAgreement`, `galleries.ts:1125`).

**Financeiro.**
- Título a receber: `finance_entries` (`src/server/db/schema/finance.ts:312-436`), com o padrão de origem
  do orçamento: `quote_id` e `quote_installment_id` com único parcial (`:357-400`).
- Materialização idempotente: `materializeReleasedQuote` (`src/server/modules/finance/from-quote.ts:247`),
  `insertQuoteEntry` (`:182`), `systemCategory` (`:144`).
- Recebimento trava o título (`registerPayment`, `src/server/modules/finance/payments.ts:95`); cancelar e
  reabrir em `entries.ts:388` e `:453`.
- Anonimização no DELETE do cliente (`drizzle/0015_numeracao_e_anonimizacao.sql:104-217`).
- Ordem das travas da exclusão LGPD: galerias antes do financeiro (`src/server/modules/lgpd/erase.ts:276-310`).

**Configurações, Saúde e guarda.** Configurações › Galerias guarda chaves em `settings`
(`src/server/modules/galleries/watermark-settings.ts:35-75`), molde das chaves novas. Saúde:
`readGalleryHealth` (`src/server/modules/galleries/health.ts:25`). Guarda de restauração: `galleryLinks` e
`closedGalleries` (`src/shared/rules/restore-guard.ts:253-292`).

### G.2 Decisões

**Pacotes (decisão 3)**

- **G5-D1 — O pacote mora no Comercial › Catálogo, como item com a unidade nova "Pacote de fotos".**
  Motivo: o catálogo já é a lista do que a agência vende, com preço, arquivamento e trava de
  concorrência. Configurações › Galerias só aponta para lá.
- **G5-D2 — Campos.** Nome; valor do pacote (`default_price_cents`); fotos incluídas (1 a 1.000,
  obrigatório); preço da foto extra (opcional: vazio = "este pacote não vende extra"); ativo ou
  arquivado. Pode ser avulso ou mensal (o `billing` do item).
- **G5-D3 — A galeria guarda uma cópia congelada** da origem (personalizado, catálogo ou contrato), do
  nome e do valor do pacote. `included_count`, `allow_extras` e `extra_price_cents` continuam sendo os
  números da galeria. Mudar ou arquivar o pacote não mexe em galeria nenhuma. Depois da escolha enviada,
  a trava atual continua (reabrir antes).
- **G5-D4 — Nova galeria tem um campo "Pacote"**: "Combinado do contrato" (pré-selecionado quando existe),
  os pacotes ativos do catálogo e "Personalizado". Escolher preenche os campos; nada trava. O valor total
  do pacote não aparece para o cliente na galeria.
- **G5-D5 — A galeria não cobra o valor do pacote.** O pacote é cobrado pelo orçamento, que já vira
  título (F4-8).
- **G5-D6 — Orçamento e contrato.** O item "Pacote de fotos" leva a cópia das fotos incluídas e do preço
  da extra (2 colunas em `quote_items`). O contrato ganha `terms.photoPackage` (opcional), preenchido a
  partir desse item em qualquer contrato. `entitlementsFromTerms` lê `photoPackage` primeiro e, sem ele,
  `monthly`. Contratos já assinados não mudam (o JSON congelado não tem o campo).

**Prazo vencido (decisão 4)**

- **G5-D7 — Prazo vencido sem escolha enviada = link expirado.** Regra única para a agência toda. A página
  do link e a galeria no portal mostram "Este link expirou". A coluna `deadline_rule` sai. Galeria sem
  prazo não expira por prazo.
- **G5-D8 — Nada é apagado no prazo vencido.** Fotos, provas, escolha parcial, comentários e links ficam.
  A agência pode **Prorrogar prazo** (o mesmo link volta a abrir), **Registrar escolha pela agência**,
  encerrar ou excluir.
- **G5-D9 — Exceção.** Galeria reaberta depois da entrega, com fotos já liberadas: no prazo vencido, só a
  escolha trava; o link continua abrindo para baixar o que já foi liberado até "Disponível até".
- **G5-D10 — Migração.** Galeria aberta, com a regra antiga "Continuar aberta" e prazo já vencido, ganha
  mais 7 dias de prazo, nunca além da validade, e tem os lembretes zerados (0022).

**Tempo de guarda (decisão 5, respeitando a 4)**

- **G5-D11 — Duas regras em Configurações › Galerias › "Tempo de guarda":** "Fotos que não foram
  entregues (brutos e não escolhidas)" e "Fotos entregues ao cliente". Opções: **Até eu excluir** (padrão
  das duas), 3, 6, 12 ou 24 meses depois de a galeria ser encerrada. Com o padrão, a rotina nunca apaga
  foto.
- **G5-D12 — Definições.** Entregue: de cada foto liberada, a editada (se houver), senão o original. Não
  entregue: todo o resto. Prova, grade e .zip saem na primeira limpeza. A galeria, a escolha, o
  comprovante e a atividade ficam até a agência excluir a galeria.
- **G5-D13 — Nunca apaga:** mídia usada em post não excluído; mídia que está em outra galeria ainda não
  limpa; galeria com **Guardar até eu excluir** ligado; galeria não encerrada. Outras referências a
  `media_assets` não seguram (A.9).
- **G5-D14 — Piso de 15 dias.** Ao salvar ou encurtar o prazo, nada sai antes de 15 dias. A data efetiva
  é a maior entre "encerrada + meses" e "salvo + 15 dias". A tela mostra quantas galerias entram na fila e
  pede confirmação.
- **G5-D15 — Avisos** 15 dias e 1 dia antes, a partir das 09:00 de Recife (I4), no app e por e-mail, para
  owner, admin e gestores do cliente com o módulo `galerias`. Lista "Apagam nos próximos 30 dias". O
  cliente não é avisado (padrão adotado). Revisão adversarial: o gestor recebe o aviso mas não tem
  `galleries.purge`; para ele o texto termina com "Para guardar alguma, peça ao proprietário ou a um
  admin para ligar Guardar até eu excluir." (owner e admin veem o botão **Guardar até eu excluir**).
- **G5-D16 — Apagar à mão.** **Apagar fotos agora**, na galeria encerrada; **Excluir galeria** ganha a
  caixa "Apagar também da biblioteca as fotos que não estão em post" (fecha `PENDENCIAS.md:36`).
  Permissão `galleries.purge` (owner e admin; A.3).
- **G5-D17 — Prova e grade continuam saindo 90 dias depois de encerrada.** São refeitas ao reativar.
  Galeria com fotos já apagadas não reativa. Revisão adversarial: reativar galeria sem fotos apagadas
  zera `raw_purge_after`, `delivered_purge_after` e `purge_notice_stage` na mesma transação (galeria
  aberta nunca apaga, G5-D13); o próximo encerramento recalcula.

**Extras pelo financeiro (decisão 6)**

- **G5-D18 — As extras viram título a receber** na mesma transação do envio da escolha (link, portal ou
  **Registrar escolha pela agência**). Sem Pix nem link de pagamento na galeria. A cobrança segue o
  financeiro: régua, `/pagar`, o Pix da conta PJ cadastrada (Sicoob), nota. Por que no envio: um passo
  manual esquecido é a receita perdida que a pesquisa aponta (FOTO-03, GAL-05).
- **G5-D19 — O título.** Cliente da galeria; valor = extras × preço congelado na submissão; descrição
  "Fotos extras — {título}"; categoria-modelo nova **Fotos extras** (receita); competência = mês do envio;
  vencimento = data do envio em Recife + N dias (N em Configurações › Galerias, padrão 7). Aparece no
  portal em Pagamentos só para quem tem `financeiro` no portal.
- **G5-D20 — "Pago" vem do financeiro.** A galeria lê a situação do título ligado e não grava nada de
  volta. Depois do commit do recebimento, a equipe recebe "Extras pagas".
- **G5-D21 — Liberar continua manual.** Com as extras pagas, **Liberar download** não pede motivo; com o
  título em aberto, pede motivo como hoje.
- **G5-D22 — Reabrir e nova escolha.** **Reabrir seleção** cancela o saldo do título em aberto. O que já
  foi recebido fica como crédito; a nova escolha cobra só a diferença. Diferença ≤ 0: sem título novo; a
  submissão fica "extras cobertas" (em `extras_paid_*`) e a tela mostra o crédito para acertar à mão.
- **G5-D23 — No máximo um título de extras em aberto por galeria** (índice único parcial). Reabrir no
  financeiro um título antigo com outro em aberto dá 409 com explicação.
- **G5-D24 — "Marcar extras como pagas" sai** (botão, Server Action, atalho do diálogo). Submissão antiga
  com extras e sem título mostra **Lançar cobrança no financeiro**.
- **G5-D25 — Número e idempotência.** O número do título sai na transação, depois das conferências
  (`nextDocumentNumber`). Idempotência pela submissão (único parcial). Duplo clique não cria título nem
  queima número.

### G.3 Modelo de dados

**0021 (F0), só aditiva.**

`service_catalog_items` e `quote_items`: `photos_included integer null` (obrigatória se `unit =
'pacote_fotos'`; proibida nas outras; 1 a 1.000) e `extra_photo_cents bigint null` (só em pacote; 0 a
1.000.000). CHECKs `service_catalog_items_photo_package_check` e `quote_items_photo_package_check`:
`(unit = 'pacote_fotos') = (photos_included is not null) and (photos_included is null or photos_included
between 1 and 1000) and (extra_photo_cents is null or (unit = 'pacote_fotos' and extra_photo_cents between
0 and 1000000))`. `ServiceUnit` += `pacote_fotos` ("Pacote de fotos"); recriar
`service_catalog_items_unit_check` e `quote_items_unit_check`. `quote_items_guard` continua valendo.

`galleries`:

| Coluna | Tipo | Notas |
|---|---|---|
| `package_source` | text not null default `'custom'` | enum `GalleryPackageSource` = `custom` (Personalizado), `catalog` (Pacote do catálogo), `contract` (Combinado do contrato) |
| `package_catalog_item_id` | bigint null | FK `service_catalog_items` set null; índice |
| `package_contract_id` | bigint null | FK `contracts` set null; índice |
| `package_name` | text null | até 120 (Zod) |
| `package_price_cents` | bigint null | ≥ 0 (Zod) |
| `retention_hold` | boolean not null default false | "Guardar até eu excluir" |
| `raw_purge_after`, `delivered_purge_after` | timestamptz null | quando apagar (nulo = nunca) |
| `purge_notice_stage` | smallint not null default 0 | 1 = aviso de 15 dias, 2 = de 1 dia |
| `raw_purged_at`, `delivered_purged_at` | timestamptz null | quando saíram |

Índices parciais `galleries_raw_purge_due_index (raw_purge_after) where raw_purged_at is null and
raw_purge_after is not null` e o mesmo para `delivered_*`.

`gallery_events.kind` += `deadline_extended` (Prazo prorrogado), `extras_billed` (Extras lançadas no
financeiro), `media_purged` (Fotos apagadas).

`finance_entries`: `gallery_id` (FK `galleries` **set null**, índice) e `gallery_submission_id` (FK
`gallery_submissions` **set null**, único parcial `finance_entries_gallery_submission_id_unique where
gallery_submission_id is not null`); único parcial `finance_entries_gallery_open_extras_unique (gallery_id)
where gallery_id is not null and status = 'open'`; CHECK `finance_entries_gallery_check`: `(gallery_id is
null and gallery_submission_id is null) or direction = 'receivable'`. Set null e não cascade: o título
sobrevive à exclusão da galeria e do cliente (anonimizado pela 0015). `finance_events.event` +=
`materialized_from_gallery`; `finance_events.source` += `galeria`.

**0022 (G1).** UPDATE da G5-D10, antes do DROP: `selection_due_at = least(now() + interval '7 days',
coalesce(expires_at - interval '1 hour', now() + interval '7 days'))`, `deadline_reminder_stage = 0`,
`deadline_handled_at = null`, onde `status = 'open' and mode = 'selection' and deadline_rule = 'keep_open'
and selection_due_at <= now()` e o novo prazo fica no futuro. Depois, `DROP CONSTRAINT
galleries_deadline_rule_check` e `DROP COLUMN deadline_rule`.

**Fora do schema.** `settings`: `galleries.retention` = `{ rawMonths: 3|6|12|24|null, deliveredMonths:
3|6|12|24|null, savedAt, savedByUlid }`; `galleries.extras_billing` = `{ dueDays: 0–60 }` (padrão 7).
`FINANCE_DEFAULT_CATEGORIES` (`src/shared/rules/finance.ts:220`) += `{ systemKey: 'fotos_extras', kind:
'income', name: 'Fotos extras' }`. `NotificationType` += `GalleryPurgeScheduled`, `GalleryExtrasPaid` (F0).
`ContractTerms.photoPackage?: { name; photosIncluded; extraPhotoCents | null } | null`. `GALLERY_LIMITS` +=
`retentionMonthsOptions: [3, 6, 12, 24]`, `purgeFloorDays: 15`, `purgeNoticeStages`,
`extrasDueDaysDefault: 7`, `legacyDeadlineGraceDays: 7`.

### G.4 Casos de uso e policies

Padrão de sempre: `(ctx, input)` → `parseInput` → carregar por ULID sem escopo (inexistente 404) →
`assertCan` (403) → `withTransaction` com as travas → auditoria com `client_id` → e-mail depois do commit.

**Ordem das travas** (A.8): `galleries` (FOR NO KEY UPDATE) → `gallery_items` → `gallery_reviewers` →
`gallery_downloads` → `media_assets` → submissão → `finance_entries` (FOR UPDATE) → `document_sequences`. O
recebimento só trava `finance_entries` e nunca a galeria.

**Pacotes (G1)**

| Caso de uso | Entrada | Autoriza | Efeito / erros |
|---|---|---|---|
| `createCatalogItem` / `updateCatalogItem` (`commercial/actions/catalog.ts:100`, `:132`) | `catalogFields` + `photosIncluded` (1–1000, só com pacote) + `extraPhotoPrice` (opcional) | `serviceCatalogItemPolicy` | 422 "Informe quantas fotos o pacote inclui (de 1 a 1.000)."; 422 "O preço da foto extra passa de R$ 10.000,00. Confira o valor." |
| `listGalleryPackages(ctx)` (`galleries/pages.ts`) | — | `galleryPolicy.create` | pacotes ativos (ulid, nome, valor, incluídas, extra); catálogo é da agência |
| `createGallery` (`actions/create.ts:68`) | + `packageSource`, `packageUlid?`, `contractUlid?` | igual | relê o pacote no servidor (catálogo FOR SHARE; contrato do mesmo cliente com `tenantScope`) e congela nome e valor. Pacote arquivado no meio → 409 "Este pacote foi arquivado agora há pouco. Escolha outro ou use 'Personalizado'." |
| `updateGallerySettings` (`actions/settings.ts:42`) | idem | igual | a trava com escolha enviada (`settings.ts:61-72`) vale para `package_*` |

- Orçamento: `saveQuoteDraft` copia `photos_included` e `extra_photo_cents` do item e aceita edição no
  rascunho.
- `buildContractTerms` (`contract-terms.ts`, ~:170) preenche `photoPackage` com o item `pacote_fotos`;
  `entitlementsFromTerms` usa `photoPackage ?? monthly`.

**Prazo (G1)**

| Caso de uso | Entrada | Autoriza | Efeito / erros |
|---|---|---|---|
| `extendSelectionDeadline` (novo, `actions/lifecycle.ts`) | `{ galleryUlid, newDueLocal, notify, lockVersion }` | `galleryPolicy.extendDeadline` | só `open` + seleção; grava `selection_due_at`, zera `deadline_reminder_stage` e `deadline_handled_at`, `lock_version + 1`; evento `deadline_extended {de, para}`; depois do commit, `gallery-deadline-extended` a quem decide e tem e-mail. 422 "O novo prazo precisa ser depois de agora."; 422 "'Disponível até' (15/03) vem antes do novo prazo. Mude 'Disponível até' em Configurações › Acesso e prorrogue de novo."; 409 "A escolha já foi enviada. Não há prazo para prorrogar."; 409 lock |
| `visitorAccessState` (regra pura) | + `selectionDueAt`, `mode`, `hasReleased` | — | estado novo `deadline_expired`. Ordem: `not_found` → `revoked` → `expired` → `closed` → `deadline_expired` → `locked` → `needs_pin` → `ok`. Com algo liberado (G5-D9): `ok`, e a escolha trava |
| ações do visitante e rotas `/galeria/s/[pessoa]/…` | — | link | `GoneError` (410) com o texto do link expirado; mídia responde 404 |
| `portalGalleryActor` (`access.ts:398`) | — | `galleryPolicy.view` | mesma regra; 410 nas ações |

`isSelectionLocked`: a galeria não está aberta, a validade venceu ou o prazo venceu. `handleDeadlinesPassed`:
texto novo, sem o campo `locked` no `data`.

**Tempo de guarda (G2)**

| Caso de uso | Entrada | Autoriza | Efeito / erros |
|---|---|---|---|
| `previewGalleryRetention` | `{ rawMonths, deliveredMonths }` | `settingPolicy` (`settings.manage`) | conta as galerias encerradas que entram na fila e a primeira data |
| `saveGalleryRetention` | idem + `confirmCount` | `settings.manage` **e** `galleryPolicy.purgeMedia` global (A.4; revisão adversarial: o prazo apaga fotos sozinho) | upsert; recalcula `*_purge_after` das encerradas, não limpas e sem hold: `greatest(closed_at + make_interval(months => X), now() + 15 dias)` ou nulo; zera `purge_notice_stage` quando a data muda; linhas em ordem de id. `confirmCount` diferente → 409 "A lista mudou enquanto você conferia. Confira de novo e salve." |
| `setGalleryRetentionHold` | `{ galleryUlid, hold }` | `galleryPolicy.purgeMedia` | liga → `*_purge_after = null`; desliga → recalcula com o piso de 15 dias; nos dois casos zera `purge_notice_stage` (revisão adversarial) |
| `purgeGalleryMedia` | `{ galleryUlid, scope: 'raw' \| 'delivered' \| 'all', confirmTitle }` | `galleryPolicy.purgeMedia` | só encerrada; título digitado; núcleo `purgeGalleryMediaInTx`. 409 "Encerre a galeria antes de apagar as fotos."; 422 "Digite o título da galeria para confirmar."; 409 "As fotos desta galeria já foram apagadas em 12/03." |
| `deleteGallery` (`lifecycle.ts:147`) | + `alsoPurgeMedia` | `delete`; com a caixa, também `purgeMedia` | roda o núcleo antes do DELETE, na mesma transação |
| `reactivateGallery` (`lifecycle.ts:73`) | — | igual | com fotos apagadas: 409 "As fotos desta galeria foram apagadas em 12/03 pelo tempo de guarda. Não dá para reativar; crie uma galeria nova se precisar."; sem fotos apagadas: zera `*_purge_after` e `purge_notice_stage` (G5-D17) |
| `closeGallery`, `closeExpired` | — | igual | calculam `*_purge_after` pela regra lida na transação |

**Núcleo `purgeGalleryMediaInTx(tx, gallery, scope, actor)`**: trava os itens; `classifyGalleryAssets`
separa entregues e não entregues; trava as mídias (por id) e só depois confere `mediaStillReferenced(tx,
ids, galleryId)` (`post_media` de post não excluído; `gallery_items` de outra galeria não limpa); soft
delete (`deleted_at`); zera prova, grade e hash; expira os .zip; grava `*_purged_at`; zera
`purge_notice_stage` (revisão adversarial: a outra data, se ainda pendente, ganha os próprios avisos);
evento `media_purged` com contagens. Depois do commit apaga os arquivos (`getStorage().delete`); falha só loga e a rotina tenta
de novo. Mensagem: "42 fotos apagadas do servidor. 3 ficaram porque estão em posts."

**Extras (G2)**

- `billGalleryExtras(tx, { gallery, submission, actor })`, novo em `src/server/modules/finance/from-gallery.ts`
  (espelho de `from-quote.ts`). Sem policy própria: é efeito de um caso de uso que já autorizou o envio.
  Passos: `extra_count = 0` → nada; trava os títulos de extras da galeria; `credited` = Σ `paid_cents`;
  `extrasDue`; rede de segurança (cancela saldo em aberto: "Substituído pela escolha da rodada N"); devido
  ≤ 0 → `extras_paid_at = now`, nota "Cobertas pelo que já foi pago (R$ 80,00).", evento `extras_billed
  {coberta: true}`; devido > 0 → `systemCategory('fotos_extras')`, `nextDocumentNumber(tx, 'receivable')`,
  INSERT com `gallery_id` e `gallery_submission_id`, eventos `materialized_from_gallery` e `extras_billed`.
  Chamado em `submitSelection` (`selection.ts:591`) e em `registerSelectionOnBehalf` (`review.ts:213`).
  Falha desfaz o envio: 503 "Não deu para registrar sua escolha agora. As fotos que você marcou
  continuam salvas. Tente enviar de novo em alguns minutos." (revisão adversarial: as marcações ficam
  em `gallery_selections`, fora da transação do envio). Cancelar saldo em aberto (aqui e no
  `reopenSelection`) usa o núcleo de `cancelEntry` (`entries.ts:388`), que já cancela só o saldo depois
  de recebimento parcial e grava o evento do financeiro; nunca um UPDATE próprio.
- `reopenSelection` (`review.ts:60`): cancela o saldo do título em aberto da submissão ("Seleção reaberta em
  dd/mm: a cobrança volta com a nova escolha."). Mensagens: "Seleção reaberta. Avisamos Dra. Ana. A
  cobrança das extras (2026/0123) foi cancelada e volta com a nova escolha." ou "… As extras já pagas (R$
  80,00) contam como crédito na nova escolha."
- `billLegacyGalleryExtras(ctx, { submissionUlid })` ("Lançar cobrança no financeiro"):
  `gallerySubmissionPolicy.billExtras` **e** `financeEntryPolicy.create`; trava galeria e submissão; exige
  submissão vigente, extras > 0, sem título e sem `extras_paid_at`. 409 "Esta escolha já tem cobrança no
  financeiro (2026/0123)."
- `notifyGalleryExtrasPaid(entryId)`: `registerPayment` chama depois do commit, quando o título fica pago e
  tem `gallery_id`; transação curta sem travar a galeria; notificação `GalleryExtrasPaid`, push e evento.
  Revisão adversarial: melhor esforço e idempotente. Usa o evento já existente `extras_paid`
  (`gallery-event-kind.ts`) com `properties.entry_ulid`; se já houver evento desse título, não avisa de
  novo (dois recebimentos que fecham o título ao mesmo tempo, ou estorno e novo recebimento). Falha só
  loga com o ULID do título: o recebimento já está gravado e não volta.
- `reopenEntry` (`entries.ts:453`): 23505 em `finance_entries_gallery_open_extras_unique` → 409 "A galeria
  '{título}' já tem outra cobrança de extras em aberto ({código}). Registre o recebimento nela ou
  cancele-a antes de reabrir esta."
- `releaseDownloads` (`release.ts:105`): `lastExtrasPaid` passa a usar `galleryExtrasState`.
- Saem: `markExtrasPaid` (`review.ts:298`), `markExtrasPaidAction` (`form-actions.ts:484`),
  `marcarExtrasPagas` (`src/app/_actions/galleries.ts:226`), o campo `markPaid` de `releaseDownloadsAction` e
  a ação `markPaid` da policy (fica só `billExtras`).
- Tenancy: mostrar o link do título exige `can(ctx, financeEntryPolicy, 'view', entry)`; quem não pode vê
  só "Em aberto" ou "Paga". Toda leitura do título pela galeria confere `entry.client_id = gallery.client_id`.

**Regras puras** (`src/shared/rules/galleries.ts`, com testes): `galleryExtrasState` (`none | covered |
not_billed | open | partial | paid | canceled`); `extrasDue`; `galleryExtrasEntryPlan`;
`classifyGalleryAssets`; `purgeAfter`; `nextPurgeNotice` (sobre `dueReminderStage`,
`src/shared/rules/reminders.ts:55`); `visitorAccessState` e `galleryTimeState`; `contractPhotoPackage` em
`commercial/contract-terms.ts`.

### G.5 Telas e textos

**Comercial › Catálogo** (G1): a unidade "Pacote de fotos" mostra "Fotos incluídas" e "Preço da foto extra
(R$)" (ajuda: "Vazio = este pacote não vende fotos extras."); o rótulo do preço vira "Valor do pacote (R$)".
Na lista: "Pacote de fotos · 25 fotos · extra R$ 60,00". Vazio do filtro: "Nenhum pacote de fotos ainda.
Toque em 'Novo item' e escolha a unidade 'Pacote de fotos'."

**Nova galeria** (G1): campo "Pacote" com "Combinado do contrato: 25 fotos, R$ 40,00 a extra", "Pacote
Essencial — 25 fotos · extra R$ 60,00" e "Personalizado". Sem pacote: "Nenhum pacote cadastrado. Preencha
os campos abaixo ou cadastre pacotes em Comercial › Catálogo." (link só para quem pode). "Quando o prazo
vencer" sai; no lugar: "Quando o prazo vencer, o link para de abrir. As fotos continuam guardadas e você
pode prorrogar o prazo."

**Configurações › Galerias** (G2): "Pacotes de fotos ficam em Comercial › Catálogo."; **Fotos extras**:
"Vencimento da cobrança: [7] dias depois da escolha. A cobrança vai para Financeiro › A receber."; **Tempo
de guarda**: os dois campos, a prévia ("Com esta regra, 12 galerias encerradas entram na fila. As primeiras
fotos saem em 11/01/2027 (daqui a 15 dias). Você recebe avisos 15 dias e 1 dia antes."), a caixa "Entendi
que as fotos apagadas não voltam." e **Salvar tempo de guarda**. Com o padrão: "As fotos ficam guardadas
até você excluir. Para liberar espaço, escolha um tempo de guarda ou apague as fotos de uma galeria
encerrada." Lista "Apagam nos próximos 30 dias"; vazia: "Nenhuma galeria para apagar nos próximos 30
dias. Nada a fazer agora." Sem `galleries.purge`, os campos do tempo de guarda ficam só para leitura com
"Só quem pode apagar fotos de galerias muda o tempo de guarda. Peça ao proprietário." (A.4).

**Detalhe da galeria (agência)**:
- Cabeçalho (G1): "Link expirado — prazo vencido em sex., 15/01, 18:00", com **Prorrogar prazo** e
  **Registrar escolha pela agência**. Sucesso: "Prazo prorrogado para sex., 22/01, 18:00. O link voltou a
  abrir. Avisamos Dra. Ana." O filtro "Prazo vencido" vira "Link expirado" (`queries.ts:161`).
- Aba Escolha (G2): "Fotos extras: 2 × R$ 40,00 = R$ 80,00", com "Cobrança 2026/0123 · Em aberto · vence
  29/12" e **Ver no financeiro**; "Paga em 23/12"; "Parcialmente paga: R$ 40,00 de R$ 80,00"; "Cancelada no
  financeiro. Para liberar, informe o motivo ou lance outra cobrança."; "Cobertas pelo que já foi pago (R$
  80,00)."; **Lançar cobrança no financeiro**; crédito: "O cliente tem R$ 40,00 de extras pagas a mais.
  Combine a devolução ou o abatimento no financeiro."
- **Liberar download** (G2): some "Marcar extras como pagas e liberar"; no lugar, a situação do título e
  **Liberar sem esperar o pagamento** (motivo).
- Aba Configurações: pacote congelado "Pacote Essencial (R$ 1.500,00)" (G1); quadro "Tempo de guarda"
  ("Fotos não entregues: apagam em 12/03/2027. Entregues: até você excluir."), **Guardar até eu excluir**,
  **Apagar fotos agora** (diálogo: "Apagar tira as fotos do servidor e não tem volta. A escolha e o
  comprovante continuam aqui.") (G2).
- Galeria com fotos apagadas (G2): "As fotos desta galeria foram apagadas em 12/03 (tempo de guarda). A
  escolha e o comprovante continuam aqui. Para entregar de novo, crie uma galeria nova com os arquivos."
  A grade mostra "Arquivo apagado".

**Cliente pelo link** (`/galeria/[token]`, 200 com o estado, `noindex`): faixa "Seu pacote {Essencial}
inclui 25 fotos. Cada foto extra custa R$ 60,00."; confirmação "Recebemos sua escolha em 22/12 às 14:03. A
{agência} já foi avisada. As 2 fotos extras (R$ 80,00) serão cobradas pela {agência}."; link expirado:
título "Este link expirou", texto "O prazo para escolher as fotos terminou em sex., 15/01, às 18:00. Suas
fotos continuam guardadas com a {agência}. Fale com ela para receber um novo prazo.", botão **Falar com a
{agência}**; caso G5-D9: "O prazo para escolher terminou em 15/01. Você ainda pode baixar as fotos já
liberadas até 15/03."

**Portal** (`/portal/galerias`): cartão "Prazo encerrado em 15/01 · Fale com a {agência}". Nada técnico.

**Financeiro** (G2): o título mostra "Origem: galeria 'Sessão consultório' (rodada 2)" com **Abrir
galeria** (para quem pode ver a galeria).

**E-mails:** `gallery-deadline-extended` ("Novo prazo para escolher suas fotos — {cliente}", G1);
`gallery-reminder` estágio 3 ("O prazo para escolher terminou em 15/01. Suas fotos continuam guardadas:
fale com a {agência} para combinar um novo prazo.", sem botão, G1); `gallery-purge-scheduled` ("Fotos de 3
galerias saem do servidor em 15 dias", G2).

Celular primeiro: diálogos com foco devolvido, alvos de 44 px, sem rolagem lateral em 320 e 390 px.

### G.6 Rotinas e jobs

Nenhuma fila ou job novo. Todo passo pula enquanto a lista do `posts:before-restore` está pendente ou
ilegível (`restoreSuspension`, `routines.ts:82`). O resultado só leva contagens. A X2 atualiza as
descrições em `src/server/jobs/schedulers.ts:154-171`.

- **`galerias-rotina`** (de hora em hora, minuto 25): `handleDeadlinesPassed` com o texto novo ("O link
  de {cliente} expirou: prazo vencido em 15/01. As fotos continuam guardadas. Prorrogue o prazo ou
  registre a escolha.", G1); `notifyUpcomingPurges` (novo, G2): estágios −15 e −1 dias a partir das 09:00
  de Recife, claim por `UPDATE … set purge_notice_stage = n where id = $1 and purge_notice_stage = $old`,
  uma notificação por pessoa. A data do aviso é a mais cedo entre `raw_purge_after` e
  `delivered_purge_after` que ainda não foi limpa (`*_purged_at` nulo); o estágio volta a 0 a cada
  limpeza e a cada mudança de data (revisão adversarial).
- **`galerias-limpeza`** (diário, 03:40 UTC), G2: `retryPurgedFiles`; `purgeDueGalleryMedia` (até 50
  galerias, uma por transação, `FOR NO KEY UPDATE SKIP LOCKED`, confere de novo na trava); os passos de
  hoje.

### G.7 LGPD, guarda, importador, Saúde e inventário

- **Exportação (X1):** `galerias.json` com as colunas novas (`package_*`; FK interna segue a regra de
  `clientRows`); a exportação do financeiro leva `gallery_ulid` e `submission_ulid`.
- **Exclusão (X1):** a ordem não muda; a cascata deixa `gallery_id` e `gallery_submission_id` nulos;
  `detachClientFinance` apaga o título de extras sem recebimento nem nota (`finance/lgpd.ts:505-515`); o
  título com recebimento fica anonimizado pela 0015. O núcleo de apagamento não roda na exclusão do
  cliente.
- **Guarda (X1, com funções da G2):** lista `purgedGalleries` em `RevokedAccess`; o `posts:after-restore`
  grava de novo `*_purged_at` e faz soft delete das mídias cujo arquivo não existe mais; sai do
  `laravel-rollback`.
- **Importador:** nada muda (tabelas só do webapp).
- **Saúde** (consulta na G2, tela na X2): "Guarda das galerias" ("Desligada (até você excluir)" ou "Não
  entregues: 12 meses · Entregues: até você excluir · 3 galerias saem nos próximos 15 dias · arquivos que
  não saíram do disco: 0"); "Extras sem cobrança" (esperado 0; acima, aviso com "Abra a galeria e toque em
  'Lançar cobrança no financeiro'"); "Fotos de galerias encerradas: ~42 GB" (ou "indisponível").
- **Inventário:** `schema.test.ts` (+`galleries.package_source` pela F0, −`galleries.deadline_rule` pela G1;
  CHECKs da 0021); `webapp-permission.test.ts` (+`galleries.purge`, P1); paridade de enums;
  `WEBAPP_AUDITABLE_ATTRIBUTES.Gallery` (F0); `runtime-role.test.ts` (caso das extras, G2).

### G.8 Testes a escrever

**Unit:** `galleryExtrasState` (matriz completa); `extrasDue`; `galleryExtrasEntryPlan` (virada de mês em
Recife, descrição com 140, `dueDays` 0); `classifyGalleryAssets`; `purgeAfter` (31/01 + 1 mês; piso;
nulo); `nextPurgeNotice`; `visitorAccessState` (ordem; prazo × liberadas; sem prazo; "Só entrega");
`isSelectionLocked`; `contractPhotoPackage` e `entitlementsFromTerms` com termos antigos; Zod e textos.

**Integração** (Postgres e Redis reais):
- G1 — pacotes: CRUD; CHECK recusa `photos_included` em outra unidade; Nova galeria congela; pacote
  arquivado → 409; item do orçamento congelado; contrato de projeto com pacote oferece o atalho.
- G1 — prazo: página 200 com "Este link expirou"; ações 410; mídia 404; portal 410; G5-D9; prorrogar
  reabre o mesmo token e manda o e-mail; rotina avisa uma vez; 0022 sobre banco na 0021 com linhas
  `keep_open` vencidas (+7 dias, nunca além da validade).
- G2 — guarda: prévia e confirmação (409); piso; hold; avisos uma vez por estágio; apagamento certo
  (entregue × não entregue; mantém mídia de post e de outra galeria; arquivos só depois do commit; falha
  refeita); reativar recusado; `deleteGallery` com a caixa; gestor sem `galleries.purge` → 403; outro
  cliente → 403; lista da guarda pendente → pula.
- G2 — extras: título com valor, vencimento, competência, categoria, descrição, cliente e FKs certos;
  envio repetido não duplica nem queima número; registro pela agência; reabrir cancela o saldo; crédito e
  diferença; "cobertas"; `reopenEntry` → 409; recebimento → aviso e "Paga"; liberar com e sem motivo;
  legado.
- G2 — corridas (`holdLock`, `waitForLockWaiters`, sem `40P01`): dois envios → um título; envio ×
  recebimento de título antigo; recebimento × reabrir nas duas ordens; legado × envio; apagar × adicionar
  a mesma mídia em outra galeria; apagar × post salvando a mídia; salvar guarda × encerrar galeria. (As
  corridas com a exclusão LGPD ficam na X1.)
- G2 — inventário de FKs para `media_assets` (falha com FK nova sem classificação).
- Páginas: Configurações › Galerias por papel; catálogo com pacote; estados da aba Escolha; tenancy do
  bloco de extras.
- Segurança: visitante e `client_viewer` nunca recebem código, valor ou ULID de título; log sem token, PIN
  ou valor de título.

**E2E** (celular 390 e desktop): `galerias-pacotes.spec.ts` e `galeria-prazo.spec.ts` (G1);
`galerias-guarda.spec.ts` e `galeria-extras-financeiro.spec.ts` (G2); `cache-cabecalhos.spec.ts` (página
expirada com `noindex` e `no-referrer`, G1).

### G.9 Documentação a atualizar (X3, a partir das notas)

ARQUITETURA §36 (subseção "Rodada Fase 5", decisões G5-D1 a G5-D25, travas com o financeiro, núcleo de
apagamento), §37 (`pacote_fotos`, `photoPackage`), §38 (`from-gallery.ts`, índices, "Fotos extras"), §29,
§30, §32. MANUAL §17 (pacote, prazo, guarda, extras; tirar "Marcar extras como pagas", `MANUAL.md` ~:97 e
~:121), §19, §20, §14. PRODUTO (Fase 2 deixa de dizer "marcar as extras como pagas", `PRODUTO.md:87`).
PENDENCIAS (baixa em `:36` e, em parte, `:30`; novos: abatimento automático de crédito, aviso ao cliente
antes de apagar, cobrar pacote vendido sem orçamento). PESQUISA-CAMPO (perguntas 1, 2 e 3, já respondidas
pela R). DEPLOY (foto apagada continua nos backups até a rotação, 8.3; `purgedGalleries`, 8.4; disco).

### G.10 Arquivos

Lista autoritativa nas trilhas F0 (schema, enums, 0021), G1 e G2 (Parte B.6). Mudaram de trilha:
`finance/lgpd.ts`, `lgpd/export.ts`, `publishing/{restore-guard,restore-list}.ts`,
`shared/rules/restore-guard.ts` (X1); `jobs/schedulers.ts`, `system/*`, `system-health-section.tsx` (X2);
`shared/rules/push.ts`, `schema/notifications.ts`, `audit/webapp.ts` (F0).

### G.11 Riscos

| Risco | Mitigação |
|---|---|
| Apagar foto não tem volta | padrão "Até eu excluir"; piso de 15 dias; dois avisos; confirmação com contagem; título digitado; permissão separada; foto de post e de outra galeria nunca sai; backup até a rotação |
| Envio da escolha depende do financeiro | mesma transação e 503 claro; linha da Saúde "Extras sem cobrança" pega o legado |
| Impasse entre galeria e recebimento | o recebimento nunca trava a galeria; aviso depois do commit; corridas nas duas ordens |
| Cobrança duplicada | único parcial por submissão e "um em aberto por galeria"; crédito pelo recebido |
| FK nova para `media_assets` de outra frente | classificação explícita e teste de inventário (A.9) |
| Simples Nacional e nota | o título de extras é um a receber comum: entra em "Sem nota" e na projeção pela alíquota informada; nenhum número de DAS é inventado |

---

## Frente C — Conferência CFM antes do envio e autorização de imagem de paciente (decisão 2 e Fase 5)

> **Ajustes da integração**
> 1. Prefixo das decisões: **CFM-D** (era C-D, que colide com a Fase 3).
> 2. Duas trilhas: **C1** (autorizações de imagem, marcação de paciente, Biblioteca, onda 3) e **C2**
>    (perfil CFM do cliente, conferência do post, trava no envio, termos de atenção, resumo e
>    declaração, onda 5). Schema, migration `0020_cfm_autorizacoes.sql`, gatilhos, policies novas,
>    `mediaAssetPolicy.classifyPatient`/`lowerPatientFlag`, auditoria, `MorphType`, `NotificationType`,
>    `SENSITIVE_KEYS` e `APPEND_ONLY_TABLES` ficam prontos na F0; as permissões novas entram pela P1.
> 3. Módulos: `consents.view`/`consents.manage` e `compliance.check` no módulo **`conteudo`** (não na
>    Biblioteca); perfil CFM em `clientes`; termos de atenção em `configuracoes`; marcação de paciente
>    pela Biblioteca usa `media.upload` área `biblioteca`, pela conferência área `conteudo` (A.4).
> 4. **CFM-D16a (novo):** em cliente da área médica, a fila da agência não decide post (A.6, item 8).
>    Pergunta 3 ao dono (Parte F.4).
> 5. A pauta pré-preenche o rascunho da conferência (A.10, item 13). Pedido de material recebendo o termo
>    fica fora desta fase.
> 6. Exportação, exclusão e guarda de restauração são ligadas pela X1, com as funções de
>    `consents/lgpd.ts`, `consents/restore.ts` e `compliance/lgpd.ts`. A rotina `conferir-autorizacoes` é
>    agendada pela X2, com a função `runConsentCheck` da C1.
> 7. A escolha "Em cada peça" × "Basta na bio do perfil" (decisão 2) mora em
>    `client_compliance_profiles.identification_placement`, não em `client_settings`.
> 8. As duas perguntas da frente viram as perguntas 1 e 2 ao dono (Parte F.4).

### C.1 Estado atual

**Envio para aprovação (o único portão até a decisão do cliente)**
- `src/server/modules/approvals/actions/submit.ts:138` (`submitLockedPost`) é o caminho único: página do
  post (`submitPostForApproval`, :288), composer (`saveAndSubmitForApproval`, :323) e fila. Chama
  `assertPostReadyForApproval` em :145 e decide o destino por `approvalRoute` em :148.
- `src/server/modules/posts/approval-readiness.ts:48` (`computeApprovalReadiness`) recalcula no servidor a
  lista "Resolva antes de enviar" com `composerBlockingIssues` (`src/shared/rules/posts.ts:400`). Bloqueio
  vira `ValidationError` com `details.blockers` (:136-141), mostrados no composer
  (`src/components/posts/post-composer.tsx:142-144`) e no painel do post
  (`src/components/approvals/post-approval-panel.tsx:129,157`).
- A decisão só existe com pedido pendente da versão atual e post em "Aguardando cliente" (`decide.ts:441-449`;
  :344; :552). Índice `approvals_pending_post_version_unique` (`schema/approvals.ts:47`).
- Editar post aprovado volta para "Aguardando cliente" **sem** pedido novo e revoga links
  (`posts/persistence.ts:405-421`). Não há atalho para "Aprovado".
- Versão: `recordPostVersion` (`persistence.ts:188`); `current_version` sobe quando muda o "conteúdo
  relevante" (`relevantContentKey`, inclui a data).

**Dados**
- `posts` (`schema/posts.ts:41`), `post_media` (:121), `post_versions` imutável (:148).
- `media_assets` (`schema/media.ts:98`) não tem marcação de paciente. Já existe coluna só do webapp
  (`processing_status`, :138).
- `clients` (`schema/clients.ts:18`) e `client_settings` (:71, tabela do Laravel) não têm CRM, RQE nem
  área. A configuração é gravada por `saveClientSettings` (`clients/actions/save-client-settings.ts:27`) e
  mostrada em "Configuração de aprovação" (`src/app/painel/clientes/[ulid]/page.tsx:133-202`).
- Paciente hoje só aparece nas galerias (`galleries.contains_patients`, `schema/galleries.ts:88`) e no
  contrato (`contract-terms.ts:311`; cláusula em `contract-clauses.ts:204-206`).
- `settings` chave/valor; chaves da agência em `src/server/modules/settings/agency.ts:32`.

**Autorização, arquivos, LGPD**
- `postPolicy` (`authz/policies/post.ts:21-38`) e `mediaAssetPolicy` (`media-asset.ts:7-15`). Papéis do
  cliente têm `media.view` (`permission.ts:113-128`): marcação de paciente e termo não podem herdar daí.
- Porta de anexos: `ATTACHMENT_TARGETS` (`src/server/lib/attachments.ts:68`); entrega por route handler
  próprio (modelo: `src/app/api/financeiro/arquivos/[ulid]/route.ts`).
- LGPD: `CLIENT_ROWS_LOCK_ORDER` (`lgpd/erase.ts:276`); arquivos saem com `clientFolder` (:125, :224);
  exportação em `lgpd/export.ts:625`.
- Guarda: `REVOKED_KINDS` e `WEBAPP_ONLY_REVOKED_KINDS` (`src/shared/rules/restore-guard.ts:265,290`).
- Papel de runtime: `APPEND_ONLY_TABLES` (`src/server/db/runtime-role.ts:45`).
- Rotina de referência: `financeiro-diario` às 09:17 UTC na fila `default` (`finance/daily.ts:34`).

**O que a pesquisa sustenta (`docs/PESQUISA-CAMPO.md`)**
- Identificação: nome, CRM com a palavra MÉDICO, especialidade com RQE quando houver; o estabelecimento
  informa o registro no CRM e o diretor técnico-médico com CRM (e RQE quando exigível). Confirmado por
  fontes secundárias (art. 4º I e 5º). A extensão às redes ("art. 6º") **não** foi confirmada.
- Antes e depois (Res. 2.336, art. 14): finalidade educativa, texto com indicação, evolução satisfatória e
  insatisfatória e complicações, sem edição, com autorização **e** anonimato mesmo com ela.
- Paciente reconhecível em anúncio é proibido mesmo com autorização (Código de Ética Médica, Res.
  2.217/2018, art. 75); a verificação manda **bloquear**, não pedir justificativa.
- Termo obrigatório mesmo para imagem anonimizada (correção da verificação sobre o Parecer 21/2018).
  Consentimento com finalidade específica, revogável, prova do controlador (LGPD art. 8º). Imagem de
  criança exige consentimento de um dos pais (art. 14). Direito de imagem vale para equipe e figurantes.
- Preço e desconto podem; venda casada e premiação não (art. 9º VII, só fontes secundárias; "consórcio"
  não confirmado).
- Promessa de resultado é vedada; detector de termos ("garantido", "100%", "sem dor", "definitivo", "o
  melhor", "resultado definitivo").
- Sem RQE, não se anuncia especialista; pós só com "NÃO ESPECIALISTA".
- A agência faz a "conferência interna"; a decisão e a declaração de responsabilidade são do médico ou
  diretor técnico. "A agência nunca aprova em nome do cliente" (sugestão "No sistema" da pesquisa).
- Aprovação tácita nunca vale para post com marcação CFM. Hoje o sistema não tem aprovação tácita.
- Portal mostra só "Autorização registrada", nunca dado do paciente (APROV-13).
- Números de artigo precisam ser conferidos no texto oficial antes de ir para tela.

### C.2 Decisões

- **CFM-D1. Configuração CFM é por cliente, numa tabela nova `client_compliance_profiles`.** Motivo:
  `client_settings` é tabela do Laravel; separar deixa importador, exportação e exclusão simples. Linha
  ausente = "sem definição".
- **CFM-D2. Área do cliente: `medical`, `non_medical` ou `unset`.** Cliente novo escolhe no cadastro, com
  "Área médica (clínica ou médico)" já marcado (decisão 7: a maioria é clínica). Clientes existentes ficam
  `unset`. Motivo: ligar tudo de uma vez travaria todo envio de clínica sem CRM cadastrado no dia da
  subida. Com `unset`, o envio passa com aviso amarelo e o cliente mostra "Defina se este cliente é da área
  médica".
- **CFM-D3. Cliente fora da área médica não tem checklist CFM.** A regra do termo de imagem (CFM-D9 e
  CFM-D10) vale para **todo** cliente (LGPD e direito de imagem não dependem do CFM). O bloqueio de
  paciente reconhecível (CEM art. 75) vale só para cliente da área médica. Clínica odontológica (CFO, não
  coberta pela pesquisa) marca-se "fora da área médica".
- **CFM-D4. Identificação (decisão 2 do dono): cada cliente escolhe entre "Em cada peça" e "Basta na bio
  do perfil".** Padrão: "Em cada peça" (o mais seguro enquanto ninguém confirmou no texto oficial se a bio
  basta).
  - Cadastro: tipo (`physician` = o médico divulga a si mesmo; `establishment` = clínica), nome do
    responsável (o médico ou o diretor técnico-médico), CRM, UF do CRM, especialidade, RQE (opcional) e,
    para clínica, o registro da clínica no CRM.
  - Área médica com cadastro incompleto não impede salvar; trava o envio com o que falta.
  - "Na bio": alguém confere a bio e marca "Conferi a bio" (quem e quando ficam gravados). Sem essa marca,
    o envio trava. Conferência com mais de 90 dias só avisa.
  - O sistema gera o texto para copiar na legenda ou na bio (ex.: "Dra. Ana Lima · CRM-PE 12345 · MÉDICO ·
    Dermatologia · RQE 6789").
  - Um responsável por cliente na v1 (pergunta 1 ao dono).
- **CFM-D5. A conferência é da agência, por post e por conteúdo, antes de "Enviar para aprovação".**
  Exigida quando o destino é o cliente (`route.kind === 'client'`). Na revisão interna só avisa.
- **CFM-D6. Quem preenche e quem confirma.** Qualquer um com `posts.update` no cliente salva respostas em
  rascunho. Só quem tem `compliance.check` confirma (owner, admin e gestor). Quem confirma e quem envia
  podem ser a mesma pessoa.
- **CFM-D7. A conferência vale para um conteúdo, não para um número de versão.** Guarda-se o SHA-256
  canônico de tipo, legenda, 1º comentário e mídias (ULID e posição), com `canonicalSha256`
  (`src/shared/rules/evidence.ts:178`). Mudou legenda, mídia, tipo ou 1º comentário: conferência refeita.
  Mudou só a data ou a campanha: vale a anterior. As respostas anteriores voltam como rascunho. Trocar a
  escolha de identificação do cliente também exige refazer. Uma nova entrega de vídeo (V) muda a mídia e,
  com ela, exige nova conferência.
- **CFM-D8. Trava × avisa, item por item.** Trava o que é fato declarado ou dado estruturado; pede ciência
  com justificativa o que é palpite do texto.

  | Item | Comportamento | Base |
  |---|---|---|
  | Cadastro de identificação incompleto | trava | identificação obrigatória |
  | "Em cada peça": identificação presente na peça | trava até confirmar | idem |
  | "Na bio": bio nunca conferida | trava; mais de 90 dias, avisa | padrão |
  | Mídia do post sem classificação de paciente (cliente médico) | trava | sem isso a regra do termo não se aplica |
  | Paciente reconhecível (na mídia ou na resposta), cliente médico | trava, sem exceção e sem justificativa | CEM art. 75 |
  | Mídia com paciente sem termo válido | trava (todo cliente) | paciente reconhecível: LGPD art. 8º e 11 e direito de imagem (CF art. 5º, X; CC art. 20); anonimizado em cliente médico: Res. 2.336 art. 14 (autorização **e** anonimato); anonimizado fora da área médica: padrão conservador ("esconder o rosto não basta", PESQUISA-CAMPO, linha 689) |
  | Termo vence antes da data prevista do post | trava | padrão |
  | Termo sem prazo | avisa | padrão |
  | Antes e depois: subitens | trava até confirmar todos | art. 14 |
  | Preço ou promoção: subitens | trava até confirmar | Res. 2.336 |
  | Termo de risco achado na legenda | exige justificativa por termo | Res. 2.336 |
  | "especialista" sem RQE cadastrado | exige justificativa, com aviso forte | Res. 2.336 |
  | Texto da arte conferido à mão | trava até confirmar | o sistema não lê imagem |

  "especialista" não trava sozinho: o detector não entende contexto ("procure um especialista"); a pessoa
  declara que a peça não apresenta o médico como especialista, e a declaração fica gravada.
- **CFM-D9. Marcação de paciente na mídia: `unknown`, `none`, `anonymized`, `recognizable`.** Mídia
  importada ou nova nasce `unknown`. Subir a marcação pode quem tem `media.upload` **na agência**
  (`classifyPatient` exige `isAgency()`). Baixar exige `consents.manage` (senão o criador contornaria o
  bloqueio). Revisão adversarial: `unknown` → `none` conta como baixar (tira a trava "Mídia sem
  classificação"); quem só tem `media.upload` pode ir de `unknown` para `anonymized` ou `recognizable`,
  nunca para `none`. O caminho de quem confere é a resposta "Sem paciente" abaixo, que exige
  `compliance.check`. A resposta "Sem paciente" na conferência
  marca como `none` as mídias `unknown` do post, com quem e quando. Mídia de galeria "Tem fotos de
  paciente" mostra a dica, mas não é marcada sozinha.
- **CFM-D10. Mídia com paciente precisa de pelo menos um termo válido ligado e de nenhum termo ligado
  revogado ou vencido.** Uma foto com duas pacientes, uma revogada, não segue.
- **CFM-D11. Termo = registro + arquivo assinado.** Sem arquivo, fica "Incompleto" e não vale. Campos: tipo
  de pessoa (paciente, equipe, outra), nome, menor de idade (exige nome do responsável), finalidade
  específica (obrigatória), canais, data da assinatura, validade opcional. Arquivo PDF, JPEG, PNG ou WebP
  até 10 MB. Nomes cifrados com `encryptSecret` (`src/server/lib/crypto.ts:60`).
- **CFM-D12. Termo em uso não muda.** Ligado a mídia que está em algum post, não se trocam arquivo,
  finalidade, canais nem datas: revoga-se e cadastra-se outro.
- **CFM-D13. Revogar, desligar, vencer, excluir o termo ou marcar a mídia como reconhecível tira o post do
  fluxo.** Post em revisão interna, aguardando cliente, aprovado ou agendado volta para "Rascunho"
  (aprovação pendente, `approved_version` nula, links revogados, como em `persistence.ts:413-421`). Post
  publicado entra na lista "Retirar do ar à mão", com "Já retirei do ar" (quem, quando). A retirada não é
  decisão do cliente e não conta rodada (V).
- **CFM-D14. Quem vê o termo.** `consents.view` (ver nome e baixar arquivo) e `consents.manage`
  (cadastrar, ligar, revogar, excluir): owner, admin e gestor vinculado, no módulo `conteudo`. Criador vê só
  a situação ("2 autorizações válidas"). Papéis do cliente nunca: a policy exige `isAgency()`.
- **CFM-D15. Portal e link mágico mostram um resumo da conferência só com valores fixos** ("Paciente:
  aparece sem identificação, com autorização registrada"). Nunca nome, justificativa ou texto livre.
- **CFM-D16. Declaração do decisor (cliente da área médica).** Acima de "Aprovar": "Ao aprovar, você
  confirma que revisou este conteúdo e assume a responsabilidade pela divulgação (Res. CFM 2.336/2023)." O
  texto exibido fica em `approvals.declaration_text`. Só o decisor vê (A-D4): revisor e acompanhante não
  decidem. Base: PESQUISA-CAMPO, linhas 641 (o diretor técnico-médico responde pela divulgação da
  clínica e o médico pela própria) e 683 (texto da declaração). Revisão adversarial: a declaração vale
  em **todo** caminho de decisão do cliente médico: link do post, link do lote (uma declaração por
  post, cada `approvals.declaration_text` gravado), portal e "Aprovar todos" do portal. O Zod da decisão
  traz `declarationVersion`; se a versão gravada não for a mostrada (tela velha, cliente que virou
  `medical` no meio), 409 "O texto de responsabilidade mudou. Leia de novo antes de aprovar." No cartão
  "Publicidade médica (CFM)" do cliente, a C2 mostra a dica: "Quem decide os posts deste cliente deve ser
  o médico responsável ou o diretor técnico-médico. Confira em Pessoas da aprovação." É escolha do
  produto, não exigência literal da norma (linha 641).
- **CFM-D16a (novo, integração). Agência não decide post de cliente da área médica pela fila.**
  `decideFromPortal` serve o portal e a fila (`decide.ts:429`); a recusa vale só quando quem decide é da
  agência (`isAgency(ctx)`), nunca para o decisor do cliente no portal (revisão adversarial).
  `decideFromPortal`/fila e "Aprovar todos" do painel recusam (403 com mensagem) post de cliente `medical`:
  "Este cliente é da área médica: quem aprova é o decisor da clínica, que assume a responsabilidade pela
  divulgação. Reenvie o link ao decisor." A fila esconde o botão para esses posts. Cliente `unset` ou
  `non_medical`: paridade de hoje (A-D5).
- **CFM-D16b (novo, revisão adversarial). Na hora da decisão, cliente médico exige conferência do
  conteúdo pendente.** Um cliente `unset` ou `non_medical` pode virar `medical` com posts já aguardando
  decisão, enviados sem conferência. Por isso `applyDecision` (todos os canais) reconfere, com o post
  travado: cliente `medical` e decisão `approved` exigem conferência confirmada com o hash do conteúdo
  atual. Sem ela, 409 para o cliente: "Este post precisa de uma conferência da agência antes da
  aprovação. Avisamos a equipe." e aviso para quem tem `compliance.check`. Pedir ajuste e recusar seguem
  livres. Ao salvar a área como `medical`, a tela avisa antes: "{N} posts aguardando o cliente ainda não
  passaram pela conferência CFM. Eles só poderão ser aprovados depois dela."
- **CFM-D17. Lista de termos de risco editável pela agência**, em `settings` (chave
  `compliance.risk_terms`). Padrão: "garantido", "100%", "sem dor", "definitivo", "resultado definitivo",
  "o melhor", "sorteio", "brinde", "leve 2". "Consórcio" fica fora (não confirmado). Comparação sem acento e
  sem caixa, por palavra inteira.
- **CFM-D18. Só se cita número de artigo onde a verificação confirmou.** Em tela: "Res. CFM 2.336/2023",
  "art. 14" (antes e depois), "Código de Ética Médica, art. 75" e artigos da LGPD. Identificação e preço
  citam só a resolução. Referências numa constante única (`CFM_REFERENCES`).
- **CFM-D19. Retenção.** Termo e conferência ficam enquanto o cliente existir ou até exclusão manual do
  termo. Ficam fora da guarda configurável (decisão 5): ela só toca mídia de galeria (A.9).
- **CFM-D20. Repostagem de depoimento de paciente fica fora desta fase.** O bloqueio de paciente
  reconhecível vale para toda peça feita no sistema (pergunta 2 ao dono).

### C.3 Modelo de dados

Migration `drizzle/0020_cfm_autorizacoes.sql` (F0). Nada em 0000 a 0016 muda.

**`client_compliance_profiles`** (1 por cliente; linha ausente = `unset`)

| coluna | tipo | regra |
|---|---|---|
| id | bigint identity PK | |
| client_id | bigint not null **unique** → clients on delete cascade | |
| area | text not null default `'unset'` | enum `ComplianceArea` (`unset`, `medical`, `non_medical`) |
| identity_kind | text null | enum `ComplianceIdentityKind` (`physician`, `establishment`) |
| responsible_name | text null | ≤ 120 |
| crm_number | text null | ≤ 12, letras e dígitos |
| crm_state | text null | CHECK `client_compliance_profiles_uf_format_check`: `crm_state ~ '^[A-Z]{2}$'` |
| specialty | text null | ≤ 120 |
| rqe_number | text null | ≤ 12 |
| establishment_crm_number | text null | ≤ 20 |
| identification_placement | text not null default `'each_piece'` | enum `IdentificationPlacement` (`each_piece`, `profile_bio`) |
| bio_checked_at | timestamptz null | |
| bio_checked_by | bigint null → users set null | índice |
| created_by | bigint null → users set null | índice |
| created_at, updated_at | timestamptz | |

**`post_compliance_checks`** (conferência; confirmada é imutável)

| coluna | tipo | regra |
|---|---|---|
| id, ulid | | ulid único |
| client_id | → clients cascade | índice |
| post_id | → posts cascade | índice `(post_id, created_at)` |
| post_version | integer not null | CHECK `post_compliance_checks_version_check` (≥ 1) |
| status | text not null | enum `ComplianceCheckStatus` (`draft`, `confirmed`) |
| content_sha256 | text not null | hash da CFM-D7 |
| identification_placement | text not null | enum (foto do momento) |
| answers | jsonb not null | schema v1 |
| detected_terms | jsonb not null default `'[]'` | termos achados na confirmação |
| media_snapshot | jsonb not null default `'[]'` | `[{mediaUlid, patientPresence, consentUlids}]`, sem nomes |
| confirmed_by | bigint null → users set null | índice |
| confirmed_by_name | text null | foto do nome |
| confirmed_at | timestamptz null | CHECK `post_compliance_checks_confirmed_pair_check`: `(status='confirmed') = (confirmed_at is not null and confirmed_by_name is not null)` |
| created_by | → users set null | índice |
| created_at, updated_at | | |

- Índice único parcial `post_compliance_checks_one_draft_unique` em `(post_id)` where `status = 'draft'`.
- Gatilho `post_compliance_checks_frozen` (B.3).
- `answers` v1 (Zod em `src/shared/schemas/compliance.ts`): `{ v: 1, identification: { confirmed: boolean },
  patient: 'none'|'anonymized'|'recognizable'|null, beforeAfter: { present: boolean|null, educational?:
  boolean, indicationsAndComplications?: boolean, unedited?: boolean, stockSourceCited?: boolean }, price: {
  present: boolean|null, clearConditions?: boolean, noBundlesOrPrizes?: boolean }, artTextChecked: boolean,
  riskTerms: Array<{ term: string, justification: string }> }`.

**`image_consents`** (termo)

| coluna | tipo | regra |
|---|---|---|
| id, ulid | | |
| client_id | → clients cascade | índices `(client_id, created_at)`, `(client_id, revoked_at)` |
| subject_kind | text not null | enum `ImageSubjectKind` (`patient`, `staff`, `other`) |
| subject_name_encrypted | text not null | AES-256-GCM |
| subject_is_minor | boolean not null default false | |
| guardian_name_encrypted | text null | CHECK `image_consents_minor_guardian_check`: `not subject_is_minor or guardian_name_encrypted is not null` |
| purpose | text not null | 5 a 500 |
| channels | jsonb not null | CHECK `image_consents_channels_array_check`: `jsonb_typeof(channels)='array' and jsonb_array_length(channels) > 0`; valores do enum `ConsentChannel` (`instagram`, `facebook`, `site`, `paid_ads`, `print`, `other`) no Zod |
| signed_on | date (string AAAA-MM-DD) not null | |
| valid_until | date (string) null | CHECK `image_consents_valid_range_check`: nulo ou ≥ `signed_on` |
| file_path, file_mime, file_size (bigint), file_sha256 | null | CHECK `image_consents_file_set_check`: os quatro nulos ou os quatro preenchidos |
| revoked_at | timestamptz null | |
| revoked_by | → users set null | índice |
| revocation_note | text null | ≤ 500 |
| expiry_warned_at, expired_processed_at | timestamptz null | internas (rotina) |
| created_by | → users set null | índice |
| created_at, updated_at | | |

**`image_consent_media`** (termo ↔ mídia): id; client_id → clients cascade (índice); image_consent_id →
image_consents cascade; media_asset_id → media_assets cascade (índice); created_by → users set null
(índice); created_at. Único `image_consent_media_consent_media_unique` em `(image_consent_id,
media_asset_id)`. Gatilho `image_consent_media_same_client` (B.3).

**`image_consent_post_takedowns`** (post publicado retirado à mão): id; client_id → clients cascade
(índice); image_consent_id → image_consents cascade; post_id → posts cascade (índice); acknowledged_by →
users set null (índice); acknowledged_by_name text not null; acknowledged_at timestamptz not null; note
text null ≤ 500. Único `(image_consent_id, post_id)`.

**`media_assets`** (colunas só do webapp): `patient_presence` text not null default `'unknown'`, enum
`PatientPresence`; `patient_presence_set_by` (→ users set null, índice); `patient_presence_set_at`
timestamptz null; índice `media_assets_client_patient_idx` em `(client_id, patient_presence)`.

**`approvals`**: `declaration_text` text null (CFM-D16).

**Configuração da agência**: `settings` chave `compliance.risk_terms` (client_id nulo), valor `string[]`.
Sem linha, vale `DEFAULT_RISK_TERMS`.

**Ordem das travas** (A.8): `posts → post_compliance_checks → media_assets → image_consents →
image_consent_media → image_consent_post_takedowns`.

### C.4 Casos de uso e policies

Todos: `(ctx, input)`, Zod com `parseInput`, policy antes de ler o resto, uma transação, auditoria por
`auditWebappChange` com `properties.client_id`, lista por `tenantScope`, acesso por ULID sem escopo e **403
pela policy**. Nenhum nome de pessoa em auditoria, log, notificação, e-mail ou job.

**Policies novas** (F0, em `src/server/authz/policies/`):
- `clientCompliancePolicy`: `viewAny`/`view` = agência que alcança o cliente; `create`/`update`/`delete`/
  `checkBio` = `clients.update` no cliente.
- `postCompliancePolicy`: `view` = `posts.view` e agência; `fill` = `posts.update` no cliente; `confirm` =
  `compliance.check` no cliente; `create`/`update`/`delete` mapeadas para `fill`/`confirm`/nunca.
- `imageConsentPolicy`: `viewAny` = `consents.view` global e agência; `view`/`viewFile` = `consents.view` no
  cliente e agência; `create` = `consents.manage` global; `update`/`link`/`revoke`/`delete`/
  `acknowledgeTakedown` = `consents.manage` no cliente.
- `mediaAssetPolicy` ganha `classifyPatient` (`media.upload` no cliente, com a área da origem, e
  `isAgency()`) e `lowerPatientFlag` (`consents.manage` no cliente, agência).
- Registro: `WEBAPP_POLICIES_BY_TABLE` += `client_compliance_profiles`, `post_compliance_checks`,
  `image_consents`; `WEBAPP_TABLES_WITHOUT_POLICY` += `image_consent_media` e `image_consent_post_takedowns`
  (A.7).

**Módulo `src/server/modules/compliance/` (C2)**
- `getClientComplianceProfile(ctx, clientUlid)` → cadastro, texto de identificação, pendências.
- `saveClientComplianceProfile(ctx, { clientUlid, area, identityKind, responsibleName, crmNumber, crmState,
  specialty, rqeNumber, establishmentCrmNumber, identificationPlacement })` → `clientCompliancePolicy.update`;
  trava o cliente (`FOR KEY SHARE`, não arquivado) e o perfil (`FOR UPDATE`); upsert; auditoria.
- `confirmBioIdentification(ctx, { clientUlid })` → `checkBio`; exige `medical` + `profile_bio`.
- `getPostCompliance(ctx, postUlid, now)` → `postCompliancePolicy.view`; perfil, avaliação
  (`evaluateCompliance`), rascunho, última confirmada, mídias com marcação e situação dos termos (nomes só
  com `consents.view`), termos achados e `contentSha256`. Sem rascunho e com o post ligado a um tema da
  pauta, pré-preenche `patient` e `price.present` a partir de `involves_patient` e `mentions_price`
  (A.10, item 13).
- `saveComplianceDraft(ctx, { postUlid, answers, expectedContentSha256 })` → `fill`; hash diferente → 409 "O
  post mudou enquanto você conferia. Confira de novo."
- `confirmComplianceCheck(ctx, { postUlid, answers, expectedContentSha256, submit, expectedStatus }, now)` →
  `confirm` (e `postPolicy.requestApproval` se `submit`); trava post → mídias (`FOR SHARE`) → termos (`FOR
  SHARE`); avalia; bloqueio → `ValidationError` campo `compliance`, `details.blockers`; "Sem paciente" marca
  as `unknown` como `none`; grava a confirmada; com `submit`, chama `submitLockedPost` na mesma transação e
  esvazia a `MailOutbox` depois do commit.
- `assertComplianceReady(tx, ctx, post, now)` → chamado em `submitLockedPost` logo depois de
  `approvalRoute` (`submit.ts:148`) quando `route.kind === 'client'`, **depois** da checagem de pauta
  obrigatória (A.10, item 26). Procura a confirmada com o hash e a escolha de identificação atuais; reavalia
  o que é estruturado. Falha → `ValidationError` código `compliance_required`, "Falta concluir a conferência
  CFM antes de enviar para aprovação.", `details.blockers`. `unset`: o termo de imagem trava (CFM-D3 vale
  para todo cliente) e o resto só avisa. `non_medical`: só o termo (trava).
- `computeApprovalReadiness` (`approval-readiness.ts:48`) ganha `compliance: ComplianceSummary | null`, sem
  mudar `blockers`.
- `saveRiskTerms(ctx, { terms })` → `settingPolicy.update`; até 100 termos de 2 a 60 caracteres, sem
  repetidos; `restoreDefaultRiskTerms(ctx)`.
- Declaração (CFM-D16) e recusa da agência (CFM-D16a) em `approvals/actions/decide.ts` e `approvals/queue.ts`;
  a reconferência da CFM-D16b fica em `applyDecision` (todos os canais), com o post já travado.

**Módulo `src/server/modules/consents/` (C1)**
- `listClientConsents(ctx, { clientUlid, status })` e `getImageConsent(ctx, consentUlid)` → `view`;
  situação calculada: `valid`, `incomplete`, `expired`, `revoked`. `countClientConsents` para o link da C2.
- `createImageConsent(ctx, {...}, now)` → `create` + alcance; cliente não arquivado; `signedOn` não futuro no
  fuso do cliente; cifra nomes.
- `updateImageConsent(ctx, {...})` → `update`; 409 se em uso: "Esta autorização já está em uso. Para mudar,
  revogue e cadastre outra."
- Arquivo: alvo `image_consent` em `ATTACHMENT_TARGETS`; autoriza antes de ler o corpo; recusa termo
  revogado ou em uso com arquivo; 10 MB; tipo pelo conteúdo; caminho
  `clients/<id>/autorizacoes/<ulid do termo>/<ulid do envio>.<ext>`; arquivo anterior sai depois do commit.
- `linkConsentMedia(ctx, { consentUlid, mediaUlids })` (até 50) → `link`; trava mídias (por id) → termo;
  mesmo cliente; `unknown` vira `anonymized`; `none` → "Esta mídia está marcada sem paciente. Mude a
  marcação antes de ligar a autorização."
- `unlinkConsentMedia(ctx, { consentUlid, mediaUlid })` → `link`; trava posts que usam a mídia → mídia →
  termo; aplica `withdrawPostsForMedia`.
- `revokeImageConsent(ctx, { consentUlid, note }, now)` → `revoke`; lê os posts afetados sem trava, trava os
  posts (por id), depois o termo; relê os vínculos (post novo: refaz sozinho até 3 vezes; só então 409
  "A autorização ganhou uso novo enquanto você revogava. Toque em Revogar de novo."); `withdrawPostsForMedia`;
  notificação e e-mail para quem tem `consents.manage` no cliente e o módulo `conteudo`.
- `deleteImageConsent(ctx, { consentUlid, confirmation: 'excluir' })` → `delete`; mesmo fluxo; apaga a linha
  (cascata); arquivo sai depois do commit; auditoria só com contagens.
- `acknowledgeTakedown(ctx, { consentUlid, postUlid, note })`.
- `setMediaPatientPresence(ctx, { mediaUlid, presence, expectedPresence, origin })` → `classifyPatient`
  (área pela origem: Biblioteca ou conferência); baixar, inclusive `unknown` → `none`, exige
  `lowerPatientFlag` (403: "Só quem cuida das autorizações de imagem pode tirar a marcação de paciente.
  Escolha Anonimizado ou Reconhecível, ou peça a essa pessoa."); tela velha → 409; subir para `recognizable`
  (cliente médico) ou `anonymized` sem termo válido → `withdrawPostsForMedia`.
- `withdrawPostsForMedia(tx, ctx, posts, reason)` (interno, posts travados): revisão interna, aguardando
  cliente, aprovado e agendado → `transitionPost(..., Draft, { approvalStatus: Pending, approvedVersion: null })`
  + revoga links; publicado → lista de retirada; "Publicando" (só com Instagram) → alerta.
- `runConsentCheck(now)` (rotina; X2 agenda) e funções para a X1 (`consents/lgpd.ts`, `consents/restore.ts`).

**Regras puras:** `compliance.ts` (`complianceContentKey`, `evaluateCompliance`, `identificationText`,
`COMPLIANCE_MESSAGES`, `CFM_REFERENCES`) e `risk-terms.ts` (`normalizeForMatch`, `detectRiskTerms` com a
regra de "especialista", `DEFAULT_RISK_TERMS`) na C2; `consents.ts` (`consentStatus`,
`mediaConsentCoverage`) na C1.

### C.5 Telas e textos

Celular primeiro (390 px sem rolagem lateral; alvos de 44 px), pt-BR.

**Cliente** — `/painel/clientes/[ulid]` (C2): cartão "Publicidade médica (CFM)" ao lado de "Configuração de
aprovação".
- `medical`: tipo, responsável, CRM/UF, especialidade, RQE, onde vai a identificação, "Bio conferida em
  03/01/2027 por Ana" e o texto pronto com "Copiar".
- `unset`: "Este cliente ainda não diz se é da área médica. Defina para ligar a conferência CFM antes do
  envio para aprovação." [Definir]
- `non_medical`: "Conferência CFM desligada: cliente fora da área médica. A autorização de imagem continua
  valendo."
- Link "Autorizações de imagem (N)" para quem tem `consents.view`.
- Edição em `/painel/clientes/[ulid]/editar#cfm`. Cadastro novo pergunta a área.

**Conferência do post** — `/painel/posts/[ulid]/conferencia` (C2; uma pergunta por bloco):
1. "Identificação do médico" — "Em cada peça": "A peça traz nome, CRM com a palavra MÉDICO e, se citar
   especialidade, o RQE." Mostra o texto pronto e o aviso "A legenda não cita o CRM 12345. Se a
   identificação está na arte, confirme." — "Na bio": mostra a conferência da bio.
2. "Paciente na peça" — "Não aparece paciente" / "Aparece sem identificação (rosto, tatuagem, cicatriz, voz,
   nome e legenda conferidos)" / "Aparece e pode ser reconhecido". Lista as mídias com marcação e termo.
3. "Antes e depois" — sim/não; com sim, quatro caixas.
4. "Preço ou promoção" — sim/não; com sim, "Condições claras e verdadeiras" e "Sem venda casada, brinde,
   sorteio ou premiação".
5. "Termos de atenção" — cada termo achado com "Por que não promete resultado" (mín. 10 caracteres) e a
   caixa "Conferi o texto da arte: não promete resultado nem é sensacionalista."
- Rodapé: "Salvar respostas" e, com `compliance.check`, "Confirmar e enviar para aprovação" (ou "Confirmar
  conferência").
- Links fixos "Ler a resolução e o manual da Codame".
- Mensagens:
  - "Esta peça mostra paciente que pode ser reconhecido. O Código de Ética Médica (art. 75) não permite isso
    em publicidade, nem com autorização. Troque a mídia por uma sem identificação."
  - "A mídia {arquivo} tem paciente e não tem autorização de imagem válida. Ligue a autorização na
    Biblioteca ou troque a mídia."
  - "A autorização ligada a {arquivo} vence em {data}, antes da data do post ({data}). Atualize a
    autorização ou mude a data."
  - "Marque se {arquivo} tem paciente. Abra a mídia e escolha uma opção."
  - "Falta o CRM do responsável no cadastro do cliente. Complete em Clientes › {cliente} › Publicidade
    médica."
  - "A identificação deste cliente fica na bio, e ninguém conferiu a bio ainda. Confira e marque em
    Clientes › {cliente} › Publicidade médica."
  - "O conteúdo mudou depois da conferência (legenda, mídia ou tipo). Confira de novo."
  - "Achamos “garantido” na legenda. Promessa de resultado é vedada (Res. CFM 2.336/2023). Tire o termo ou
    explique por que ele não promete resultado."
  - "A legenda diz “especialista”, mas o cliente não tem RQE cadastrado. Sem RQE não se anuncia
    especialidade. Tire a palavra ou cadastre o RQE."
  - "Você pode preencher as respostas, mas quem confirma é um gestor. Avise o gestor deste cliente."

**Composer** (C2): para cliente da área médica, o botão vira "Conferir e enviar": salva e leva à
conferência.

**Página do post** (C2): bloco "Conferência CFM" acima de "Aprovação": "Conferida por Ana em 03/01 10:12
(versão 3)" / "Pendente: o conteúdo mudou desde a conferência" / "Não exigida: cliente fora da área médica"
/ "Defina a área do cliente". Botão "Fazer conferência". "Conferências anteriores". Alerta em post publicado
com termo revogado: "A autorização de imagem deste post foi revogada em {data}. Tire o post do Instagram à
mão e marque “Já retirei do ar”."

**Fila da agência** (C2, CFM-D16a): post de cliente da área médica sem o botão "Aprovar"; texto "Quem
aprova é o decisor da clínica. Se ele não recebeu, toque em Reenviar link." (revisão adversarial: o
texto diz o próximo passo).

**Biblioteca** (C1): selo na grade ("Paciente", "Sem classificação" só em cliente médico); filtro "Paciente:
todas / sem classificação / com paciente / sem autorização válida"; detalhe com "Paciente na imagem" e
"Autorizações ligadas" (nomes só com `consents.view`), "Ligar autorização".

**Autorizações** (C1) — `/painel/clientes/[ulid]/autorizacoes`, `/nova`, `/[consentUlid]`.
- Vazio: "Nenhuma autorização de imagem cadastrada. Quando um post usar foto ou vídeo de paciente, cadastre
  aqui o termo assinado." [Cadastrar autorização]
- Incompleta: "Falta anexar o termo assinado. Sem o arquivo, a autorização não vale."
- Revogar: "Revogar esta autorização? {N} posts voltam para rascunho e {M} publicados vão para a lista de
  retirada à mão."
- Excluir: digitar "excluir"; "O termo e o arquivo saem de vez. Use quando a pessoa pedir a exclusão dos
  dados."
- Menor: "Pessoa menor de idade: informe o nome de quem assinou como responsável (LGPD, art. 14)."
- Arquivo inválido: "O arquivo não é PDF, JPEG, PNG ou WebP, ou passa de 10 MB. Envie o termo num desses
  formatos."
- **Celular (revisão adversarial):** o campo do termo tem `accept="application/pdf,image/jpeg,image/png,image/webp"`
  e oferece "Tirar foto do termo" (`capture` não forçado). O iPhone converte HEIC para JPEG ao enviar
  com essa lista; HEIC que chegar mesmo assim cai na mensagem acima. O nome original do arquivo é
  descartado: não vai para o banco, para o log nem para o `X-Filename` gravado; o arquivo fica só como
  `<ulid do envio>.<ext>` (o nome do termo costuma ter o nome do paciente). Na lista de autorizações em
  390 px, cada termo é um cartão (situação, validade, "Ver"), sem tabela larga.

**Configurações** (C2) — seção "Conferência CFM": termos, um por linha; "Restaurar lista padrão". Erro: "A
lista tem {n} termos; o limite é 100. Tire alguns e salve de novo."

**Portal e link mágico** (C2): bloco "Conferência da agência (publicidade médica)" com data e itens em valor
fixo; declaração da CFM-D16 acima de "Aprovar". Nada de nome, arquivo, justificativa ou termo técnico.

**Arquivo do termo** (C1) — `GET /api/autorizacoes/[ulid]/arquivo`: sessão (401) → agência → termo por ULID
sem escopo → `viewFile` (403) → cliente arquivado ou excluído (404) → arquivo ausente (404 "O arquivo deste
termo não foi encontrado. Envie de novo na página da autorização."). `Content-Disposition: attachment;
filename="autorizacao-<ulid>.<ext>"`, `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`. Cada
download gera auditoria `file_downloaded`.

### C.6 Rotinas e jobs

- **`conferir-autorizacoes`** (job `run-consent-check`, fila `default`, 09:23 UTC; função na C1, agenda na
  X2), `systemContext()`: (1) termo que vence em até 15 dias (fuso do cliente) com mídia em post
  aguardando, aprovado ou agendado → notificação e e-mail ("Uma autorização de imagem de {cliente} vence em
  {data}; {n} posts dependem dela"), grava `expiry_warned_at`; (2) `valid_until` antes de hoje e
  `expired_processed_at` nulo → trava posts → termo → `withdrawPostsForMedia`, notificação, grava
  `expired_processed_at`. Uma transação por termo, lotes de 50, idempotente pelas duas colunas, resultado só
  com contagens, batimento e linha na Saúde.
- **Notificações** (F0): `ImageConsentRevoked`, `ImageConsentExpiring`, `ImageConsentExpired`; `data` com
  `client_ulid`, `consent_ulid` e contagens. E-mails em `consent-definitions.ts` (C1), sem nome de pessoa.

### C.7 Efeitos em LGPD, guarda, importador, Saúde e inventários

- **Exportação (X1):** `cfm_perfil.json`, `cfm_conferencias.json`, `autorizacoes_imagem.json` (nomes
  decifrados; sem `file_path` nem colunas `_encrypted`), `autorizacoes_midias.json`,
  `autorizacoes_retiradas.json` e a pasta `autorizacoes/<ulid>.<ext>`; termos só com `consents.view` de
  quem exporta (senão o `LEIA-ME.txt` explica); `patient_presence` em `midias.json`;
  `EXPORT_OMITTED_BY_TABLE` com as colunas internas.
- **Exclusão do cliente (X1):** cascata pelo `client_id`; `CLIENT_ROWS_LOCK_ORDER` revisto (Parte B.6, X1);
  arquivos saem com `clients/<id>/`; notificações por `consent_ulid`; auditoria por `ImageConsent`,
  `PostComplianceCheck`, `ClientComplianceProfile`. Corridas: exclusão × revogação, exclusão × conferência.
- **Exclusão de um termo** (pedido do titular): `deleteImageConsent`.
- **Logger (F0):** `SENSITIVE_KEYS` += `subject_name`, `guardian_name`.
- **Guarda (X1):** `RevokedAccess` + `imageConsents?` (revogados, desligados ou excluídos depois do ponto) e
  `mediaPatientFlags?` (`ULID:marcação`, só as que subiram); o `after-restore` revoga e exclui de novo e
  devolve a marcação mais restrita; os dois em `WEBAPP_ONLY_REVOKED_KINDS`.
- **Importador (F0):** as cinco tabelas em `WEBAPP_ONLY_TABLES`; `media_assets.patient_presence`, `_set_by`,
  `_set_at` e `approvals.declaration_text` em `WEBAPP_ONLY_COLUMNS`. Voltar ao Laravel perde conferências e
  termos (DEPLOY).
- **Saúde (X2):** linha "Autorizações de imagem (diária)".
- **Inventários (F0):** `EXPECTED_TABLES` +5; `ENUM_COLUMNS` +7; `INTEGRITY_CHECKS` +7 (cada um com teste de
  violação); `IMMUTABLE_TRIGGERS` += `post_compliance_checks_frozen`; teste do gatilho de mesmo cliente;
  `policy-coverage` +3 com policy e +2 sem; `MorphType` +3; `WEBAPP_AUDITABLE_ATTRIBUTES` (perfil: todas as
  colunas; termo: `subject_kind`, `subject_is_minor`, `channels`, `signed_on`, `valid_until`, `revoked_at`,
  se tem arquivo, **nunca** nome ou finalidade; conferência: `status`, `post_version`, `confirmed_at`).
- **Papel de runtime (F0):** `APPEND_ONLY_TABLES` (B.2).

### C.8 Testes a escrever

**Unit:** `detectRiskTerms` (acento e caixa, palavra inteira, "100%", "resultado definitivo" × "definitivo",
"NÃO ESPECIALISTA", "especialista" só sem RQE, lista vazia) e `evaluateCompliance` (matriz da CFM-D8;
reconhecível trava mesmo com termo; `non_medical` só termo; `unset` só aviso; contradição "Sem paciente"
com mídia marcada) e `complianceContentKey` (estável com chaves em outra ordem e NFC/NFD; muda com legenda
e mídia; não muda com data) na C2; `consentStatus` e cobertura (último dia no fuso do cliente, revogado,
sem arquivo, dois termos com um revogado) na C1; Zod (UF, CRM, menor sem responsável, `signedOn` futuro,
NUL/bidi, lista de termos acima de 100); matriz padrão (nenhum papel de cliente com `consents.*` ou
`compliance.check`, P1).

**Integração (Postgres e Redis reais):**
- C2: envio de post de cliente médico sem conferência → `compliance_required`; com conferência do hash
  atual → envia; legenda muda → exige de novo; só data muda → vale; composer recusado não grava nada;
  `confirmComplianceCheck` com `submit` abre pedido e manda e-mail depois do commit; paciente reconhecível
  trava em todos os canais; termo vence antes de `scheduled_at` → trava; declaração gravada em
  `approvals.declaration_text` só para cliente médico; fila da agência recusa decidir post de cliente
  médico (CFM-D16a) e aceita os outros; pré-preenchimento pela pauta.
- C2: mídia `anonymized` sem termo trava o envio também em cliente `non_medical` (pelo
  `assertComplianceReady`).
- C1: cobertura de termos por mídia (`mediaConsentCoverage` com dados reais); revogação: aguardando, aprovado e agendado voltam a rascunho
  com links revogados; decisão depois disso → "não está aguardando decisão"; publicado entra na lista de
  retirada; corridas revogação × envio (as duas ordens), revogação × decisão, desligar × envio; tenancy e
  segurança (termo de outro cliente → 403; criador → 403 no detalhe e no arquivo; usuário do portal → 403 no
  arquivo; criador não baixa marcação; ligação entre clientes recusada pelo caso de uso e pelo gatilho);
  arquivo (cabeçalhos, nome sem dado de paciente, auditoria do download, MIME falso → 415, acima de 10 MB →
  413, termo revogado não aceita arquivo); nome nunca em log, job, notificação, e-mail ou `activity_log`;
  rotina (aviso uma vez, vencimento uma vez com duas execuções, cliente excluído no meio).
- C2: corridas conferência × edição (409), duas confirmações simultâneas, rascunho único; `client_admin` não
  confirma.
- F0: cada CHECK violado por SQL; gatilho congela a confirmada; papel de runtime não apaga conferência nem
  altera retirada.
- X1: exportação com e sem `consents.view`; exclusão apaga linhas e arquivos; ordem de travas; guarda.
- Portal (C2): resumo sem nome nem justificativa.

**E2E (celular 390 e desktop):** `autorizacoes.spec.ts` (C1: cadastrar termo com PDF, ligar mídia, revogar →
post volta a rascunho e aviso; publicado → "Já retirei do ar"; criador vê só a situação; download);
`conferencia-cfm.spec.ts` (C2: cadastro médico → "Conferir e enviar" → "garantido" exige justificativa →
mídia sem classificação → paciente sem termo trava → liga termo → confirma e envia → portal com resumo sem
nome → decisor aprova com a declaração; fila da agência sem "Aprovar"). Overflow em 320 e 390, foco depois
de erro, contraste dos selos nos dois temas.

### C.9 Documentação a atualizar (X3, a partir das notas)

ARQUITETURA §40 (nova: onde fica, modelo, travas, CFM-D1 a CFM-D20 e CFM-D16a, testes), §35, §30, §32, §29,
§6. MANUAL §21 (nova), §2, §4, §5, §6, §9, §15, §16. PRODUTO (andamento dos itens "Checklist CFM" e
"Autorização de uso de imagem"). PENDENCIAS (conferir art. 4º, 5º, 6º e 9º e o manual da Codame; lista de
médicos por clínica; repostagem; leitura do texto da arte; marca "não editar" em antes e depois; bloqueio
para equipe e figurantes identificáveis; clínica odontológica; pedido de material com termo).
PESQUISA-CAMPO (pergunta 8: "escolha por cliente; padrão: em cada peça", pela R). DEPLOY (backup tem termos
com dado de saúde; voltar ao Laravel perde conferências e termos).

### C.10 Arquivos

Lista autoritativa nas trilhas F0 (schema, 0020, policies, inventários), C1 e C2 (Parte B.6). Mudaram de
trilha: `lgpd/{erase,export,export-rows}.ts`, `shared/rules/restore-guard.ts`,
`publishing/restore-guard.ts` (X1); `jobs/queues.ts`, agendadores, `worker/main.ts`, `system/*` (X2);
`schema/*`, `runtime-role.ts`, `logger.ts`, `audit/webapp.ts`, `policies/index.ts`, `media-asset.ts` (F0);
`webapp-permission.ts` (P1).

### C.11 Riscos

- Números de artigo: só o art. 75 do CEM e o art. 14 da Res. 2.336 foram confirmados (CFM-D18, PENDENCIAS).
- O detector de termos erra para os dois lados e não lê a arte; por isso a caixa "Conferi o texto da arte".
- Atrito: em cliente médico, toda mídia de post precisa de marcação; "Sem paciente" marca de uma vez.
- Clientes antigos ficam `unset` e sem trava até alguém definir a área; o cartão e o aviso cobram isso.
- Backup em `tar` guarda o arquivo do termo legível (como as outras mídias).
- CFM-D16a muda o costume de aprovar pela fila em cliente médico (pergunta 3 ao dono).

---

## Frente V — Revisão de vídeo (comentário no segundo, entregas V1/V2/V3, contador de rodadas)

> **Ajustes da integração**
> 1. Módulos (V-D1 revisto): não existe "Conteúdo e aprovação". Player, comentários com tempo e "Marcar
>    como feito" ficam em `conteudo`; entregas, rodadas e "Não contar esta rodada" em `aprovacoes`; valor da
>    rodada extra com `commercial.view` (`comercial`); campo do cliente em `clientes` (A.4).
> 2. Migration `0019_revisao_video.sql`, gerada pela F0 (onda 2), com `ulid` gerado pelo importador e pelo
>    seed (F0). `approvalPolicy.manageRounds` também é da F0.
> 3. `commentByMagicLink` é um caso de uso só, desta trilha, e respeita o acesso do link da frente A
>    (A.10, itens 5 e 6): link `view` recusa; destinatário que virou "Acompanha" recusa; não consome uso.
> 4. O campo "Rodadas de ajuste por peça" (V-D6) é feito pela A3, no mesmo formulário de "Pauta
>    obrigatória"; esta trilha lê `client_settings.revision_rounds_limit`.
> 5. Trilha **V** na onda 4, depois da A1 (que mexe nos mesmos arquivos de aprovação).
> 6. Exportação das colunas novas: X1. A pergunta da frente vira padrão adotado (Parte F.4).

### V.1 Estado atual

**Comentários**
- `comments` (`src/server/db/schema/comments.ts:20-55`) guarda `post_version` (`:38`), `guest_name` e
  `guest_email` (`:31-32`), `resolved_at` e `resolved_by` (`:39-40`, sem uso no webapp). Não tem `ulid` nem
  marca de tempo; as telas usam `c${index}` como chave (`src/server/modules/posts/queries.ts:551`).
- Comentário avulso: `createPostComment(ctx, input)` (`src/server/modules/approvals/actions/comment.ts:34-64`):
  Zod `commentSchema` (`src/shared/schemas/approvals.ts:140-155`); `view` no post + `comments.create`;
  "interno" só com `comments.internal`.
- A nota da decisão também vira comentário (`decide.ts:137-148`).
- O link mágico **não tem comentário avulso** (`decideByMagicLink`, `decide.ts:297`).
- A conversa que o cliente vê sai de `visibleComments` (`src/server/modules/approvals/comments-view.ts:15`),
  que filtra `is_internal`.
- `commentPolicy` (`src/server/authz/policies/comment.ts:26-37`) já tem `resolve`, só para a agência (`:36`).

**Versões**
- `current_version` e `approved_version` (`src/server/db/schema/posts.ts:139-140`); histórico imutável em
  `post_versions` (`:203-221`), gravado por `recordPostVersion` (`persistence.ts:188`).
- A versão **sobe a cada edição do que o cliente vê** (`persistence.ts:397`) **e a cada reagendamento**
  (`reschedule-post.ts:121`). "Versão 7" não quer dizer "7ª entrega ao cliente".
- A página do post mostra "versão N" (`src/app/painel/posts/[ulid]/page.tsx:93`) e as 20 últimas versões
  (`:227-275`; `VERSIONS_PER_POST`, `src/shared/rules/posts.ts:187`).

**Aprovações**
- `approvals`: uma linha por pedido de uma versão (`schema/approvals.ts:15-57`), um pendente por versão
  (`:47-49`), sem `ulid`. O pedido nasce em `submitLockedPost` (`submit.ts:138`, insert em `:210-221`);
  reenviar a mesma versão reaproveita o pendente (`:180`); pedido de versão antiga continua `pending`.
- A decisão grava `approved_version` (`decide.ts:159`) e avisa a equipe (`:181-194`).

**Mídia de vídeo**
- O ffmpeg só gera o quadro de capa e lê `duration_ms` (`src/server/modules/media/jobs.ts:100-146`;
  `schema/media.ts:119`). Não há transcodificação.
- Agência e portal recebem a mídia por `/api/midia/<ulid>/original|preview|miniatura`, com policy e `Range`
  (`resolveMediaFile`, `media/delivery.ts:49-90`).
- `<video>` só existe na biblioteca (`media-grid.tsx:130-136`) e na prova da galeria
  (`photo-lightbox.tsx:250-258`). **Nenhuma tela de post toca vídeo hoje.**
- A mídia do link mágico é assinada só para `p|t`, nunca o original (`approvals/media.ts:40-48`,
  `:176-185`); a rota responde com `fileResponse`, que trata `Range` (`src/app/aprovar/midia/[token]/route.ts:28-40`).
- A CSP não bloqueia (`media-src` cai em `default-src 'self'`, `security-headers.ts:17-18`).

**Comercial**
- O contrato assinado expõe `revisionRoundsPerPiece` e `extraRoundCents` por `entitlementsFromTerms`
  (`contract-flow.ts:376-399`), só no bloco `monthly` dos termos (`contract-terms.ts:50-60`); leitura por
  `activeCommercialTermsOfClient` (`commercial/billing.ts:264`) e em lote (`:299`).
- Contrato de projeto só tem rodadas por item (`AcceptedItem.includedRevisionRounds`, `contract-terms.ts:134`).

**Cliente:** `client_settings` não tem campo de rodadas (`schema/clients.ts:71-87`).

**Importador e LGPD:** o importador copia `comments` (`import/tables.ts:848`) e `approvals` (`:794`); coluna só
do webapp fica no padrão (`:232`); a exportação leva os comentários do post (`lgpd/export.ts:235-268`).

**Pesquisa:** VID-01, VID-02, VID-03, VID-05, APROV-06, ORC-02 (`docs/PESQUISA-CAMPO.md`).

### V.2 Decisões

- **V-D1 — Módulos.** Ver o ajuste 1 e a Parte A.4. Motivo: o contador é parte da aprovação e o preço é dado
  comercial.
- **V-D2 — Marca de tempo opcional no comentário:** `timecode_ms` e a mídia a que se refere
  (`media_asset_id`). A tela mostra e aceita `m:ss` ou `h:mm:ss`; o clique vai ao segundo.
- **V-D3 — "V1, V2, V3" são entregas ao cliente, não versões internas.** O número V é **calculado na
  leitura**: posição da `post_version` entre os pedidos do post (`dense_rank` sobre `approvals.post_version`).
  Reenviar a mesma versão não cria V nova; pedido pendente de versão antiga conta como V ("substituída antes
  da decisão"); post sem aprovação ou só em revisão interna não tem V. Vale também para dados importados e
  não toca `submit.ts`.
- **V-D4 — Rótulos.** O histórico interno continua "versão N"; a versão enviada ganha "· enviada como V2". O
  cliente nunca vê o número interno.
- **V-D5 — O que é uma rodada.** Toda decisão do cliente que devolve a peça: "Ajustes solicitados" ou
  "Reprovado", por post, menos as rodadas tiradas da conta (V-D8). Aprovar não conta; retirada do fluxo por
  termo de imagem (CFM-D13) não conta. Vale para todo post com aprovação do cliente (foto, carrossel e
  vídeo). Contar a reprovação fecha o atalho de reprovar para escapar do limite.
- **V-D6 — De onde vem o limite, nesta ordem:** (1) contrato **assinado** vigente com
  `monthly.revisionRoundsPerPiece`; (2) `client_settings.revision_rounds_limit` (campo feito pela A3); (3)
  "sem limite combinado". Contrato de projeto cai no item 2. O limite é lido na hora; a tela diz a fonte
  ("pelo contrato 2026/015" ou "pelas configurações do cliente").
- **V-D7 — Passar do limite: aviso, nunca bloqueio.** A agência vê "Rodada extra"; com `commercial.view`, o
  valor (`extraRoundCents`). O cliente vê, perto de "Solicitar ajustes": "Os ajustes incluídos neste post já
  foram usados (2 de 2). Um novo pedido pode ser cobrado à parte, conforme o combinado com a agência." (com o
  valor quando o contrato tem). Sem conta a receber automática: lançamento à mão no Financeiro. O aviso de
  decisão da equipe (`decide.ts:181-194`) ganha: "3ª rodada; o combinado é 2."
- **V-D8 — "Não contar esta rodada".** Correção de erro da agência. Quem pode: `approvals.request` no cliente
  (`approvalPolicy.manageRounds`). Motivo de até 500 caracteres (nunca mostrado ao cliente), auditoria,
  pode ser desfeito. Rodada identificada por `postUlid` + número V.
- **V-D9 — Player.** `<video>` nativo com `controls`, `playsInline`, `preload="metadata"` (`"none"` no lote) e
  o preview como pôster; o arquivo é o original (o export leve que a equipe sobe). Um componente único
  (`VideoReviewPlayer`) para painel, portal e link. Botões "Voltar 5 s", "Avançar 5 s" e "Comentar neste
  momento". Tempo em texto visível ("0:12 de 0:45"); anúncio para leitor de tela só ao pausar ou saltar. Sem
  atalho de uma tecla (WCAG 2.1.4).
- **V-D10 — Clique no tempo.** O botão "0:12": troca para o vídeo daquela mídia (carrossel); põe
  `currentTime`; **pausa**; rola o player para a vista (sem animação com movimento reduzido); **leva o foco
  ao vídeo**; anuncia "Vídeo 1 em 0:12". Comentário de V anterior: no painel e no portal, o player troca para
  o vídeo daquela V; no link, "Este comentário é da V1. O vídeo da V1 não está neste link."
- **V-D11 — Vídeo no link mágico.** A mídia assinada ganha a variante `v`: serve `local_path` **só se o MIME
  for de vídeo** e a mídia for do post e da versão do link, com `Range`. Continua valendo "nunca o original
  de foto".
- **V-D12 — Comentário avulso pelo link mágico (`commentByMagicLink`, caso de uso único).**
  - Vale no link de um post e no de lote; o lote exige `expectedVersion`, como a decisão.
  - Só enquanto há pedido pendente da versão atual; depois da decisão, a conversa fica só para leitura.
  - **Acesso (A-D6):** link com `access = 'view'` → 403 "Este link é só para acompanhar. Se precisa opinar,
    peça à agência um link de revisão."; link com destinatário cujo papel efetivo atual é "Acompanha" → 403
    com o mesmo texto; `decide` e `comment` comentam.
  - O nome vem do destinatário; sem destinatário (link avulso), "Seu nome" é obrigatório.
  - Limites próprios: `magicLinkComment` (60 por hora por IP) e `magicLinkCommentPerLink` (100 por dia por
    link).
  - **Não consome uso do link** (`consumeLinkUse` conta aberturas).
  - Não manda e-mail a cada comentário (APROVACAO-059); "Solicitar ajustes" fecha a rodada e avisa a equipe.
  - A A3 estende para tema da pauta (`ideaUlid`).
- **V-D13 — Quem comenta com tempo.** A agência (interno ou não), o usuário do cliente no portal (papel
  diferente de "Acompanha", `postPolicy.comment`) e o visitante do link (V-D12). O interno nunca chega ao
  cliente. Foto pode ser citada sem tempo ("Foto 3"); marca de tempo só para vídeo.
- **V-D14 — "Feito" e "O que mudou nesta versão".** A agência marca um pedido do cliente como atendido
  (`resolved_at`, `resolved_by`, `commentPolicy.resolve`). Na entrega seguinte, o cliente vê "O que mudou na
  V2". Para isso, `comments` ganha `ulid`. Passo separável.
- **V-D15 — Comparação.** Sem duas Vs lado a lado na v1; seletor "Entrega: V3 (atual) / V2 / V1" no painel e
  no portal. Lado a lado vai para PENDENCIAS.

### V.3 Modelo de dados

Migration `drizzle/0019_revisao_video.sql` (F0).

**`comments`** (tabela do Laravel)

| Coluna | Tipo | Regra |
|---|---|---|
| `ulid` | `text` nulo | índice único parcial `comments_ulid_unique` em `(ulid) where ulid is not null`. O app preenche em todo insert (`createPostComment`, nota de `applyDecision`, `commentByMagicLink`, seed); o importador gera a partir de `created_at`. Linhas antigas ficam nulas e só não ganham "Feito". |
| `media_asset_id` | `bigint` nulo → `media_assets.id` `on delete set null` | índice `comments_media_asset_id_index`. Não segura o apagamento pela guarda das galerias (A.9). |
| `timecode_ms` | `integer` nulo | CHECK `comments_timecode_check`: `timecode_ms is null or timecode_ms between 0 and 10800000` (até 3 h). |

Sem CHECK que amarre tempo e mídia (o `set null` o violaria); o app garante o par. A tela mostra "vídeo
removido do post" quando a mídia some.

**`approvals`** (tabela do Laravel): `round_excluded_at timestamptz null`, `round_excluded_by bigint null →
users set null` (índice `approvals_round_excluded_by_index`), `round_excluded_reason text null` (até 500,
Zod). CHECK `approvals_round_excluded_check`: `(round_excluded_at is null) = (round_excluded_reason is null)
and (round_excluded_at is null or status in ('changes_requested','rejected'))`.

**`client_settings`** (tabela do Laravel): `revision_rounds_limit smallint` nulo; CHECK
`client_settings_revision_rounds_limit_check` entre 0 e `QUOTE_LIMITS.revisionRoundsMax`.

Nenhuma tabela nova; nenhum gatilho; os CHECKs também no schema Drizzle.

**Regras puras novas** (`src/shared/rules/video-review.ts`): `parseTimecode(text)` e `formatTimecode(ms)`
(aceita `12`, `0:12`, `1:05`, `1:02:03`; recusa `0:60`, negativo e controles); `deliveryLabels(approvalRows)`;
`deliveryOfVersion(labels, commentVersion)`; `revisionRounds(rows, limit)` → `{ used, limit, source,
isExtra, nextIsExtra, extraRoundCents }`; textos para o cliente no singular e no plural.

### V.4 Casos de uso e policies

1. **`createPostComment(ctx, input)`** (estende `comment.ts:34`): `commentSchema` ganha `mediaUlid?` e
   `timecode?`; a mídia precisa ser do post (atual ou de uma V entregue), senão 422; com tempo, vídeo e tempo
   ≤ `duration_ms + 1000` (sem duração, até 3 h); autorização `postPolicy.comment` (A1) e `comments.create`
   área `conteudo`; "interno" só com `comments.internal`; cliente arquivado → 404.
2. **`commentByMagicLink(token, input)`** (novo): contexto `clientRestrictedContext(link.clientId)`;
   `throttle` por IP e por link; `findLinkByToken`, `assertClientActive`, `magicLinkUnavailableReason`;
   acesso do link e papel atual do destinatário (V-D12); na transação, trava o post → pessoas (`FOR SHARE`) →
   link (A.8); exige pendente da versão atual (`findPendingApproval`); no lote, `expectedVersion`; insert com
   `user_id` nulo, `guest_name`, `guest_email = link.recipient_email`, `is_internal = false`, `post_version`
   atual, mídia e tempo; devolve a conversa. Post de outro cliente com link válido → 403.
3. **`setCommentDone(ctx, { postUlid, commentUlid, done })`** (novo): `commentPolicy.resolve`; só comentário
   não interno do cliente; grava ou limpa `resolved_*`; auditoria `Comment updated`.
4. **`setRevisionRoundCounted(ctx, { postUlid, delivery, counted, reason? })`** (novo,
   `approvals/actions/rounds.ts`): `approvalPolicy.manageRounds` (F0); trava o post e depois a linha de
   `approvals` daquela V; só "Ajustes solicitados" ou "Reprovado"; para não contar, exige motivo; auditoria
   `Approval updated`; duas marcações simultâneas gravam uma vez.

**Consultas:** `revisionLimitOfClient(db, clientId)` e `revisionLimitsOfClients`; `revisionSummaryOfPost` e
`revisionSummaries(db, postIds)` (sem N+1); `getPostDetail` (`posts/queries.ts:449`), `getPortalPost`
(`portal/queries.ts:307`) e `openMagicLinkPost` (`magic-link.ts:200`) ganham `videoUrl`, `durationMs`,
`mediaKey` na mídia; `ulid`, `timecodeMs`, `timecodeLabel`, `mediaKey`, `deliveryLabel`, `done` nos
comentários; `delivery` e `rounds` na view (a do cliente só com número e texto); `getPostApprovalPanel`
(`approvals/queries.ts:88`) ganha entregas e rodadas.

### V.5 Telas e textos

**Painel — `/painel/posts/[ulid]`:** player no lugar da grade (carrossel com abas "Vídeo 1", "Foto 2");
seletor "Entrega: V3 (atual) / V2 / V1" (com duas ou mais); conversa com "Momento do vídeo (m:ss)", "Usar o
momento atual", seletor de mídia, "V2 · Vídeo 1 · [0:12]", "Marcar como feito"; bloco "Rodadas de ajuste"
("1 de 2 usadas · pelo contrato 2026/015"; "3 de 2 — rodada extra (R$ 150,00 cada, pelo contrato)"; "Sem
limite combinado. Defina as rodadas no contrato ou em Clientes › {cliente} › Aprovação."); lista "Entregas"
com "Não contar esta rodada" (diálogo com motivo); histórico "versão 5 · enviada como V2".

**Fila — `/painel/aprovacoes`:** selo "Rodada 2 de 2" ou "Rodada extra".

**Portal — `/portal/posts/[ulid]` e `/portal/aprovacoes`:** player; "V2 — versão mais recente"; "O que mudou
nesta versão"; "Comentar neste momento" (sem o formulário para quem só acompanha); contador; comentários das
Vs anteriores com "Ver vídeo da V1". Nada técnico.

**Link — `/aprovar/[token]` e `/aprovar/lote/[token]`:** player na `MediaBlock`; "Comentar neste momento" (só
com acesso `decide` ou `comment`); "Quando terminar os comentários, toque em Solicitar ajustes para mandar
tudo à equipe." (só com `decide`); contador.

**Celular primeiro:** player no topo, altura máxima 60dvh, formulário logo abaixo; no desktop, player à
esquerda e conversa à direita; alvos de 44 px; nada vaza em 320 e 390 px.

**Estados vazios:** "Nenhum comentário neste vídeo. Pause no ponto que quer mudar e toque em Comentar neste
momento." / "Este post ainda não foi enviado ao cliente. A V1 nasce no primeiro envio para aprovação."

**Erros:** "Não entendi o momento do vídeo. Use minutos e segundos, como 0:12 ou 1:05." / "O vídeo tem 0:45.
Escolha um momento até 0:45." / "Marca de tempo só vale para vídeo. Tire o momento ou escolha o vídeo." /
"Esta mídia não faz parte deste post. Recarregue a página e escolha de novo." / "Este post já foi decidido.
Os comentários desta versão estão fechados; fale com a equipe se precisar." / "Muitos comentários em pouco
tempo. Espere alguns minutos e envie de novo; o que você escreveu continua no campo." / "Diga seu nome para
a equipe saber quem comentou." / "O vídeo não carregou. Confira a conexão e toque em Tentar de novo. Se a
página está aberta há mais de 2 horas, recarregue." / "O vídeo ainda está sendo preparado. Volte em alguns
minutos." / "Diga por que esta rodada não conta (até 500 caracteres)."

**Acessibilidade:** `aria-label` "Vídeo 1 de 2"; tempo visível; região viva só ao pausar ou saltar; "Comentar
neste momento" com nome fixo e o tempo em `aria-describedby`; botão de tempo "Ir para 0:12 do vídeo 1"; foco
no vídeo depois do salto; sem autoplay.

### V.6 Rotinas e jobs

Nenhuma rotina e nenhum job novo; sem transcodificação.

### V.7 Efeitos em LGPD, importador, guarda, Saúde e inventário

- **Exportação (X1):** o comentário leva `timecode_ms`, o ULID da mídia (nunca o id) e o `ulid` do
  comentário; a entrega leva `round_excluded_reason` (na lista de texto livre da F416, se ela cobre
  `approvals`).
- **Exclusão:** nada novo (cascata do cliente).
- **Importador (F0):** `WEBAPP_ONLY_COLUMNS` com as colunas novas; `finalize` em `comments` gera o `ulid`; as Vs
  dos dados importados saem pelo cálculo na leitura.
- **Guarda e Saúde:** nada. **Inventário:** sem modelo novo; CHECKs e índices no `schema.test` (F0).

### V.8 Testes a escrever

**Unit:** `parseTimecode`/`formatTimecode`; `deliveryLabels` (reenvio, pendente substituído, sem aprovação,
importados); `revisionRounds` (ajuste e reprovação contam; aprovação e retirada não; rodada tirada não;
contrato vence a configuração; sem nenhum, sem limite; `nextIsExtra`); payload `v` em `approvals/media.ts`;
textos.

**Integração:** comentário com tempo pelo painel e pelo portal (mídia de outro post 422; de outro cliente
403; foto com tempo 422; além da duração 422; sem duração até 3 h; "interno" do cliente ignorado; cliente
arquivado 404; quem só acompanha → 403); `commentByMagicLink` (válido; revogado 404; vencido 410; post
editado 410; depois da decisão 409; lote com versão diferente 409; nome obrigatório sem destinatário;
limites no Redis real; `used_count` não muda; link `view` 403; destinatário rebaixado a "Acompanha" 403;
tenancy 403); `resolveApprovalMedia` com `v` (vídeo 206 com `Range`; foto com `v` 404; mídia fora do post
410; link revogado 404); rodadas (somam; tirar e desfazer com auditoria; criador, usuário do cliente e gestor
de outro cliente 403; corrida de duas marcações; corrida entre marcar e decisão nova; contrato cancelado ou
sem assinatura não vale); "Feito" e "O que mudou"; **comentário interno com tempo nunca aparece no portal,
no link nem no e-mail**.

**E2E (celular 390 e desktop)** — `tests/e2e/revisao-video.spec.ts`: agência comenta em 0:12 e o clique deixa
`currentTime` perto de 12 com foco no vídeo; cliente pelo link comenta com tempo e "Solicitar ajustes", e a
agência vê "1 de 2"; revisor com link "Só para comentar" comenta e não vê "Aprovar"; portal com V2,
comentários da V1 e texto de rodada extra; só teclado; 320 e 390 px; MP4 curto gerado com ffmpeg no setup.

### V.9 Documentação a atualizar (X3)

ARQUITETURA §41 (nova, V-D1 a V-D15), notas em §7 (variante `v`), §10 (limites), §21 e §22, §30, §31. MANUAL
§22 (nova: "Comentar num ponto do vídeo", "Entregas V1/V2", "Rodadas de ajuste e Não contar esta rodada",
"Comentar pelo link", "suba o export leve do vídeo"), §9, §16. PRODUTO (Fase 5: "Revisão de vídeo").
PENDENCIAS (conta a receber pré-preenchida da rodada extra; Vs lado a lado; marcadores na barra; "Anexar
referência"; `.vtt`; "mudança de escopo"). DEPLOY: sem mudança.

### V.10 Arquivos

Lista autoritativa na trilha V (Parte B.6). Mudaram de trilha: migration e schema (F0); `import/tables.ts`,
`seed.ts` (F0); policy `manageRounds` (F0); `save-client-settings.ts` e a tela de configuração do cliente
(A3); `lgpd/export.ts` (X1).

### V.11 Riscos

- **Vídeo pesado no 4G:** até 100 MB, sem transcodificação; `preload="metadata"`, `Range` e a orientação no
  MANUAL. Um teste confere que o Safari do iOS recebe 206.
- **Prazo da URL assinada:** 2 h; a mensagem de erro manda recarregar.
- **Comentários antigos** ficam sem `ulid` e não ganham "Feito".

---

## Frente A — Pessoas da aprovação com papel, pauta aprovada e pedido de material

Escopo: papel de cada pessoa na aprovação, por cliente (decide, revisa, acompanha); pauta do mês aprovada
antes da produção; pedido de material ao cliente com checklist. O dono já decidiu: **qualquer decisor
aprova** (sem aprovação em sequência).

> **Ajustes da integração**
> 1. Migrations: `client_user.approval_role` e `approval_emails` entram na `0017_modulos_e_papeis.sql` (P1);
>    `approval_guests`, `approval_links.access`, `content_ideas`, `posts.content_idea_id`,
>    `client_settings.content_plan_required`, o CHECK de `comments.commentable_type`, `material_requests`,
>    `material_request_items` e `media_assets.material_request_item_id` entram na
>    `0018_aprovacao_pauta_pedidos.sql` (F0). Policies novas, enums, `MorphType`, `NotificationType` e os
>    grupos de e-mail vazios também na F0.
> 2. `RequestContext.approvalRoles`, `effectiveApprovalRole`, `postPolicy.decide` com papel e
>    `postPolicy.comment` (nova) já vêm da P1 (A.6).
> 3. **Pedido de material no módulo `briefings`** ("Briefings e pedidos" / "Pedidos"), com `briefs.manage`,
>    `briefs.view` e `briefs.create` no lugar de `approvals.request`, `media.view` e `media.upload`; envio de
>    arquivo pelo portal com `media.upload` área `briefings` (A.3, A.10 item 3). Mesmas pessoas.
> 4. O comentário pelo link (`commentByMagicLink`) é da trilha V, com o acesso desta frente (A-D6); a A3
>    estende para tema da pauta. O comentário pelo link **não consome uso** (A.10, item 6).
> 5. A-D27 é substituída pela Parte A.4 (mapa de módulos).
> 6. Agência decidindo pela fila (A-D5): paridade, exceto cliente da área médica (CFM-D16a, trilha C2).
> 7. Três trilhas: **A1** (pessoas da aprovação, onda 3), **A2** (pedidos de material, onda 3), **A3**
>    (pauta do mês, onda 6). A rotina `lembrar-pedidos` é agendada pela X2 (função na A2); exportação,
>    exclusão e guarda, pela X1 (funções nas pastas de cada trilha).
> 8. Perguntas: a 2 vira a pergunta 3 ao dono (Parte F.4); a 1 e a 3 viram padrão adotado.

### FA.1 Estado atual

**Quem aprova hoje**
- Uma decisão por versão do post; linha em `approvals`, com índice único parcial "um pendente por versão"
  (`src/server/db/schema/approvals.ts:15-57`; `:45-49`).
- A primeira decisão fecha o pedido; gravação condicional a `status = 'pending'` (`decide.ts:117-134`). Isso
  já é "qualquer decisor aprova".
- Aprovador = usuário do tipo cliente, ativo, com `client_user.role = client_admin` **no vínculo**
  (`approversOf`, `src/server/modules/approvals/records.ts:174-194`).
- O `client_viewer` não recebe e-mail nem push (`approvalEmailClientIds`, `records.ts:236-251`;
  `receivesPortalPush`, `:355-373`); vê e comenta no portal (`src/app/portal/aprovacoes/page.tsx:25-35`).
- `decide` na policy é `allows(ApprovalsDecide)` pelo papel **global** (`policies/post.ts:37`).
- Owner e admin também decidem pela fila, como no Laravel (`decide.ts:414-428`).
- `client_settings.min_approvals` existe, vale sempre 1 e nenhum fluxo usa (`schema/clients.ts:83`); a tela
  mostra "Aprovadores mínimos" (`src/app/painel/clientes/[ulid]/page.tsx:166`).

**Links mágicos**
- Um link por aprovador, com o e-mail dele (`submitLockedPost`, `submit.ts:246-269`). Sem aprovador, sai o
  **link avulso**, sem destinatário: quem abre decide e digita o nome (`submit.ts:270-280`; `decide.ts:360`).
- Link de lote: `issueBatchLink` (`approvals/links.ts:86-116`). Abrir já consome um uso (`magic-link.ts:291`).
- Revogação por e-mail: `revokeValidLinksOfEmail` (`links.ts:151-173`), chamada por
  `revokePublicLinksOfEmail` a partir de `client-membership.ts:142`, `change-user-role.ts:128` e
  `toggle-user-active.ts:130`.
- A reemissão recusa quem deixou de ser aprovador (`actions/links.ts:82-225`, `recipientStillApproves` em
  `:134-137`). O lembrete vai só para os aprovadores (`reminders.ts:149-165`).
- Comentário pelo portal: `createPostComment` (`actions/comment.ts:34-64`); comentário não notifica
  (APROVACAO-059).

**Contexto:** `RequestContext` traz papéis globais e clientes alcançados (`context.ts:22-28`); vínculos em
`linkedClientIds` (`tenancy.ts:38-46`).

**Precedente: galerias.** `gallery_reviewers` tem `user_id` opcional, nome, e-mail, telefone e papel
`decider`/`reviewer` (`schema/galleries.ts:202-256`).

**Briefings, campanhas e tarefas**
- `briefs` (`schema/briefs.ts:16-40`); `BriefStatus` é enum do Laravel com paridade testada
  (`tests/fixtures/laravel/enums.json:67`). O briefing nasce "Enviado" pelo cliente
  (`briefs/actions/save-brief.ts:30-62`, `:93-95`). No portal, "Solicitações" está "em breve"
  (`src/shared/navigation.ts:73`).
- `campaigns` (`schema/campaigns.ts:47-69`); o post aponta para a campanha (`posts.ts:52`).
- `tasks` é interna (`tasks.ts:19-58`); papel de cliente não tem `tasks.view`.
- Comentários polimórficos aceitam post e briefing (`schema/morph.ts`, `COMMENTABLE_TYPES`).

**Mídia e portal:** a biblioteca aceita jpeg, png, webp, gif, mp4 e mov (`src/shared/rules/media.ts:10-16`);
envio por `POST /api/midia/enviar` (`uploadMediaRequest`, `media/form-actions.ts:76`); o portal não tem
biblioteca (MIDIA-184; `media/access.ts:14-18`).

**ULID** é gerado na aplicação (`schema/_helpers.ts:37-41`): o desenho evita backfill de propósito.

### FA.2 Decisões

**Pessoas da aprovação (trilha A1)**

- **A-D1. Papel na aprovação é por pessoa e por cliente, separado do papel da conta.** Papéis `decider`
  (Decide), `reviewer` (Revisa) e `follower` (Acompanha). O papel da conta e os módulos dizem o que a pessoa
  faz no portal; o papel na aprovação, o que ela faz em cada pedido, com ou sem conta (APROV-07, APROV-14).
- **A-D2. Onde fica.** Pessoa **com conta**: `client_user.approval_role` e `approval_emails` (nulo = padrão
  derivado). Pessoa **sem conta**: tabela `approval_guests`. O vínculo já é "pessoa + cliente" e some com
  "Remover acesso"; sem sincronia, sem backfill, importador intacto.
- **A-D3. Papel efetivo, `effectiveApprovalRole`** (regra pura da P1). `client_admin`: vale `approval_role`;
  vazio = `decider`. `client_viewer`: vale `approval_role`, mas `decider` vira `reviewer`; vazio =
  `reviewer`. E-mail: vale `approval_emails`; vazio = recebe só o `client_admin`. Sem conta: da própria
  linha. **Com as colunas nulas, tudo fica como hoje.**
- **A-D4. O que cada papel vê, faz e recebe.**

  | | Decide | Revisa | Acompanha |
  |---|---|---|---|
  | Vê o post e a pauta (link ou portal) | sim | sim | sim |
  | Comenta | sim | sim | não |
  | Aprova, pede ajuste, reprova | sim | não | não |
  | E-mail com link, se "recebe e-mail" | link "decidir" | link "comentar" | link "só ver" |
  | Lembrete de prazo | sim | não | não |
  | Push no aparelho (com conta) | sim | não | não |

  Com conta, vale também o módulo `aprovacoes` (A.6). O acompanhante recebe aviso a cada envio, com link
  só de leitura.
- **A-D5. Quem decide.** Só o decisor do cliente; a primeira decisão fecha o pedido. `min_approvals`
  continua sem uso; a tela troca "Aprovadores mínimos" por "Qualquer decisor aprova". Owner e admin da
  agência continuam decidindo post pela fila (paridade), **exceto cliente da área médica (CFM-D16a)**.
- **A-D6. O link mágico ganha `access` (`decide`, `comment` ou `view`), gravado na emissão.** Links
  existentes e importados ficam `decide`. Na decisão, a regra é conferida de novo: link com destinatário →
  o papel efetivo atual do e-mail tem de ser `decider`; link avulso → vale o `access`. "Gerar link" ganha
  "Para decidir" (padrão) ou "Só para comentar".
- **A-D7. "E-mail avulso" é a pessoa sem conta cadastrada no cliente, com papel.** O link avulso sem
  destinatário continua e decide como hoje. E-mail obrigatório para pessoa sem conta; telefone opcional
  (botão do WhatsApp).
- **A-D8. Se o e-mail colide, a conta vence.** Cadastrar sem conta um e-mail que já tem acesso ao cliente:
  409. Se a conta aparecer depois, a leitura ignora a linha sem conta, e a tela pede para removê-la.
- **A-D9. Rebaixar papel ou remover pessoa sem conta revoga os links** daquele e-mail naquele cliente, na
  mesma transação (`revokeValidLinksOfEmail`). Subir o papel não emite link.
- **A-D10. Link e e-mail só para quem recebe e-mail.** Para o decisor sem e-mail, a agência usa "Gerar link
  para {pessoa}".
- **A-D11. Comentário do revisor.** Pelo portal (A1, `postPolicy.comment`) e pelo link (V,
  `commentByMagicLink`). Não é decisão e não notifica. A tela de decisão mostra "Comentários de revisores
  (N)" acima dos botões.
- **A-D12. Quem configura: só a agência**, com `clients.manage_team` no cliente, área `clientes` (owner,
  admin e gestor). O `client_admin` não muda o papel de colegas pelo portal.

**Pauta (trilha A3)**

- **A-D13. A pauta é o conjunto de itens do mês do cliente, na tabela `content_ideas`, sem tabela de
  "mês".** O mês é coluna (`AAAA-MM`, fuso do cliente); o estado da pauta é derivado. Não usa briefings
  (sentido inverso; `BriefStatus` tem paridade) nem campanhas (atravessam meses). Reaproveita `campaign_id`,
  `brief_id`, comentários polimórficos, o link de lote (`approval_links`, escopo `batch`) e a regra de
  decisão.
- **A-D14. Decisão por item:** "Aprovar", "Pedir ajuste" (nota obrigatória), "Descartar" (motivo
  obrigatório) e "Aprovar toda a pauta" (só os itens e versões que a tela mostrava). Só o decisor decide; a
  agência não decide pauta (APROV-12).
- **A-D15. Estados do item.** `draft` → `awaiting_client` ou `canceled`; `awaiting_client` → `approved`,
  `changes_requested`, `rejected`, `draft` (retirar) ou `canceled`; `changes_requested` e `rejected` →
  `draft` ou `canceled`; `approved` → `draft` ou `canceled`; `canceled` → `draft`. Editar item enviado ou
  decidido soma 1 em `version`, volta a `draft` e limpa a decisão; a decisão confere `expectedVersion` (409).
  "Em produção" é rótulo derivado (aprovado com post ligado).
- **A-D16. Onde o cliente decide:** no mesmo link de lote, `/aprovar/lote/<token>`, com a seção "Pauta de
  {mês}" no topo (APROV-10); no portal, seção "Pauta" em `/portal/aprovacoes` e histórico em `/portal/pauta`.
- **A-D17. Vínculo com os posts:** `posts.content_idea_id` (um item gera vários posts). "Criar post" só em
  item aprovado; o composer ganha "Tema da pauta". Exigir pauta aprovada é opcional por cliente
  (`client_settings.content_plan_required`, padrão desligado); ligado, o envio recusa post sem tema aprovado
  (checagem antes da conferência CFM, A.10 item 26).
- **A-D18. Prazo da pauta:** "Responder até" no envio (padrão hoje + 3 dias, 18:00 no fuso do cliente);
  lembrete 24 h antes, na rotina `lembrar-aprovacoes`; sem decisor, link de lote avulso.

**Pedido de material (trilha A2)**

- **A-D19. Tabelas `material_requests` e `material_request_items`.** Tarefas não servem (são internas).
- **A-D20. Tipos de item:** `media` (foto ou vídeo, vai para a biblioteca do cliente, na pasta do pedido) e
  `text` (resposta escrita: CRM/RQE, apresentação, link do Drive). PDF e vetor ficam para depois.
- **A-D21. Envio pelo portal** por pessoa com conta e `briefs.create` + `media.upload` (área `briefings`) no
  cliente (hoje, o `client_admin`). A agência pode "Registrar em nome do cliente" o que chegou pelo
  WhatsApp. Sem link sem login.
- **A-D22. O portal não vira biblioteca.** Pessoa do cliente só envia arquivo com `?pedido=<ULID do item>`
  (origem `pedido` à força); sem isso, 403 (MIDIA-184 mantido). O arquivo cai na pasta "Pedidos de
  material/{título}", criada no envio do pedido.
- **A-D23. Estados.** Pedido: `draft`, `open`, `completed`, `canceled`. Item: `pending`, `sent`,
  `unavailable` ("Não tenho isso", com nota), `accepted`, `dismissed`. O pedido conclui sozinho quando todo
  item obrigatório está `accepted` ou `dismissed`; a agência também pode "Concluir". "Para conferir", "Em
  andamento" e "Atrasado" são rótulos derivados.
- **A-D24. Prazo e lembretes.** Prazo é data (`AAAA-MM-DD`, fuso do cliente). Lembretes 2 dias antes, no dia
  e 2 dias depois, às 09:00 do cliente (`dueReminderStage`), para quem pode enviar no cliente e tem o módulo
  `briefings`.
- **A-D25. Aviso à agência.** Quando o cliente marca um item: notificação e push para quem criou o pedido e
  os gestores vinculados com `briefings`. E-mail só quando todos os obrigatórios foram enviados: "Pronto
  para conferir".
- **A-D26. Ligação opcional pedido ↔ tema da pauta (`content_idea_id`).** A pauta mostra "Material: 2 de 3
  recebidos" (A3). Não bloqueia post.

### FA.3 Modelo de dados

**`client_user` (0017, P1):** `approval_role text null` (enum `ApprovalRole`, CHECK
`client_user_approval_role_check`); `approval_emails boolean null`. Sem índice.

**`approval_guests` (0018, F0):**

| coluna | tipo e regra |
|---|---|
| `id` | bigint identity |
| `ulid` | text unique |
| `client_id` | bigint not null, FK `clients` on delete cascade |
| `name` | text not null, 1 a 80 (Zod, `cleanSingleLineText`) |
| `email` | text not null, minúsculas |
| `phone` | text null, só dígitos, 10 a 13 |
| `role` | text not null, enum `ApprovalRole` |
| `receives_email` | boolean not null default true |
| `created_by`, `removed_by` | FK `users` on delete set null |
| `removed_at` | timestamptz null |
| timestamps | — |

Índices: `approval_guests_client_email_active_unique` em `(client_id, lower(email)) where removed_at is null`;
`approval_guests_email_lower_index` em `lower(email)`; um por FK.

**`approval_links` (0018):** `access text not null default 'decide'`, enum `ApprovalLinkAccess` (`decide`,
`comment`, `view`), com CHECK.

**`content_ideas` (0018):**

| coluna | tipo e regra |
|---|---|
| `id`, `ulid` | — |
| `client_id` | FK cascade |
| `month` | text not null, `AAAA-MM` |
| `planned_date` | text null, `AAAA-MM-DD` |
| `title` | text not null, 1 a 120 |
| `objective` | text null, até 500 |
| `format` | text null, enum `PostType` |
| `notes` | text null, até 2000 |
| `involves_patient`, `mentions_price` | boolean not null default false; a C2 lê para pré-preencher |
| `campaign_id`, `brief_id` | FK set null |
| `position` | int not null default 0 |
| `status` | text not null default `draft`, enum `ContentIdeaStatus` |
| `version` | int not null default 1 |
| `sent_at`, `due_at`, `reminded_at` | timestamptz |
| `sent_by` | FK users set null |
| `decided_version` | int null |
| `decided_by` | FK users set null |
| `decided_by_name` | text |
| `decided_via` | text, enum `DecisionChannel` |
| `decided_at` | timestamptz |
| `decision_note` | text |
| `created_by` | FK |
| timestamps, `deleted_at` | — |

Índices: `(client_id, month, position)`; `(status, due_at)`; um por FK. CHECKs:
`content_ideas_month_format_check` (`month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'`);
`content_ideas_planned_date_check` (nulo, ou formato válido e `left(planned_date,7) = month`);
`content_ideas_decision_coherence_check` (status decidido ⇔ `decided_at` e `decided_version`);
`content_ideas_sent_check` (`awaiting_client` ⇒ `sent_at` e `due_at`).

**`posts` (0018):** `content_idea_id bigint null`, FK set null; índice `posts_content_idea_id_index`.

**`client_settings` (0018):** `content_plan_required boolean not null default false`.

**`comments` (0018):** `comments_commentable_type_check` aceita `content_idea`; `MorphType.ContentIdea` (só do
webapp, fora de `LARAVEL_MORPH_CLASSES`).

**`material_requests` (0018):**

| coluna | tipo e regra |
|---|---|
| `id`, `ulid` | — |
| `client_id` | FK cascade |
| `title` | text not null, 1 a 120 |
| `message` | text null, até 2000 |
| `due_on` | text null, `AAAA-MM-DD` |
| `status` | text not null default `draft`, enum `MaterialRequestStatus` |
| `content_idea_id` | FK set null |
| `folder_id` | FK `media_folders` set null |
| `reminder_stage` | smallint not null default 0 |
| `sent_at`, `completed_at`, `canceled_at` | timestamptz |
| `sent_by`, `created_by` | FK users set null |
| timestamps | — |

Índices: `(client_id, status)`; `(status, due_on)`; um por FK. CHECKs `material_requests_due_on_format_check`
e `material_requests_status_coherence_check` (`open` ⇒ `sent_at`; `completed` ⇒ `completed_at`; `canceled` ⇒
`canceled_at`).

**`material_request_items` (0018):**

| coluna | tipo e regra |
|---|---|
| `id`, `ulid` | — |
| `client_id` | FK cascade (tenancy e LGPD) |
| `request_id` | FK cascade |
| `position` | smallint |
| `label` | text not null, 1 a 120 |
| `hint` | text null, até 500 |
| `kind` | text not null, enum `MaterialItemKind` (`media`, `text`) |
| `required` | boolean not null default true |
| `status` | text not null default `pending`, enum `MaterialItemStatus` |
| `response_text` | text null, até 4000 |
| `client_note`, `agency_note` | text null, até 500 |
| `marked_by`, `reviewed_by` | FK users set null |
| `marked_at`, `reviewed_at` | timestamptz |
| timestamps | — |

Índices: `(request_id, position)`; `client_id`; FKs. CHECK `material_request_items_text_check`
(`response_text is null or kind = 'text'`). Limites (Zod e caso de uso): até 30 itens por pedido e 30
arquivos por item.

**`media_assets` (0018):** `material_request_item_id bigint null`, FK set null, índice. O arquivo fica na
biblioteca mesmo se o pedido sumir.

**Enums novos** (só do webapp): `ApprovalRole` (P1), `ApprovalLinkAccess`, `ContentIdeaStatus`,
`MaterialRequestStatus`, `MaterialItemKind`, `MaterialItemStatus` (F0).

**`NotificationType` novos (F0):** `ContentPlanAwaiting`, `ContentPlanDecided`, `MaterialRequested`,
`MaterialItemMarked`, `MaterialRequestReady`; `data` sempre com `client_ulid`.

**Gatilhos:** nenhum.

**Mesmo cliente (revisão adversarial):** sem gatilho, cada caso de uso resolve por ULID e filtra pelo
`client_id` do registro, como `resolveCampaign` (`src/server/modules/posts/actions/save-post.ts:127`):
`content_ideas.campaign_id` e `brief_id`; `material_requests.content_idea_id` e `folder_id`;
`posts.content_idea_id`; `media_assets.material_request_item_id`. Referência de outro cliente → 422 "Escolha
um item deste cliente." e nada gravado. Um teste de tenancy por referência (A2 e A3).

### FA.4 Casos de uso e policies

Forma de sempre: `(ctx, input: unknown)`; `parseInput` com texto limpo; carga por ULID sem escopo e **403 pela
policy**; listas com `tenantScope`; transação; e-mail pelo `MailOutbox` depois do commit, com `clientUlid`.

**Contexto e policies**
- `RequestContext.approvalRoles` (P1): montado em `linkedClientIds` com `role` e `approval_role`; vazio para
  agência, sistema e `clientRestrictedContext`.
- `postPolicy.decide` (P1): `allows(approvals.decide, clientId, 'aprovacoes')` e (agência ou
  `approvalRoles.get(clientId) === 'decider'`). `postPolicy.comment` (P1): `allows(comments.create, clientId,
  'conteudo')` e (agência ou papel diferente de `follower`).
- Policies novas (F0), com as 5 ações básicas, em `WEBAPP_POLICIES_BY_TABLE`:
  - `approvalGuestPolicy`: agência com `clients.manage_team` (área `clientes`) no cliente.
  - `contentIdeaPolicy`: `view` = `posts.view` (o cliente não vê rascunho); `create`/`update` = agência com
    `posts.create`; `delete` = só `draft` ou `canceled`; extras `send` (`approvals.request`), `decide`
    (cliente decisor, `approvals.decide` área `aprovacoes`) e `createPost` (agência com `posts.create`).
  - `materialRequestPolicy`: `view` = `briefs.view` (o cliente não vê rascunho); `create`/`update`/`delete` e
    extras `send`/`review` = agência com `briefs.manage`; extra `mark` = cliente com `briefs.create` e pedido
    `open`.
  - `materialRequestItemPolicy`: segue a do pedido; extra `upload` = `mark` e `media.upload` área
    `briefings`.

**Ordem das travas** (A.8): decisão: post → pessoas (`FOR SHARE`) → link (`FOR UPDATE`) → pedido; remoção ou
rebaixamento: pessoa (`FOR UPDATE`) → links; pauta: item `FOR UPDATE` (criar post trava o item `FOR SHARE`;
apagar tema com post ligado trava os posts antes); pedido de material: pedido → itens → mídia.

**Pessoas da aprovação (A1)** — `src/server/modules/approvals/people.ts` e `actions/people.ts`
- `approvalPeopleOf(clientId, db, { forLinks })` troca `approversOf`: devolve `{ kind, userId|null,
  guestId|null, ulid, name, email, role, receivesEmail, hasApprovalsModule }`, com a conta vencendo a pessoa
  sem conta de mesmo e-mail; filtra pessoas com conta sem o módulo `aprovacoes` para envio e lembrete (P-D14,
  `moduleGrantedSql`); com `forLinks`, trava `FOR SHARE` as linhas de `client_user`, `users` e
  `approval_guests`.
- `setMemberApprovalRole(ctx, { clientUlid, userUlid, role | 'default', receivesEmail | 'default' })`: trava o
  `client_user`; teto do A-D3 (viewer pedindo `decider` vira erro no campo); se rebaixou,
  `revokeValidLinksOfEmail({ clientIds: [client] })`; evento `approval_role_changed` em `activity_log`.
- `saveApprovalGuest(ctx, { clientUlid, guestUlid?, name, email, phone?, role, receivesEmail })`: trava
  consultiva `approval-guests:<clientId>`; 409 para e-mail de pessoa sem conta ativa ou de conta vinculada;
  trocar o e-mail ou rebaixar revoga os links; auditoria.
- `removeApprovalGuest(ctx, { guestUlid })`: `removed_at`, `removed_by`, revoga os links, audita.
- Para a X1: `exportApprovalPeopleRows`, `collectApprovalPeopleRevocations`, `reapplyApprovalPeopleRevocations`.

**Mudanças em casos de uso existentes (A1)**
- `submitLockedPost` (`submit.ts:246-280`): por pessoa com `receivesEmail` (e módulo, se tiver conta), link
  com o `access` do papel e e-mail próprio (`notifyApprovalRequested`, `notifyReviewRequested`,
  `notifyFollowUp`); `withoutApprover` passa a significar "sem decisor".
- `remindOne` (`reminders.ts:149-165`): só decisores com e-mail.
- `reissueApprovalLink` (`actions/links.ts:82-225`): o link novo sai com o acesso **atual**; quem saiu continua
  recebendo 409; "Gerar link para {pessoa}" usa o mesmo caminho.
- `decideByMagicLink` (`decide.ts:297-385`): 403 quando `access` é diferente de `decide` ou o e-mail não é
  mais decisor; nada é gravado.
- `decideFromPortal` e `approveAllPending`: policy nova; conferem de novo o papel com `FOR SHARE`.
- `createPostComment` (`comment.ts:34-64`): `postPolicy.comment`.
- `openMagicLinkPost/Batch` (`magic-link.ts:200`, `:272`): devolvem o `access`.
- Filtro de módulo (P-D14) em `records.ts:174`, `:201`, `:236`, `:261`, `:355`, `:380` e `queue.ts:272`.

**Pauta (A3)** — `src/server/modules/content-plan/`
- `saveIdea`, `reorderIdeas`, `cancelIdea`, `deleteIdea` (editar não rascunho soma `version`, volta a `draft`,
  limpa a decisão; auditados).
- `sendContentPlan(ctx, { clientUlid, month, itemUlids?, dueAt? })`: `send`; trava os `draft` e os põe em
  `awaiting_client`; um link de lote por pessoa, com o acesso do papel, ou avulso sem decisor; e-mail
  `content-plan-requested`.
- `withdrawIdea`: `awaiting_client` → `draft`.
- `decideIdeaByMagicLink(token, { ideaUlid, decision, note, name, expectedVersion })` e
  `decideIdeaFromPortal(ctx, …)`: regras e mensagens de `applyDecision`; item do cliente do link (senão 404);
  versão diferente 409; e-mail agrupado à equipe (`content-plan-decided`).
- `approveWholePlan(ctx|token, { clientUlid, month, items: 'ulid:versão'[] })`: um item por transação.
- `createPostFromIdea(ctx, { ideaUlid })`: só item aprovado; rascunho com `content_idea_id`, `campaign_id` e
  `type`.
- `saveIdeaFromBrief(ctx, { briefUlid, month })`: "Levar para a pauta".
- O composer aceita `contentIdeaUlid` só de item aprovado do mesmo cliente; `approval-readiness.ts` ganha o
  bloqueio `contentPlanRequired`.
- `commentByMagicLink` (V) estendido para `ideaUlid`; comentário de tema pelo portal com `postPolicy.comment`.
- Configuração do cliente: `saveClientSettings` ganha `contentPlanRequired` e `revisionRoundsLimit` (V-D6).
- Para a X1: `content-plan/lgpd.ts` (`exportContentPlanRows`).

**Pedido de material (A2)** — `src/server/modules/material-requests/`
- `saveMaterialRequest` (rascunho, com itens); `sendMaterialRequest` (cria a pasta, `draft` → `open`, e-mail
  `material-requested`); `cancelMaterialRequest`; `completeMaterialRequest`.
- `reviewMaterialItem(ctx, { itemUlid, outcome: accept|redo|dismiss, note })` ("Pedir de novo" volta a
  `pending` com `agency_note`).
- `markMaterialItem(ctx, { itemUlid, outcome: sent|unavailable, text?, note? })`: `sent` com item `media`
  exige arquivo; com `text`, o texto; item `accepted` → 409.
- `attachUploadToMaterialItem(ctx, { itemUlid, asset })`: chamado por `uploadMediaRequest` com `?pedido=`;
  trava o item; limite de 30 arquivos.
- `removeMaterialFile(ctx, { mediaUlid })`: quem enviou remove enquanto o item não foi aceito e a mídia não
  está em post. Revisão adversarial, a regra completa: `materialRequestItemPolicy.removeFile` exige
  `media.uploaded_by = ctx.user.id` (ou agência com `media.delete`), item em `pending` ou `sent`
  (nunca `accepted`) e pedido não cancelado. Na transação, trava item → mídia (A.8) e confere que a
  mídia não está em `post_media` (post não excluído), `gallery_items` (`media_asset_id` ou
  `final_media_asset_id`) nem `image_consent_media`; se estiver, 409 "Este arquivo já está em uso pela
  agência. Peça à agência para tirá-lo." O apagamento usa o núcleo extraído de `deleteMediaAsset` (apaga do disco só depois do commit), nunca
  um `DELETE` próprio. Usuário do cliente nunca apaga mídia que outra pessoa enviou (o portal não
  ganha `media.delete`).
- **Limites do portal (revisão adversarial):** além dos 30 arquivos por item, no máximo 200 arquivos
  e 5 GB por pedido, e 50 arquivos por pessoa por hora (`RATE_LIMITS.materialUpload`). Passou do
  limite: 413/429 com "Este pedido já recebeu o máximo de arquivos. Fale com a agência se precisar
  mandar mais." O disco cheio já tem tratamento (S2, `upload-stream`).
- `registerOnBehalf`: a agência envia e marca.
- `remindMaterialRequests(now)` (rotina; X2 agenda) e `exportMaterialRequestRows` (X1).

### FA.5 Telas e textos

Celular primeiro. No portal, nada técnico (nem token, nem "link mágico").

**Página do cliente (A1)** — seção "Pessoas da aprovação", que substitui "Aprovadores mínimos":
- cada linha: nome; "Com conta" ou "Sem conta"; papel (Decide, Revisa, Acompanha); "Recebe e-mail: Sim/Não";
  "Mudar papel" e "Remover" (só sem conta); com conta e sem o módulo Aprovações: "Sem o módulo Aprovações:
  não recebe pedidos nem decide pelo portal."
- botão "Adicionar pessoa sem conta"; faixa "Qualquer decisor aprova. A primeira decisão vale para todos."
- vazia: "Ninguém decide pelos posts deste cliente ainda. Convide alguém do cliente para o portal ou adicione
  uma pessoa sem conta."; sem decisor: "Sem decisor: os pedidos saem com link avulso, para você mandar pelo
  WhatsApp."
- erros: "Esta pessoa só vê o portal, então não pode decidir. Mude o acesso dela para Aprovador e depois
  volte aqui."; "Já existe uma pessoa com este e-mail neste cliente. Mude o papel dela na lista em vez de
  cadastrar de novo."; "Este e-mail já tem acesso ao portal deste cliente. Mude o papel da pessoa na lista."

**Configuração de aprovação do cliente (A3):** "Rodadas de ajuste por peça" (vazio = sem limite; com contrato
assinado, "O contrato assinado define 2 rodadas; este campo vale só sem contrato.") e "Exigir pauta aprovada
antes do envio".

**Página do post (A1):** cada link mostra "Decide", "Só comenta" ou "Só vê"; "Gerar link" pergunta "Para
decidir" ou "Só para comentar".

**Pauta (A3):** `/painel/pauta` (filtro de cliente e mês; "Em montagem", "Aguardando o cliente", "Com
ajustes", "Aprovada"); `/painel/pauta/[cliente]/[mes]` (cartões; "Novo tema"; "Subir" e "Descer"; "Enviar
pauta para o cliente" com "Responder até"; comentários; "Criar post"; "Pedir material"). Vazio: "Nenhum tema
na pauta de {mês}. Crie o primeiro tema ou leve um briefing do cliente para a pauta." Erros: "Não há temas em
rascunho neste mês. Crie um tema ou volte um tema para rascunho antes de enviar."; "Este tema ainda não foi
aprovado pelo cliente. Envie a pauta e espere a resposta para criar o post."; "Este cliente aprova a pauta
antes da produção. Escolha um tema aprovado em Tema da pauta." Composer: "Tema da pauta". Briefing: "Levar
para a pauta".

**Pedidos de material (A2):** `/painel/pedidos` (Abertos, Para conferir, Atrasados, Concluídos, Todos);
`/painel/pedidos/novo`; `/painel/pedidos/[ulid]` (checklist com miniaturas; "Aceitar", "Pedir de novo",
"Dispensar", "Registrar em nome do cliente", "Concluir", "Cancelar"). Vazio: "Nenhum pedido de material
aberto. Use Novo pedido para pedir fotos, logo ou textos ao cliente."

**Painel inicial (A3):** bloco "Esperando o cliente" (pautas aguardando e pedidos atrasados), só com os
módulos de quem vê.

**Portal — aprovações:** seção "Pauta de {mês}" no topo (A3) com "Aprovar", "Pedir ajuste", "Descartar" e
"Aprovar toda a pauta". Revisor (A1): só "Comentar"; faixa "Você revisa este cliente: comente o que achar.
Quem decide: {nomes}." Acompanhante (A1): só leitura; faixa "Você acompanha este cliente. Não precisa fazer
nada."; erro ao comentar: "Você acompanha este cliente e não comenta. Se precisa opinar, peça à agência para
mudar seu papel para Revisa." Erro de versão (A3): "A agência mudou este tema depois que você abriu a página.
Veja a versão nova e decida de novo."

**Portal — pauta (A3):** `/portal/pauta` e `/portal/pauta/[mes]`. Vazio: "Nada da pauta esperando você.
Quando a agência enviar os temas do mês, eles aparecem aqui."

**Portal — pedidos (A2):** `/portal/pedidos` e `/portal/pedidos/[ulid]`; topo "Faltam 2 de 5 · até sex,
10/01"; por item "Enviar fotos" (o `MediaUploader` com `pedido`), campo de texto, "Marcar como enviado" e
"Não tenho isso". Vazio: "Nenhum pedido de material agora. Quando a agência pedir fotos ou textos, eles
aparecem aqui." Erros: "Envie pelo menos um arquivo antes de marcar como enviado. Se não tem o material,
toque em Não tenho isso."; "A agência já conferiu este item. Para trocar o arquivo, fale com a agência.";
"Este pedido foi cancelado pela agência e não recebe mais envios. Se ainda quer mandar o material, fale com
a agência." (revisão adversarial: faltava o próximo passo); "Este item já tem 30 arquivos, o máximo.
Remova algum antes de enviar outro."; sem pedido: "Pelo portal, os arquivos entram por um pedido de
material. Abra Pedidos e escolha o item."; remover arquivo em uso: "Este arquivo já está em uso pela
agência. Peça à agência para tirá-lo." No celular (390 px), cada item é um cartão com os botões em
coluna, alvos de 44 px; "Enviar fotos" abre a galeria ou a câmera do aparelho; o progresso do envio
fica no próprio cartão e o envio que cair por falta de sinal diz "O envio parou por falta de conexão.
Os arquivos que já subiram estão salvos. Toque em Enviar fotos para mandar o resto."

**Menu e "Seu painel":** `PORTAL_NAV` e `AGENCY_NAV` ganham "Pedidos" (A2, depois de Biblioteca na agência);
`AGENCY_NAV` ganha "Pauta" depois de Calendário (A3); "Seu painel" ganha "Pauta esperando você" e "Pedidos
abertos" (A3). Cada item segue o módulo (`briefings` para Pedidos; `conteudo` para Pauta; A.1).

**Link mágico (A1, com o comentário da V):** `decide`: como hoje, mais "Comentar sem decidir"; `comment`: só
comentário, faixa "Você foi convidado a revisar. Comente o que achar; quem decide é a clínica."; `view`: só
leitura, faixa "Para acompanhar. Você não precisa fazer nada." Decisão sem permissão: "Este link é para
revisar: você pode comentar, mas a decisão é de quem aprova pela clínica." / "Este link é só para
acompanhar. Se precisa opinar, peça à agência um link de revisão."

### FA.6 Rotinas e jobs

- **`lembrar-aprovacoes`** (de hora em hora) ganha `remindPendingIdeas` (A3): itens `awaiting_client` sem
  `reminded_at` e com `due_at` na janela de 24 h; por cliente e mês, uma transação; reivindica com `UPDATE …
  SET reminded_at = now WHERE reminded_at IS NULL RETURNING`; reemite o link de lote só para decisores com
  e-mail; e-mail `content-plan-reminder`; pula com a lista da guarda pendente ou ilegível; resultado com
  contagens.
- **`lembrar-pedidos`** (novo; função `remindMaterialRequests` na A2, agenda na X2; job
  `remind-material-requests`; de hora em hora no minuto 40, `40 * * * *`): pedidos `open` com `due_on`;
  estágios −2, 0 e +2 às 09:00 no fuso do cliente; e-mail `material-reminder` com o link do portal (sem
  token); em `withoutClientText`; fora de `INSTAGRAM_ROUTINES`. Revisão adversarial, três ajustes:
  - `dueAt` = 23:59:59 do `due_on` no fuso do cliente (com 00:00, o estágio "no dia" às 09:00 já estaria
    depois do prazo e `dueReminderStage` devolveria nulo, `reminders.ts:93`);
  - `catchUpDays: 1`; rodar de hora em hora cobre os fusos do Brasil (UTC−2 a UTC−5);
  - reivindica com `UPDATE … SET reminder_stage = n WHERE id = $1 AND reminder_stage < n RETURNING`
    (`dueReminderStage` pula estágios: com 0 enviado, pode devolver o 2; `= n-1` nunca casaria).
- Miniaturas pelo job de derivados existente. Rodar duas vezes não manda dois e-mails.

### FA.7 Efeitos em LGPD, guarda, importador, Saúde e inventários

- **Exportação (X1):** `pessoas_da_aprovacao.json` (inclui removidas), `pauta.json`,
  `pedidos_de_material.json` (itens dentro), comentários de `content_idea`; colunas novas de `client_user`.
- **Exclusão (X1):** cascata pelo cliente; `CLIENT_ROWS_LOCK_ORDER` da Parte B.6 (X1); notificações com
  `client_ulid`.
- **Guarda (X1):** `RevokedAccess` + `approvalGuests` (removidas depois do ponto) e `approvalRoleChanges`
  (`ULID da pessoa:ULID do cliente:papel no ponto:papel atual`, do `approval_role_changed`); o
  `after-restore` reaplica remoção e rebaixamento; links da pauta já são `approval_links`;
  `currentDatabaseIsEmpty` olha as quatro tabelas novas.
- **Importador (P1 e F0):** `WEBAPP_ONLY_TABLES` + 4; `WEBAPP_ONLY_COLUMNS` + `client_user.approval_role`,
  `approval_emails`, `approval_links.access`, `posts.content_idea_id`, `client_settings.content_plan_required`,
  `media_assets.material_request_item_id`. Os padrões reproduzem o comportamento de hoje.
- **Saúde (X2):** `lembrar-pedidos` na lista das rotinas.
- **Inventários (F0):** `policy-coverage` +4 tabelas com policy; `ENUM_COLUMNS` +9 (F0 +8:
  `approval_guests.role`, `approval_links.access`, `content_ideas.status`, `content_ideas.format`,
  `content_ideas.decided_via`, `material_requests.status`, `material_request_items.kind` e `status`; P1 +1:
  `client_user.approval_role`); `INTEGRITY_CHECKS` +7 com teste de violação (revisão adversarial: eram
  "+6", mas a FA.3 lista 4 de `content_ideas`, 2 de `material_requests` e 1 de `material_request_items`);
  rotina classificada (X2); papel de runtime (GRANT em bloco).
- **Pessoas da aprovação removidas (revisão adversarial):** a remoção é lógica (`removed_at`); nome,
  e-mail e telefone ficam até a exclusão do cliente, porque provam quem decidiu (`decided_by_name` nas
  aprovações). Vai para PENDENCIAS (X3): "apagar os dados de contato de pessoa da aprovação removida a
  pedido dela, mantendo só o nome nas decisões".

### FA.8 Testes a escrever

**Unit:** `effectiveApprovalRole` (P1); `linkAccessFor(role)` (A1); transições de `ContentIdeaStatus`,
`planStatusOf`, prazo padrão da pauta com horário de verão (A3); `materialRequestStatusOf`, estágios do
lembrete (A2); Zod de todos os formulários (NUL, marcas de direção, tamanhos).

**Integração (Postgres e Redis reais):**
- A1: base sem nenhuma linha nova (`client_admin` decide e recebe e-mail; `client_viewer` comenta sem link e
  sem e-mail); link `comment` não decide (403, nada gravado); link `view` não decide; rebaixar decisor revoga
  os links (link velho 410) e, em corrida com a decisão, não há `40P01`; remover pessoa sem conta revoga;
  e-mail repetido 409; conta criada depois vence a pessoa sem conta; dois decisores ao mesmo tempo, uma
  decisão; "Aprovar todos" de quem acompanha não aprova nada; owner e admin continuam decidindo pela fila
  (cliente não médico); decisor sem módulo Aprovações não recebe e-mail nem push.
- A3: enviar, decidir pelo lote e pelo portal, versão velha 409; item de outro cliente pelo link 404 e pelo
  portal 403; criar post de item não aprovado recusado; `content_plan_required` bloqueia o envio; lembrete
  uma vez só, com duas execuções em paralelo; comentário de tema pelo link e pelo portal.
- A2: envio com `?pedido=` cai na pasta certa; item de outro cliente 403; `client_viewer` 403 ao marcar;
  envio pelo portal sem `pedido` 403; 31º arquivo recusado; "Enviado" sem arquivo recusado; item aceito 409;
  pedido cancelado recusado; conclusão automática; estágios do lembrete com reivindicação concorrente.
- X1: exportação com as tabelas novas; exclusão em corrida com decisão da pauta e com envio de material; guarda
  da pessoa sem conta removida depois do ponto.
- F0: os sete CHECKs violados por SQL (revisão adversarial: eram "seis").

**E2E (celular 390 e desktop):** `aprovadores-papel.spec.ts` (A1: cadastrar pessoa sem conta e mudar papéis;
revisor comenta pelo portal; decisor vê "Comentários de revisores" e aprova; acompanhante só vê);
`pauta.spec.ts` (A3: montar, enviar, aprovar pelo celular no lote e no portal, criar post do tema);
`pedidos-material.spec.ts` (A2: criar, cliente envia fotos e texto no portal a 390 px e marca, agência aceita e
conclui). Foco e região viva nos retornos; sem rolagem horizontal a 320 e 390; contraste dos rótulos; título
da aba no 403/404.

### FA.9 Documentação a atualizar (X3)

ARQUITETURA §42 (nova: A-D1 a A-D26) e ajustes em §5 (contexto com `approvalRoles`), §21 (acesso do link;
ordem post → pessoas → link → pedido), §22, §29, §30, §32; a parte de papéis no contexto também na §39.
MANUAL §4 ("Pessoas da aprovação"), §9, §16, §23 (nova: "Pauta do mês", "Pedidos de material"), §6, §8.
PRODUTO (itens da Fase 5). PENDENCIAS ("Depois": link sem login para material; PDF e vetor; resumo diário
para acompanhantes; pauta no calendário do portal e chips no calendário da agência; diretor técnico
obrigatório como decisor de post institucional; aprovação em sequência descartada). PESQUISA-CAMPO (pergunta
7, pela R). DEPLOY (rotina `lembrar-pedidos`; nenhuma variável nova).

### FA.10 Arquivos

Lista autoritativa nas trilhas P1 (colunas de `client_user`, contexto, regra do papel, `postPolicy`), F0
(migration 0018, schema, enums, policies, e-mails vazios), A1, A2 e A3 (Parte B.6). Mudaram de trilha:
`context.ts`, `tenancy.ts`, `policies/post.ts` (P1); `schema/*`, `policies/index.ts`, `audit/webapp.ts` (F0);
`actions/comment.ts` no comentário pelo link (V); `lgpd/*`, `restore-guard*` (X1); `jobs/schedulers.ts`,
`worker/processors.ts` (X2).

### FA.11 Riscos

- O link de lote tem 50 usos e abrir conta um uso; com pauta e posts no mesmo link, pode esgotar mais cedo.
  Comentar não consome; "Aprovar toda a pauta" conta 1 uso; a reemissão resolve.
- Volume de e-mail: o acompanhante recebe um aviso por post enviado (resumo diário em PENDENCIAS).
- Apagar tema com post ligado sobe o `lock_version` do post (B.3); a A3 trava os posts antes.

---

## Frente D — CNPJ como padrão, Simples Nacional, banco Sicoob e registro das respostas (decisões 7 e 8)

> **Ajustes da integração**
> 1. Prefixo das decisões: **D-D** (o desenho usava P-D, que colide com a frente P).
> 2. Três trilhas: **R** (registro das respostas nos documentos, onda 1), **D1** (Simples Nacional e
>    Sicoob, onda 3) e **D2** (CNPJ como padrão, onda 4, depois da G1, que mexe em `actions/quotes.ts`,
>    `contract-terms.ts` e `quote-editor.tsx`).
> 3. O enum `FinanceTaxRegime` é criado pela F0 (onda 2), com os outros enums; a D1 só o usa.
> 4. A linha "Pessoa jurídica · CNPJ …" na página do cliente é ligada pela X2, com os campos que a D2 faz
>    `getClientDetail` devolver. "Dados para copiar" da NFS-e fica na D1 (dona de `finance/pages.ts`).
> 5. As perguntas da frente não são decisões do dono: viram "Dados que faltam e dependências externas"
>    (Parte F.4).

### D.1 Estado atual

**CPF/CNPJ (regra única)**
- `src/shared/rules/br-document.ts:43-150`: `normalizeBrDocument`, `isValidCpf`, `isValidCnpj` (aceita CNPJ
  com letras, IN RFB 2.229/2024), `formatBrDocument`, `parseBrDocument(text, expected?)`; mensagens em
  `BR_DOCUMENT_MESSAGES` (`:21-26`); "guardado normalizado, formatado na apresentação" (`:17-18`).
- `src/shared/enums/br-document-kind.ts:8-22`: `cpf`/`cnpj` e `personLabel()`.
- Não existe máscara de digitação. Quatro campos que aceitam CNPJ usam `inputMode="numeric"`
  (`client-form.tsx:120`, `quote-editor.tsx:704`, `reported-acceptance-form.tsx:138`): no celular, o teclado
  não digita as letras do CNPJ novo. Só o CNPJ da agência usa `inputMode: 'text'` (`settings-form.tsx:111`).

**Onde o sistema pede documento**
- **Cadastro de cliente:** "CNPJ ou CPF (opcional)" (`client-form.tsx:115-122`); o schema só limita a 32
  caracteres e **não valida** (`src/shared/schemas/clients.ts:18,67-70`); gravado como digitado
  (`create-client.ts:47`, `update-client.ts:36`); o detalhe mostra o valor cru
  (`src/app/painel/clientes/[ulid]/page.tsx:234-235`). Dados do Laravel podem ter qualquer formato.
- **Conversão de contato:** grava o documento **formatado** (`convert-lead.ts:143`); busca de duplicado
  normaliza no SQL (`:50-58`).
- **Contato (lead):** validado e normalizado (`src/shared/schemas/commercial.ts:242-256,487`); tipo em
  `commercial_leads.document_kind` (`schema/commercial.ts:169`).
- **Contratante do orçamento:** o rádio mostra "Pessoa física (CPF)" primeiro (`quote-editor.tsx:666`;
  `agency-screens.ts:42-48`); o tipo padrão já é CNPJ (`party.ts:46`; `contratanteFromClient`,
  `quotes.ts:104`), mas `contratanteFromLead` cai em CPF quando o contato não tem clínica (`quotes.ts:115`).
  - **Risco achado:** `contratanteFromClient` copia `clients.document` sem normalizar (`quotes.ts:110`).
    Cliente PF com "123.456.789-09" gravado gera rascunho com CPF formatado; o aceite compara com o CPF
    normalizado (`public-quote.ts:547`) e responde "documento não confere", se o orçamento for enviado sem que
    o editor salve o contratante.
- **Aceite pelo link:** PF aceita com o próprio CPF; PJ com o CPF de quem assina, cargo e poderes
  (`public-quote.ts:521-549`). Assinantes do contrato: sempre CPF. Aceite informado: CPF ou CNPJ.
- **Pagador e cobrança:** a chave Pix já mostra CNPJ primeiro (`finance-pix-key-type.ts:7-13`); "Dados para
  copiar" da NFS-e mostra `clients.document` cru (`finance/pages.ts:359-367`).

**Contrato `contrato-v1` (PF x PJ)**
- `contract-terms.ts:172-235`: PF é consumidor por padrão (multa até 2%, juros pela taxa legal); PJ não é
  consumidor e usa a multa e os juros das Configurações › Comercial (2% e 1% ao mês). Validação em `:261-302`.
- `contract-clauses.ts`: cláusula 11 (`:264-269`) com 7 dias de arrependimento só com consumidor; sem
  consumidor, declaração de atividade profissional; cláusula 16 (`:326-331`) com a ressalva do domicílio só
  com consumidor.
- O editor só mostra a seção "Consumidor" para PF (`contract-editor.tsx:124,563,693`). **Hoje o caminho PJ
  já gera a versão entre empresas.** A mensagem do prazo cita o CDC também para PJ (`contract-terms.ts:114-115`).

**Financeiro: imposto, banco e fluxo**
- `finance/settings.ts`: imposto em `settings`, chave `finance.tax` (`:55-59`), schema `{ effectiveRateBps|null,
  dasDueDay }` (`:72-75`), padrão "alíquota nula, dia 20" (`:96-100`); `saveTaxSettings` (`:304-330`) só do
  owner, evento `tax_rate_changed`. **Não há campo de regime.**
- `src/shared/schemas/finance.ts:584-594`: a alíquota é **obrigatória**. Hoje o dono não salva o dia do DAS
  sem inventar alíquota. A mensagem usa "como 6,00" (`src/shared/rules/finance.ts:997`), justamente a alíquota
  inicial do Anexo III (`PESQUISA-CAMPO.md:900`).
- O texto já assume o DAS ("O DAS vence no dia", `finance-screens.ts:453`; categoria "Impostos (DAS)",
  `finance.ts:235`; "DAS de {mês} em", `fluxo/page.tsx:160-166`).
- Sem alíquota, `taxConfigured` é falso (`cashflow.ts:342-353`) e `taxProvisions` vazio
  (`finance-cashflow.ts:318-321`); a tela mostra "Provisão de imposto indisponível: informe a alíquota em
  Configurações → Imposto." (`finance-screens.ts:381-382`); ninguém avisa que o saldo projetado sai sem o DAS.
- **Não existem contas padrão.** `ensureFinanceDefaults` só cria categorias (`finance/defaults.ts:19-33`);
  `finance_accounts.bank_name` é texto livre (`schema/finance.ts:96`).
- OFX já está como "depois" (`PENDENCIAS.md:201-202`; `PRODUTO.md:146`).

**Documentos:** `PESQUISA-CAMPO.md:306-325` (8 perguntas); `PRODUTO.md:176-180`; `ESPEC-FASES-2-4.md` E.5.

### D.2 Decisões

- **D-D1. CNPJ é o padrão onde há escolha; o CPF continua aceito.** O rádio do contratante mostra "Empresa
  (CNPJ)" primeiro; contato sem documento vira contratante PJ (`quotes.ts:115`), PF só se o documento for
  CPF; rótulos que aceitam os dois passam a "CNPJ ou CPF" (contato, conversão; o cliente já é assim); o
  aceite informado continua "CPF ou CNPJ"; os campos só de CPF não mudam.
- **D-D2. Máscara ao sair do campo (padrão adotado).** Componente único `BrDocumentInput`: aceita colado com
  ou sem pontuação e formata no `blur` quando válido; placeholder `00.000.000/0000-00` (ou `000.000.000-00`
  nos campos só de CPF). Onde aceita CNPJ: `inputMode="text"`, `autoCapitalize="characters"`,
  `spellCheck={false}`, `autoComplete="off"`, `maxLength` 24. Onde é só CPF, teclado numérico. Motivo: a
  máscara durante a digitação pula o cursor no Android, e o CNPJ com letras não cabe no teclado numérico.
- **D-D3. `clients.document` passa a ser validado e gravado normalizado.** Cadastro: vazio, CPF válido ou
  CNPJ válido. Edição de valor antigo fora do padrão: se o documento não mudou (mesmo valor normalizado),
  fica como está e não trava a edição; se mudou, valida. Sem CHECK no banco (barraria qualquer UPDATE da
  linha antiga) e sem migration de dados. A conversão do contato grava normalizado. Sem índice único.
- **D-D4. O retrato do contratante normaliza o documento do cliente** (`contratanteFromClient`). Fecha o
  risco do "documento não confere" no aceite PF.
- **D-D5. O texto do contrato não muda: continua `contrato-v1`.** O caminho PJ já tira as regras de
  consumidor. Ficam para PJ: prazo de entrega, sinal (CC, arts. 417-420), LGPD, assinatura (MP 2.200-2) e o
  resto; saem: arrependimento de 7 dias, teto de 2%, juros pela taxa legal e a ressalva do domicílio.
  **Marcado para o advogado:** a declaração da cláusula 11 na versão PJ; a cláusula 16 sem ressalva; 2% e 1%
  ao mês para PJ; se clínica pequena ou médico com empresa de uma pessoa pode ser tratado como consumidor (a
  pesquisa só sustenta que a PJ "muitas vezes" não é consumidora e que o STJ abranda isso com
  vulnerabilidade, `PESQUISA-CAMPO.md:173-175`). Só muda um texto de tela: a mensagem do prazo deixa de citar
  o CDC para PJ.
- **D-D6. Regime tributário em `finance.tax.regime`:** `simples_nacional` e `outro`, no JSON que já existe,
  **sem migration**. Ausente vale `simples_nacional` (decisão 8). Fora da lista: MEI (agência não pode,
  `PESQUISA-CAMPO.md:900`), Lucro Presumido e Lucro Real ("outro" cobre).
- **D-D7. A alíquota pode ficar em branco, e o sistema nunca inventa número.** O schema aceita `null`; o
  exemplo vira neutro ("como 12,34"); em branco, as telas mostram "não informada" ou "indisponível" e dizem
  o próximo passo; alíquota 0 é valor informado.
- **D-D8. O nome do imposto segue o regime.** Simples: "DAS". Outro: "imposto". O dia padrão continua 20.
- **D-D9. Histórico do imposto sem novo valor de enum.** Alíquota ou dia mudam: `tax_rate_changed`; só o
  regime muda: `updated`. O regime vai no antes e depois dos dois eventos. Não mexe no CHECK de
  `finance_events.event`.
- **D-D10. Banco Sicoob sem "conta padrão" no modelo.** Base sem nenhuma conta (nem arquivada): "Cadastrar
  conta" vem preenchido com "Sicoob PJ", "Conta bancária" e banco "Sicoob", tudo editável. Contas existentes
  nunca são alteradas. A cobrança Pix não muda (BR Code estático).
- **D-D11. OFX do Sicoob fica para depois** (PENDENCIAS, com o que conferir num extrato real).
- **D-D12. Documento formatado e tipo da pessoa** no detalhe do cliente (X2, com dados da D2) e em "Dados
  para copiar" da NFS-e (D1). Valor antigo inválido aparece cru, com aviso só para a agência.
- **D-D13. Registro das respostas sem apagar o histórico** (trilha R): PESQUISA-CAMPO com "**Resposta
  (27/12/2026):**" embaixo de cada pergunta e o que segue aberto; PRODUTO com "Decisões do dono
  (27/12/2026)" e uma linha em cada fase atingida; ESPEC-FASES-2-4 com nota "respondida"; o padrão de
  aprovação registrado como mantido.

### D.3 Modelo de dados

- **Nenhuma tabela, coluna, índice, gatilho ou migration.**
- `settings` (linha da agência), chave `finance.tax`: `{ effectiveRateBps: int 0..10000 | null, dasDueDay: int
  1..31, regime?: 'simples_nacional' | 'outro' }`. O schema de leitura (`storedTaxSchema`) usa `regime:
  z.enum(FinanceTaxRegime.values).optional()`; ausente vira `'simples_nacional'` na leitura. **Não use
  `.default()` dentro do parse estrito:** um JSON antigo sem a chave não pode virar "ilegível".
- Enum em código (F0): `src/shared/enums/finance-tax-regime.ts` (`defineEnum('FinanceTaxRegime', {
  SimplesNacional: 'simples_nacional', Outro: 'outro' }, { simples_nacional: 'Simples Nacional', outro: 'Outro
  regime' })`), com `taxName(regime)` → `'DAS' | 'imposto'`.
- `clients.document` continua `text` nulo; muda só a convenção de escrita (normalizado: 11 ou 14
  caracteres, letras em maiúsculas).

### D.4 Casos de uso e policies

Todos `(ctx, input)`, Zod, policy existente, transação. **Nenhuma permissão nova.**

1. **`createClient`** (D2): `clientFormSchema.document` vira texto aparado (máx. 32, sem controles);
   `resolveClientDocument(null, input.document)`: vazio → `null`; senão `parseBrDocument` → normalizado;
   inválido → `ValidationError.field('document', msg)` (422). `clientPolicy.create` (área `clientes`).
2. **`updateClient`** (D2): ULID sem escopo + `clientPolicy.update` (403 para cliente alheio);
   `resolveClientDocument(before.document, input.document)`: mesmo valor normalizado → mantém o legado;
   diferente → valida; vazio → `null`.
3. **`convertLeadToClient`** (D2, `convert-lead.ts:143`): grava `parsed.value`.
4. **`createQuote`** (D2, `quotes.ts:99-125`): `contratanteFromClient` normaliza; `contratanteFromLead` usa
   `lead.documentKind ?? 'cnpj'`; PJ usa `organizationName || contactName` e `representativeName =
   contactName`.
5. **`saveTaxSettings`** (D1, `settings.ts:304`): `financeTaxSettingsSchema` = `{ regime, effectiveRate:
   percent({ optional: true }), dasDueDay }`; `settingPolicy.manageFinance` (owner; admin e gestor 403);
   lê `finance.tax` `FOR UPDATE`, grava e registra o evento da D-D9. Mensagem: "Imposto salvo. A projeção do
   fluxo de caixa já usa estes dados." Em branco, acrescenta: "A provisão do {DAS|imposto} fica indisponível
   até você informar a alíquota."
6. **`readFinanceSettings`** (D1, `settings.ts:182`): devolve `tax.regime`, `tax.regimeLabel`, `tax.taxName`.
7. **`loadCashflowPage`** (D1, `cashflow.ts:451+`): devolve `taxRegime` e `taxName`.
8. **`loadFinanceSettingsPage`** (D1, `finance/pages.ts`): `firstAccountDefaults` só com zero contas.
9. **"Dados para copiar"** da NFS-e (D1, `finance/pages.ts:359-367`): `formatBrDocument` quando válido.
10. **`getClientDetail`** (D2, `clients/queries.ts`): devolve `documentLine` ("Pessoa jurídica · CNPJ …"),
    `documentMissing` e `documentWarning` para a X2 mostrar.

Tenancy: clientes com carga por ULID e 403 pela policy; configurações e contas são da agência.

### D.5 Telas e textos

**Cliente** (D2; a linha do detalhe na X2):
- "CNPJ ou CPF (opcional)" (rótulo não muda). Dica: "Quase todo cliente é empresa: digite o CNPJ. Para
  médico sem empresa, use o CPF. A pontuação entra sozinha."
- Erros (no campo, com foco): "Este CNPJ ou CPF não é válido. Confira os números (e as letras, no CNPJ novo) e
  tente de novo."; "O CNPJ tem 14 caracteres e o CPF tem 11. Você digitou {n}. Confira e tente de novo."
  (`BR_DOCUMENT_MESSAGES.wrongLength(n)`).
- Detalhe: "Pessoa jurídica · CNPJ 12.345.678/0001-95" (ou "Pessoa física · CPF …"); sem documento: "—" e
  "Sem CNPJ ou CPF. Toque em Editar para cadastrar; ele entra no orçamento e no contrato." (revisão
  adversarial: o texto antigo dizia que o envio do orçamento cobra o documento, mas
  `quote-blockers.ts:19` só exige o nome do contratante); legado inválido: o valor cru e "Confira
  este documento: ele não fecha como CNPJ nem como CPF. Toque em Editar para corrigir." (só na agência).

**Comercial** (D2): "Quem contrata" com "Empresa (CNPJ)" e depois "Pessoa física (CPF)"; contato "CNPJ ou CPF
(opcional)"; conversão "CNPJ ou CPF"; aceite informado ganha o teclado de texto. Portal e páginas públicas
sem mudança.

**Configurações › Financeiro › Imposto** (D1, `/painel/financeiro/configuracoes#imposto`):
- Owner: "Regime tributário" ("Simples Nacional", "Outro regime"); "Alíquota efetiva que o contador usa (%)"
  (pode ficar em branco); "O DAS vence no dia" (ou "O imposto vence no dia"); "Salvar imposto".
- Dica com Simples: "No Simples Nacional, a agência fica no Anexo III ou no V, conforme o Fator R. A alíquota
  efetiva é a que o contador calcula e pode mudar ao longo do ano. Serve só para estimar o DAS no fluxo de
  caixa; não é o cálculo oficial."
- Em branco: "Alíquota do DAS: não informada. Peça o número ao contador e preencha acima. Até lá, a provisão
  do DAS no fluxo de caixa fica indisponível."
- Erro: "Escreva a alíquota em %, com vírgula e até duas casas (como 12,34), ou deixe em branco até o
  contador informar."
- Admin (só leitura): "Regime: Simples Nacional · Alíquota do DAS: não informada (a provisão fica
  indisponível) · DAS no dia 20." (ou com a alíquota) e "Só o proprietário muda o regime, a alíquota e o
  dia."

**Fluxo de caixa** (D1), sem alíquota: Simples: "Provisão do DAS indisponível: falta a alíquota efetiva do
Simples Nacional, que o contador informa. O saldo projetado abaixo não desconta o DAS."; outro regime:
"Provisão de imposto indisponível: falta a alíquota efetiva que o contador usa. O saldo projetado abaixo não
desconta o imposto."; botão "Informar a alíquota" (owner) ou "Peça ao proprietário para informar a alíquota
em Configurações › Financeiro." (admin). Com alíquota: "DAS de {mês} em {data}: R$ …" e a coluna "DAS" ou
"Imposto".

**Contas** (D1): primeira conta com "Sicoob PJ", "Conta bancária" e "Banco (opcional)" = "Sicoob". O estado
vazio "Nenhuma conta ainda. Cadastre a conta PJ onde o dinheiro entra." não muda.

**Celular:** textos novos quebram linha em 320 e 390 px (`[overflow-wrap:anywhere]`); botões `min-h-11`.

### D.6 Rotinas e jobs

Nenhum job novo; o `financeiro-diario` não lê o regime.

### D.7 LGPD, guarda, importador, Saúde e inventários

- **LGPD:** a exportação leva `clients.document` como gravado; `finance.tax` é da agência e não entra.
- **Guarda, importador e `laravel-rollback`:** sem efeito (o importador copia `clients.document` cru, e a
  leitura tolera).
- **Saúde:** sem linha nova. **Inventários:** sem mudança.

### D.8 Testes a escrever

**Unit:** `tests/unit/shared/br-document.test.ts` (`wrongLength`; colado com espaços, NBSP e pontuação; CNPJ
com letras minúsculas; formatação de legado inválido) e `resolveClientDocument` (D2); `FinanceTaxRegime.taxName`,
`financeTaxSettingsSchema` (branco → `null`; "12,34" → 1234; "6" → 600; regime fora → erro) e leitura do JSON
antigo sem `regime` (D1); `contract-terms` e `contract-clauses` (D2): **regressão**, o `hash` das cláusulas PJ
e PF de um caso fixo é o mesmo de antes e `CONTRACT_TEMPLATE_VERSION === 'contrato-v1'`; a mensagem do prazo
cita o CDC só para PF.

**Integração (Postgres real):**
- D2: criar com CNPJ formatado → 14 caracteres normalizados; CPF ok; inválido → 422; legado `"abc-123"`
  mudando só o nome → ok; trocar por inválido → 422; gestor sem vínculo → 403 (não 404); conversão grava
  normalizado; cliente legado formatado + contato com o mesmo número → 409 `document_in_other_client`;
  orçamento de cliente PF com CPF formatado → aceite **não** dá "documento não confere" (falha sem a D-D4);
  contato sem documento e sem clínica → `cnpj`.
- D1: owner salva Simples com alíquota em branco → JSON com `regime` e `effectiveRateBps: null`, evento
  `updated`; mudar a alíquota → `tax_rate_changed`; admin e gestor → 403; JSON antigo sem regime → Simples;
  JSON quebrado → padrão + log; fluxo sem alíquota → `taxConfigured: false`; com alíquota → provisão; "outro"
  → `taxName: 'imposto'`; `firstAccountDefaults` só com zero contas (nem arquivada); "Dados para copiar"
  formatado.

**E2E (celular 390 e desktop):** `clientes.spec.ts` (D2: `12345678000195` vira `12.345.678/0001-95` ao sair
do campo; `inputmode="text"`; letras minúsculas; dígito errado com foco no campo; sem rolagem em 320 px);
`financeiro.spec.ts` (D1: Simples com alíquota em branco → aviso; Fluxo com "Provisão do DAS indisponível…" e
"Informar a alíquota"; com alíquota, "DAS de …"; admin sem formulário; primeira conta Sicoob). O teste do
MANUAL (`tests/unit/docs/implantacao-manual.test.ts`) precisa passar.

**Segurança e bordas:** NUL e controles no documento; o valor do documento não vai a log nem à mensagem 422;
regime forjado → 422; admin chamando a Server Action de imposto → 403; dois owners salvando → `FOR UPDATE`
serializa.

### D.9 Documentação a atualizar

- **Trilha R (onda 1):** PESQUISA-CAMPO "Perguntas em aberto" (abertura: "> Respostas do dono em 27/12/2026.
  O que ficou sem resposta segue aberto, marcado com **Segue aberto**."; respostas 1 a 8 e nota final, textos
  abaixo); PRODUTO ("Decisões do dono (27/12/2026)" com as 8 decisões literais e onde cada uma entra; Fase 3:
  "Clientes são, na maioria, empresas: CNPJ é o padrão do cadastro e do contratante. O contrato PJ já sai sem
  as regras de consumidor; o advogado confere essa versão (PENDENCIAS)."; Fase 4: "Regime: Simples Nacional (o
  imposto aparece como DAS). Banco PJ: Sicoob (a primeira conta já vem sugerida). A alíquota efetiva fica em
  branco até o contador informar. OFX continua para depois."; "Perguntas para a RecJota": "Respondidas em
  27/12/2026 (veja PESQUISA-CAMPO); seguem abertas a alíquota efetiva, o Emissor Nacional em Recife, o OFX do
  Sicoob e a conferência da identificação CRM/RQE."); ESPEC-FASES-2-4 (notas "respondida"); PENDENCIAS
  (Fase 3, revisão jurídica da versão PJ; Fase 4, alíquota do DAS; Fase 4 "Depois", OFX do Sicoob com o que
  conferir).
  - Respostas na PESQUISA-CAMPO:
    1. "**Resposta:** cada pacote de fotos é personalizado, com nome, valor total, quantidade incluída e preço
       da foto extra (não há um número único). Quando o prazo de seleção vence, o link para de funcionar, mas as
       fotos ficam no servidor até a agência excluir. **Segue aberto:** quantas fotos uma sessão típica gera."
    2. "**Resposta:** o tempo de guarda de originais, brutos e galerias é configurável (padrão: até a agência
       excluir). **Segue aberto:** apagar o original e manter só o final fica a critério da agência, na própria
       configuração."
    3. "**Resposta:** sem Pix dentro da galeria; a foto extra vira conta a receber no financeiro."
    4. "**Resposta:** a maioria é PJ (clínicas, com CNPJ). O sistema usa CNPJ como padrão e aceita CPF. Se o
       médico PF é consumidor e como fica o contrato PJ seguem com o advogado."
    5. "**Resposta:** Simples Nacional. **Segue aberto:** a alíquota efetiva (o contador informa; até lá a
       provisão do DAS aparece como indisponível) e se Recife já está 100% no Emissor Nacional para ME/EPP."
    6. "**Resposta:** Sicoob. **Segue aberto:** se exporta OFX e se o extrato mostra o txid do Pix (conferir
       num extrato real)."
    7. "**Resposta:** fica o padrão: qualquer decisor aprova, sem sequência. Quem é decisor, revisor ou só
       acompanha se define por cliente (Fase 5, pessoas da aprovação)."
    8. "**Resposta:** a escolha é por cliente (identificação CRM/RQE só na bio, ou em cada peça; padrão: em
       cada peça). **Segue aberto:** conferir o art. 6º da Resolução e o manual da Codame antes de virar texto
       de tela."
    - Nota final: "Outras decisões do mesmo dia (permissões por módulo, CNPJ da agência depois) estão em
      `docs/PRODUTO.md`, 'Decisões do dono (27/12/2026)'."
- **Trilha X3 (onda 8):** ARQUITETURA §35 (`BrDocumentInput`, `wrongLength`), §37 (CNPJ padrão, contato → PJ,
  retrato normaliza, contrato sem mudança e o que o advogado confere), §38 (`finance.tax.regime` sem
  migration, leitura tolerante, `taxName`, alíquota opcional, eventos, primeira conta Sicoob), clientes
  (documento validado e normalizado; legado intocado), em subseções "Decisões de 27/12/2026". MANUAL §4, §19 e
  §20 (as trilhas D1 e D2 já escrevem os rótulos nas suas seções). DEPLOY: sem mudança.

### D.10 Arquivos

Lista autoritativa nas trilhas R, D1 e D2 (Parte B.6). Mudaram de trilha: `finance-tax-regime.ts` e
`enums/index.ts` (F0); página do cliente (X2); documentos além das seções da R (X3).

### D.11 Riscos

- A frente P pode mudar `settingPolicy.manageFinance`, `clientPolicy` ou `financeAccountPolicy`; esta frente só
  chama as que existem (a área de `clients.create` é `clientes`).
- O teste de rótulos do MANUAL quebra se um rótulo mudar no código e não no manual, ou o contrário.
- Leitura do `finance.tax` antigo: se o regime for obrigatório no parse, a alíquota salva some. Há teste.

---

## Parte F. Aceite, testes, documentação e perguntas para o dono

### F.1 Critérios de aceite por frente

Uma frente está aceita quando todos os itens dela são verdade na árvore integrada, com as checagens da
Parte B.8 verdes.

**Frente P — Permissões por módulo**
- [ ] O owner abre "Editar acesso" de qualquer pessoa da equipe ou do cliente, escolhe módulos e salva; a
  mudança vale na próxima página da pessoa, sem sair e entrar.
- [ ] Pessoa sem um módulo: some do menu e da barra de baixo; URL direta, detalhe por ULID e Server Action da
  área respondem 403 com o texto da P-D19.
- [ ] Lista nula = todos os módulos que o papel permite; nenhum usuário existente perde acesso na subida.
- [ ] O módulo nunca dá o que o papel não dá; as matrizes do Laravel e do webapp só mudam pelas 4
  permissões novas; `permission.test.ts` (AUTH-061 a AUTH-067) continua verde.
- [ ] Owner nunca restrito (CHECK); ninguém mexe nos próprios módulos; admin não dá nem tira módulo que não
  tem; gestor e `client_admin` não editam módulos.
- [ ] Tirar Aprovações, Fotos ou Contratos de uma pessoa do cliente revoga os links daquela área, e só deles.
- [ ] Avisos (e-mail, push, notificação) só para quem tem o módulo do aviso (A.5); a reserva owner/admin nunca
  fica vazia.
- [ ] `approveAllPending` de quem só tem Fotos aprova zero posts; criador sem Biblioteca vê miniatura de post;
  Galerias sem Clientes cria galeria escolhendo o cliente pelo nome.
- [ ] `modules_changed` na auditoria com antes e depois; restrição feita depois do ponto volta no
  `after-restore`; `laravel-rollback` recusa com usuário restrito (sem `--ignorar-modulos`).
- [ ] O portal nunca mostra "módulo", "permissão" ou chave técnica.
- [ ] (Revisão adversarial) Mudar o papel de alguém não dá a ele módulo que quem mudou não tinha
  (`grantableRoleChange`); exportação LGPD só com todos os módulos do papel (`hasFullCeiling`); usuário do
  cliente baixa só mídia de post, galeria ou pedido que ele vê pelos módulos.

**Frente G — Galerias**
- [ ] Pacote de fotos no catálogo com valor, fotos incluídas e preço da extra; Nova galeria com "Pacote"
  (contrato, catálogo, personalizado); a galeria guarda cópia congelada; o cliente vê "Seu pacote inclui N
  fotos" sem o valor total.
- [ ] Prazo vencido sem escolha: o link e o portal mostram "Este link expirou"; nada é apagado; "Prorrogar
  prazo" reabre o mesmo link; galerias `keep_open` vencidas na subida ganharam 7 dias (nunca além da
  validade).
- [ ] Tempo de guarda em Configurações › Galerias com padrão "Até eu excluir" nas duas regras; com o padrão,
  nenhuma foto sai do disco; com prazo, piso de 15 dias, prévia com contagem, avisos de 15 e 1 dia, e nunca
  sai mídia de post ou de outra galeria não limpa.
- [ ] "Apagar fotos agora" e "Excluir galeria" com a caixa de apagar, só com `galleries.purge`, com título
  digitado; galeria apagada não reativa.
- [ ] Escolha com extras cria, na mesma transação, um título a receber "Fotos extras — {título}" com valor,
  vencimento (padrão 7 dias), competência e categoria certos; sem Pix na galeria; envio repetido não duplica
  nem queima número.
- [ ] Reabrir a seleção cancela o saldo; o pago vira crédito; a nova escolha cobra só a diferença; no máximo um
  título de extras em aberto por galeria.
- [ ] "Marcar extras como pagas" não existe mais; "Pago" vem do financeiro; liberar com extras pagas não pede
  motivo.
- [ ] Saúde mostra "Guarda das galerias" e "Extras sem cobrança".
- [ ] (Revisão adversarial) Tempo de guarda só muda com `settings.manage` e `galleries.purge`; os avisos
  de apagamento saem de novo para a segunda data depois da primeira limpeza; reativar zera a fila de
  apagamento; "Extras pagas" não sai duas vezes para o mesmo título.

**Frente C — CFM e autorizações**
- [ ] Cada cliente tem área (`unset` por padrão nos existentes; "Área médica" marcada no cadastro novo) e
  escolhe "Em cada peça" ou "Basta na bio do perfil" (padrão "Em cada peça"); o texto de identificação é
  gerado para copiar.
- [ ] Post de cliente da área médica não vai para aprovação do cliente sem conferência confirmada do conteúdo
  atual, por nenhum caminho (página, composer, fila); só muda a data → vale a anterior; muda legenda, mídia,
  tipo ou 1º comentário → refazer.
- [ ] Paciente reconhecível em cliente da área médica bloqueia sempre, mesmo com termo; mídia com paciente
  sem termo válido bloqueia em todo cliente; termo que vence antes do post bloqueia.
- [ ] Termos de atenção (lista editável) exigem justificativa; "especialista" sem RQE exige justificativa com
  aviso forte; "Conferi o texto da arte" é obrigatório.
- [ ] Termo com arquivo assinado, finalidade e canais; nomes cifrados; criador vê só a situação; papéis do
  cliente nunca veem termo nem marcação de baixa.
- [ ] Revogar, desligar, vencer ou excluir termo tira os posts do fluxo (rascunho, links revogados) e manda os
  publicados para "Retirar do ar à mão".
- [ ] Portal e link mostram só o resumo em valores fixos e a declaração do decisor; o texto mostrado fica em
  `approvals.declaration_text`.
- [ ] A fila da agência não decide post de cliente da área médica (CFM-D16a), salvo resposta contrária do
  dono (F.4, pergunta 3).
- [ ] Nenhum nome de paciente em log, auditoria, notificação, e-mail, job ou exportação sem `consents.view`.
- [ ] Em tela, só os artigos confirmados (art. 75 do CEM; art. 14 da Res. 2.336; LGPD).
- [ ] (Revisão adversarial) A declaração aparece e fica gravada em todo caminho de decisão do cliente
  médico (post, lote, portal, "Aprovar todos"); cliente que vira médico com posts pendentes não tem post
  aprovado sem conferência (CFM-D16b); quem só tem `media.upload` não marca mídia como "Sem paciente";
  "Marcar como publicado" recusa post com termo vencido ou revogado; o nome do arquivo do termo não é
  guardado.

**Frente V — Revisão de vídeo**
- [ ] Vídeo toca no painel, no portal e no link (com `Range`), sem transcodificação.
- [ ] Comentário preso ao segundo; o clique no tempo pausa no ponto, troca de mídia se preciso e leva o foco
  ao vídeo.
- [ ] O cliente comenta pelo link sem decidir, sem gastar uso do link, com limites por IP e por link; link "Só
  vê" e quem só acompanha não comentam.
- [ ] Entregas V1/V2/V3 calculadas dos pedidos (reenvio não cria V; dados importados funcionam); o cliente
  nunca vê o número interno.
- [ ] Contador de rodadas pelo contrato assinado, senão pelo campo do cliente, senão "sem limite"; passar do
  limite só avisa; "Não contar esta rodada" com motivo e auditoria; o valor da extra só para quem tem
  `commercial.view` e para o cliente quando o contrato tem.
- [ ] "Marcar como feito" e "O que mudou nesta versão".
- [ ] Comentário interno com tempo nunca aparece no portal, no link nem no e-mail.

**Frente A — Pessoas da aprovação, pauta e pedidos**
- [ ] Sem nenhuma configuração nova, a aprovação funciona exatamente como hoje.
- [ ] Na página do cliente, a agência cadastra pessoas sem conta e define o papel de cada pessoa (Decide,
  Revisa, Acompanha) e se recebe e-mail; qualquer decisor aprova e a primeira decisão vale.
- [ ] Links com acesso "Decide", "Só comenta" ou "Só vê"; rebaixar ou remover revoga os links do e-mail; quem
  só acompanha não comenta nem decide; o decisor vê "Comentários de revisores".
- [ ] Pauta do mês: montar, enviar com prazo, o cliente decide por item (link de lote ou portal) ou "Aprovar
  toda a pauta"; criar post só de tema aprovado; com "Exigir pauta aprovada", o envio do post recusa post
  sem tema aprovado.
- [ ] Pedido de material com checklist (foto/vídeo e texto); o cliente envia pelo portal só pelo item
  (`?pedido=`), os arquivos caem na pasta do pedido; a agência aceita, pede de novo, dispensa, conclui;
  lembretes −2, 0 e +2 dias.
- [ ] Menu "Pauta" e "Pedidos" (agência) e "Pedidos" (portal), cada um pelo seu módulo.
- [ ] (Revisão adversarial) O cliente só remove arquivo que ele mesmo enviou, de item não aceito e que a
  agência não usou; limites por pedido e por hora no portal; o lembrete do pedido sai às 09:00 no fuso do
  cliente uma vez por estágio, também no dia do prazo; referência a tema, pasta, campanha ou briefing de
  outro cliente é recusada.

**Frente D — CNPJ, Simples e Sicoob**
- [ ] Documento do cliente validado e gravado normalizado; legado inválido não trava a edição dos outros
  campos; o detalhe mostra "Pessoa jurídica · CNPJ …".
- [ ] Campos que aceitam CNPJ formatam ao sair do campo e usam teclado de texto (letras do CNPJ novo).
- [ ] "Empresa (CNPJ)" vem primeiro no orçamento; contato sem documento vira contratante PJ; o aceite PF com
  CPF formatado no cadastro não dá "documento não confere".
- [ ] O texto do contrato não muda (`contrato-v1`, hash das cláusulas igual ao de antes).
- [ ] Regime "Simples Nacional" por padrão; alíquota pode ficar em branco; a tela diz "não informada" e o fluxo
  diz que a provisão do DAS está indisponível e que o saldo não desconta o DAS; nenhum número inventado.
- [ ] Primeira conta já vem "Sicoob PJ"; contas existentes intocadas.
- [ ] As oito respostas registradas nos documentos sem apagar as perguntas (trilha R).

### F.2 Plano de testes

**Regra geral.** Toda funcionalidade nova tem teste de integração contra Postgres e Redis reais e, havendo
lógica pura, unitário. Cada correção de risco (ex.: D-D4, CFM-D16a, P-D13) tem um teste que falha sem a
correção; a trilha mostra a prova de falha numa cópia da árvore, como nas fases anteriores.

| Camada | O que cobre | Onde |
|---|---|---|
| Unit (regras puras) | módulos e teto; papel efetivo e acesso do link; termos de risco; avaliação CFM; hash de conteúdo; cobertura de termos; tempo de vídeo, entregas e rodadas; estados da pauta e do pedido; extras, crédito e plano do título; classificação de mídia, prazo de apagamento e avisos; documento e regime | `tests/unit/rules/*`, `tests/unit/galleries/*`, `tests/unit/finance/*`, `tests/unit/shared/*`, `tests/unit/commercial/*` |
| Unit (autorização e menu) | `PERMISSION_MODULE` exaustivo; áreas exatas; teto derivado do menu; matrizes sem mudança fora das 4 permissões novas | `tests/unit/authz/*`, `tests/unit/ui/*`, `tests/unit/enums/*` |
| Schema e migrations | cada CHECK novo violado por SQL; gatilhos novos; 0017 a 0022 sobre banco vazio e sobre a 0016 com dados; `drizzle-kit check` | `tests/integration/db/schema.test.ts`, `migrations-fase5.test.ts`, `migration-0022.test.ts` |
| Inventários | tabelas (+9), colunas só do webapp, policies (+7 com policy, +2 sem), enums, auditoria, FKs para `media_assets` | `schema.test.ts`, `tables.test.ts`, `policy-coverage.test.ts`, `media-references-inventory.test.ts` |
| Papel de runtime | tabelas só de inclusão novas; exclusão LGPD com o papel restrito; escolha com extras e exclusão | `tests/integration/db/runtime-role.test.ts` |
| Fluxos (integração) | um arquivo por caso de uso grande (Parte B.6); tenancy (outro cliente por ULID → 403; ULID malformado → 404); papéis (criador, gestor, `client_admin`, `client_viewer`, quem só acompanha) | `tests/integration/<módulo>/*` |
| Módulos ponta a ponta | para cada módulo, sem ele, 403 na lista, no detalhe e numa Server Action; inventário rota → módulo | `module-enforcement.test.ts`, `route-inventory.test.ts` |
| Corridas | `holdLock`/`waitForLockWaiters`, sem `40P01`: envio × revogação de termo; decisão × rebaixamento; dois envios de escolha; recebimento × reabrir; apagar fotos × post salvando; conferência × edição; marcar rodada × decisão; exclusão LGPD × cada fluxo novo (X1) | arquivos `*-races.test.ts` de cada trilha e `erase-lock-order.test.ts` |
| Segurança | nome de paciente fora de log, job, e-mail, notificação, auditoria; comentário interno fora do portal e do link; visitante sem dado de título; documento fora de log; arquivo do termo com cabeçalhos certos e nome sem dado pessoal | testes de cada trilha com captura do pino |
| Rotinas | idempotência com duas execuções; lista da guarda pendente → pula; resultado só com contagens; agenda e batimento (X2) | `tests/integration/*/routine*.test.ts`, `tests/unit/jobs/*` |
| E2E (Playwright, 390 px e desktop) | `modulos`, `aprovadores-papel`, `pedidos-material`, `galerias-pacotes`, `galeria-prazo`, `autorizacoes`, `revisao-video`, `galerias-guarda`, `galeria-extras-financeiro`, `conferencia-cfm`, `pauta`, `fase5-cliente`, casos novos em `clientes`, `financeiro`, `saude`, `cache-cabecalhos` | `tests/e2e/*` |
| Qualidade de tela | sem rolagem lateral em 320 e 390 px; foco depois de erro e de sucesso; contraste nos dois temas; alvos de 44 px; título da aba no 403/404 | dentro de cada spec |
| Documentação | rótulos e `submitLabel` do MANUAL; consistência das listas de paridade | `tests/unit/docs/*` |

**E2E inteiro com o papel restrito** no fim das ondas 2, 4, 7 e 8 (Parte B.8).

### F.3 Documentação a atualizar

| Documento | Seções | Quem | O quê |
|---|---|---|---|
| `docs/PESQUISA-CAMPO.md` | "Perguntas em aberto para a RecJota" | R | respostas 1 a 8 e o que segue aberto (D.9) |
| `docs/PRODUTO.md` | nova "Decisões do dono (27/12/2026)"; Fases 2 a 5; "Perguntas para a RecJota" | R (decisões), X3 (andamento da Fase 5; Fase 2 sem "marcar extras como pagas") | |
| `docs/ESPEC-FASES-2-4.md` | E.5 (itens 4, 5, 6, 7, 15, 16, 25, 29) | R | "respondida em 27/12/2026" |
| `docs/PENDENCIAS.md` | Fases 3 e 4; "Depois" | R (dados que faltam), X3 (itens "Depois" de cada frente) | alíquota, advogado PJ, OFX, Emissor Nacional, textos oficiais; lista de médicos, repostagem, OCR da arte, CFO, Vs lado a lado, link sem login, PDF/vetor, resumo diário, abatimento de crédito, aviso ao cliente antes de apagar, cobrar pacote sem orçamento, permissão por cliente além do módulo |
| `docs/ARQUITETURA.md` | §5, §5.1, §6, §7, §8, §10, §16, §21, §22, §29, §30, §31, §32; subseções em §35, §36, §37, §38; novas §39 a §42 | X3 | a partir de `docs/_notas/f5-*.md` |
| `docs/MANUAL.md` | §2, §4, §5, §6, §8, §9, §14, §15, §16, §17, §19, §20; novas §21, §22, §23 | cada trilha na sua seção (A.12); X3 revisa | |
| `docs/DEPLOY.md` | migrations 0017 a 0022 (ninguém perde acesso; 0022 mexe em galerias abertas vencidas); rotinas novas; backups com termos e fotos apagadas até a rotação; `purgedGalleries` e `laravel-rollback` com módulos; voltar ao Laravel perde conferências e termos | X3 | |
| `docs/paridade/auth-usuarios-permissoes.md` | AUTH-066, AUTH-068 | X3 | o módulo corta por cima do papel; P-D20 |
| `docs/ESPEC-FASE-5.md` | todas | X3 | marcar o que a implementação mudou |

### F.4 Perguntas para o dono

Só as que mudam o que se constrói. Cada uma já tem um padrão, e a implementação segue com ele até a resposta.

| # | Pergunta | Padrão adotado | Precisa da resposta até | Se a resposta for diferente |
|---|---|---|---|---|
| 1 | As clínicas têm **mais de um médico** que aparece nos posts? | Um responsável por cliente (o médico ou o diretor técnico-médico) | onda 5 (trilha C2) | entra a lista de médicos por cliente, e cada post escolhe o médico da peça, com CRM e RQE próprios (tabela nova e um campo no post) |
| 2 | A agência **reposta depoimento de paciente** pelo sistema? | Não: o bloqueio de paciente reconhecível vale para toda peça | onda 5 (trilha C2) | repostagem vira um tipo de post à parte, com regras próprias, depois de conferido o texto oficial da Res. 2.336 |
| 3 | Em cliente **da área médica**, a agência deve continuar podendo **aprovar post em nome do cliente** pela fila? | Não (CFM-D16a): quem aprova é o decisor da clínica, que assume a responsabilidade; nos outros clientes, a agência continua aprovando como hoje | onda 5 (trilha C2) | a fila volta a decidir para todo cliente, gravando que a decisão foi da agência |

**Dados que faltam e dependências externas** (não mudam o desenho; o sistema mostra "indisponível" ou
continua travado até lá):

| Item | Quem resolve | O que fica esperando |
|---|---|---|
| Alíquota efetiva do DAS | o contador | a provisão do DAS no fluxo de caixa |
| Recife já está 100% no Emissor Nacional para ME/EPP? | o contador | nada no código; confirma o fluxo de nota |
| Revisão da versão PJ do `contrato-v1` (cláusulas 11 e 16; multa de 2% e juros de 1% ao mês para PJ; PJ pequena como consumidora) | o advogado | o primeiro contrato PJ real (o texto não muda até lá) |
| Conferência dos art. 4º, 5º, 6º e 9º da Res. CFM 2.336/2023 e do manual da Codame | alguém que leia o texto oficial | citar esses números em tela (hoje só a resolução) |
| OFX do Sicoob (identificador estável, txid do Pix, codificação) | o dono, com um extrato real | a conciliação bancária, quando o dono quiser |
| CNPJ da agência | o dono | envio de orçamento e contrato (trava que já existe, C-D16) |
| Termo de imagem para paciente anonimizado em cliente fora da área médica: exigência legal ou só prudência? (a pesquisa só tem o Parecer CREMAM 21/2018, regional, e a nota "esconder o rosto não basta") | o advogado | nada: o padrão conservador fica até a resposta |

**Padrões adotados que o dono pode mudar depois** (não bloqueiam nada):

| Frente | Padrão |
|---|---|
| P | O owner e o admin mexem nos módulos da equipe; o admin só liga ou desliga módulos que ele mesmo tem. |
| P | "Aprovações" e "Campanhas" são caixas separadas de "Calendário e posts" e exigem Calendário e posts. |
| G | Pacote usado numa galeria sem orçamento não vira conta a receber sozinho; a agência lança à mão. |
| G | Só a agência é avisada antes de apagar fotos; o cliente não. |
| G | A cobrança das extras vence 7 dias depois da escolha (configurável). |
| G | Galerias com "Continuar aberta" e prazo vencido ganham 7 dias na subida. |
| C | Clientes já cadastrados ficam "área não definida" até alguém definir; o envio passa com aviso (a autorização de imagem continua travando, CFM-D3). |
| C | Termo de imagem exigido também para paciente anonimizado fora da área médica (padrão conservador; ver tabela acima). |
| C | "Na bio": conferência com mais de 90 dias só avisa. |
| V | O cliente vê o contador de rodadas sempre que há limite, e o valor da extra só quando o contrato assinado tem. |
| A | Material só pelo portal (pessoa com conta); o que chega por fora a agência registra em nome do cliente. |
| A | Quem só acompanha recebe um aviso a cada envio, com link só de leitura (sem resumo diário). |
| A | Pauta obrigatória vem desligada em todo cliente. |
| A | Limites do portal nos pedidos: 30 arquivos por item, 200 arquivos e 5 GB por pedido, 50 arquivos por pessoa por hora (revisão adversarial; números de proteção do disco, não regra de negócio). |
| D | Máscara do CNPJ/CPF ao sair do campo, não durante a digitação. |
| D | Primeira conta sugerida como "Sicoob PJ"; nenhuma conta existente muda. |


## Revisão adversarial (27/12/2026)

Revisão da espec contra o código atual. Tudo o que mudou está marcado "revisão adversarial" no ponto do
texto. Nenhuma migration de 0000 a 0016 foi tocada; nada novo exige migration além das previstas (0017 a
0022). Não se inventou alíquota de DAS nem CNPJ.

### O que mudou

**Permissões e módulos**
1. Configurações › Galerias: o tempo de guarda exige `settings.manage` **e** `galleries.purge` (A.4, G.4,
   G.5). O prazo apaga fotos sozinho; sem a segunda permissão, o campo fica só para leitura.
2. `classifyPatient` só para a agência (A.4, F0, C.4). O `client_admin` tem `media.upload` e `conteudo`
   (`src/shared/enums/permission.ts`) e tiraria posts aprovados do fluxo.
3. Troca de papel sem escalada (P-D11, regra `grantableRoleChange`): o alvo com módulos nulos ganha
   `teto novo ∩ (efetivo antes ∪ efetivo do autor)`. `canChangeRoleOf`
   (`src/server/modules/users/role-change.ts`) só olha papel.
4. Exportação LGPD só com todos os módulos do papel (`hasFullCeiling`, A.4, X1). Ela exige só
   `clientPolicy.update` (`src/server/modules/lgpd/export.ts:600`) e levaria Financeiro e Galerias.
5. Reaplicar papel antes de módulos na guarda; owner nunca recebe módulos (P-D17).
6. Decisor sem o módulo `aprovacoes` também não decide pelo link; emissão e reemissão recusam (A.6, A1).
   `issueBatchLink` (`src/server/modules/approvals/links.ts:86`) ganha `access` na A1, para a A3 não editar
   o arquivo.
7. Endereços que não são conta (pagador, contratante, convidado da galeria) não passam pelo filtro de
   módulo (A.5).
8. Entrega de mídia ao usuário do cliente só do que ele vê pelos módulos (P-D6). Hoje
   `resolveMediaFile` (`src/server/modules/media/delivery.ts:49-66`) entrega qualquer mídia do cliente.
9. Texto do 403 do portal sem a palavra "módulo" e com o próximo passo (P-D19).

**Dados, LGPD e travas**
10. Ordem de travas das pessoas da aprovação: `users` → `client_user` → `approval_guests` (A.8), a mesma de
    `changeUserRole` (`change-user-role.ts:117-124`), com teste de corrida.
11. `image_consent_post_takedowns` nunca entra em `FOR UPDATE` (A.8, B.2, X1). O papel de runtime não tem
    UPDATE nela, e o Postgres exige UPDATE para travar. Some pela cascata, como `finance_events`
    (`src/server/modules/lgpd/erase.ts:276-310`). Teste novo no `runtime-role.test.ts`.
12. Marcação de paciente e desligamento do termo travam posts → mídias → termos e releem (A.8).
13. `SENSITIVE_KEYS` ganha `purpose`, `revocation_note` e `justification` (F0).
14. Seção LGPD da tela: `client-data-section.tsx` e `lgpd/{queries,records}.ts` passam a ter dona (X1).
15. Pessoa da aprovação removida guarda os dados até a exclusão do cliente; o pedido de apagar só o
    contato vai para PENDENCIAS (FA.7).

**Apagamento e corridas**
16. `removeMaterialFile`: só quem enviou, item não aceito, mídia sem uso em post, galeria ou termo; apaga
    pelo núcleo de `deleteMediaAsset` (A2 extrai o núcleo e passa o arquivo à G2). Nada de DELETE próprio.
17. Limites do portal nos pedidos (por pedido e por hora) contra disco cheio.
18. `lembrar-pedidos` de hora em hora, `dueAt` às 23:59:59 do `due_on` e reivindicação com
    `reminder_stage < n`. Antes: diário às 12:40 UTC, `dueAt` que cortava o estágio do dia
    (`src/shared/rules/reminders.ts:93`) e `= n-1`, que não casa quando a regra pula estágio.
19. `purge_notice_stage` volta a 0 a cada limpeza, ao ligar ou desligar "Guardar até eu excluir" e ao
    reativar; o aviso usa a data pendente mais cedo (G.4, G.6, G5-D17).
20. Falha ao cobrar as extras diz que as marcações continuam salvas; cancelar saldo usa o núcleo de
    `cancelEntry` (`src/server/modules/finance/entries.ts:388`).
21. "Extras pagas" é melhor esforço e idempotente, com o evento que já existe (`extras_paid`,
    `src/shared/enums/gallery-event-kind.ts`).
22. Revogação de termo refaz sozinha até 3 vezes antes do 409.
23. Referências entre registros (tema, pasta, campanha, briefing, item de pedido) conferidas como do mesmo
    cliente, no padrão de `resolveCampaign` (`save-post.ts:127`).
24. "Marcar como publicado" confere a cobertura de termos na hora (C1, `mark-published.ts`).

**CFM e base legal**
25. CFM-D16a vale só quando quem decide é da agência: `decideFromPortal` serve portal e fila
    (`src/server/modules/approvals/actions/decide.ts:429`).
26. Declaração em todo caminho de decisão do cliente médico (post, lote, portal e "Aprovar todos"), com
    versão conferida no servidor; base citada (PESQUISA-CAMPO, linhas 641 e 683).
27. CFM-D16b (nova): cliente que vira médico com posts pendentes não aprova sem conferência do conteúdo.
28. Coluna "Base" da CFM-D8 corrigida: art. 14 da Res. 2.336 só em cliente médico; fora dele, LGPD e
    direito de imagem para paciente reconhecível, e padrão conservador para anonimizado (linha 689).
29. `unset` trava pela autorização de imagem (CFM-D3); antes, a C.4 dizia só "aviso".
30. `unknown` → `none` conta como baixar a marcação (CFM-D9): o criador não tira a trava sozinho.
31. Razão da A.10 #15 corrigida: a clínica é controladora e a agência operadora (LGPD art. 39).
32. Dica no cartão CFM: o decisor da clínica deve ser o médico ou o diretor técnico (linha 641; escolha do
    produto).

**Plano de trilhas**
33. B.7 ganhou as passagens que faltavam: `media/delivery.ts` e `media/form-actions.ts` (P1 → A2),
    `media/actions/delete-media.ts` (A2 → G2), `galleries/form-actions.ts` (G1 → G2), `finance/pages.ts`
    (D1 → G2), `portal/aprovacoes/page.tsx` (A1 → C2 → A3), `magic-link-batch.tsx` (A1 → V → C2 → A3).
    Nenhum arquivo ficou com dois donos na mesma onda.
34. Donos novos: `finance/queries.ts` (G2, só o detalhe do título), `mark-published.ts` (C1),
    `client-data-section.tsx` e `lgpd/{queries,records}.ts` (X1).
35. Contagens: `INTEGRITY_CHECKS` da frente A são 7, não 6; `ENUM_COLUMNS` +9 detalhado (F0 +8, P1 +1).

**Telas e textos**
36. Textos sem próximo passo ganharam um: fila médica ("toque em Reenviar link"), "Apagam nos próximos 30
    dias" vazio ("Nada a fazer agora."), galeria com fotos apagadas, pedido cancelado, remover arquivo em
    uso, gestor sem `galleries.purge`.
37. D.5: "Ele é cobrado quando você enviar um orçamento" era falso (`quote-blockers.ts:19` só pede o nome)
    e virou "Toque em Editar para cadastrar; ele entra no orçamento e no contrato."
38. Celular: termo fotografado com a câmera (lista de tipos faz o iPhone mandar JPEG), nome do arquivo do
    termo descartado, lista de termos em cartões; pedidos do portal com cartões, câmera e envio que cai por
    falta de sinal.
39. Critérios de aceite (F.1) ganharam um item por frente para estas mudanças.

### O que ficou em aberto

- Se o termo para paciente anonimizado fora da área médica é exigência legal ou só prudência (advogado;
  tabela de dependências da F.4).
- O comportamento de `SELECT … FOR UPDATE` em tabela sem UPDATE para o papel de runtime está descrito pela
  documentação do Postgres; o teste novo do `runtime-role.test.ts` confirma na F0.
- Restringir a entrega de mídia ao usuário do cliente pode quebrar telas do portal que hoje mostram mídia
  fora de post ou galeria; a P1 precisa listar essas telas no teste antes de fechar a regra.
- Perguntas 1 a 3 da F.4 continuam com o dono.
