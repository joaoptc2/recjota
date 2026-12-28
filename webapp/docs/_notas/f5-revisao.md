# Revisão das ondas 1-4 da Fase 5 (achados SEG/LENTE) — notas para a X3

Correção dos achados da revisão adversarial das ondas 1-4 (lentes de segurança e de tela). Cada achado
alto/médio foi reproduzido com teste que falhava antes da correção (provas guardadas fora da árvore) e
passou depois. A X3 usa este arquivo para a ARQUITETURA, a PENDENCIAS e o MANUAL e o apaga no fim.
Nenhuma migration nova; nenhuma dependência nova.

## O que foi corrigido

| Achado | Gravidade | O que mudou | Teste que falhava antes |
|---|---|---|---|
| SEG-01 | alta | `precheckClientExport` e `startClientExport` recusam com 403 quem não tem o teto inteiro (`hasFullCeiling`), com o texto da A.4; a página do cliente mostra "Exportar dados (.zip)" desabilitado com o motivo. | `tests/integration/authz/module-enforcement.test.ts` (gestor restrito recebe 403 nos dois caminhos; controle: gestor sem restrição exporta o financeiro); `tests/integration/clients/pages.test.ts` (botão desabilitado). |
| SEG-02 | média | `resolveSessionItemFile` trata o prazo de escolha vencido sem nada liberado como link expirado (404 na prova, na grade e no arquivo), como o link e a página do portal (G5-D7, G.8). Com fotos já liberadas (G5-D9) a foto liberada continua baixando. | `tests/integration/galleries/packages-deadline.test.ts` (arquivos reais no disco). |
| SEG-03 / LENTE-02 | média | `getGalleryDelivery` decide `extrasPaid`/`unpaidExtras` pela situação do título (`latestSubmissionExtras` + `extrasSettled`), como `releaseDownloads`; com o título pago, "Liberar download" não pede motivo. A linha da escolha na aba "Escolha" diz "extras pagas no financeiro", "em aberto", "cancelada" ou "cobertas". Escritos os testes que faltavam da G2: corridas do tempo de guarda (salvar regra × encerrar, apagar × reativar, apagar × post salvando a mídia), corridas das extras (dois envios = um título e um número, "Extras pagas" uma vez, recebimento × reabrir), inventário das FKs para `media_assets` (A.9) e as extras no papel restrito (B.2). | `tests/integration/galleries/{retention,extras-billing,retention-extras}.test.ts`, `tests/integration/media/media-references-inventory.test.ts`, `tests/integration/db/runtime-role.test.ts`; e2e `galeria-extras-financeiro.spec.ts` (diálogo sem motivo). |
| LENTE-01 | alta | Telas da G.5 ligadas às Server Actions que já existiam: Configurações › Galerias com "Fotos extras" ("Vencimento da cobrança (dias depois da escolha)", "Salvar vencimento"), "Tempo de guarda" (duas regras, prévia com a contagem, caixa "Entendi que as fotos apagadas não voltam.", "Salvar tempo de guarda"; só leitura sem `galleries.purge`) e a lista "Apagam nos próximos 30 dias"; na aba Configurações da galeria, o quadro "Tempo de guarda" com a linha da regra, "Guardar até eu excluir"/"Desligar Guardar até eu excluir" e "Apagar fotos agora" (só encerrada, título digitado, escopo); "Excluir galeria" com a caixa "Apagar também da biblioteca as fotos que não estão em post" (só com `galleries.purge`); aviso no topo da galeria com fotos apagadas e "Arquivo apagado" na grade; no detalhe do título, "Origem: galeria '…' (rodada N)" com "Abrir galeria" só para quem vê a galeria. MANUAL §14, §17 e §20. | `tests/integration/galleries/retention-extras.test.ts` (bloco "telas do tempo de guarda e das extras"); `tests/integration/galleries/pages.test.ts` (aviso da exclusão); e2e `galerias-guarda.spec.ts` e `galeria-extras-financeiro.spec.ts` (celular 390/320 e desktop). |
| LENTE-03 | média | O "Seu painel" do portal conta toda a navegação além do início para decidir se há área liberada: quem só tem Pedidos não vê mais "Nenhuma área liberada". | `tests/integration/authz/module-enforcement.test.ts`. |
| LENTE-04 | média | O cabeçalho do portal ganhou, no celular, o menu completo (mesmo molde do menu do painel) com os itens que não cabem na barra inferior de 4 (Pedidos, Relatórios, Contratos, Pagamentos); o botão só aparece quando há item fora da barra (`portalItemsOutsideBottomNav`). | `tests/unit/ui/navigation.test.ts`; e2e `pedidos-material.spec.ts` (Pedidos pelo menu a 390 px). |
| LENTE-05 | média | MANUAL sem "Marcar extras como pagas" (§2 e galerias). `labelProblems` tira os comentários do código transformado antes de procurar o rótulo (o esbuild preservava comentário dentro de expressão) e acusou mais três rótulos velhos, corrigidos no MANUAL. | `tests/unit/docs/implantacao-manual.test.ts` (mutação: rótulo só em comentário agora falha). |
| LENTE-06 | baixa | A atividade da galeria diz "Extras pagas no financeiro" para o pago que vem do recebimento; o evento antigo, marcado à mão, mantém "Extras marcadas como pagas (antes do financeiro)". O comprovante diz "dadas como pagas ... sem cobrança no financeiro" no legado. | `tests/unit/galleries/status.test.ts`, `retention-extras.test.ts`. |
| LENTE-07 | baixa | `changeUserRole` devolve o endereço de "Editar acesso" quando a troca tira módulos da lista escolhida; o aviso do topo mostra o link "Revisar módulos" (o alerta da página aceita um link de próximo passo). | `tests/integration/users/user-management.test.ts`; e2e `modulos.spec.ts`. |

