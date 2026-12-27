# Notas da trilha R (registro das respostas do dono), onda 1

Trilha só de documentos (ESPEC-FASE-5, B.6 "Trilha R" e D.9/D-D13). Nenhum código, nenhum MANUAL,
nenhuma migration. A X3 apaga este arquivo no fim da Fase 5.

## O que foi escrito, e onde

| Documento | Seção | O que entrou |
|---|---|---|
| `docs/PESQUISA-CAMPO.md` | "Perguntas em aberto para a RecJota" | abertura (texto da D.9 e duas frases de leitura); "**Resposta (27/12/2026):**" embaixo de cada uma das 8 perguntas, com o que **Segue aberto** e as palavras do dono entre aspas; nota final apontando para o PRODUTO. As perguntas ficaram como estavam. |
| `docs/PRODUTO.md` | Fases 2, 3 e 4 | um parágrafo "**Decidido em 27/12/2026**" em cada fase, logo depois do "**Feita**". Fase 3 e Fase 4 usam os textos da D.9; a Fase 2 foi escrita a partir das decisões 3 a 6 (a D.9 não traz texto para ela). |
| `docs/PRODUTO.md` | "Decisões do dono (27/12/2026)" (nova, antes de "O que o sistema não faz") | tabela com as 8 decisões literais, o que muda e onde entra (fase e frente); o padrão "qualquer decisor aprova" registrado como mantido; o CNPJ da agência (C-D16) como o que o dono já tinha dito; o que ficou sem resposta. |
| `docs/PRODUTO.md` | "Perguntas para a RecJota" | a frase da D.9 ("Respondidas em 27/12/2026 …"), o histórico (as perguntas continuam na pesquisa) e as 3 perguntas da F.4 ainda abertas, cada uma com o padrão adotado e o que muda se a resposta for outra. |
| `docs/ESPEC-FASES-2-4.md` | E.5 | "(respondida em 27/12/2026: veja ESPEC-FASE-5, Parte 0)" nos itens 4, 5, 6, 7, 15, 16, 25 e 29. |
| `docs/PENDENCIAS.md` | Fase 3 › Antes de usar com clientes | "Versão PJ do `contrato-v1`" (advogado). |
| `docs/PENDENCIAS.md` | Fase 4 › Antes de usar com clientes | "Emissor Nacional em Recife" (contador) e "Alíquota efetiva do DAS" (contador). |
| `docs/PENDENCIAS.md` | Fase 4 › Depois | o item de OFX ganhou "OFX do Sicoob" com o que conferir num extrato real. |
| `docs/PENDENCIAS.md` | "Fase 5 — Aprofundamento" (nova, antes de "Fase E") | "Dados que faltam e conferências externas": textos oficiais do CFM (art. 4º, 5º, 6º e 9º da Res. 2.336/2023 e manual da Codame) e o termo para paciente anonimizado fora da área médica. |

## Decisões tomadas na implementação (desvios pequenos do texto da D.9)

1. **Palavras do dono nas respostas da pesquisa.** Cada "Resposta (27/12/2026)" termina com "Nas
   palavras do dono: …", o literal que responde àquela pergunta. A D.9 não pedia; entrou para a
   resposta poder ser conferida contra o que o dono disse, sem abrir outro documento.
2. **Resposta 2 (guarda) mais precisa que a D.9.** A D.9 dizia "o tempo de guarda de originais,
   brutos e galerias é configurável". O desenho (G5-D11, A.9) só põe guarda nas fotos de galeria, em
   duas regras (não entregues e entregues); a biblioteca fora das galerias e os termos de imagem ficam
   fora. A resposta diz isso e explica que "apagar o original e manter só o final" é dar prazo só às
   não entregues.
3. **Resposta 4 com o marcador "Segue aberto".** A D.9 dizia "seguem com o advogado" sem o marcador;
   a abertura da seção diz que o que ficou aberto vem marcado. Ficou "**Segue aberto** (com o
   advogado): …".
4. **Nota final da pesquisa sem dizer que o CNPJ da agência é do mesmo dia.** A D.9 dizia "Outras
   decisões do mesmo dia (permissões por módulo, CNPJ da agência depois)". O CNPJ da agência é a
   decisão C-D16, de 23/12/2026 (ESPEC-FASE-5, 0.2). A nota separa os dois.
