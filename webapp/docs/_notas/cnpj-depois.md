# Nota: CNPJ cadastrado depois (decisão C-D16, 2026-12-23)

Nota curta para a consolidação C14. O dono pediu: "Eu cadastro o CNPJ depois". O CNPJ do material da
marca não fecha o dígito verificador, e o sistema não inventa nem "corrige" o número. Registro na
ESPEC: E.3, linha C-D16. Sem migration: `commercial_settings.contractor_document` é `text not null`
sem CHECK, e o vazio cabe nele.

## O que mudou

- **Sem CNPJ pré-preenchido.** `commercialSettingsDefaults().contractorDocument = ''`
  (`src/shared/rules/commercial/settings.ts`). `SITE.cnpj` passou a `string | null` e vale `null`
  (`src/shared/site.ts`). A página inicial só mostra "CNPJ …" quando existir (`siteCnpjLine`).
- **Configurações → Comercial salva sem CNPJ.** No Zod, o campo em branco vira `''`. Preenchido, só
  passa CNPJ válido, com a mesma mensagem de antes (`src/shared/schemas/commercial.ts`). A tela mostra
  a dica do campo e, sem CNPJ válido, um aviso (`settings-cnpj-missing`). O texto do aviso muda para
  quem só lê (`src/shared/rules/commercial/screens.ts`, `queries/settings.ts` → `cnpjMissing`).
- **Envio bloqueado sem a contratada completa.** A regra pura `contratadaBlocker` fica em
  `src/shared/rules/commercial/quote-blockers.ts` e serve aos dois envios:
  - o orçamento já bloqueava, e agora usa essa regra;
  - o contrato bloqueia em `sendContractForSignature` (o único caminho de envio, inclusive o da
    versão corrigida), antes de qualquer gravação, com `{ field: 'contratada' }` e o mesmo texto;
  - `saveContractDraft` devolve o mesmo bloqueio na lista;
  - o rascunho continua sendo criado.
- **Leitores sem "CNPJ " vazio.**
  - A ficha da contratada no HTML do orçamento e do contrato omite a linha (`documents/parts.ts`). O
    texto fica igual quando há CNPJ, e a versão do template não muda.
  - `FINANCE_MESSAGES.receiverCheck(name, cnpj | null)` tem a forma sem CNPJ.
  - Os snapshots congelados não foram tocados.
- **Exemplos fictícios nos comentários e testes:** `12.345.678/0001-95` (`TEST_CONTRACTOR_CNPJ` em
  `tests/helpers/quote-document.ts`, reexportado em `tests/helpers/commercial.ts`; `quote-flow.ts` e
  `tests/e2e/seed-quote.ts` usam esse valor).

## Testes

- **Unit:**
  - `commercial/settings-defaults.test.ts` (novo);
  - `commercial/schemas.test.ts` (em branco → `''`; recusa 41.882.106/0001-47);
  - `commercial/quote-blockers.test.ts` (`contratadaBlocker`);
  - `commercial/contract-clauses.test.ts` e `commercial/quote-html.test.ts` (ficha sem CNPJ);
  - `site/site.test.ts` (página sem CNPJ);
  - `finance/finance-rules.test.ts` (`receiverCheck`);
  - `shared/br-document.test.ts` e `shared/evidence.test.ts`.
- **Integração:**
  - `commercial/settings.test.ts` (salva em branco, recusa inválido sem gravar);
  - `commercial/send.test.ts` (orçamento sem CNPJ bloqueia);
  - `commercial/contracts.test.ts`: contrato com CNPJ vazio, inválido ou sem razão social bloqueia
    sem gravar nada. Isso inclui versão, contrato, signatários, links, eventos, sequências,
    notificações e e-mails. Com CNPJ válido, o contrato sai; a versão corrigida segue a mesma regra;
  - `commercial/pages.test.ts` (aviso por papel).
- **e2e:** `tests/e2e/comercial-hub.spec.ts` cobre salvar sem CNPJ (o aviso aparece), CNPJ inválido
  (erro no campo) e CNPJ válido (o aviso some).

## Pendências para o integrador

- **Frentes em paralelo:**
  - F4-6 (cobrança Pix) e C10b/C11b (telas de contrato) não devem ler `SITE.cnpj`. O recebedor da
    página `/pagar/<token>` usa `contractor_document` só quando cadastrado
    (`receiverCheck(nome, cnpj | null)`, ESPEC H.2.5 e H.9).
  - A tela de contrato deve mostrar o bloqueio `contratada` da lista de `saveContractDraft` e o 422
    do envio, com o mesmo texto do orçamento.
- **Bancos existentes:** uma linha de `commercial_settings` já gravada com o CNPJ inválido da marca
  continua lá. A tela mostra o aviso, e os envios bloqueiam até o dono salvar o número real. Nada é
  apagado nem reescrito automaticamente.
- **Docs já ajustadas aqui:**
  - ESPEC (C.1, F4-6, G.2.1, G.2.4, G.3.2, G.5.2, G.5.5, H.2.5, H.9 e E.3);
  - ARQUITETURA ("Página inicial pública");
  - MANUAL (Configurações › Comercial: "O CNPJ vem em branco…").