## Decisões tomadas na correção

1. **Menu do portal no celular (LENTE-04).** Em vez de trocar itens da barra inferior conforme haja
   pedido aberto (a barra mudaria de lugar de um dia para o outro), o cabeçalho ganhou o mesmo menu
   completo que o painel já usa no celular. A barra inferior continua com os 4 primeiros itens.
2. **Server Action passada como prop (LENTE-01).** `salvarVencimentoDasExtras` chega ao componente
   cliente de Configurações › Galerias como `extrasAction` (prop da página), porque o teste de
   cobertura de conexão (`tests/unit/ui/action-connection-coverage.test.ts`) proíbe importar Server
   Action em componente cliente fora dos ganchos. O formulário do tempo de guarda usa
   `useConnectedActionState` + `callActionSafely` para a prévia.
3. **Campos que voltam com o enviado (LENTE-01).** O React 19 limpa os `<select>` não controlados
   depois da ação; com a recusa (caixa não marcada), o segundo envio gravava "Até eu excluir". O
   formulário do tempo de guarda remonta os campos com o valor enviado, como o `ActionForm` já fazia.
4. **Diálogo montado depois do sucesso (LENTE-01).** Apagar tudo faz o botão "Apagar fotos agora"
   sumir, e a página relida chega junto com o retorno da ação; o `ActionForm` desmontava antes do
   efeito que publica o aviso, e "N fotos apagadas do servidor." (G.5) se perdia. `ActionFormDialog`
   ganhou `hideTrigger`: o quadro mantém a mesma árvore e só o botão some.
5. **Aviso da exclusão com a caixa de apagar (LENTE-01).** A exclusão redireciona para a lista com um
   aviso fixo (`?aviso=`), que dizia "As fotos continuam na biblioteca do cliente." mesmo com as fotos
   apagadas. Agora `deleteGallery` devolve `purged` e a lista mostra
   `galeria-excluida-fotos-apagadas` ("Galeria excluída. As fotos que só estavam nela saíram do
   servidor; as que estão em post ou em outra galeria continuam na biblioteca."). O aviso fixo não
   leva a contagem (`deletedWithPurge` com o número continua no retorno do caso de uso).
6. **Origem do título só com link para quem vê a galeria (LENTE-01).** O detalhe do título mostra o
   texto da origem a quem vê o título; o "Abrir galeria" só aparece com `galleryPolicy.view` (o admin
   restrito ao Financeiro vê o texto sem o link).

## Pendências (não feitas nesta revisão)

- **Outros diálogos que somem com o próprio sucesso.** O mesmo caso do item 4 deve acontecer em
  "Reabrir seleção" (aba Escolha: o botão só existe com a galeria enviada/entregue, e o sucesso a põe
  em "Aguardando escolha"), que perderia "Seleção reaberta. Avisamos …". Visto pela leitura do código,
  não reproduzido; o e2e `galerias-agencia.spec.ts` não confere o aviso nesse passo. Correção geral
  possível: publicar o aviso no próprio retorno da ação (no invólucro da ação), e não num efeito do
  formulário, ou usar `hideTrigger` caso a caso.
- **Da G2, fora dos achados desta revisão (seguem como na `f5-g2.md`):** a linha de espaço das galerias
  encerradas na Saúde (`closedGalleriesBytes` não está em `galleries/health.ts`); a guarda de
  restauração das fotos apagadas (`collectPurgedGalleries`/`reapplyPurgedGalleries` não ligadas ao
  `posts:before-restore`/`after-restore`); o rabicho por papel no push para gestor.

## Arquivos de outras trilhas tocados

- `src/components/feedback/page-feedback.tsx` (link de próximo passo no aviso), `src/components/layout/portal-nav.tsx`,
  `portal-shell.tsx`, `src/shared/navigation.ts`, `src/components/galleries/admin/action-form.tsx`
  (campo `number`) e `action-form-dialog.tsx` (`hideTrigger`), `src/shared/panel-notices.ts`,
  `src/server/modules/finance/queries.ts` e `src/shared/finance-view.ts` (origem do título),
  `src/app/painel/financeiro/titulos/[ulid]/page.tsx`, `src/server/modules/lgpd/*`,
  `src/server/modules/portal/queries.ts`, `src/server/modules/users/*`.
- `docs/MANUAL.md` §2, §14, §17, §20 e a linha da tabela de papéis.