5. **E.5 com o que segue aberto.** Os itens 4, 7, 16, 25 e 29 foram respondidos só em parte. Além da
   nota exata "(respondida em 27/12/2026: veja ESPEC-FASE-5, Parte 0)", cada um ganhou uma linha
   "Segue aberto: …" (no 16, "Segue com o advogado: …"), para "respondida" não esconder o que falta.
6. **Fase 4 do PRODUTO e PENDENCIAS dizem o que vale até a trilha D1.** Hoje a parte "Imposto" só
   salva com alíquota (`financeTaxSettingsSchema`, `src/shared/schemas/finance.ts`, `optional:
   false`) e a mensagem de erro dá "6,00" de exemplo. O texto manda não salvar número que o contador
   não deu; sem salvar, vale o padrão (`FINANCE_SETTINGS_DEFAULTS`: alíquota nula, DAS no dia 20).
   Quando a D1 entrar, a X3 tira essa frase do PRODUTO e o trecho "Hoje a parte Imposto…" do item
   de PENDENCIAS.
7. **Termo para paciente anonimizado em PENDENCIAS.** Não estava na lista da B.6, mas está na tabela
   "Dados que faltam" da F.4 e a F.3 dá à R os "dados que faltam". Entrou na seção nova "Fase 5", para
   as 7 linhas da tabela da F.4 estarem todas em PENDENCIAS (o CNPJ da agência já estava, na Fase 3).
8. **Sem número de lei inventado.** Nos itens novos, só aparecem números que já estão na pesquisa ou
   na ESPEC (Res. CFM 2.336/2023 e seus artigos a conferir, art. 75 do CEM). O item do Emissor
   Nacional cita a pesquisa (NF-01) em vez de repetir o número da resolução do CGSN; o do termo
   anonimizado cita "um parecer regional, do CREMAM, de 2018" sem número.

## Para a X3 (onda 8)

- **Linhas citadas na ESPEC-FASE-5 que mudaram de lugar.** As respostas na pesquisa somaram 48 linhas
  antes do Apêndice; as citações por número de linha da ESPEC-FASE-5 que apontam para depois da
  linha 306 da `PESQUISA-CAMPO.md` agora estão 48 linhas abaixo (conferido por script: 525→573,
  641→689, 683→731, 689→737, 900→948; a seção "Perguntas em aberto" era 306-325 e agora é 306-373).
  No PRODUTO, `PRODUTO.md:87` virou 94, `PRODUTO.md:146` virou 163 e as "Perguntas para a RecJota"
  (`:176-180`) ficam no fim do arquivo. Em PENDENCIAS, o OFX (`:201-202`) desceu 24 linhas. As trilhas
  das ondas 2 a 7 devem achar os trechos pelo texto, não pelo número.
- **Remissões que a R não fez (fora das seções dela).** Na ESPEC-FASES-2-4: E.1 I6 ("Marcar extras
  como pagas"; a decisão 6 muda) e I7 (retenção; a decisão 5 muda), E.2 G-D8 (prazo vencido continua
  aberta; a decisão 4 muda). No PRODUTO: o item da Fase 2 "Reabrir a seleção, marcar as extras como
  pagas e liberar o download" (sai "marcar as extras como pagas" quando a G2 entrar; o parágrafo
  "Decidido em 27/12/2026" da Fase 2 já avisa) e o andamento da Fase 5 (F.3).
- **PENDENCIAS "Fase 5".** A seção nova só tem os dados que faltam. Os itens "Depois" de cada frente
  (lista de médicos, repostagem, OCR da arte, CFO, Vs lado a lado etc., F.3) entram nela pela X3.
- **Quando as trilhas entrarem:** D1 resolve a frase "até lá" da Fase 4 do PRODUTO e o trecho "Hoje a
  parte Imposto…" do item "Alíquota efetiva do DAS"; o item continua até o contador informar o número.

## Trechos para a ARQUITETURA e o DEPLOY

Nenhum. A trilha R não muda código, rota, tabela nem procedimento de implantação.
