# Pesquisa de campo: dores de fotógrafos, videomakers e clientes

Dezembro de 2026. Base da virada de produto descrita em `docs/PRODUTO.md`.

## Como foi feita

- **Pesquisa de mesa (desk research)** em fontes públicas, em português e inglês:
  - fóruns e comunidades (Reddit, grupos e blogs do setor);
  - avaliações de ferramentas (Capterra, G2, Reclame Aqui);
  - documentação de concorrentes;
  - imprensa jurídica e textos oficiais (CFM, Planalto, Banco Central, NFS-e nacional).
- **Cinco frentes em paralelo:** fotógrafos; videomakers; clientes e aprovação de posts;
  concorrentes de galerias; financeiro, orçamentos e contratos no Brasil.
- **Verificação adversarial:** um segundo agente abriu as fontes e tentou derrubar cada
  achado. Os ajustes estão na seção "O que a verificação mudou".
- **Limites:**
  - não houve entrevistas;
  - alguns sites bloquearam a leitura automática (Reddit, páginas do CFM, Capterra);
    nesses casos valeu o resumo do buscador, e o achado ficou com evidência "fraca" ou
    "média";
  - os números de artigos e prazos legais precisam ser conferidos no texto oficial
    antes de virar texto de tela.
- **Validação recomendada:** 5 conversas de 20 minutos (2 médicos clientes, 1 secretária
  ou gestora de clínica, 1 fotógrafo e 1 editor de vídeo parceiros), usando as perguntas
  do fim deste documento.

Cada achado tem um código (FOTO-, VID-, APROV-, GAL-, FIN-, ORC-, CTR-, COB-, NF-) usado
em `docs/PRODUTO.md`. O apêndice traz todos, com fontes.

## As dores que mais se repetem

**1. O cliente demora, some ou responde no lugar errado.**
- O que acontece:
  - a seleção de fotos fica parada por meses (FOTO-01);
  - a aprovação do post atrasa o calendário (APROV-04, VID-07);
  - o feedback chega por WhatsApp, áudio e e-mail, e ninguém sabe a que versão se
    refere (APROV-03, VID-02, FOTO-02).
- O que resolve:
  - prazo visível na tela de quem decide;
  - lembrete automático;
  - um único lugar para decidir, com o WhatsApp só levando o link.

**2. O cliente não quer conta, senha nem app.**
- O médico decide pelo celular, entre um atendimento e outro (APROV-01, APROV-02,
  VID-15, GAL-17).
- O que resolve: link mágico que abre direto no navegador, botões grandes e uma decisão
  por tela.
- Os concorrentes que exigem conta de aprovador (Planable) perdem para os de link sem
  login (ContentStudio, Later, Reportei Flux).

**3. Falta prova do que foi aprovado.**
- O "ok" no WhatsApp vale pouco: num processo cível, o print impugnado precisa de
  autenticação ou perícia (CPC, art. 422, §1º).
- Depois o cliente muda de ideia, e o post ou o vídeo sai diferente do aprovado
  (APROV-05, APROV-06, VID-04).
- O que resolve:
  - aprovação amarrada à versão;
  - registro imutável de quem, quando, IP e navegador;
  - comprovante por post;
  - edição depois de aprovado volta para aprovação.

**4. O escopo cresce sem cobrança.**
- O que acontece:
  - rodadas de revisão infinitas (VID-03, CTR-02);
  - fotos além do pacote sem regra clara (FOTO-03, FOTO-04, GAL-05);
  - pacote mensal sem saber quanto já foi usado (VID-14).
- O que resolve:
  - limites que saem do orçamento ou contrato e aparecem como contador para os dois
    lados;
  - preço do extra avisado antes da escolha.

**5. A prova de foto vaza e a entrega é sofrida.**
- O que acontece:
  - print e remoção de marca d'água com IA (FOTO-05, GAL-03, GAL-16);
  - marca pesada demais atrapalha a escolha (FOTO-06);
  - baixar no celular é difícil (FOTO-08, GAL-01);
  - links de WeTransfer e Drive expiram (VID-08).
- O que resolve:
  - prévia reduzida com marca em mosaico gerada no servidor;
  - original só depois da liberação;
  - botão único de baixar;
  - .zip montado em segundo plano.

**6. Publicidade médica tem regra, e o erro costuma nascer na agência.**
- Resolução CFM nº 2.336/2023 e manual da Codame (APROV-12):
  - identificação com CRM e RQE;
  - antes e depois só com finalidade educativa, autorização do paciente e anonimato
    garantido mesmo com a autorização;
  - proibido prometer resultado;
  - pós-graduação só com "NÃO ESPECIALISTA".
- Desde junho de 2026, o CFM usa uma ferramenta de IA para monitorar publicidade médica
  nas redes; o que ela detecta passa por análise humana nos CRMs.
- Imagem de paciente exige termo específico, separado do TCLE, e é dado sensível pela
  LGPD (APROV-13, VID-11, CTR-04). O termo não libera paciente reconhecível em anúncio:
  o Código de Ética veda isso mesmo com autorização.
- O que resolve:
  - checklist antes de enviar para aprovação;
  - autorização de imagem ligada à mídia;
  - post com paciente bloqueado sem ela.

**7. O dinheiro entra sem controle.**
- O que acontece:
  - pessoa física e empresa misturadas (FIN-01);
  - fee mensal esquecido e reajuste perdido (FIN-03);
  - inadimplência sem rotina de cobrança (FIN-04, FOTO-09);
  - sem previsão de caixa (FIN-05);
  - sem saber a margem por cliente (FIN-02);
  - imposto que pega de surpresa (FIN-08).
- Os ERPs nacionais e os gringos (HoneyBook, Dubsado, Studio Ninja) recebem queixas de
  preço, reajuste e complexidade, e os gringos não têm Pix nem NFS-e (FIN-07).

**8. Orçamento e contrato soltos.**
- O que acontece:
  - orçamento sem exclusões, sem número de revisões e sem validade (ORC-01);
  - aceite por mensagem e redigitação até virar contrato e cobrança (ORC-03);
  - insegurança sobre assinatura eletrônica sem certificado (CTR-01);
  - direitos autorais e de imagem mal resolvidos (CTR-03);
  - multa e rescisão mal escritas (CTR-05).
- O que resolve:
  - orçamento → aceite → contrato → cobrança num fluxo só;
  - campos obrigatórios;
  - assinatura eletrônica simples com trilha de auditoria.

## Regras que o sistema precisa respeitar

Confira os números de artigo no texto oficial antes de usá-los em tela ou em contrato.

- **Publicidade médica.** A Resolução CFM nº 2.336/2023 vale desde 11/03/2024 e
  substituiu a 1.974/2011; o Manual de Publicidade Médica da Codame é de março de 2024.
  - Identificação obrigatória: nome, CRM com a palavra MÉDICO e RQE da especialidade.
  - Antes e depois (art. 14): só educativo, com indicação, evolução e possíveis
    complicações, sem edição da imagem, com autorização do paciente **e** anonimato
    garantido mesmo com a autorização.
  - Depoimento e elogio de paciente podem ser repostados, mas não de forma reiterada,
    sem adjetivos de superioridade e sem insinuar promessa de resultado.
  - É vedado prometer resultado ou fazer sensacionalismo.
  - Preço e desconto podem, mas não podem virar promoção que desvirtue a medicina.
  - O que o médico reposta conta como dele.
- **Código de Ética Médica (Res. CFM 2.217/2018), art. 75.** Proíbe exibir paciente
  reconhecível em anúncio, mesmo com autorização. Use a numeração do código vigente,
  não a do código antigo.
- **LGPD.**
  - Imagem clínica é dado pessoal sensível (art. 5º, II; tratamento pelo art. 11).
  - O consentimento precisa de finalidade específica, é revogável e cabe a quem trata
    os dados provar que o obteve (art. 8º).
  - No contrato, a clínica é a controladora e a agência, a operadora (art. 39). Se a
    agência decidir finalidades próprias (portfólio, cases), ela passa a ser
    controladora nesse uso, que precisa de base legal própria (art. 11, §4º).
  - Imagem de criança ou adolescente exige consentimento específico de pelo menos um
    dos pais (art. 14).
  - Incidente com dado pessoal: comunicar a ANPD e os titulares em 3 dias úteis (Res.
    CD/ANPD 15/2024; o prazo dobra para agente de pequeno porte).
- **Direito de imagem** (CF, art. 5º, X; Código Civil, art. 20) vale também para o
  médico, a equipe e figurantes. O uso comercial sem autorização gera dano moral sem
  prova de prejuízo (Súmula 403 do STJ).
- **Direito autoral (Lei 9.610/1998).**
  - A fotografia é obra protegida e o autor é a pessoa física que fotografou, mesmo sob
    encomenda (art. 11).
  - A agência precisa de cessão escrita dos fotógrafos e videomakers para licenciar ao
    cliente (art. 50: a cessão é escrita e presume-se onerosa).
  - Sem prazo escrito, a cessão vale no máximo 5 anos (art. 49, III) e é interpretada
    de forma restritiva (art. 49, VI).
  - Suprimir ou alterar informação de gestão de direitos gera perdas e danos (art. 107);
    isso serve para o aviso sobre remover marca d'água.
- **Assinatura eletrônica.**
  - Entre particulares vale a assinatura eletrônica simples aceita pelas partes, desde
    que se prove a autoria e a integridade (MP 2.200-2/2001, art. 10, §2º).
  - A Lei 14.063/2020 classifica as assinaturas em simples, avançada e qualificada, mas
    o próprio art. 2º, parágrafo único, a afasta das relações entre particulares: ela
    serve só de referência técnica, não de base legal do contrato.
  - Por isso a trilha precisa registrar e-mail confirmado por código, IP, data e hora,
    navegador e o hash do documento.
- **Consumidor, arras e juros.**
  - Clínica ou médico que contrata marketing para a própria atividade muitas vezes não é
    consumidor (teoria finalista, que o STJ abranda quando há vulnerabilidade). As regras
    do CDC abaixo valem quando o cliente é consumidor.
  - Contratação fora do estabelecimento (inclusive por WhatsApp) dá 7 dias de
    arrependimento (CDC, art. 49); a aplicação a serviço fotográfico divide os
    tribunais.
  - Deixar de estipular prazo de entrega é prática abusiva (CDC, art. 39, XII). Sem
    validade escrita, o orçamento vale 10 dias (CDC, art. 40).
  - Sinal: arras confirmatórias (CC, arts. 417 e 418). Quem deu e desiste perde o sinal;
    quem recebeu e desiste devolve o sinal mais o equivalente. Se o contrato prevê
    direito de desistir, são arras penitenciais (art. 420).
  - Juros e multa: multa moratória de até 2% quando há financiamento ao consumidor (CDC,
    art. 52, §1º); com cliente pessoa física, depois da Lei 14.905/2024, os juros
    convencionados não podem passar do dobro da taxa legal. Não use "1% ao mês" como
    padrão cego.
- **Pix.** O BR Code estático, no padrão EMV do Banco Central (chave, valor, txid de até
  25 caracteres e CRC16), pode ser gerado pelo próprio sistema, sem API de banco. Ele
  não confirma o pagamento sozinho: a baixa é manual ou pelo extrato.
- **NFS-e.**
  - O MEI usa o Emissor Nacional desde 2023.
  - Pela LC 214/2025, art. 62, os municípios devem permitir a emissão no padrão nacional
    desde 01/01/2026; fontes secundárias citam a obrigatoriedade para ME e EPP do
    Simples desde 1º/11/2026. Confirme com o contador como está em Recife.
  - Emitir por API exige certificado ICP-Brasil e XML assinado, então o sistema só
    registra a nota emitida.
- **Reforma tributária.** 2026 é o ano de teste da CBS e do IBS. O leiaute da nota muda
  e o sistema não deve calcular esses tributos.

## Concorrentes: o que é básico e o que diferencia

**Galerias de prova e entrega**

O básico, que todo concorrente tem (Pixieset, Pic-Time, ShootProof, SmugMug, Zenfolio):
- marca d'água em texto ou imagem, com posição, opacidade e tamanho;
- favoritos e comentário por foto;
- download controlado (por foto ou galeria, tamanho web ou original);
- senha ou PIN;
- expiração com lembretes;
- notificação quando o cliente escolhe.

O que diferencia:
- mosaico contra remoção por IA (ShootProof);
- proteção e rastreio de print (ShootProof, 2026);
- limite de seleção com trava, que só o fotógrafo reabre (Pic-Time, Pixieset);
- vários limites na mesma galeria, como álbum 40 e quadro 3 (ShootProof);
- relatório por visitante (Pic-Time);
- exportar os favoritos para o Lightroom.

Reclamações recorrentes:
- o cliente não consegue baixar;
- upload lento;
- preço em dólar com reajuste;
- configuração complicada.

**Aprovação de posts**

O que funciona:
- link sem login que pede só nome e e-mail (ContentStudio, Later, Reportei Flux);
- aprovação de pauta antes do post (Reportei Flux);
- aprovação sequencial (mLabs);
- lembretes automáticos (Sked);
- prévia da grade do Instagram (HeyOrca).

O que atrapalha:
- cobrança por assento de aprovador;
- aprovação do cliente só nos planos caros.

**Gestão de estúdio e financeiro**

- HoneyBook, Dubsado e Studio Ninja juntam proposta, contrato e fatura, mas cobram em
  dólar e não têm Pix nem NFS-e.
- Conta Azul, Omie e Nibo têm conciliação e NFS-e, mas com reclamações de reajuste,
  suporte e emissão.
- O Alboom junta contrato e financeiro para fotógrafos.

**A oportunidade da RecJota**

Aprovação de post, galeria, orçamento, contrato e financeiro no mesmo cliente:
- sem mensalidade em dólar;
- sem custo por aprovador;
- com as regras da publicidade médica dentro do fluxo.

Nenhuma das ferramentas pesquisadas junta as cinco coisas para o mercado médico.

## O que a verificação mudou

- **Resultado da checagem.** Duas checagens independentes reabriram as fontes de 83
  achados e 56 regras:
  - achados: 62 confirmados e 21 parcialmente confirmados (força exagerada, fonte fraca
    ou dado desatualizado);
  - regras: 39 confirmadas e 17 parciais;
  - nenhum achado foi derrubado por completo.
- **No apêndice:**
  - cada achado diz se foi verificado;
  - os parciais trazem a correção ("Correção da verificação");
  - as regras parciais trazem a nota da verificação.
- **Correções que mudam o produto:**
  - **Antes e depois:** exige autorização **e** anonimato, não um ou outro. O sistema
    bloqueia peça com paciente reconhecível, mesmo com termo assinado.
  - **Assinatura eletrônica:** a base legal é a MP 2.200-2/2001 (art. 10, §2º), não a
    Lei 14.063/2020, que exclui as relações entre particulares.
  - **Print de WhatsApp:** as decisões do STJ sobre print sem cadeia de custódia são
    criminais. No cível vale o CPC (art. 422, §1º), e o registro no sistema continua
    sendo a melhor prova.
  - **Direito autoral:** a cessão escrita é o art. 50, não o 49, e a agência precisa da
    cessão dos próprios fotógrafos e videomakers.
  - **Juros:** com cliente pessoa física, a Lei 14.905/2024 limita os juros
    convencionados. O padrão do sistema deve ser configurável, não "1% ao mês" fixo.
  - **Simples Nacional:** o Anexo VI foi extinto em 2018. Agência de publicidade fica no
    Anexo V ou, pelo Fator R (folha/receita ≥ 28%), no Anexo III.
  - **WeTransfer grátis:** até 10 transferências e 3 GB no total a cada 30 dias, com link
    de até 3 dias.
  - **Força rebaixada:** os números de tempo dos fotógrafos (pesquisa de 2019 no Reino
    Unido) e várias dores de aprovação e de financeiro (APROV-02, APROV-04, APROV-08,
    FIN-03, GAL-18) se apoiam mais em fornecedores que em relatos de usuários. Passaram a
    evidência fraca ou média.
- **O que faltou e entrou nas regras acima:**
  - CDC, art. 39, XII;
  - LGPD, arts. 11, §4º, e 14;
  - Res. CD/ANPD 15/2024;
  - Súmula 403 do STJ;
  - Lei 9.610, arts. 11 e 107;
  - direito de imagem de equipe e figurantes;
  - aplicação limitada do CDC a clínicas;
  - limite de repostagem de depoimentos;
  - fiscalização do CFM por IA.
- **Lacunas que continuam:**
  - pouca voz direta de videomakers brasileiros e de médicos (para isso servem as
    entrevistas recomendadas);
  - a leitura integral da Res. 2.336/2023 e do manual da Codame, que os bloqueios de rede
    impediram.

## Perguntas em aberto para a RecJota

> Respostas do dono em 27/12/2026. O que ficou sem resposta segue aberto, marcado com **Segue aberto**.
> As perguntas ficam como foram feitas; a resposta vem embaixo de cada uma, com as palavras do dono
> entre aspas. O desenho de cada resposta no sistema está em `docs/ESPEC-FASE-5.md`, Parte 0.

1. **Fotos e prazos:**
   - Quantas fotos uma sessão típica gera e quantas o pacote inclui?
   - Qual o preço da foto extra?
   - O que acontece quando o prazo de seleção vence (a agência escolhe, arquiva ou
     cobra reativação)?

   **Resposta (27/12/2026):** cada pacote de fotos é personalizado, com nome, valor total,
   quantidade incluída e preço da foto extra (não há um número único). Quando o prazo de seleção
   vence, o link para de funcionar, mas as fotos ficam no servidor até a agência excluir; a agência
   prorroga o prazo, registra a escolha, encerra ou exclui. **Segue aberto:** quantas fotos uma
   sessão típica gera. Nas palavras do dono: "Vai ser possível criar pacotes de foto personalizados
   com valor, quantidade e extra" e "O link não funciona mais mas as fotos permanecem no servidor até
   que eu exclua".
2. **Guarda de arquivos:** por quanto tempo guardar originais, brutos e galerias? Pode
   apagar o original depois da entrega e manter só o final?

   **Resposta (27/12/2026):** o tempo de guarda é configurável (padrão: até a agência excluir), em
   duas regras para as fotos das galerias: as não entregues (brutos e não escolhidas) e as entregues.
   A biblioteca fora das galerias e os termos de imagem de paciente não entram nessa guarda.
   **Segue aberto:** apagar o original e manter só o final fica a critério da agência, na própria
   configuração (prazo para as não entregues, sem prazo para as entregues). Nas palavras do dono: "O
   tempo de guardar vai ser configurável".
3. **Fotos extras:** cobrar dentro da galeria (Pix e liberação depois da baixa) ou só
   registrar a escolha e cobrar pelo financeiro?

   **Resposta (27/12/2026):** sem Pix dentro da galeria; a foto extra vira conta a receber no
   financeiro, na mesma hora em que a escolha é enviada. Nas palavras do dono: "A foto extra é cobrada
   pelo financeiro".
4. **Clientes:** são mais PJ (clínicas) ou PF (médicos autônomos)? Isso muda a
   aplicação do CDC e a nota fiscal.

   **Resposta (27/12/2026):** a maioria é PJ (clínicas, com CNPJ). O sistema usa CNPJ como padrão e
   aceita CPF. **Segue aberto** (com o advogado): se o médico PF é consumidor e como fica o
   contrato PJ. Nas palavras do dono: "Clientes mais cnpj".
5. **Impostos:** qual o regime tributário e a alíquota efetiva que o contador usa? O
   município já está 100% no Emissor Nacional para ME/EPP?

   **Resposta (27/12/2026):** Simples Nacional. **Segue aberto:** a alíquota efetiva (o contador
   informa; até lá a provisão do DAS aparece como indisponível e nenhum número é inventado) e se
   Recife já está 100% no Emissor Nacional para ME/EPP. Nas palavras do dono: "Regime simples
   nacional, banco sicob".
6. **Banco:** qual o banco PJ? Ele exporta OFX e mostra o txid do Pix no extrato?

   **Resposta (27/12/2026):** Sicoob. **Segue aberto:** se exporta OFX e se o extrato mostra o txid
   do Pix (conferir num extrato real). Nas palavras do dono: "Regime simples nacional, banco sicob".
7. **Aprovação:** quem aprova em cada clínica (médico, sócio, secretária, marketing)? A
   aprovação deve ser de qualquer decisor ou em sequência?

   **Resposta (27/12/2026):** fica o padrão: qualquer decisor aprova, sem sequência, e a primeira
   decisão vale para todos. Quem é decisor, revisor ou só acompanha se define por cliente (Fase 5,
   pessoas da aprovação). Nas palavras do dono: "qualquer decisor aprova".
8. **Identificação:** basta ter a identificação (CRM e RQE) na bio do perfil ou ela vai
   em cada peça? Conferir no art. 6º da Resolução e no manual da Codame.

   **Resposta (27/12/2026):** a escolha é por cliente (identificação CRM/RQE só na bio, ou em cada
   peça; padrão: em cada peça). **Segue aberto:** conferir o art. 6º da Resolução e o manual da
   Codame antes de virar texto de tela. Nas palavras do dono: "Deixe a escolha de crm para cada
   cliente".

Outras decisões do mesmo dia (permissões por módulo) e o que o dono já tinha dito (o CNPJ da agência
ele cadastra depois, decisão C-D16 de 23/12/2026) estão em `docs/PRODUTO.md`, "Decisões do dono
(27/12/2026)".

## Apêndice: todos os achados, com fontes

Algumas implicações foram escritas pelos pesquisadores pensando no sistema antigo
(PHP/GD, Scheduler do Laravel). No sistema atual, leia "GD" como `sharp`, "Job do
Scheduler" ou `Schedule::call` como rotina do worker (BullMQ), e "hospedagem
compartilhada" como a VPS (que tem ffmpeg, worker e Redis).

### Fotógrafos

**FOTO-01. Cliente demora meses para escolher as fotos ou some, e o trabalho (edição, álbum, saldo) fica parado** (fotógrafo; evidência forte; verificação: parcial)

> **Correção da verificação:** Força média. Fornecedores brasileiros de seleção (EPICS) dizem que a demora do cliente para escolher é a queixa mais comum, e relatos de fórum, antigos (2008-2013) ou isolados, descrevem esperas de meses. A solução recorrente é pôr prazo no contrato, mandar lembretes automáticos e definir o que acontece quando o prazo vence.

*No sistema:* A galeria de seleção precisa de prazo (selection_deadline em UTC), status visível ('Aguardando seleção', 'Seleção enviada', 'Prazo vencido') e lembretes automáticos por e-mail/WhatsApp. Os lembretes saem num Job do Scheduler, por exemplo 3 dias antes, no dia e 2 dias depois. A regra do prazo vencido fica configurável por galeria: o fotógrafo escolhe, a galeria arquiva, ou passa a cobrar taxa de reativação. Essa regra também aparece no texto do contrato. No painel, mostrar a lista 'Seleções paradas há mais de X dias'.

*Fontes:* [5 dicas para organizar a galeria para uma seleção rápida (EPICS)](https://epics.com.br/blog/5-dicas-para-organizar-a-galeria-para-uma-selecao-rapida); [Experiência do usuário: como seu cliente aprova seus álbuns (EPICS)](https://www.epics.com.br/blog/experiencia-do-usuario-como-seu-cliente-aprova-seus-albuns); [FM Forum: tópicos sobre prazos de seleção do cliente](https://www.fredmiranda.com/forum/topic/1211275/0); [How long do you keep clients' files? Horror story (Lightstalking)](https://www.lightstalking.com/how-long-do-you-keep-clients-files-horror-story/); [Qual o melhor CRM para fotógrafos de casamento em 2026?](https://hackceleration.com/pt/labs/melhor/crm-para-fotografos), 2026

**FOTO-02. Seleção por WhatsApp ou Google Drive vira bagunça: compressão, cores alteradas, números de arquivo soltos no chat, nenhum registro do que foi escolhido** (fotógrafo; evidência media; verificação: parcial)

> **Correção da verificação:** Seleção por WhatsApp ou Drive gera controle manual e nenhum registro do que foi escolhido. O WhatsApp comprime as fotos no envio padrão (há opção HD e envio como documento), e existem relatos pontuais de cor alterada em alguns aparelhos.

*No sistema:* A seleção acontece só dentro da galeria: botão de coração ou check por foto, contador 'X de Y escolhidas' e botão 'Enviar seleção'. O envio gera um registro imutável com data, quem enviou e a lista de arquivos. Fotógrafo e agência podem exportar a lista de nomes de arquivo (CSV/TXT) para filtrar no Lightroom. O WhatsApp entra só para mandar o link da galeria, com mensagem pronta. A prévia é servida em JPEG sRGB gerado com GD, sem passar pelo WhatsApp.

*Fontes:* [Comunidade Samsung: A55 perdendo a saturação ao compartilhar foto no WhatsApp](https://r1.community.samsung.com/t5/galaxy-a/a55-perdendo-a-satura%C3%A7%C3%A3o-ao-compartilhar-foto-no-whats/m-p/31736267/highlight/true); [AirDroid: falha no download de imagens do WhatsApp](https://www.airdroid.com/pt/file-transfer/fix-whatsapp-images-download-failed/); [Fotógrafo: vender pelo WhatsApp (GoSmarter)](https://gosmarter.com.br/fotografo-vender-whatsapp-captar-clientes-portfolio/); [Formulário de álbum de um fotógrafo (Jotform)](https://form.jotform.com/242274961137055); [Best Ways to Share Photos With Clients (picdrop)](https://www.picdrop.com/web/articles/best-way-to-share-photos-with-clients)

**FOTO-03. Controlar o limite de fotos do pacote e vender fotos extras dá trabalho e o fotógrafo perde receita** (fotógrafo; evidência forte; verificação: parcial)

> **Correção da verificação:** Plataformas como Pixieset, ShootProof, Alboom e EPICS já limitam a seleção ao pacote e vendem fotos extras com preço exibido. A perda de receita sem esse controle é argumento de fornecedor, sem dado independente. Força média.

*No sistema:* Cada galeria guarda as fotos incluídas no pacote e o preço por foto extra, copiados do orçamento ou contrato. Ao passar do limite, a tela mostra 'Você escolheu 32 de 25 incluídas. 7 extras × R$ 40 = R$ 280' e deixa o cliente remover fotos ou confirmar as extras. A confirmação gera um lançamento em Contas a Receber ligado ao cliente e à galeria, com link de Pix. Relatório 'Receita de fotos extras por mês'.

*Fontes:* [Pixieset: como limitar o número de fotos numa lista de favoritos](https://help.pixieset.com/hc/en-us/articles/115003009872-How-do-I-limit-the-number-of-photos-my-client-can-select-for-a-Favorite-List); [Alboom Proof (Software Advice)](https://www.softwareadvice.com/cms/alboom-proof-profile/); [Como entregar as fotos sem pen drive (EPICS)](https://www.epics.com.br/blog/como-entregar-as-fotos-sem-pen-drive); [Pacotes de fotografia (Pixpa, pt)](https://www.pixpa.com/pt/blog/photography-packages); [ShootProof FAQ](https://www.shootproof.com/frequently-asked-questions/)

**FOTO-04. Cliente se sente lesado por cobranças adicionais de fotos que não estavam claras na contratação** (cliente; evidência media; verificação: parcial)

> **Correção da verificação:** Em contratos de massa (formatura) há reclamações no Reclame Aqui de cobrança por fotos digitais sem previsão clara no contrato. Para a agência, serve como boa prática de transparência (preço da extra visível antes da escolha). Força fraca a média para este segmento.

*No sistema:* Mostrar na própria galeria, antes da escolha, um aviso fixo: 'Seu pacote inclui 25 fotos. Fotos além disso custam R$ X cada.' A cobrança de extras só é criada depois de uma confirmação explícita do cliente, guardada com data e hora. Orçamento e contrato trazem campos obrigatórios 'fotos incluídas' e 'preço da foto extra'. Sem esses campos preenchidos, não dá para gerar o contrato.

*Fontes:* [Cobrança surpresa de R$ 4.100 por fotos digitais e convites impressos sem previsão contratual clara](https://www.reclameaqui.com.br/super-a-formaturas/cobranca-surpresa-de-r-410000-por-fotos-digitais-e-convites-impressos-sem-previsao-contratual-clara_NNvy85mGn8z8aRfo/); [Cobrança adicional indevida para fotos digitais em pacote de formatura](https://www.reclameaqui.com.br/super-a-formaturas/cobranca-adicional-indevida-para-fotos-digitais-em-pacote-de-formatura_Tn_FRqznAgxTU5AL/); [Cobrança adicional indevida e falta de clareza sobre acesso às fotos do ensaio](https://www.reclameaqui.com.br/lummi-eventos/cobranca-adicional-indevida-e-falta-de-clareza-sobre-acesso-as-fotos-do-ensaio-de-formatura__FQ3aTRIlTyZwAvO/)

**FOTO-05. Clientes tiram print das provas ou removem a marca d'água com IA e não compram as fotos finais** (fotógrafo; evidência forte; verificação: parcial)

> **Correção da verificação:** Desde 2025, ferramentas grátis de IA apagam marcas d'água em segundos. Há relatos de clientes que limpam a galeria e não pedem as fotos finais, e um fotógrafo escolar do Reino Unido relatou leve queda de vendas. A Association of Photographers diz que 58% dos seus membros (fotógrafos em geral) perderam trabalho para a IA generativa. ShootProof (21/04/2026, todos os planos) e Zenfolio (16/06/2026, planos Professional e Advanced) lançaram proteção contra print e dizem que ela só dissuade.

*No sistema:* A defesa principal é que o arquivo bom nunca saia antes do pagamento. A prova é um derivado de baixa resolução (por exemplo, 1200 px no lado maior, JPEG qualidade 70), gerado com GD, com marca d'água em mosaico em vez de logo no canto. O original nunca é servido pela galeria de prova. Na galeria: botão direito e arrastar bloqueados, sem link direto para a imagem (MediaController com URL assinada e de vida curta) e desfoque opcional quando a aba perde o foco. A tela de configuração avisa com honestidade: 'Isso dificulta, mas não impede prints'. Os arquivos em alta só são liberados depois que o pagamento for confirmado.

*Fontes:* [Adobe Community: 'Help! My clients are using AI to remove watermarks and I'm losing control over art profit'](https://community.adobe.com/t5/photoshop-ecosystem-discussions/help-my-clients-are-using-ai-to-remove-watermarks-and-i-m-losing-control-over-art-profit-in-post/m-p/15393602); [Parents Are Using AI to Create Their Kids' School Photos Instead of Paying Photographers (PetaPixel)](https://petapixel.com/2026/10/07/parents-are-using-ai-to-create-their-kids-school-photos-instead-of-paying-photographers/), 2026-10-07; [Say cheap: parents turning to AI for school photos (The Week)](https://theweek.com/uk/education/ai-school-photos-controversy), 2026-10; [ShootProof: Screenshot Protection](https://www.shootproof.com/blog/screenshot-protection/), 2026-04-21; [Zenfolio Release Notes: Screenshot Protection](https://zenfolio.com/features/release-notes/release-notes-screenshot-protection-june-16-2026/), 2026-06-16; [AI is really good at removing complex watermarks (Digital Camera World)](https://www.digitalcameraworld.com/tech/artificial-intelligence/ai-could-be-stealing-your-images-in-more-ways-than-one-as-ai-is-actually-really-good-at-removing-complex-watermarks)

**FOTO-06. Marca d'água pesada demais atrapalha o cliente a ver e escolher; leve demais não protege** (todos; evidência media; verificado)

Proteger e deixar a foto visível puxam em sentidos opostos. Usuários de ferramentas pedem marcas mais leves porque o cliente não enxerga a foto. Fornecedores oferecem opacidade, posição e marca d'água opcional nas miniaturas.

*No sistema:* A marca d'água é configurável por agência e por galeria: texto ou logo PNG, opacidade (padrão 30%), tamanho proporcional ao lado menor da imagem e modo (canto, centro ou mosaico). Uma prévia ao vivo mostra o efeito antes de publicar. As miniaturas da grade podem sair sem marca, desde que pequenas, e a marca entra só na imagem ampliada. O derivado é gerado uma vez em Job, nunca na requisição.

*Fontes:* [Spiro Media: Improve Client Preview Experience with Lighter Watermark](https://spiromedia.featurebase.app/p/improve-client-preview-experience-with-lighter-watermark); [PhotoBiz: Protecting your images without ruining the client gallery experience](https://blog.photobiz.com/proofing-content/protecting-your-images-without-ruining-the-client-gallery-experience); [Adobe Community: Watermark is too big on certain images](https://community.adobe.com/t5/photoshop-ecosystem-discussions/watermark-is-too-big-on-certain-images/m-p/12930252/highlight/true)

**FOTO-07. Links que expiram e galerias arquivadas: o cliente perde o acesso e volta meses depois; manter tudo online custa armazenamento** (todos; evidência forte; verificado)

WeTransfer gratuito não recupera transferência expirada. As plataformas arquivam galerias depois de 12 a 14 meses, e desarquivar leva horas ou custa dinheiro. Fotógrafos discutem taxas de reativação e recomendam informar o prazo de guarda no contrato, nunca cobrar depois do fato.

*No sistema:* Cada galeria tem data de expiração em UTC, que aparece para o cliente ('Disponível até 15/03/2027'). E-mails automáticos avisam 7 dias e 1 dia antes. Depois de expirada, o cliente vê 'Esta galeria expirou. Peça a reativação a [agência]' com botão, nunca um 404 técnico. A reativação pode ser grátis ou gerar cobrança, conforme o contrato. Uma política de retenção (originais ficam X meses, derivados podem ser apagados) roda em comando agendado, pensada para o disco limitado da hospedagem compartilhada. O painel mostra o espaço ocupado por cliente.

*Fontes:* [WeTransfer: recuperar transferência expirada (fotógrafos)](https://wetransfer.com/resources/recover-expired-transfer/photographers); [Zenfolio: Archive Tool FAQ](https://support.zenfolio.com/hc/en-us/articles/17382780697491-archive-tool-faq); [Pic-Time: How do I unarchive an older gallery](https://help.pic-time.com/en/articles/8951337-how-do-i-unarchive-an-older-gallery); [Mafelo: configurações da galeria](https://help.mafelo.com/en/article/1bt97g2/); [How long to keep a photo gallery online (fotostudio.io)](https://fotostudio.io/en/blog/how-long-keep-photo-gallery-online); [Photrio: Fee for providing lost images](https://www.photrio.com/forum/threads/fee-for-providing-lost-images.176687/latest); [What's new in Client Gallery, August 2025 (Pixieset)](https://blog.pixieset.com/blog/client-gallery-enhancement-2025/), 2025-08

**FOTO-08. Baixar as fotos é difícil, principalmente no celular; downloads falham ou pedem cadastro** (cliente; evidência media; verificado)

Quem não está num computador tem dificuldade para baixar a galeria. Há reclamações de compra paga sem download liberado, de arquivos de 0 byte e de exigência de login ou cadastro para ver as fotos. Os fornecedores seguem lançando melhorias de download e acesso por link mágico ou código.

*No sistema:* O cliente entra pelo link com ULID mais um código de 4 a 6 dígitos, sem criar conta. No celular, cada foto tem botão 'Salvar' que baixa o JPEG final em boa resolução. Para a galeria inteira, o ZIP é montado em Job (extensão zip) e um e-mail avisa quando estiver pronto, porque nenhuma requisição pode passar de 10 s. Mostrar o tamanho do ZIP antes. Se o ZIP falhar, a mensagem é 'Não conseguimos preparar o arquivo. Tente de novo ou baixe as fotos uma a uma'. Toda entrega passa pelo MediaController e checa a Policy.

*Fontes:* [Pixieset Reviews (Capterra)](https://capterra.com/p/207189/Pixieset/reviews/); [Reclame Aqui: reclamações sobre Alboom](https://www.reclameaqui.com.br/empresa/alboom_181430/lista-reclamacoes/); [Pic-Time no Trustpilot](https://uk.trustpilot.com/review/pic-time.com?page=3); [Zenfolio release notes (junho 2026)](https://zenfolio.com/features/release-notes/release-notes-screenshot-protection-june-16-2026/), 2026-06

**FOTO-09. Inadimplência: cliente não paga o saldo, cancela em cima da hora ou recebe os arquivos antes de pagar** (fotógrafo; evidência forte; verificado)

Fotógrafos que não cobram sinal absorvem cancelamentos e trabalham de graça. A prática comum é sinal na reserva, parcelas intermediárias e arquivos em alta só depois da quitação. Há casos virais de fotógrafo que apagou as fotos porque o cliente não pagou. Blogs de cobrança apontam o saldo esquecido como erro comum.

*No sistema:* Orçamento aprovado vira contrato com plano de pagamento: sinal, parcelas e saldo, cada um com data. O plano gera os lançamentos em Contas a Receber, com régua de cobrança automática (lembrete antes do vencimento, no dia e depois). Liberar o download em alta fica amarrado a 'saldo quitado', com exceção manual registrada em auditoria. O painel financeiro destaca 'Saldos vencidos' e 'Entregas bloqueadas por pagamento'. Pix com QR e copia-e-cola.

*Fontes:* [Deposits Are Not Optional, and Photographers Who Do Not Require Them Are Working for Free (Fstoppers)](https://fstoppers.com/business/deposits-are-not-optional-and-photographers-who-not-require-them-are-working-901592); [Photographer Deletes Cousin's Wedding Photos After She Didn't Pay (PetaPixel)](https://petapixel.com/2023/08/01/photographer-deletes-cousins-wedding-photos-after-she-didnt-pay), 2023-08-01; [FM Forum: pagamentos e cancelamentos](https://www.fredmiranda.com/forum/topic/1321577/1/); [Sinal e entrada: como cobrar parte do valor antes de começar (SocialHub)](https://www.socialhub.pro/blog/cobrar-sinal-ou-entrada-no-whatsapp/); [Modelo de contrato de fotografia (GeraContratos)](https://geracontratos.com.br/modelo-contrato-fotografia)

**FOTO-10. Precificar é difícil: medo de cobrar caro, guerra de preços e orçamento feito sem base em custo** (fotógrafo; evidência media; verificado)

Guias do setor insistem que muitos fotógrafos precificam sem conhecer custos fixos e variáveis, cobram de menos e entram em guerra de preços. No Brasil, a diferença entre iniciante e experiente para o mesmo serviço é grande. As fontes são guias de fornecedores, por isso a força é média.

*No sistema:* O módulo de orçamento tem uma calculadora opcional: horas de captação, horas de edição (o tempo de edição pesa muito), deslocamento e custos fixos rateados, que sugerem um valor mínimo. Modelos de pacote em três níveis, reutilizáveis. Relatório de margem por tipo de serviço (receita menos custos lançados no financeiro). Taxa de conversão dos orçamentos (enviados, aprovados, recusados) para ajustar preço.

*Fontes:* [Como definir o preço de sua fotografia (Format)](https://www.format.com/pt/magazine/resources/photography/how-to-price-photography/); [Guia de preços de fotografia (Pixpa)](https://www.pixpa.com/pt/blog/photography-pricing-guide); [Quanto custa um fotógrafo para conferências e feiras? (Cronoshare)](https://www.cronoshare.com.br/quanto-custa/fotografo-feira)

**FOTO-11. A maior parte do tempo vai para edição, administração e comunicação com o cliente, não para fotografar** (fotógrafo; evidência forte; verificação: parcial)

> **Correção da verificação:** Pesquisa de 2019 com fotógrafos de casamento do Reino Unido: 4% do tempo fotografando, 55% editando, 11% selecionando, 18% em administração e 7% com clientes. A SOPI 2026 (4.916 fotógrafos, Zenfolio/ShootProof) traz 'menos admin' como pergunta de capa. Força média.

*No sistema:* Automatizar as etapas repetitivas: orçamento vira contrato e depois cobrança com um clique. Galeria criada já com prazo e lembretes. Mensagens prontas de WhatsApp e e-mail para cada etapa (galeria pronta, lembrete de seleção, entrega, cobrança). O painel mostra só o que pede ação hoje ('3 seleções vencem esta semana', '2 saldos atrasados'). Cada cliente tem uma linha do tempo única, para não procurar nada no WhatsApp.

*Fontes:* [Survey of Wedding Photographers Shows Taking Pictures Accounts for Only 4% of Their Time (Fstoppers)](https://fstoppers.com/news/survey-wedding-photographers-shows-taking-pictures-accounts-only-4-their-time-458050); [Survey shows that wedding photographers spend most of their time not taking photos (DIYPhotography)](https://www.diyphotography.net/survey-shows-that-wedding-photographers-spend-most-of-their-time-not-taking-photos/); [The State of Photography in 2026: More Art, Less Admin? (ShootProof)](https://www.shootproof.com/blog/the-state-of-photography-in-2026-more-art-less-admin/), 2026-04; [Alboom CRM Reviews (Capterra)](https://www.capterra.com/p/203004/Alboom-CRM/reviews/)

**FOTO-12. Atraso na entrega e falta de comunicação sobre o prazo geram desconfiança, Reclame Aqui e Procon** (cliente; evidência forte; verificado)

Do lado do cliente, irrita mais o silêncio que o atraso em si. Nos casos achados, o prazo não estava escrito no contrato ou não foi dito na negociação, e o prazo prometido estourou sem aviso. Fóruns e reportagens mostram clientes esperando 4 a 7 meses.

*No sistema:* Todo contrato tem campo obrigatório de prazo de entrega, em dias corridos ou úteis, contado a partir de um evento (sessão ou envio da seleção). O sistema calcula a data prevista e mostra ao cliente o status do projeto ('Em edição, entrega prevista até 20/01'). O fotógrafo é alertado 5 dias antes do vencimento. Se o prazo for mudado, o cliente é avisado com o motivo. O portal do cliente mostra a linha do tempo sem termos técnicos.

*Fontes:* [Reclame Aqui: descumprimento de contrato (estúdio de fotografia)](https://www.reclameaqui.com.br/daniela-cunha-fotografia/descumprimento-de-contrato_YAPhzhbYin7Zqjhq/), 2025; [Reclame Aqui: empresa não entrega material fotográfico](https://www.reclameaqui.com.br/gfw-tv-escola-de-modelos/empresa-nao-entrega-material-fotografico-e-se-recusa-a-devolver-o-valor_Kox3_oGieQui37yf/), 2025; ['I just want my memories': bride still waiting for wedding photos (Live 5 News)](https://www.live5news.com/2023/10/25/i-just-want-my-memories-grand-strand-bride-others-still-waiting-for-wedding-photos/?outputType=amp), 2023-10-25; [WeddingWire: photographer late on delivering photos](https://www.weddingwire.com/wedding-forums/photographer-late-on-delivering-photos/296aed8f0fc85714.html); [Couples frustrated at Cape Town photographers for delays (IOL)](https://iol.co.za/capeargus/news/2026-07-22-couples-frustrated-at-cape-town-photographers-for-delays-in-receiving-wedding-photos/), 2026-07-22

**FOTO-13. Excesso de fotos na prova paralisa a escolha e atrasa a seleção** (todos; evidência media; verificado)

Galerias enormes cansam e travam a decisão. Fóruns e blogs recomendam pré-triagem e conjuntos curados (10 a 30 para retrato, mais para evento). Há relato de cliente que levou 2 horas para decidir.

*No sistema:* A galeria pode ser dividida em seções ou capítulos (por cenário ou momento), com 'Destaques do fotógrafo' marcados que o cliente pode filtrar. O carregamento é progressivo (lazy load) e as miniaturas leves. Filtros 'Só minhas escolhidas' e 'Ainda não vistas'. Antes de publicar, o fotógrafo vê um aviso quando a galeria passa de N fotos ('Galerias com mais de 150 fotos tendem a atrasar a escolha').

*Fontes:* [How to choose and order your photos without overwhelming your client (fotostudio.io)](https://fotostudio.io/en/blog/how-to-select-and-order-photos-in-a-photography-gallery); [How Many Photos to Give Your Clients as a Photographer (PetaPixel)](https://petapixel.com/how-many-photos-to-give-your-clients-as-a-photographer/); [ThePhotoForum: Question on proofs](https://www.thephotoforum.com/threads/question-on-proofs.178938/); [Um guia completo para selecionar fotos de forma rápida e eficiente (Imagen)](https://imagen-ai.com/br/post/um-guia-completo-para-selecionar-fotos-de-forma-rapida-e-eficiente/)

**FOTO-14. Ferramentas fragmentadas e caras: CRM separado da galeria, aumentos de preço, cobrança por número de fotos e aprisionamento** (fotógrafo; evidência forte; verificado)

Fotógrafos usam uma ferramenta para CRM e contrato, outra para galeria e outra para entrega, sem integração. As plataformas sobem de preço com frequência (HoneyBook), cobram por volume de fotos (ShootProof) e prendem quem tem acervo grande (Pixieset). No Brasil há reclamações de cobrança recorrente e bloqueio de portfólio.

*No sistema:* Esse é o diferencial do sistema próprio: orçamento, contrato, galeria de prova, entrega e financeiro no mesmo lugar, com o cliente e o projeto como eixo. Exportação completa dos dados e arquivos de um cliente (ZIP gerado em Job), para não haver aprisionamento. Nada de limite artificial de fotos. O limite real é o disco da hospedagem, mostrado no painel com aviso antes de lotar.

*Fontes:* [Alboom CRM Reviews (Capterra)](https://www.capterra.com/p/203004/Alboom-CRM/reviews/); [HoneyBook Reviews (Trustpilot)](https://www.trustpilot.com/review/honeybook.com?page=6), 2025; [ShootProof Reviews (G2)](https://www.g2.com/products/ShootProof/reviews); [Pixieset Reviews (Capterra)](https://capterra.com/p/207189/Pixieset/reviews/); [Reclame Aqui: cobranças recorrentes indevidas e bloqueio de portfólio (Alboom)](https://www.reclameaqui.com.br/alboom_181430/cobrancas-recorrentes-indevidas-e-bloqueio-de-portfolio-por-servico-nao-contratado_oPy2kPwQw1epED6q/)

**Regras citadas nesta frente**

- *Direito de arrependimento (CDC art. 49):* Contratação fora do estabelecimento, inclusive por WhatsApp, dá ao consumidor 7 dias para desistir, com devolução dos valores pagos. Os tribunais divergem em serviço fotográfico: o TJMG extinguiu contrato de álbum com desistência no prazo, e o TJDFT já negou o direito por ser produto personalíssimo. O estágio da execução pesa. ([fonte](https://www.migalhas.com.br/quentes/385092/em-contrato-por-whatsapp-segue-valido-direito-de-arrependimento-do-cdc)) Implicação: O contrato registra canal e data do aceite. O sistema calcula 'fim do prazo de arrependimento' e sugere não iniciar execução nem produção antes dele, ou registrar a ciência do cliente. A política de cancelamento fica explícita no contrato-modelo. O sinal recebido dentro dos 7 dias deve ser tratado como reembolsável. **Verificação (parcial):** A regra está certa, mas as fontes estão misturadas. O Migalhas 385092 trata de um caso do TJDFT (consultoria de babás contratada por WhatsApp), não de fotografia. O álbum do TJMG é o Migalhas 422412: compra feita em casa, desistência em 6 dias por e-mail. A negativa do TJDFT por ser personalíssimo é do Informativo 401/2019 e valeu para material já produzido. O parágrafo único do art. 49 manda devolver na hora, com correção. Falta dizer que o CDC só se aplica se o cliente for consumidor; médico ou clínica que contrata para a própria atividade pode não ser.
- *Sinal / arras (Código Civil arts. 417-418):* Arras confirmatórias: se o cliente desiste, perde o sinal; se o prestador desiste sem justa causa, devolve o sinal em dobro. Modelos de mercado usam escala de multa por antecedência do cancelamento. ([fonte](https://geracontratos.com.br/modelo-contrato-fotografia)) Implicação: O plano de pagamento separa 'sinal (arras)' das demais parcelas. O contrato-modelo traz cláusula de cancelamento escalonada. Um cancelamento gera no financeiro o lançamento certo: retenção do sinal ou devolução, simples ou em dobro, conforme quem cancelou. **Verificação (parcial):** O art. 418 diz: se quem deu as arras não executa, a outra parte as retém; se quem recebeu não executa, devolve 'mais o equivalente', com correção, juros e honorários. Não há 'sem justa causa' no texto. Quando o contrato prevê direito de desistir, são arras penitenciais (art. 420): sem indenização além delas. Em relação de consumo, reter tudo pode ser abusivo (CDC arts. 51 e 53), e dentro dos 7 dias do art. 49 a devolução é integral. A escala por antecedência é prática de mercado, não lei.
- *Direito autoral sobre fotografia (Lei 9.610/98, arts. 7º VII, 22 e 79):* A fotografia é obra protegida, e a autoria é do fotógrafo mesmo quando a foto é encomendada. O autor pode exigir crédito, e terceiros não podem alterar a foto sem autorização. Há decisões que concedem dano moral pela simples falta de crédito. O uso comercial da imagem da pessoa retratada exige autorização à parte. ([fonte](https://www.tjdft.jus.br/institucional/imprensa/campanhas-e-produtos/direito-facil/edicao-semanal/violacao-de-direito-autoral-fotografia)) Implicação: O contrato define a licença de uso entregue ao cliente (finalidades, prazo, edição permitida, crédito). A galeria mostra os termos de uso aceitos. Quando a agência produz para médicos e clínicas, deixar claro no contrato quem tem os direitos e qual licença o cliente recebe. Ter termo de autorização de imagem separado para as pessoas fotografadas.
- *LGPD: fotos de pessoas como dado pessoal:* Consentimento ligado a finalidades específicas. A autorização para ser fotografado não cobre uso em portfólio ou marketing. O consentimento pode ser revogado a qualquer momento. Os dados devem ser eliminados quando a finalidade termina (arts. 15-16). ([fonte](https://www.migalhas.com.br/depeso/430304/sorria-sua-foto-sera-postada-limites-do-consentimento)) Implicação: Checkboxes separados no aceite ('uso em portfólio', 'uso em redes da agência'), com registro de data e IP e revogação possível pelo portal. Política de retenção de originais e galerias, com expurgo agendado. Exportar e excluir dados por cliente.
- *Assinatura eletrônica de contratos (MP 2.200-2/2001 art. 10 §2º; Lei 14.063/2020):* Entre particulares, a assinatura eletrônica simples vale quando as partes a aceitam e há como provar autoria e integridade. A Lei 14.063 classifica as assinaturas em simples, avançada e qualificada (ICP-Brasil). ([fonte](https://www.docusign.com/pt-br/pequenas-empresas/docusign-e-confiavel/assinatura-eletronica-validade-juridica)) Implicação: Contrato com cláusula expressa de aceite de assinatura eletrônica. Trilha de evidências no aceite: nome, CPF, e-mail ou telefone, IP, data e hora em UTC, hash SHA-256 do PDF assinado. Guardar o PDF final imutável. **Verificação (parcial):** O art. 10 §2º da MP está correto. Mas o art. 2º, parágrafo único, da Lei 14.063 exclui do Capítulo II as interações entre particulares. A lei não fundamenta a validade do contrato entre agência e cliente; a classificação do art. 4º serve só de referência técnica. A fonte citada (DocuSign) é fornecedor; prefira a MP e o REsp 2.159.442/PR.
- *Prazo de entrega e escopo no contrato (relação de consumo):* Reclamações e reportagens mostram que, sem prazo e quantidade de fotos escritos, a disputa fica a cargo de provas soltas (mensagens, anúncios). Para a imprensa jurídica, não entregar viola o objeto central do contrato. ([fonte](https://www.correiobraziliense.com.br/cbradar/cliente-contrata-fotografo-para-casamento/)) Implicação: Campos obrigatórios no orçamento e no contrato: quantidade de fotos incluídas, preço da foto extra, prazo de seleção, prazo de entrega, prazo de guarda e disponibilidade da galeria. Sem eles, o contrato não é gerado. **Verificação (parcial):** A conclusão está certa, mas a base citada é uma notícia. A base legal forte é o CDC: art. 39 XII (deixar de estipular prazo, ou deixar o termo inicial a critério do fornecedor, é prática abusiva), art. 40 (orçamento com datas), art. 31 (informação clara) e art. 39 VI. Só vale quando o cliente é consumidor.

### Videomakers e editores

**VID-01. Feedback de corte vago e sem minutagem ("dá mais vida", "deixa mais dinâmico"), mandado por e-mail ou mensagem com tempo aproximado ou sem tempo nenhum** (videomaker; evidência forte; verificado)

O editor precisa adivinhar o que o cliente quis dizer e gasta uma rodada inteira tentando acertar. Os guias do setor repetem a mesma receita: amarrar a nota a um segundo do vídeo, dizer o que trocar e o que manter, e perguntar o objetivo antes de mexer.

*No sistema:* Na tela de revisão, um clique no vídeo pausa e cria um comentário preso ao segundo (mm:ss); para Reels, a precisão de segundo basta, não precisa ser por frame. O formulário de comentário guia o cliente com três campos opcionais: "O que mudar", "Em que momento" e "O que manter". Um comentário sem minutagem e com menos de N palavras mostra a dica: "Diga em que momento e o que você quer ver no lugar. Ex.: 'Em 0:12, trocar a música por algo mais calmo'". Há também um botão "Anexar referência" (link ou imagem).

*Fontes:* [10 tips to use review and approval services (ProVideo Coalition)](https://www.provideocoalition.com/10-tips-to-use-review-and-approval-services/); [Wipster: five steps for effective feedback](https://www.wipster.io/blog/five-steps-for-effective-feedback); [PremiumBeat: video editing feedback](https://www.premiumbeat.com/blog/video-editing-feedback); [HubSpot: How to Translate Unhelpful Client Feedback: What 11 Phrases Really Mean](https://blog.hubspot.com/marketing/unhelpful-client-feedback-phrases)

**VID-02. Ajustes espalhados por WhatsApp, e-mail, ligação e áudio: o editor perde pedidos e não sabe qual corte está sendo comentado** (videomaker; evidência forte; verificado)

Mesmo quem usa ferramenta de revisão reclama quando as notas escapam para o e-mail, e alguns clientes voltam aos hábitos antigos. Quando cada pessoa abre um link ou um anexo diferente, ninguém sabe qual versão foi revisada.

*No sistema:* Uma página por peça, com player, comentários e histórico, aberta pelo cliente por link mágico. O WhatsApp serve só para avisar e levar ao link, nunca como lugar da conversa. A equipe tem o botão "Registrar ajuste recebido por fora" (WhatsApp, ligação): cola o texto ou transcreve o áudio, informa quem pediu e quando, e escolhe a minutagem, para que tudo fique na mesma lista. Do lado do cliente, o botão "Terminei meus comentários" fecha a rodada e avisa a equipe, então ninguém depende de notificação automática.

*Fontes:* [How to Manage Client Feedback on Video Projects Without the Back-and-Forth](https://www.shoots.video/post/how-to-manage-client-feedback-on-video-projects-without-the-back-and-forth/); [r/editors (espelho redlib): V4 Frame.io continues to surprise me](https://redlib.hackliberty.org/r/editors/comments/1kye2lp/v4_frameio_continues_to_surprise_me), c. 2025; [iconik: how to fix your video feedback process](https://www.iconik.io/blog/how-to-fix-your-video-feedback-process-without-adding-more-tools)

**VID-03. Rodadas de revisão infinitas e scope creep: "só um ajustezinho" que na verdade muda o escopo, sem limite de rodadas combinado** (videomaker; evidência forte; verificação: parcial)

> **Correção da verificação:** Rodadas de revisão sem limite e scope creep. A recomendação comum é contratar 2 ou 3 rodadas, definir o que é uma rodada e cobrar as extras. Modelos de contrato brasileiros de foto e de foto e filmagem (Rocket Lawyer BR) preveem valor adicional por alteração pedida depois do prazo combinado; no modelo de produção audiovisual essa cláusula não foi localizada.

*No sistema:* Cada peça tem um contador de rodadas visível para a equipe e para o cliente ("Rodada 2 de 2 incluídas"), com o limite vindo do orçamento ou contrato do cliente. Ao pedir ajuste além do limite, o cliente vê: "Este pedido abre uma rodada extra de R$ X. Confirmar?", e o aceite gera um item no contas a receber. Cada pedido é classificado como "Correção (erro nosso, não conta)", "Ajuste (conta rodada)" ou "Mudança de escopo (novo orçamento)". O gerador de orçamento e contrato já traz a cláusula de rodadas, o valor da extra e o prazo de resposta.

*Fontes:* [PremiumBeat: how to stop video revision requests](https://www.premiumbeat.com/blog/how-to-stop-video-revision-requests); [Pixflow: guia para editores freelancers](https://pixflow.net/blog/?p=95405); [Frame.io: what 15 years of writing videography contracts has taught me](https://blog.frame.io/2017/04/21/what-15-years-of-writing-videography-contracts-has-taught-me), 2017-04-21; [How many video re:edits do I have to do?](https://fairpicture.freshdesk.com/support/solutions/articles/101000498963-how-many-video-re-edits-do-i-have-to-do-); [Modelo de Contrato de Prestação de Serviços de Produção Audiovisual (Rocket Lawyer BR)](https://www.rocketlawyer.com/br/pt/empresas-e-negocios/eventos/documento/contrato-prestacao-servicos-audiovisual)

**VID-04. O cliente aprova (muitas vezes com um "ok" no WhatsApp) e depois volta atrás ou pede para refazer tudo, e não há registro formal de qual versão foi aprovada** (agência; evidência forte; verificação: parcial)

> **Correção da verificação:** O cliente aprova de modo informal ("ok" no WhatsApp) e depois volta atrás ou pede para refazer, sem registro formal da versão aprovada. A evidência são relatos de fórum (Fiverr, DV Info Net, Creative COW) e uma página do terms.law sobre um projeto de branding (não de vídeo) em formato de modelo. A reclamação do Reclame Aqui citada não foi localizada. Força: média.

*No sistema:* Um botão explícito "Aprovar esta versão", que só aparece para o aprovador definido, e um aceite com texto fixo ("Aprovo a versão V3 deste vídeo para publicação"). O registro guarda quem aprovou, data e hora em UTC, IP e dispositivo, o ID da versão e o hash do arquivo, e gera um comprovante em PDF que pode ser baixado. A aprovação trava a versão; qualquer pedido depois disso entra como "Alteração pós-aprovação" e mostra a cláusula de cobrança. Um "ok" em comentário nunca conta como aprovação: se o cliente escrever "aprovado" no comentário, o sistema sugere "Clique em Aprovar para registrar".

*Fontes:* [Client demanding full refund after I delivered work](https://terms.law/forum/thread/client-demanding-refund-after-delivery.html); [Fiverr Community: the buyer canceled the order after receiving the completed work](https://community.fiverr.com/public/forum/boards/freelancer-lounge-sry/posts/340602-the-buyer-canceled-the-order-after-receiving-the-completed-work); [DV Info Net: Clients Very Disappointed](https://www.dvinfo.net/forum/wedding-event-videography-techniques/487674-clients-very-disappointed.html); [Creative COW Forums (revisões)](https://creativecow.net/?p=855580); [Reclame Aqui: reclamação contra agência de marketing digital](https://www.reclameaqui.com.br/c-r-marketing-digital/nao-contrate-essa-empresa_bTD8LouCQ73Vkf9H/)

**VID-05. Versões confusas (v1, v2, final, final_final): o cliente comenta uma versão velha ou não sabe qual é a atual** (videomaker; evidência media; verificado)

A queixa aparece mais em blogs de fornecedores que em fóruns, mas é consistente. Nomes como final_final confundem o cliente, a recomendação é numerar (V2, V3) e as ferramentas que agrupam versões num só link são as mais elogiadas.

*No sistema:* Uma pilha de versões por peça (V1, V2, V3…), numerada pelo sistema, sem depender do nome do arquivo. O link do cliente abre sempre a versão atual e, numa versão antiga, mostra a faixa "Existe uma versão mais nova (V3). Ver V3". Os comentários ficam presos à versão em que foram feitos. Ao subir uma nova versão, o sistema lista os comentários resolvidos ("O que mudou nesta versão") e oferece alternar entre V2 e V3 no mesmo player.

*Fontes:* [Cutsio: stop sending v1-final-final.mp4](https://cutsio.com/blog/stop-sending-v1-final-final-mp4-better-workflow); [shoots.video: How to Manage Client Feedback](https://www.shoots.video/post/how-to-manage-client-feedback-on-video-projects-without-the-back-and-forth/); [Filestage: video approval software](https://filestage.io/video-review-software)

**VID-06. Vários aprovadores do lado do cliente (médico, sócio, secretária, marketing da clínica) mandam notas contraditórias** (videomaker; evidência media; verificado)

O conselho recorrente é ter um único ponto de contato que junte e priorize as notas, deixar que os revisores resolvam os conflitos entre si antes de devolver ao editor e escalar para quem tem a palavra final.

*No sistema:* No cadastro do cliente, cada contato tem um papel: "Aprovador final", o único com o botão Aprovar e o que fecha a rodada, ou "Comentador", cujas notas aparecem como sugestão. Quando dois comentários caem no mesmo trecho com pedidos diferentes, o sistema mostra o aviso "Pedidos diferentes neste trecho; o aprovador decide". A rodada só volta para o editor quando o aprovador clica em "Enviar ajustes consolidados".

*Fontes:* [ECG Productions: Fantastic feedback](https://www.ecgprod.com/fantastic-feedback-how-to-give-it/); [XPlane: processo de feedback](https://xplane.com/?p=990); [Storyblocks: How to get effective feedback on a video](https://www.storyblocks.com/resources/blog/how-to-get-effective-video-feedback-review); [Fast.io: How to Set Up a Video Review and Approval Workflow](https://www.fast.io/resources/video-review-and-approval.md)

**VID-07. O cliente demora para responder e a aprovação atrasa o calendário; a equipe perde tempo cobrando, e não há regra para o que acontece com o post atrasado** (agência; evidência forte; verificado)

No Brasil e lá fora, as ferramentas de social apontam atraso de aprovação e feedback demorado como dores principais. Sem uma política escrita, perder o prazo trava tudo. A sugestão é usar SLA e derivar o prazo de aprovação da data de postagem.

*No sistema:* Cada peça tem um "prazo de aprovação" calculado a partir da data planejada de postagem (ex.: 2 dias úteis antes), com lembretes automáticos por e-mail ou link de WhatsApp. O painel "Aguardando cliente" ordena por dias de espera. Uma regra por contrato define o que acontece no atraso; por padrão o post é remarcado e o cliente é avisado. Para conteúdo médico, recomenda-se nunca adotar "silêncio = aprovado". O texto ao cliente diz o que fazer e o que acontece: "Se não aprovar até quinta às 14h, este Reel sai da sexta e vai para a próxima data livre."

*Fontes:* [mLabs: Como acelerar (e automatizar) a aprovação de posts](https://www.mlabs.com.br/blog/aprovacao-de-posts); [Kontentino: aprovações de clientes em redes sociais](https://www.kontentino.com/pt/blog/aprovacoes-clientes-redes-sociais/); [Socialkit: guia de workflow de aprovação](https://socialk.it/pt/blog/content-approval-workflow-guide); [Creative COW: Client dragging project on indefinitely](https://creativecow.net/forums/thread/client-dragging-project-on-indefinitely/)

**VID-08. Entregar arquivos pesados: o WeTransfer grátis expira e tem cota, o Google Drive mostra "vídeo ainda está sendo processado", o WhatsApp comprime o vídeo e o link morre antes de o cliente baixar** (todos; evidência media; verificação: parcial)

> **Correção da verificação:** Entregar arquivos pesados é frágil. Desde dez/2024 o WeTransfer grátis permite até 10 transferências e 3 GB no total a cada 30 dias, com links de até 3 dias, e nos planos Free e Starter uma transferência expirada não pode ser recuperada. O Drive pode mostrar 'ainda processando' para quem abre o vídeo, e o WhatsApp comprime o vídeo, a menos que ele vá como documento (até 2 GB).

*No sistema:* A entrega e a revisão acontecem no próprio sistema, pela rota protegida de mídia: na revisão, um arquivo leve que toca no celular; na entrega, o master. Como a hospedagem não tem ffmpeg, o editor sobe duas exportações ("Arquivo de revisão", ex. 720p H.264 leve, e "Arquivo final"), e o upload grande precisa ser em partes ou direto para um storage externo (ver open_questions). O link de entrega não expira em 3 dias; o prazo vem do contrato, o cliente é avisado antes de expirar e o sistema mostra "Cliente baixou em dd/mm". O master pode ficar bloqueado até a aprovação ou o pagamento da parcela, com o texto: "O arquivo final fica disponível após a aprovação desta versão."

*Fontes:* [2025 WeTransfer plans remix](https://dhpp.wetransfer.com/blog/story/2025-wetransfer-plans-remix-see-our-latest-plans), 2025; [WeTransfer free in 2026: 3 GB, 10 transfers, 3 days](https://www.transfernow.net/en/wetransfer/limits), 2026; [WeTransfer: recover expired transfer (video footage)](https://wetransfer.com/resources/recover-expired-transfer/video-footage); [FileRev: How to Fix "We're Still Processing This Video" on Google Drive](https://filerev.com/blog/still-processing-video-drive); [Tecnoblog: Como enviar vídeos e fotos grandes no WhatsApp sem perder qualidade](https://tecnoblog.net/220856/mandar-imagem-sem-compressao-whatsapp/)

**VID-09. Guarda de arquivos e brutos: o cliente perde a entrega e pede de novo meses depois, ou pede todo o material bruto, e o contrato não diz por quanto tempo guardar nem quem é dono** (videomaker; evidência media; verificado)

Não há prazo legal para guardar; tem de estar no contrato. Guias de contrato recomendam dizer quem detém os direitos sobre o material, se os brutos são entregues, arquivados ou vendidos à parte, e por quanto tempo ficam guardados.

*No sistema:* O orçamento e o contrato têm os campos "Prazo de guarda dos arquivos (meses)" e "Material bruto: não incluso / incluso / sob orçamento (R$ X)". Na biblioteca do cliente aparece "Disponível até dd/mm/aaaa", com aviso 15 dias antes do expurgo para a agência e para o cliente. O botão "Solicitar material bruto" no portal gera um pedido de orçamento adicional em vez de virar uma conversa de WhatsApp.

*Fontes:* [Epics: contrato de vídeo](https://www.epics.com.br/blog/contrato-de-video); [Frame.io: what 15 years of writing videography contracts has taught me](https://blog.frame.io/2017/04/21/what-15-years-of-writing-videography-contracts-has-taught-me), 2017-04-21; [Soundstripe: Videography Contract Template](https://www.soundstripe.com/blogs/videography-contract-template)

**VID-10. Agendar gravações: o médico remarca ou cancela em cima da hora, chega sem pauta, e o dia de gravação rende pouco** (agência; evidência media; verificação: parcial)

> **Correção da verificação:** Agendar gravações: o médico remarca ou cancela em cima da hora e chega sem pauta. Recomenda-se que a gestão da clínica defina uma janela fixa de gravação e que a pauta venha das dúvidas recorrentes dos pacientes. O diretor técnico-médico deve revisar o vídeo antes de publicar. Se houver paciente, é preciso termo dizendo onde e por quanto tempo o vídeo será publicado e como pedir a retirada. No Brasil, a política de cancelamento com sinal deve seguir as regras de arras do Código Civil e não pode ser abusiva.

*No sistema:* Uma "Sessão de gravação" por cliente na agenda, com data, local, duração e vínculo com as pautas e roteiros aprovados, de modo que o roteiro seja aprovado antes do dia. Uma confirmação automática 48h antes, com link "Confirmar / Preciso remarcar", exibe a política do contrato: "Remarcação com menos de 48h consome a sessão do mês ou gera taxa de R$ X". O pacote mensal tem um contador de sessões. O checklist pré-gravação inclui roupa, local, termos de imagem assinados e lista de falas.

*Fontes:* [Medicina S/A: Vídeo na clínica é questão de gestão, e não de marketing](https://medicinasa.com.br/video-clinica-gestao/); [ShootProof: Create Photography Cancellation Policies](https://www.shootproof.com/blog/create-photography-cancellation-policies-that-work-for-you-and-your-clients/); [DV Info Net: Do You Charge Clients For Cancellations?](https://www.dvinfo.net/forum/wedding-event-videography-techniques/534350-do-you-charge-clients-cancellations-2.html)

**VID-11. Depoimento e imagem de paciente: risco de publicar sem termo de autorização válido, perder o termo ou não saber que vídeos depende dele** (agência; evidência media; verificação: parcial)

> **Correção da verificação:** Imagem e depoimento de paciente. Imagem que revela condição de saúde é dado pessoal sensível (LGPD art. 5º, II e art. 11), e o consentimento precisa ser específico e destacado. Pela Res. CFM 2.336/2023 (art. 14), imagem de paciente só pode ser usada com finalidade educativa, com autorização do paciente e anonimato garantido mesmo com essa autorização, sem edição e com o antes e depois mostrando evoluções satisfatórias e insatisfatórias e complicações. O Código de Ética Médica (art. 75) veda paciente reconhecível em anúncio mesmo com autorização. A autorização pode ser retirada a qualquer momento. O Parecer CREMAM 21/2018 (regional) exige TCLE para qualquer divulgação.

*No sistema:* Cadastro de "Pessoas filmadas" (paciente, colaborador, figurante) com termo de autorização digital: finalidade específica, canais, prazo, ciência de que pode revogar, assinatura e data. Cada vídeo é marcado "Contém pessoa identificável", e uma peça marcada não passa para "Aprovado para postar" sem termo válido vinculado (bloqueio com mensagem: "Falta o termo de imagem de Fulana. Anexe ou envie para assinatura"). Uma revogação ou vencimento gera a lista dos posts afetados. Antes/depois tem checklist CFM: indicação, evolução, possíveis complicações, sem promessa de resultado. O termo, como dado sensível, fica fora do webroot e só é acessível a papéis autorizados.

*Fontes:* [Parecer 21/2018 (sistema de normas do CFM, pasta CRM-AM)](https://sistemas.cfm.org.br/normas/arquivos/pareceres/AM/2018/21_2018.pdf), 2018; [UFU: TCC sobre publicidade odontológica e LGPD](https://repositorio.ufu.br/bitstream/123456789/36704/1/PublicidadeOdontol%c3%b3gicaLei.pdf); [CFM atualiza resolução da publicidade médica](https://portal.cfm.org.br/noticias/cfm-atualiza-resolucao-da-publicidade-medica), 2023; [Posso usar foto de paciente no Instagram da clínica? O que a LGPD exige](https://juridicocerto.com/p/thiago-reis2/artigos/posso-usar-foto-de-paciente-no-instagram-da-clinica-o-que-a-lgpd-exige-7877)

**VID-12. O cliente aprova uma prévia que não mostra como o Reel fica no Instagram: legenda e texto cobertos pela interface, corte 4:5 no feed, e a reclamação vem depois de publicado** (cliente; evidência fraca; verificado)

A interface do Reels (nome, legenda, botões) cobre partes do quadro 9:16, e o feed recorta em 4:5. Ferramentas de edição oferecem sobreposição de zona segura, e um blog de fornecedor recomenda que o cliente aprove já vendo essa sobreposição. As fontes são de fornecedores e os números de pixels divergem.

*No sistema:* O player de aprovação mostra a moldura de celular 9:16, com sobreposição opcional da interface do Reels e com o recorte 4:5 do feed ("Ver como aparece no feed"). A legenda, a capa e o vídeo são aprovados juntos na mesma tela, porque o sistema não publica e o cliente precisa ver o post como vai ficar. No celular, o player ocupa a tela inteira.

*Fontes:* [TryMyPost: Cut Client Revisions by 60%](https://www.trymypost.com/blog/ai-social-media-client-revisions-workflow-2026), 2026; [Instagram Reels Safe Zones: The 2026 Guide](https://www.trymypost.com/blog/instagram-reels-safe-zones-2026), 2026; [Kapwing: Instagram Reels Safe Zones](https://www.kapwing.com/video-editor/instagram-reels/safe-zone)

**VID-13. Música do Reel: o cliente quer a música do momento, mas perfis comerciais não têm acesso à biblioteca licenciada e usar faixa de licença pessoal em conteúdo de marca viola a licença** (agência; evidência media; verificado)

O Instagram restringe a biblioteca de músicas para certas contas comerciais e não divulga a lista; a alternativa oficial é a Coleção de Sons da Meta ou faixas licenciadas para uso comercial. Para clínica, que é perfil comercial, isso costuma virar atrito na aprovação.

*No sistema:* Cada peça tem o campo "Trilha", com a origem (Coleção de Sons da Meta, banco licenciado com o nº da licença, ou áudio original) e uma instrução para quem posta ("Adicionar áudio X no app ao publicar"), já que o sistema não publica. No portal, uma dica ao lado do campo diz: "Perfis comerciais podem não ter acesso a músicas em alta. Usamos trilhas liberadas para uso comercial."

*Fontes:* [Canaltech: Por que algumas músicas não aparecem no Instagram](https://canaltech.com.br/redes-sociais/por-que-algumas-musicas-nao-aparecem-no-instagram/); [Foximusic: Direitos autorais da música do Instagram Reels: Guia Jurídico de 2026](https://www.foximusic.com/blog/pt/guia-legal-de-direitos-autorais-de-musica-para-reels-do-instagram/), 2026

**VID-14. Projeto avulso ou pacote mensal: difícil controlar quantos vídeos, sessões e rodadas estão incluídos e o que vira cobrança extra** (agência; evidência media; verificação: parcial)

> **Correção da verificação:** Pacote mensal ou avulso: clientes já pedem preço por pacote (ex.: 8 Reels por mês de até 1min30 mais um teste pago, Workana, mai/2025). Não há evidência direta de que controlar o saldo seja uma dor relatada; é uma inferência de produto. Força: fraca.

*No sistema:* O orçamento tem dois modelos. No "Pacote mensal", com recorrência no financeiro, o cliente contrata N Reels, M sessões de gravação e R rodadas por peça, e o portal mostra o saldo do mês: "5 de 8 Reels usados em dezembro". No "Projeto avulso", há entregáveis e parcelas (sinal na assinatura, saldo na aprovação final). Rodada extra, sessão extra, material bruto e remarcação tardia viram lançamentos avulsos no contas a receber, com origem rastreável (peça, data, quem aceitou).

*Fontes:* [Workana: vaga de edição de Reels](https://www.workana.com/pt/job/edicao-de-reels-em-ingles-e-portugues-preferencia-por-mulheres); [Vidico: video retainer packages](https://vidico.com/news/video-retainer-packages/); [Contra: One-off project vs retainer for your Reels strategy](https://contra.com/p/OXYAXoZq-one-off-project-vs-retainer-which-is-best-for-your-reels-strategy)

**VID-15. O cliente não quer criar conta, instalar app ou aprender uma ferramenta de revisão e volta a mandar notas por e-mail ou WhatsApp** (cliente; evidência media; verificado)

É difícil fazer alguns clientes adotarem ferramentas de revisão, e alguns testam e voltam aos velhos hábitos. As ferramentas líderes resolvem isso deixando o convidado revisar sem conta, mesmo assim há relatos de problemas de login com clientes.

*No sistema:* O cliente entra por link mágico, sem senha e com validade, aberto direto do WhatsApp no celular. A tela de revisão é mobile-first, com três ações grandes: "Aprovar", "Pedir ajuste" e "Comentar neste momento". Não há instalação, e o primeiro acesso mostra um tutorial de 3 passos. O portal completo, com login, fica para o administrador da clínica; o aprovador do dia a dia só precisa do link.

*Fontes:* [ProVideo Coalition: 10 tips to use review and approval services](https://www.provideocoalition.com/10-tips-to-use-review-and-approval-services/); [Frame.io Help: Review links explained for clients](https://help.frame.io/en/articles/1161479-review-links-explained-for-clients); [G2: Wipster reviews](https://www.g2.com/products/wipster/reviews)

**Regras citadas nesta frente**

- *Publicidade médica (vídeo, depoimento, antes e depois):* A Resolução CFM 2.336/2023, em vigor desde 11/03/2024, permite antes e depois desde que o paciente não seja identificado ou autorize, e desde que a publicação traga indicação, evolução satisfatória e insatisfatória e possíveis complicações, sem prometer resultado. O médico pode repostar elogios e depoimentos, mas não de forma reiterada. Imagens do consultório e da equipe são permitidas sem identificar paciente. Fica vedado o sensacionalismo. ([fonte](https://portal.cfm.org.br/noticias/cfm-atualiza-resolucao-da-publicidade-medica)) Implicação: Checklist CFM obrigatório para peças de antes e depois e de depoimento antes de "Aprovado para postar"; campo "Paciente identificável? sim/não"; aviso de depoimento repetido (o mesmo paciente ou o mesmo depoimento usado mais de uma vez num período). **Verificação (parcial):** As datas conferem: resolução de 13/07/2023, publicada no DOU em 13/09/2023, em vigor desde 11/03/2024. ERRO: o antes e depois NÃO vale 'se o paciente não for identificado OU autorizar'. O art. 14 exige finalidade educativa e, para imagem própria, autorização do paciente E anonimato garantido mesmo com autorização. Também veda edição ou manipulação, exige texto educativo e pede que a fonte de imagem de banco seja citada. A autorização pode ser retirada a qualquer momento. Depoimentos e elogios: podem ser repostados se não for de forma reiterada, devem ser sóbrios e não podem ter adjetivos de superioridade nem promessa de resultado. O Código de Ética Médica (Res. CFM 2.217/2018, art. 75) proíbe paciente reconhecível em anúncio mesmo com autorização. O campo 'Paciente identificável? sim' deve BLOQUEAR o uso em publicidade, não apenas exigir termo. Fontes: CFM (portal), ConJur, Migalhas. O PDF oficial não pôde ser lido porque o host está bloqueado na sessão.
- *Termo de uso de imagem de paciente:* O Parecer 21/2018, publicado no sistema de normas do CFM (pasta CRM-AM), exige TCLE para divulgar imagem de paciente, qualquer que seja a finalidade. ([fonte](https://sistemas.cfm.org.br/normas/arquivos/pareceres/AM/2018/21_2018.pdf)) Implicação: Nenhum vídeo com paciente identificável pode ser aprovado sem termo assinado e vinculado à peça; o termo é guardado como documento sensível. **Verificação (parcial):** O parecer existe e a ementa diz que 'é necessária a obtenção de TCLE para divulgação de imagens de pacientes, independentemente do fim'. Mas é do CREMAM (conselho regional, sem força nacional) e de 2018, anterior à Res. 2.336/2023. A implicação está errada: termo assinado não autoriza vídeo com paciente identificável em publicidade (CEM art. 75; Res. 2.336, art. 14, anonimato mesmo com autorização). Correção: termo obrigatório mesmo para imagem anonimizada, e bloqueio de paciente identificável em peça publicitária.
- *LGPD: imagem de paciente como dado sensível:* Dado relativo à saúde é dado pessoal sensível (art. 5º, II) e seu tratamento segue o art. 11. O consentimento deve ter finalidade determinada, e autorizações genéricas são nulas (art. 8º, §4º). Cabe ao controlador provar o consentimento (art. 8º, §2º). ([fonte](https://blog.grancursosonline.com.br/lei-13-709-2018-lgpd-consentimento-e-requisitos-de-validade-art-8/amp/)) Implicação: O termo digital deve dizer a finalidade (ex.: "Reels no Instagram da Clínica X"), os canais e o prazo; o sistema guarda a prova (quem, quando, texto aceito, versão do termo) e restringe o acesso por papel.
- *LGPD: revogação do consentimento:* O titular pode revogar o consentimento a qualquer momento, por procedimento gratuito e facilitado (art. 8º, §5º). A revogação não desfaz o tratamento anterior, mas o titular pode pedir a eliminação (art. 18, VI). ([fonte](https://www2.camara.leg.br/legin/fed/lei/2018/lei-13709-14-agosto-2018-787077-normaatualizada-pl.html)) Implicação: Ação "Registrar revogação" no cadastro da pessoa filmada, que lista os posts e mídias afetados, bloqueia novos usos e cria uma tarefa "Remover/arquivar posts" (manual, já que o sistema não publica).
- *Aprovação por WhatsApp como prova:* A jurisprudência aceita conversas de WhatsApp quando são fidedignas, mas um print pode ser desconsiderado: o STJ já invalidou capturas de tela sem cadeia de custódia. A ata notarial dá fé pública, porém custa caro. ([fonte](https://www.conjur.com.br/2024-mai-17/prints-de-whatsapp-como-prova-valida-e-seu-standard-probatorio//?print=1)) Implicação: A aprovação formal fica no sistema, com log imutável (usuário, data e hora em UTC, IP, ID da versão, hash do arquivo, texto do aceite) e comprovante em PDF; o "ok" do WhatsApp entra só como registro auxiliar, sem valer como aprovação. **Verificação (parcial):** As decisões do STJ que invalidaram prints sem cadeia de custódia são criminais (ex.: AgRg no HC 828.054/RN, 5ª Turma, 23/04/2024). A Corte Especial (Inq 1.658/DF, fev/2025) passou a exigir que se demonstre a quebra efetiva da cadeia. Num litígio civil de prestação de serviço, vale o CPC: art. 422 §1º (foto digital ou print faz prova; se impugnado, exige autenticação ou perícia) e art. 384 (ata notarial). A implicação (log com hash e PDF, e o WhatsApp só como registro auxiliar) continua correta, mas o texto não deve sugerir que print 'não vale' no cível.
- *Guarda de arquivos de vídeo:* Não há prazo legal para o prestador guardar o material; o prazo tem de constar no contrato. ([fonte](https://www.epics.com.br/blog/contrato-de-video)) Implicação: Campo obrigatório "Prazo de guarda" no gerador de contrato e expurgo automático com aviso prévio, alinhado à regra de mídia temporária do sistema.
- *Música em Reels de perfil comercial:* Pela política do Instagram, certas contas comerciais não acessam a biblioteca de músicas licenciadas; usar faixa de licença não comercial em conteúdo de marca viola a licença. ([fonte](https://canaltech.com.br/redes-sociais/por-que-algumas-musicas-nao-aparecem-no-instagram/)) Implicação: Campo de trilha com a origem e a licença na peça, e texto de orientação no portal do cliente.

### Clientes (médicos e clínicas) e aprovação de posts

**APROV-01. O cliente não quer criar conta, lembrar senha nem instalar app para aprovar. Ignora o portal e responde por mensagem.** (cliente; evidência forte; verificado)

O problema aparece em várias fontes de mercado: portal com login é "mais uma senha" para um site que o cliente abre uma vez por mês. Em reviews do Planable, usuários dizem que parte dos clientes não gosta de entrar no software. No Planable, só aprova quem tem conta de Approver; o link público serve apenas para ver e comentar. ContentStudio, Later, Reportei Flux e Sked já aprovam por link sem login.

*No sistema:* A aprovação usa um link mágico por post ou por lote, que abre no navegador do celular sem senha e sem app. Na primeira decisão, a tela pede só o nome (o telefone ou e-mail já vem do link) e grava esses dados. O link tem validade, pode ser reemitido e revogado, e o portal com login fica opcional. Texto do link: "Você não precisa criar conta. Toque em Aprovar ou Pedir ajuste."

*Fontes:* [Client Approval Workflows That Make You Chase (SocialPilot)](https://www.socialpilot.co/blog/fix-client-approval-workflows); [Planable Reviews (Capterra)](https://capterra.com/p/171744/Planable/reviews/), 2026; [How to get Client Approval for content in Planable](https://help.planable.io/hc/en-us/articles/22581435847324-How-to-get-Client-Approval-for-content-in-Planable); [Mobile responsive shareable links (ContentStudio)](https://docs.contentstudio.io/article/1137-mobile-responsive-shareable-links)

**APROV-02. O médico tem pouco tempo, aprova pelo celular entre atendimentos e adia a revisão para quando estiver no computador.** (cliente; evidência media; verificação: parcial)

> **Correção da verificação:** Força fraca a média. Fornecedores recomendam lotes menores, prazos e lembretes, e no marketing médico recomenda-se concentrar o tempo do médico em janelas fixas de gravação (MedicinaSA). O hábito de aprovar pelo celular é hipótese a validar com os clientes.

*No sistema:* A tela de aprovação é mobile-first, com botões grandes (Aprovar / Pedir ajuste), um item por tela com swipe e o botão "Aprovar todos os que vi" no fim do lote. O topo mostra o resumo do esforço ("3 posts · cerca de 2 min"). O sistema sugere lotes semanais pequenos em vez de um mês inteiro de uma vez.

*Fontes:* [Client approval workflow for social media posts (Weekbird)](https://weekbird.app/guides/how-to-get-client-approval-on-social-posts); [Vídeo na clínica é questão de gestão, e não de marketing (MedicinaSA)](https://medicinasa.com.br/video-clinica-gestao/); [How to get your clients to approve content on time (HeyOrca)](https://www.heyorca.com/blog/how-to-get-your-clients-to-approve-content-on-time)

**APROV-03. O feedback se espalha por WhatsApp, e-mail e ligações, e ninguém sabe qual versão foi aprovada (o "joinha" de três dias atrás).** (todos; evidência forte; verificado)

Cenário típico descrito pelo mercado: o cliente responde o e-mail, depois manda "mais uma coisa" no WhatsApp, e outra pessoa comenta na planilha. São três canais com opiniões parciais. O WhatsApp é o canal dominante das empresas brasileiras, então vai continuar sendo o meio de aviso.

*No sistema:* O WhatsApp serve para avisar, não para decidir. O botão "Enviar pelo WhatsApp" abre o wa.me com uma mensagem pronta e o link de aprovação. A decisão e os comentários ficam só no post. Se o cliente comentar no WhatsApp, a equipe usa "Registrar comentário recebido por WhatsApp", que fica marcado como "registrado pela agência" e não conta como aprovação. A página do post mostra qual versão está aprovada.

*Fontes:* [Stop screenshot approvals (Kontentino)](https://www.kontentino.com/blog/stop-screenshot-approvals-social-media/); [Social Media Client Approvals (Kontentino)](https://www.kontentino.com/blog/social-media-client-approval/); [How Much Is Your Content Approval Process Really Costing (SocialPilot)](https://www.socialpilot.co/blog/hidden-cost-of-client-approvals-in-agency); [WhatsApp é utilizado por 95% das empresas brasileiras (Olhar Digital)](https://olhardigital.com.br/2023/10/28/internet-e-redes-sociais/whatsapp-e-utilizado-por-95-das-empresas-brasileiras-mostra-pesquisa/), 2023-10-28

**APROV-04. O cliente não responde ou demora, e a agência perde horas cobrando aprovação. O post atrasa ou sai sem aval.** (agência; evidência forte; verificação: parcial)

> **Correção da verificação:** Blogs de fornecedores (SocialPilot, mLabs, HeyOrca) descrevem agências travadas esperando aprovação e recomendam prazos, lembretes automáticos, lotes menores e aprovador substituto. Os números de tempo perdido não foram verificados.

*No sistema:* Cada pedido de aprovação tem prazo visível ("Responder até sex, 10/01"). Os lembretes são automáticos (ex.: 24h antes e no vencimento), por e-mail e com mensagem pronta para WhatsApp. O painel da agência mostra "Pendentes há X dias" por cliente, com escalonamento para um aprovador substituto. Sem resposta, o post nunca é dado como aprovado em silêncio: a tela mostra "Prazo vencido – reagendar ou falar com o cliente".

*Fontes:* [The Single Approver Problem (SocialPilot)](https://www.socialpilot.co/blog/single-approver-problem-social-media-agency); [Como acelerar (e automatizar) a aprovação de posts (mLabs)](https://www.mlabs.com.br/blog/aprovacao-de-posts); [How to get your clients to approve content on time (HeyOrca)](https://www.heyorca.com/blog/how-to-get-your-clients-to-approve-content-on-time); [Planable Reviews (Capterra)](https://capterra.com/p/171744/Planable/reviews/)

**APROV-05. Falta prova de aprovação (quem, quando, qual versão). Num conflito, a agência só tem print de WhatsApp.** (agência; evidência forte; verificado)

Concorrentes vendem a trilha de auditoria como diferencial: Reportei Flux pede nome e e-mail e guarda o histórico de decisões; ContentStudio grava nome e e-mail de quem aprova pelo link; Later registra comentários e horários de envio e aprovação; Sked registra cada aprovação e edição.

*No sistema:* Cada decisão grava um registro imutável: versão do post, hash do conteúdo (arte + legenda), nome digitado, destinatário do link, data e hora em UTC, IP e navegador. O sistema gera um comprovante por post e um relatório mensal de aprovações em PDF, e a página do post traz o bloco "Histórico de aprovação".

*Fontes:* [Aprovação de conteúdo e posts por link (Reportei Flux)](https://reportei.com/reportei-flux-aprovacao-de-conteudo/); [Share posts for approval with a public link (ContentStudio)](https://docs.contentstudio.io/article/957-share-posts-for-approval-with-a-public-link); [Team Collaboration and Content Approvals (Later)](https://help.later.com/hc/en-us/articles/40954654500375-Team-Collaboration-and-Content-Approvals); [Approvals (Sked Social)](https://skedsocial.com/features/approvals.md)

**APROV-06. O post muda depois de aprovado (ou sai uma versão diferente da aprovada), e as rodadas de ajuste não acabam.** (agência; evidência media; verificado)

O mercado defende controle de versões com histórico, para garantir que a versão publicada é a aprovada. Rodadas infinitas são tratadas com limite contratual (1 ou 2 rodadas) e separando ajuste pequeno de refação.

*No sistema:* A aprovação fica amarrada à versão. Qualquer edição em post aprovado volta o status para "Aguardando aprovação" e invalida o link anterior, com o aviso "Você alterou um post já aprovado; o cliente precisará aprovar de novo". A tela compara as versões lado a lado. Um contador de rodadas por post alerta quando passa do limite contratado, e o pedido do cliente é classificado como ajuste ou refação.

*Fontes:* [Como acelerar a aprovação de posts (mLabs)](https://www.mlabs.com.br/blog/aprovacao-de-posts); [How to Stop Endless Client Revision Rounds (ZoomSphere)](https://www.zoomsphere.com/blog/how-to-stop-endless-client-revision-rounds-in-agency-content-workflows); [Conheça os principais impactos do retrabalho (RD Station)](https://www.rdstation.com/blog/agencias/estruturar-time-e-processos-da-agencia/retrabalho/)

**APROV-07. Na clínica, várias pessoas opinam (sócios, diretor técnico, secretária ou marketing), com feedback conflitante. Ou então um aprovador único vira gargalo.** (cliente; evidência media; verificação: parcial)

> **Correção da verificação:** Pela Res. CFM 2.336/2023, o diretor técnico-médico responde pela divulgação da clínica e o médico pela própria. Por isso é prudente que o diretor técnico seja o decisor dos posts institucionais; é escolha do produto, não exigência literal da norma.

*No sistema:* Cada cliente tem seus aprovadores com papéis: Decisor final, Revisor (comenta, não decide) e Só acompanha. O modo de aprovação é configurável (qualquer decisor ou sequencial). Em clínica, o diretor técnico (nome + CRM) é obrigatório como decisor dos posts institucionais. A tela consolida os comentários de todos antes de virar ajuste para a equipe.

*Fontes:* [Client Approval Workflows That Make You Chase (SocialPilot)](https://www.socialpilot.co/blog/fix-client-approval-workflows); [Workflow de aprovação de posts (mLabs)](https://mlabs.com.br/funcionalidades/aprovacao-de-posts); [Vídeo na clínica é questão de gestão (MedicinaSA)](https://medicinasa.com.br/video-clinica-gestao/)

**APROV-08. O cliente quer ver o post como vai ficar (feed, carrossel, legenda, reels, grade do perfil) antes de aprovar.** (cliente; evidência media; verificação: parcial)

> **Correção da verificação:** Ferramentas como a HeyOrca oferecem prévia da grade do Instagram por link, filtrável por status. Que o cliente aprova mais rápido vendo a prévia é argumento de fornecedor. Força fraca.

*No sistema:* A prévia imita o Instagram sem publicar nada: feed 4:5 e 1:1, carrossel com swipe, legenda cortada em "... mais", capa do reels e story 9:16, com o nome e a foto do perfil do cliente. A aba "Como fica o perfil" mostra a grade com os próximos posts. A mídia é sempre servida com controle de acesso.

*Fontes:* [Client approval workflow (Weekbird)](https://weekbird.app/guides/how-to-get-client-approval-on-social-posts); [Shareable Instagram grid preview (HeyOrca)](https://www.heyorca.com/blog/shareable-instagram-grid-preview-heyorca)

**APROV-09. O cliente quer o calendário do mês e saber, num relance, o que está pendente com ele.** (cliente; evidência media; verificado)

Concorrentes brasileiros mostram calendário editorial e histórico de aprovações no mesmo lugar, e o link de aprovação lista todos os posts do período.

*No sistema:* A página do cliente mostra o calendário do mês com status por cor e texto (Aguardando você, Ajuste pedido, Aprovado, Publicado manualmente) e um contador no topo ("3 posts aguardando sua aprovação"). Sem pendências, aparece "Nada pendente. Próximo lote previsto para 15/01.".

*Fontes:* [Link de aprovação de posts (Reportei Flux)](https://reportei.com/link-de-aprovacao-de-posts-reportei-flux/); [Calendário (mLabs)](https://mlabs.com.br/funcionalidades/calendario)

**APROV-10. Briefing incompleto e ideia não validada levam a refazer a arte inteira depois.** (agência; evidência media; verificado)

A Reportei já separa a aprovação de pauta (ideia e briefing) da aprovação do post. Guias brasileiros apontam o retrabalho como o maior vilão do social media e o briefing como forma de reduzi-lo.

*No sistema:* Antes da produção existe a etapa "Pauta": tema, objetivo, formato, data e observações de compliance, aprovada pelo cliente no mesmo link do post. O briefing tem campos obrigatórios (público, mensagem-chave, CTA, se envolve paciente, se tem preço). Pauta aprovada vira post em rascunho já vinculado a ela.

*Fontes:* [Aprovação de pautas no Flux](https://reportei.com/central-de-ajuda/aprovacao-de-pautas-no-flux/); [Briefing para social media (mLabs)](https://www.mlabs.com.br/blog/briefing-para-social-media)

**APROV-11. Pedir material ao cliente (fotos da clínica, dados do médico, documentos) trava a produção, porque o cliente atrasa o envio.** (agência; evidência fraca; verificado)

Coletar conteúdo é apontado como uma das principais causas de atraso em projetos de agência. A recomendação é ter formulário estruturado de pedido e biblioteca de materiais por cliente. As fontes são principalmente de fornecedores.

*No sistema:* "Pedido de material" com checklist por item (ex.: foto da equipe, CRM/RQE atualizado, termo de autorização de imagem do paciente), upload pelo celular via link sem login, prazo e lembrete. O post dependente fica "Bloqueado: aguardando material do cliente" e a pendência aparece na mesma página de aprovações.

*Fontes:* [How Agencies Can Eliminate the Content Collection Bottleneck (EasyContent)](https://easycontent.io/resources/eliminate-content-collection-bottleneck-for-agencies/); [A Better Agency Workflow for Content Requests (Postly)](https://blog.postly.ai/a-better-agency-workflow-for-content-requests/)

**APROV-12. Post médico precisa passar pela checagem ética do CFM antes de ir ao ar. O risco de denúncia e processo ético recai sobre o médico, mas o erro costuma nascer na agência.** (todos; evidência forte; verificação: parcial)

> **Correção da verificação:** Pontos de risco: falta de identificação (nome, CRM, RQE), promessa de resultado, especialidade não comprovada e exposição de paciente. O CRM pode abrir processo de ofício a partir das redes sociais, e o CFM homologou IA para detectar publicidade irregular (anunciada em 2025, lançada em jun/2026, com análise humana obrigatória nos CRMs). Na Bahia, as punições foram de 19 (2022) para 22 (2024).

*No sistema:* Checklist de conformidade CFM obrigatório antes de enviar para aprovação (identificação; contém paciente?; antes e depois?; preço ou promoção?; título de especialista?). Alertas por termos de risco ("garantido", "100%", "sem dor", "o melhor", "resultado definitivo"). Na aprovação, o médico ou diretor técnico confirma: "Revisei este conteúdo e assumo a responsabilidade pela divulgação (Res. CFM 2.336/2023)". A agência nunca aprova em nome do cliente.

*Fontes:* [Publicidade médica – apresentação coletiva (CRM-PR)](https://crmpr.org.br/uploadAddress/Publicidade-medica-apresentacao-coletiva-12-09-(1)[6052].pdf); [Atividade judicante e ética médica (CFM)](https://portal.cfm.org.br/noticias/atividade-judicante-e-etica-medica-em-foco-no-segundo-dia-do-encontro-nacional-de-corregedores-e-assessores-juridicos/); [Punição por publicidade médica em redes sociais cresce na Bahia (A Tarde)](https://atarde.com.br/bahia/punicao-por-publicidade-medica-em-redes-sociais-cresce-35-na-bahia-1332977); [Processo Ético no CRM (Aurum)](https://www.aurum.com.br/blog/processo-etico-crm/)

**APROV-13. Para usar a imagem de um paciente (antes e depois, depoimento, foto no consultório), é preciso um termo específico e a prova de que ele existe. Hoje esse termo se perde ou é confundido com o TCLE ou o prontuário.** (todos; evidência forte; verificado)

Imagem clínica é dado de saúde, portanto dado sensível na LGPD (art. 5º II e art. 11). O consentimento para divulgação precisa ser específico, destacado, demonstrável, separado do consentimento de tratamento e revogável. Esconder o rosto não basta para anonimizar (tatuagem, cicatriz, voz, legenda). Mesmo com termo, as regras do CFM continuam valendo (anonimato e proibição de paciente identificável).

*No sistema:* Registro de "Autorização de uso de imagem" vinculado à mídia: arquivo do termo, finalidade, canais, prazo e data de revogação, guardado fora do webroot e só visível a quem tem permissão. Post com paciente não segue para aprovação sem autorização vinculada ou declaração do médico. Se o termo for revogado, o sistema alerta: "Autorização revogada: remova manualmente o post publicado em DD/MM". No portal do cliente aparece só "Autorização registrada", sem dados do paciente.

*Fontes:* [Posso usar foto de paciente no Instagram da clínica? (Jurídico Certo)](https://juridicocerto.com/p/thiago-reis2/artigos/posso-usar-foto-de-paciente-no-instagram-da-clinica-o-que-a-lgpd-exige-7877); [Quando a intimidade do paciente se torna risco para as clínicas (Migalhas)](https://www.migalhas.com.br/depeso/455094/quando-a-intimidade-do-paciente-se-torna-risco-para-as-clinicas); [Sorria, sua foto será postada: limites do consentimento (Migalhas)](https://www.migalhas.com.br/depeso/430304/sorria-sua-foto-sera-postada-limites-do-consentimento); [A imagem que promete sem dizer: antes e depois (Migalhas)](https://www.migalhas.com.br/depeso/455926/a-imagem-que-promete-sem-dizer-antes-e-depois-etica-e-direito-medico)

**APROV-14. Ferramentas cobram por assento de aprovador ou limitam a aprovação do cliente a planos caros, o que pesa para agência pequena com clínicas que têm vários decisores.** (agência; evidência fraca; verificação: parcial)

> **Correção da verificação:** Algumas ferramentas limitam o fluxo de aprovação do cliente a planos caros: no Planable, a conta de aprovador é gratuita, mas aprovação obrigatória e cliente como membro só existem no Pro e no Enterprise, e o multinível só no Enterprise. Há queixas de cobrança por usuário. Força fraca.

*No sistema:* Aprovadores e acompanhantes externos ilimitados, sem conta e sem custo por assento. O limite é por cliente ativo, não por pessoa.

*Fontes:* [How to get Client Approval for content in Planable](https://help.planable.io/hc/en-us/articles/22581435847324-How-to-get-Client-Approval-for-content-in-Planable); [Planable Reviews (Capterra/G2)](https://capterra.com/p/171744/Planable/reviews/)

**Regras citadas nesta frente**

- *Norma vigente e manual:* A Resolução CFM nº 2.336/2023 (datada de 13/07/2023 e publicada no DOU em 13/09/2023) regula a publicidade médica e vale desde 11/03/2024. Ela substituiu a Res. 1.974/2011. O Manual de Publicidade Médica da Codame/CFM foi lançado em março de 2024 para detalhar o que é permitido e o que é vedado. ([fonte](https://www.migalhas.com.br/depeso/430062/resolucao-cfm-2-336-23-publicidade-e-propaganda-medica)) Implicação: Os checklists e textos de ajuda citam a Res. 2.336/2023 e o Manual Codame 2024, nunca a 1.974/2011. O texto da regra fica num cadastro editável, para ser atualizado se a norma mudar.
- *Texto oficial e manual (referência):* PDF oficial da resolução e cópia do Manual Codame 2024 hospedada pelo CREMERO. ([fonte](https://cremero.org.br/wp-content/uploads/2024/07/CODAME___MANUAL_2024.pdf)) Implicação: Link fixo para os dois documentos no checklist de conformidade.
- *Identificação obrigatória:* O médico precisa informar nome, número do CRM seguido da palavra MÉDICO e especialidade ou área de atuação com RQE, quando registrada. O estabelecimento precisa informar o nome, o registro no CRM e o diretor técnico-médico com CRM (e RQE, se for estabelecimento de especialidade). O art. 6º estende essas exigências às redes sociais. ([fonte](https://crmpr.org.br/uploadAddress/Publicidade-medica-apresentacao-coletiva-12-09-(1)[6052].pdf)) Implicação: O cadastro do cliente tem campos obrigatórios (CRM/UF, RQE e especialidade; diretor técnico, CRM e RQE para clínica). O sistema gera o rodapé de identificação para legenda e bio e alerta quando faltar. Uma pessoa sem RQE não pode ser chamada de "especialista". **Verificação (parcial):** Confirmados por fontes secundárias: art. 4º I (nome e CRM seguido da palavra MÉDICO; especialidade com RQE quando houver) e art. 5º (estabelecimento informa o diretor técnico-médico com CRM e, quando exigível, RQE). Não confirmei a remissão ao 'art. 6º' para redes sociais. Conferir no texto oficial antes de citar o número.
- *Antes e depois:* Antes e depois é permitido com caráter educativo, ligado à especialidade registrada e com texto que traga indicações, evolução e possíveis complicações (inclusive resultados insatisfatórios). O paciente não pode ser identificado, mesmo que autorize, e a imagem não pode ser manipulada, retocada ou editada. ([fonte](https://www.correiobraziliense.com.br/brasil/2023/09/5124671-medicos-poderao-apresentar-antes-e-depois-de-pacientes.html)) Implicação: O post do tipo "Antes e depois" tem checklist obrigatório: texto educativo, indicações e complicações, especialidade com RQE, anonimização conferida e imagem sem retoque. O aprovador confirma cada item, e a mídia fica marcada como "não editar".
- *Antes e depois sem edição (CFM em reportagem):* Conselheira do CFM: o médico não pode "tratar ou maquiar" a fotografia nem usar Photoshop. Divulgar dados ou imagem do paciente exige consentimento por escrito. ([fonte](https://www.tnh1.com.br/noticia/nid/medicos-clinicas-e-hospitais-devem-seguir-novas-regras-de-publicidade/)) Implicação: No fluxo de antes e depois, o editor de imagem fica bloqueado e há aviso para a equipe de edição. A autorização escrita é anexo obrigatório.
- *Selfies, imagens, áudios e repostagens:* Selfies, imagens e áudios nas redes são permitidos desde que não prometam resultado nem sejam sensacionalistas. Publicações de pacientes ou terceiros que o médico repostar passam a ser publicações do médico e seguem as mesmas regras. ([fonte](https://www.migalhas.com.br/quentes/393424/cfm-muda-regra-e-permite-antes-e-depois-de-pacientes-na-internet)) Implicação: Repost de depoimento ou de story de paciente passa pelo mesmo fluxo de aprovação e checklist, com o tipo "Repostagem". **Verificação (parcial):** Repostagem conta como publicação do médico e selfie é permitida (CRM-PR). Falta um limite relevante: o CFM permite repostar elogios e depoimentos de pacientes desde que não seja de forma reiterada, e o depoimento não pode ter adjetivos de superioridade nem insinuar promessa de resultado. O fluxo de 'Repostagem' deveria contar a frequência e checar esses adjetivos.
- *Preços e promoções:* É permitido divulgar valor de consulta, meios e formas de pagamento e descontos em campanhas promocionais. É vedado vincular a venda casada, premiações e afins que desvirtuem a medicina como atividade-meio. Consórcios continuam proibidos. A oferta precisa ser clara e verdadeira, sem sensacionalismo. ([fonte](https://www.machadomeyer.com.br/inteligencia-juridica/life-sciences-e-saude/cfm-atualiza-regras-de-publicidade-medica)) Implicação: A marcação "Contém preço ou promoção" abre um checklist (condições claras, sem brinde, sorteio ou pacote casado). Termos como "sorteio", "brinde", "leve 2" e "consórcio" geram alerta. **Verificação (parcial):** Fontes secundárias confirmam o art. 9º VII: permite anunciar abatimentos e descontos em campanhas promocionais, sem venda casada nem premiação, e divulgar valor de consulta e formas de pagamento. Não confirmei 'consórcios continuam proibidos' (não consegui abrir o Machado Meyer). Conferir no texto oficial.
- *Promessa de resultado e sensacionalismo:* É vedado garantir, prometer ou insinuar bons resultados, assim como usar selo ou propaganda que induza garantia. A orientação é evitar afirmações sensacionalistas que levem a decisões desequilibradas. ([fonte](https://crmpr.org.br/uploadAddress/Publicidade-medica-apresentacao-coletiva-12-09-(1)[6052].pdf)) Implicação: Detector de termos de risco na legenda e no texto da arte ("garantido", "100%", "sem dor", "definitivo", "o melhor"). O post marcado fica "Revisão de compliance" antes de seguir para o cliente.
- *Pós-graduação x especialidade:* A pós lato sensu (e também a stricto sensu) só pode ser divulgada em forma de currículo, com o curso cadastrado no CRM e a expressão "NÃO ESPECIALISTA" em caixa alta. O TRF-1 manteve a regra e o STJ não conheceu o recurso. ([fonte](https://sanarmed.com/noticias/trf1-confirma-regra-cfm-divulgacao-pos-graduacao/)) Implicação: Campo de titulação no cadastro do médico. Se não houver RQE e o texto citar uma pós, o sistema exige o sufixo "NÃO ESPECIALISTA" e bloqueia a palavra "especialista".
- *Paciente identificável (CEM art. 75):* O art. 75 do Código de Ética Médica proíbe citar casos identificáveis ou exibir pacientes ou imagens que os tornem reconhecíveis em anúncios, mesmo com autorização. A Res. 2.336 exige anonimato mesmo autorizado e admite captura de imagem por terceiros só em partos. ([fonte](https://www.migalhas.com.br/coluna/migalhas-de-responsabilidade-civil/366566/publicidade-medica-em-redes-sociais-como-responsabilidade-civil)) Implicação: Se o post contém paciente identificável, o sistema dá alerta forte e pede justificativa (ex.: conteúdo institucional), com registro de quem decidiu seguir. **Verificação (parcial):** A regra está correta: o art. 75 do CEM proíbe paciente reconhecível mesmo com autorização, e o CFM informa que a Res. 2.336 só admite captação por terceiros em partos. Mas a fonte citada (Migalhas 366566) é de 24/05/2022, anterior à Res. 2.336, e não sustenta a parte sobre a resolução. Citar a notícia do CFM 'Resolução libera fotos como antes e depois'.
- *LGPD: imagem de paciente como dado sensível:* Dados de saúde, inclusive imagem clínica, são dados sensíveis (LGPD art. 5º II) com tratamento pelo art. 11. O consentimento para divulgação deve ser específico, destacado, demonstrável, separado do consentimento clínico e revogável a qualquer momento. ([fonte](https://juridicocerto.com/p/thiago-reis2/artigos/posso-usar-foto-de-paciente-no-instagram-da-clinica-o-que-a-lgpd-exige-7877)) Implicação: Entidade "Autorização de uso de imagem" com finalidade, canais, prazo, arquivo do termo e revogação, de acesso restrito e fora do webroot, sem dados sensíveis no portal. A revogação gera alerta acionável para retirar o post manualmente.
- *Responsabilidade e fiscalização:* O médico (pessoa física) responde pela própria divulgação e o diretor técnico-médico pela do estabelecimento. O CRM pode instaurar processo de ofício a partir de redes sociais, e o CFM informou ter IA homologada para detectar postagens irregulares. ([fonte](https://portal.cfm.org.br/noticias/atividade-judicante-e-etica-medica-em-foco-no-segundo-dia-do-encontro-nacional-de-corregedores-e-assessores-juridicos/)) Implicação: A decisão final é sempre do médico ou diretor técnico cadastrado, com declaração de responsabilidade registrada. A agência registra a "conferência interna" separada da aprovação do cliente.
- *Aprovação tácita (contrato):* Modelos de contrato de social media preveem prazo de resposta e aprovação tácita se o cliente não responder. Em doutrina, o silêncio só vale como anuência quando a pessoa interpelada podia ou devia responder. Não encontrei jurisprudência específica. ([fonte](https://www.migalhas.com.br/depeso/384585/quem-cala-consente-no-direito-privado)) Implicação: "Aprovação por decurso de prazo" vem desativada por padrão e só é configurável se o contrato do cliente prever. Quando usada, fica registrada como status distinto e nunca vale para posts com marcação CFM (paciente, antes e depois, preço). **Verificação (parcial):** A regra legal que faltou é o art. 111 do CC: o silêncio vale como anuência quando as circunstâncias ou os usos autorizam e a lei não exige declaração expressa. O STJ interpreta isso de forma restritiva. Manter desativado por padrão e excluir posts com marcação CFM está correto, até porque a responsabilidade ética é pessoal do médico.

### Galerias de prova e entrega (concorrentes)

**GAL-01. O cliente não acha onde baixar ou não consegue baixar as fotos (pior no celular) e acaba pedindo ajuda ao fotógrafo.** (cliente; evidência forte; verificado)

Reclamação recorrente nas reviews de Pixieset e Pic-Time. Muitas vezes a causa é configuração: permissão de download por galeria ou por tipo de usuário, PIN, tamanhos liberados.

*No sistema:* Na nossa galeria, baixar é a etapa final e só aparece depois da aprovação. Um botão único e grande, 'Baixar fotos aprovadas'. O .zip é gerado por Job com ZipArchive, porque nenhuma requisição pode passar de 10s, e o link temporário vai por e-mail/WhatsApp quando ficar pronto. No celular, o download é por foto, com dica contextual: 'No iPhone: toque e segure a foto > Salvar na Fotos'. Quando o download estiver bloqueado, a mensagem diz o motivo e o próximo passo.

*Fontes:* [Pic-Time – Trustpilot (UK), pág. 3](https://uk.trustpilot.com/review/pic-time.com?page=3); [Pixieset – Capterra NZ](https://www.capterra.co.nz/software/207189/pixieset); [Pixieset Reviews – Capterra](https://capterra.com/p/207189/Pixieset/reviews/), 2023; [Comparativo Pixieset vs Pic-Time (Aftershoot)](https://aftershoot.com/?p=78978), 2025-08

**GAL-02. O cliente marca as fotos mas não conclui o envio, porque não acha o botão de finalizar. A agência fica esperando sem saber.** (cliente; evidência media; verificado)

O Pic-Time automatizou lembretes justamente por isso. Plataformas brasileiras vendem 'prazo + lembrete automático' como recurso.

*No sistema:* Barra fixa no rodapé com contador ('8 de 20 escolhidas') e o botão 'Enviar minha escolha' sempre visível. Antes de enviar, uma tela de revisão. No painel, o status 'Em seleção, ainda não enviada' com a data da última atividade. Prazo opcional, com lembrete automático pelo Scheduler (Schedule::call). Depois do envio, a confirmação: 'Recebemos sua escolha em dd/mm às hh:mm'.

*Fontes:* [Alboom Proof – Software Advice](https://www.softwareadvice.com/cms/alboom-proof-profile/); [Pic-Time – How do I request a Client Selection?](https://help.pic-time.com/en/articles/7831183-how-do-i-request-a-client-selection); [EPICS – 5 dicas para seleção rápida](https://epics.com.br/blog/5-dicas-para-organizar-a-galeria-para-uma-selecao-rapida)

**GAL-03. O cliente tira print ou salva a prévia em vez de aprovar ou comprar. Bloqueio de clique direito e de screenshot é só dissuasão.** (fotógrafo; evidência forte; verificado)

Todos os fornecedores admitem que não conseguem impedir capturas: no celular, o toque longo salva a imagem, e sempre dá para fotografar a tela.

*No sistema:* A galeria de prova serve só uma prévia reduzida (ex.: 1600px no lado maior, JPEG q≈70) com marca d'água aplicada no servidor (GD), sempre via MediaController. O original nunca sai antes da liberação. Clique direito, arrastar e long-press ficam bloqueados (CSS -webkit-touch-callout:none, user-select) apenas como dissuasão. A interface não promete bloquear print. Texto de tela: 'As prévias têm marca d'água e resolução reduzida. Os arquivos finais são liberados depois da aprovação.'

*Fontes:* [Can I prevent clients from screenshotting or printing proofs?](https://www.uniquephoto.com/community/qa/can-i-prevent-clients-from-screenshotting-or-printing-proofs-in-an-online-gallery); [ShootProof – Screenshot Protection](https://www.shootproof.com/blog/screenshot-protection/); [Zenfolio – Release Notes: Screenshot Protection](https://zenfolio.com/features/release-notes/release-notes-screenshot-protection-june-16-2026/), 2026-06-16; [SmugMug – Protect my images](https://www.smugmughelp.com/hc/en-us/articles/18212607353108-Protect-my-images); [PhotoBiz – Protecting your images](https://blog.photobiz.com/blog-post/protecting-your-images-without-ruining-the-client-gallery-experience)

**GAL-04. Trocar a marca d'água exige reprocessar a galeria. Marca 'queimada' no upload não muda depois, e original sem marca vaza se ficar acessível.** (agência; evidência media; verificado)

*No sistema:* O original fica fora do webroot (disco local, serve=false). Os derivados com marca são gerados por Job, cada um gravando o hash da configuração da marca d'água. Se a configuração mudar, um Job regenera em lotes que cabem na janela de 45s, idempotente pela chave galeria+hash. Durante a regeneração continua servindo o derivado antigo. Regra: em estado 'prova', nenhuma rota entrega o original.

*Fontes:* [ShootProof – add, change, or remove watermarks](https://help.shootproof.com/hc/en-us/articles/115010233548-How-do-I-add-change-or-remove-watermarks-in-my-galleries); [Pic-Time – What is a burned watermark?](https://help.pic-time.com/en/articles/7905015-what-is-a-burned-watermark); [SmugMug – Watermark photos](https://www.smugmughelp.com/hc/en-us/articles/18212632250644-Watermark-photos)

**GAL-05. Controlar quantas fotos o pacote inclui e cobrar as extras sem planilha nem WhatsApp.** (fotógrafo; evidência forte; verificado)

É padrão de mercado. No Brasil, o Alboom tem modo livre, quantidade fixa e quantidade mínima com cobrança de extras. Os gringos usam limite por lista ou rótulo.

*No sistema:* Na configuração da galeria: 'Fotos incluídas no pacote' (N), 'Permitir escolher além do pacote?' e 'Valor por foto extra', ou pacotes de extras. O limite duro é opcional. O contador mostra '3 extras = R$ 150,00'. Ao enviar a escolha, uma Action gera um item em Contas a Receber vinculado ao cliente/orçamento. No MVP não há gateway: a agência marca como pago.

*Fontes:* [Alboom – Modo Livre x Quantidade Mínima](https://suporte.alboom.com.br/hc/pt-br/articles/4423330375309-Diferen%C3%A7a-entre-o-Modo-Livre-e-Quantidade-M%C3%ADnima-na-sele%C3%A7%C3%A3o-e-venda-de-fotos); [Alboom – Seleção com venda de fotos extras](https://suporte.alboom.com.br/hc/pt-br/articles/45325143963789-Como-criar-uma-galeria-de-sele%C3%A7%C3%A3o-de-fotos-com-venda-de-fotos-extras-no-Alboom-Proof-Gallery); [Pixieset – limitar fotos numa Favorite List](https://help.pixieset.com/hc/en-us/articles/115003009872-How-do-I-limit-the-number-of-photos-my-client-can-select-for-a-Favorite-List); [Pic-Time 2.0 – Client Selection](https://help.pic-time.com/en/articles/16191349-how-do-i-request-a-client-selection-in-pic-time-2-0); [ShootProof – Labels](https://www.shootproof.com/blog/labels-help-clients-pick-favorite-photos-fast/)

**GAL-06. É preciso provar o que o cliente aprovou e quando, travar a seleção depois do envio e reabrir de forma controlada.** (agência; evidência forte; verificado)

*No sistema:* Máquina de estados da galeria: rascunho → publicada → em seleção → escolha enviada (travada) → reaberta → concluída/expirada. As transições passam só por Gallery::transitionTo(); transição ilegal lança exceção. A trilha guarda quem enviou, data em UTC, IP e um snapshot da lista. O cliente vê 'Sua escolha foi enviada em 22/12 às 14:03' e não edita mais. A agência tem 'Reabrir para o cliente' com motivo obrigatório. O histórico é imutável.

*Fontes:* [Pic-Time – Selections](https://blog.pic-time.com/features/selections/); [Pic-Time – Request a Client Selection](https://help.pic-time.com/en/articles/7831183-how-do-i-request-a-client-selection); [Alboom – Status de galeria](https://suporte.alboom.com.br/hc/pt-br/articles/45471875268109-Status-de-galeria-como-acompanhar-o-andamento-das-galerias); [Filestage – track progress](https://help.filestage.io/en/articles/9112719-how-to-track-the-progress-of-your-projects-and-files)

**GAL-07. Saber se o cliente abriu, quem viu, o que favoritou e o que baixou.** (agência; evidência forte; verificado)

Padrão de mercado: todos têm log de atividade, quase sempre exportável.

*No sistema:* Tabela de eventos da galeria (abriu, viu foto, favoritou, comentou, enviou escolha, baixou) por visitante identificado. No painel: 'Aberta por Dra. Ana há 2 dias · 14 favoritas'. Exportação CSV. Galeria nunca aberta aparece como 'Ainda não aberta', nunca como '0 visitas' inventado. O portal do cliente não mostra telas técnicas.

*Fontes:* [Pic-Time – Gallery Dashboard](https://help.pic-time.com/en/articles/13470448-what-can-i-do-from-my-gallery-dashboard); [Pic-Time – User Activity](https://help.pic-time.com/en/articles/7905036-how-do-i-see-user-activity); [Pixieset – Download Activity](https://help.pixieset.com/hc/en-us/articles/360000930212-Reviewing-Collection-Download-Activity); [ShootProof FAQ](https://www.shootproof.com/frequently-asked-questions/); [ShootProof Release Notes](https://www.shootproof.com/release-notes), 2026-12

**GAL-08. Mais de uma pessoa decide (médico, sócio, secretária, marketing da clínica) e as opiniões chegam espalhadas.** (cliente; evidência media; verificado)

*No sistema:* Convidar vários revisores por e-mail. Cada um marca e comenta com o próprio nome, e a visão consolidada mostra '2 pessoas escolheram esta'. Só quem tem permissão de aprovar (client_admin) envia a escolha final; client_viewer só opina. Isso reaproveita a matriz Permission::forRole().

*Fontes:* [Pixieset – best photo gallery](https://blog.pixieset.com/blog/best-photo-gallery); [Pic-Time 2.0 – Client Selection](https://help.pic-time.com/en/articles/16191349-how-do-i-request-a-client-selection-in-pic-time-2-0); [Filestage – project workflow](https://filestage.io/project-workflow-management/)

**GAL-09. Pedir ajuste numa foto específica (retoque, corte, clarear) sem mandar print no WhatsApp.** (cliente; evidência forte; verificado)

*No sistema:* Comentário por foto com pino opcional na imagem (x/y relativos) e atalhos rápidos ('clarear', 'cortar', 'retocar pele', 'trocar por outra'). Lista de 'Ajustes pedidos' para a agência, que marca 'Ajuste feito' e sobe uma nova versão da foto mantendo o histórico.

*Fontes:* [picdrop FAQ](https://picdrop.com/web/faq); [Pixieset – best photo gallery](https://blog.pixieset.com/blog/best-photo-gallery); [Filestage – video review and approval](https://filestage.io/blog/video-review-and-approval/)

**GAL-10. Aprovar vídeo exige comentário no tempo exato, controle de versões e prazo. Por e-mail ou WhatsApp vira 'aos 1:23 mais ou menos'.** (videomaker; evidência forte; verificado)

*No sistema:* Player HTML5 com 'Comentar neste ponto', que grava os segundos e mostra marcadores na barra. Versões v1, v2… com a aprovação amarrada à versão (mesma lógica de current_version e idempotency key). Prazo com lembrete. Restrição da hospedagem (sem ffmpeg): o sistema não transcodifica nem queima marca em vídeo. A agência sobe a prévia já exportada do editor (MP4 H.264, 720p, com marca d'água) e o sistema serve com suporte a Range via MediaController. Uma marca sobreposta por CSS entra só como dissuasão.

*Fontes:* [Filestage – video review](https://filestage.io/blog/video-review-and-approval/); [Filestage – workflow](https://filestage.io/project-workflow-management/); [Frame.io – Review page (legado)](https://help.frame.io/en/articles/414306-sharing-your-files-as-a-review-page); [Frame.io amplia armazenamento V4](https://www.newsshooter.com/2025/04/02/frame-io-expands-storage-across-all-pro-team-enterprise-v4-plans/), 2025-04-02

**GAL-11. Galerias ficam no ar para sempre, ocupando espaço e com risco, ou somem sem aviso para o cliente.** (agência; evidência media; verificado)

*No sistema:* Data de expiração opcional por galeria (obrigatória quando há fotos de paciente). Até 3 lembretes automáticos para cliente e agência. Ao expirar, a página diz 'Esta galeria foi encerrada em dd/mm. Fale com a agência para reabrir.' A galeria fica oculta, não é apagada. Expurgo dos derivados depois de N dias, configurável, e originais conforme a política de retenção.

*Fontes:* [Pixieset – What's new (ago/2025)](https://blog.pixieset.com/blog/client-gallery-enhancement-2025/), 2025-08; [CloudSpot – roadmap](https://help.cloudspot.io/en/articles/1600543-what-the-cloudspot-team-is-working-on-next); [SLR Lounge – Pass+ is shutting down](https://www.slrlounge.com/pass-is-shutting-down-what-photographers-need-to-do-now/)

**GAL-12. Controlar o acesso (senha, PIN, e-mail) sem atrapalhar o cliente. Pedir só o e-mail não protege nada.** (todos; evidência forte; verificado)

*No sistema:* Link com token longo e aleatório, revogável; o ULID não basta como segredo. Senha ou PIN de 4 a 6 dígitos opcional, com limite de tentativas e mensagem 'PIN incorreto. Confira o PIN enviado pela agência.' Antes de marcar ou aprovar, o visitante informa nome e e-mail, com a explicação 'para a agência saber quem aprovou'. Galeria com noindex. Fotos de paciente exigem senha.

*Fontes:* [Pixieset – Downloads](https://help.pixieset.com/hc/en-us/articles/115003810212-Downloads); [Pixieset – central de ajuda (registro de e-mail)](https://help.pixieset.com/hc/en-us/articles/115002901751); [CloudSpot – Download PIN](https://help.cloudspot.io/en/articles/3327088-how-to-set-a-download-pin); [Frame.io – Secure Sharing](https://support.frame.io/en/articles/3332671-secure-sharing-and-inbox)

**GAL-13. Ferramentas cobram em dólar ou euro por armazenamento ou por usuário, com reajustes e comissão no plano grátis. Para uma agência pequena o custo soma.** (agência; evidência media; verificado)

*No sistema:* O sistema próprio elimina a mensalidade em moeda estrangeira, mas o disco da hospedagem compartilhada é finito. Precisa de um painel de uso de disco por cliente e galeria, derivados leves e alerta quando o uso passar de 80%. Política padrão: galeria concluída há 90 dias perde as prévias, e os originais vão para arquivo fora (ex.: Drive do cliente). Uso desconhecido aparece como 'indisponível'.

*Fontes:* [picdrop – Update to plans and pricing](https://www.picdrop.com/web/articles/an-update-to-picdrop-plans-and-pricing), 2026-05; [Framebird – picdrop price increase](https://framebird.io/blog/picdrop-price-increase-alternative), 2026-07; [ShootProof – Why is ShootProof making this change?](https://help.shootproof.com/hc/en-us/articles/42846503437591), 2026; [Pixieset – PricingSaaS](https://pricingsaas.com/companies/pixieset)

**GAL-14. Levar a seleção do cliente para o editor (Lightroom/Explorer) sem procurar foto por foto.** (fotógrafo; evidência forte; verificado)

Padrão de mercado: todos exportam a lista de nomes de arquivo.

*No sistema:* Preservar o nome original do arquivo no upload. Botão 'Copiar nomes para o Lightroom' (lista separada por vírgula, pronta para o filtro de texto) e CSV com nome, revisor, comentários e pinos. Zip só das escolhidas, gerado por Job.

*Fontes:* [Alboom – Exportar fotos selecionadas](https://suporte.alboom.com.br/hc/pt-br/articles/360002080071-Exportar-Fotos-Selecionadas); [ShootProof – Favorites to Lightroom](https://www.shootproof.com/blog/shootproof-favorites-lightroom/); [Pixieset and proofing](https://intercom.help/pixieset/en/articles/4064062-pixieset-and-proofing)

**GAL-15. Galeria, contrato, cobrança e aprovação de posts ficam em ferramentas separadas, e migrar entre elas é doloroso.** (agência; evidência fraca; verificado)

*No sistema:* A galeria nasce do cliente e, opcionalmente, de um orçamento ou contrato. Fotos aprovadas vão para a biblioteca do cliente e ficam disponíveis no composer de posts, já com o status 'aprovada pelo cliente'. Extras escolhidos viram conta a receber.

*Fontes:* [Pixieset Reviews – Capterra](https://capterra.com/p/207189/Pixieset/reviews/); [Pixpa – Pixieset alternatives](https://www.pixpa.com/blog/best-pixieset-alternatives)

**GAL-16. Ferramentas de IA removem marca d'água simples, e uma marca única no canto é fácil de cortar.** (fotógrafo; evidência media; verificado)

*No sistema:* Marca em mosaico diagonal (texto e/ou logo PNG) com opacidade ajustável (padrão 25%), tamanho relativo à imagem e leve variação de posição por foto, aplicada via GD no derivado. Opção 'incluir nome do visitante' (diferencial do PhotoDay) só se o custo de gerar derivados por visitante couber no disco e no Job. Senão, só o nome do cliente.

*Fontes:* [ShootProof – proteção](https://www.shootproof.com/blog/screenshot-protection/); [GotPhoto – help](https://help.gotphoto.com/en/support/solutions/articles/103000257460); [CloudSpot – repeating watermark](https://help.cloudspot.io/en/articles/5031285-set-a-repeating-watermark)

**GAL-17. O cliente abre a galeria pelo celular, a partir do WhatsApp, e fluxos pensados para desktop ou apps com bugs atrapalham.** (cliente; evidência media; verificado)

*No sistema:* Mobile-first: grade de 2 colunas, deslizar entre fotos, coração e botão de envio com alvo ≥ 44px, barra fixa e miniaturas leves (~400px, lazy load). Envio do link por WhatsApp (wa.me com texto pronto) além do e-mail. Estado vazio: 'Ainda não há fotos nesta galeria. A agência avisará quando estiverem prontas.'

*Fontes:* [Aftershoot – Pixieset vs Pic-Time](https://aftershoot.com/?p=78978), 2025-08; [Alboom Proof – Software Advice](https://www.softwareadvice.com/cms/alboom-proof-profile/); [Pixieset Reviews – G2](https://www.g2.com/products/pixieset/reviews)

**GAL-18. O cliente pagou pelas extras e a foto não foi liberada, sem retorno claro.** (cliente; evidência media; verificação: parcial)

> **Correção da verificação:** Cliente pagou por fotos extras e a liberação não aconteceu: há casos pontuais em plataformas de venda de fotos (Reclame Aqui do Alboom/Fottos, com poucas reclamações) e queixas sobre a Fotop no Portal da Queixa. Força: fraca. A implicação (liberação idempotente e auditável) continua válida.

*No sistema:* Se houver venda de extras, a liberação tem de ser idempotente e auditável. No MVP sem gateway: botão 'Marcar como pago e liberar' para a agência, com registro de quem e quando, e-mail de confirmação ao cliente e status visível no portal ('Pagamento registrado. Fotos liberadas.').

*Fontes:* [Alboom – Reclame Aqui](https://www.reclameaqui.com.br/empresa/alboom_181430/lista-reclamacoes/); [Fotop – Portal da Queixa](https://portaldaqueixa.com/brands/fotop)

**Regras citadas nesta frente**

- *Publicidade médica (antes e depois):* A Resolução CFM 2.336/2023 (publicada em 13/09/2023, em vigor desde 11/03/2024) permite 'antes e depois' com finalidade educativa e contexto: indicações, evoluções satisfatórias e insatisfatórias, possíveis complicações. Veda manipulação que gere falsa expectativa e promessa de resultado. As fontes divergem entre exigir autorização do paciente e/ou anonimato; confirmar no texto oficial. ([fonte](https://sistemas.cfm.org.br/normas/arquivos/resolucoes/BR/2023/2336_2023.pdf)) Implicação: Galeria ou foto marcada 'contém paciente' exige anexar o termo de autorização antes de liberar o uso em post. Checklist CFM no composer ao usar 'antes e depois' (finalidade educativa, sem promessa, sem edição enganosa). Aviso na tela: 'Imagem de paciente: confirme a autorização e a finalidade educativa (Res. CFM 2.336/2023).' **Verificação (parcial):** As datas e o número estão corretos (Res. CFM 2.336/2023, publicada em 13/09/2023, em vigor desde 11/03/2024). A 'divergência entre autorização e/ou anonimato' se resolve assim: para imagem própria são exigidos os DOIS, autorização do paciente e anonimato mesmo com ela (CFM). Também valem finalidade educativa, texto com indicações, fatores que influenciam o resultado e complicações, antes e depois apresentados juntos com evoluções satisfatórias e insatisfatórias, e nenhuma edição. Some-se o CEM art. 75. O aviso de tela deve incluir 'sem identificação do paciente'.
- *LGPD: foto de paciente como dado sensível:* Imagem que revela condição de saúde é dado pessoal sensível. O registro clínico pode usar a base 'tutela da saúde', mas o uso publicitário exige consentimento específico, destacado, informado e demonstrável, de preferência separado do consentimento clínico. A cartilha da SBCP recomenda informar a finalidade e colher autorização assinada. ([fonte](https://juridicocerto.com/p/thiago-reis2/artigos/posso-usar-foto-de-paciente-no-instagram-da-clinica-o-que-a-lgpd-exige-7877)) Implicação: Registro de consentimento por pessoa retratada: arquivo, data, escopo (redes da clínica, site, prazo) e revogação. Galerias com paciente ficam restritas (senha obrigatória, expiração obrigatória, log de acesso, sem link aberto). Exclusão sob pedido, já coberta pelo fluxo LGPD do sistema. Fotos de paciente nunca passam pela ponte pública media-tmp sem necessidade.
- *LGPD: boas práticas em saúde (cartilha setorial):* A cartilha da Sociedade Brasileira de Cirurgia Plástica lista como prática informar ao paciente a finalidade das fotos e colher autorização assinada. ([fonte](https://www.cirurgiaplastica.org.br/wp-content/uploads/2023/02/cartilha_sbcp_LGPD.pdf)) Implicação: Modelo de termo de autorização de imagem no módulo de contratos/orçamentos, com campos de finalidade e prazo, vinculável à galeria. **Verificação (parcial):** A cartilha da SBCP (fev/2023) existe, mas a 'autorização específica' que ela recomenda é para cursos e palestras (uso acadêmico), além de armazenamento seguro com acesso restrito. Ela não trata de publicidade. Normas de mídia da SBCP chegaram a proibir fotos de pré e pós-operatório em veículos de comunicação. Não use a cartilha como base para autorizar post.
- *Direito autoral da fotografia:* Fotografia é obra protegida (Lei 9.610/98, art. 7º, VII). Usar a obra exige autorização prévia do titular, e omitir a autoria pode gerar indenização (art. 108). Há decisão reconhecendo dano moral por falta de autorização mesmo com crédito. ([fonte](https://www.gov.br/turismo/pt-br/secretaria-especial-da-cultura/assuntos/direitos-autorais/legislacao-de-direitos-autorais/pdfs/nacional/lei-no-9-610-de-19-de-fevereiro-de-1998.pdf)) Implicação: O orçamento ou contrato define a licença de uso das fotos (onde, por quanto tempo, se o cliente pode repassar). A galeria mostra '© Agência — uso conforme contrato nº X'. Os downloads finais levam metadado de autoria (IPTC/EXIF via GD/biblioteca PHP compatível) e o sistema registra a licença por galeria.
- *Marca d'água e violação:* As fontes lidas tratam a marca d'água como medida preventiva. Nenhuma trata diretamente a ilicitude de removê-la. A violação é analisada pelas regras gerais do direito autoral. ([fonte](https://www.tjdft.jus.br/institucional/imprensa/campanhas-e-produtos/direito-facil/edicao-semanal/violacao-de-direito-autoral-fotografia)) Implicação: Não vender a marca d'água como 'segurança'. Texto de aviso na galeria: 'Imagens protegidas por direito autoral. Uso apenas após aprovação e conforme contrato.' A segurança real está em não servir o original.
- *LGPD: dados de visitantes da galeria:* Nome, e-mail, IP e log de ações coletados na galeria são dados pessoais e precisam de base legal e transparência (em saúde, as bases e os limites são mais estritos). ([fonte](https://www.migalhas.com.br/depeso/449916/tratamento-de-dados-em-saude-bases-legais-limites-e-boas-praticas)) Implicação: Aviso curto na entrada ('Usamos seu nome e e-mail para registrar sua aprovação'), retenção definida dos logs (ex.: duração do contrato + prazo legal), logs incluídos na exportação e na exclusão LGPD do cliente, nenhum token ou PIN em log.

### Financeiro, orçamentos e contratos no Brasil

**FIN-01. O dinheiro da pessoa física e o da empresa se misturam: o cliente paga na conta pessoal, despesas da empresa vão no cartão pessoal e não há retirada (pró-labore) definida. Assim ninguém sabe se o negócio dá lucro.** (agência; evidência media; verificado)

*No sistema:* Cadastro de 'Contas' (banco PJ, caixa, cartão PJ), com a conta pessoal marcada como 'não é da empresa'. Categoria fixa 'Retirada dos sócios (pró-labore/lucros)', separada de despesa, mais um campo 'retirada mensal planejada'. Quando a retirada passar do resultado do mês, mostrar aviso: 'As retiradas de dez/2026 (R$ X) passaram do lucro do mês (R$ Y). Revise antes da próxima retirada.' NÃO fazer contabilidade nem escrituração: é gestão gerencial.

*Fontes:* [https://blog.itau.com.br/empresas/empresa-e-pessoa-fisica-a-organiza-o-financeira-que-impulsiona-resultados](https://blog.itau.com.br/empresas/empresa-e-pessoa-fisica-a-organiza-o-financeira-que-impulsiona-resultados); [https://www.mercadopago.com.br/blog/despesas-empresa-cartao-pessoal-riscos](https://www.mercadopago.com.br/blog/despesas-empresa-cartao-pessoal-riscos); [https://napratica.org.br/noticias/como-organizar-o-fluxo-de-caixa-mensal-sendo-um-profissional-freelancer](https://napratica.org.br/noticias/como-organizar-o-fluxo-de-caixa-mensal-sendo-um-profissional-freelancer)

**FIN-02. A agência não sabe a margem por cliente. Custos de freelancers, deslocamento, locação de equipamento, ferramentas e horas ficam espalhados, e a planilha deixa de funcionar quando os clientes passam de poucos.** (agência; evidência media; verificado)

*No sistema:* Todo lançamento (receita ou despesa) pode ser ligado a um Cliente e, se quiser, a um Projeto/Job (ensaio, gravação, fee do mês). Relatório 'Margem por cliente' (mês, trimestre, 12 meses) = recebido − custos diretos ligados, com % de margem. Overhead rateado é opcional (por receita). Lançamento de horas é opcional e nunca obrigatório. Se um cliente não tem custo lançado, a margem aparece como 'indisponível: nenhum custo ligado a este cliente', nunca como 100%.

*Fontes:* [https://toggl.com/resources/agency-metrics/](https://toggl.com/resources/agency-metrics/); [https://enterprisedna.co/resources/blog/agencies-track-profitability-by-client](https://enterprisedna.co/resources/blog/agencies-track-profitability-by-client); [https://www.swydo.com/free-tools/client-profitability-calculator/](https://www.swydo.com/free-tools/client-profitability-calculator/)

**FIN-03. Com o fee mensal recorrente, a agência esquece de gerar a cobrança, perde a data de reajuste anual e não percebe o fim da vigência do contrato.** (agência; evidência media; verificação: parcial)

> **Correção da verificação:** Ferramentas de gestão vendem o contrato recorrente com cobrança automática e aviso de reajuste como recurso central, o que sugere a dor, sem prova direta de usuário. Força fraca a média.

*No sistema:* Entidade 'Contrato recorrente' (cliente, valor, dia de vencimento, início, vigência, data-base de reajuste, índice ou % de reajuste). Um Job diário (Schedule::call + withoutOverlapping, idempotente pela chave contrato+competência) gera as parcelas dos próximos N meses como títulos a receber. Avisos 30 dias antes do reajuste e do fim da vigência. O % do índice (IPCA/IGP-M) é digitado pelo usuário: NÃO buscar índice por API externa. Datas de vencimento ficam guardadas como data, não datetime.

*Fontes:* [https://www.mercadopago.com.br/blog/agencias-marketing-fees-mensais-reajuste-automatico](https://www.mercadopago.com.br/blog/agencias-marketing-fees-mensais-reajuste-automatico); [https://contaazul.com/funcionalidades/contratos-recorrentes/](https://contaazul.com/funcionalidades/contratos-recorrentes/); [https://toggl.com/resources/agency-metrics/](https://toggl.com/resources/agency-metrics/)

**FIN-04. Inadimplência e atraso. A maioria dos atrasos é esquecimento do cliente, mas falta rotina de cobrança, e a inadimplência das PMEs (perfil de clínica e consultório) bate recorde.** (agência; evidência forte; verificado)

*No sistema:* Painel 'A receber' com vencidos por cliente e dias de atraso, mais o KPI 'prazo médio de recebimento'. Régua de lembretes por e-mail em Job agendado (ex.: 3 dias antes, no dia, 3 e 10 dias depois), com texto editável e Pix copia-e-cola embutido. Botão 'Copiar mensagem de cobrança' e link wa.me para mandar pelo WhatsApp manualmente: NÃO usar API do WhatsApp. Histórico de contatos de cobrança no título. Integração com a galeria: 'liberar download em alta resolução só após quitação' fica como opção do projeto, e só vale se o contrato prever.

*Fontes:* [https://serasaexperian.com.br/sala-de-imprensa/indicadores/novo-recorde-inadimplencia-das-empresas-chegou-a-94-milhoes-em-setembro-revela-serasa-experian](https://serasaexperian.com.br/sala-de-imprensa/indicadores/novo-recorde-inadimplencia-das-empresas-chegou-a-94-milhoes-em-setembro-revela-serasa-experian), 2026-10; [https://www.planilhadefluxo.com.br/para/freelancers](https://www.planilhadefluxo.com.br/para/freelancers); [https://fstoppers.com/business/how-always-get-paid-time-438173](https://fstoppers.com/business/how-always-get-paid-time-438173)

**FIN-05. Não há previsão de caixa. A falta de capital de giro e a má gestão do fluxo de caixa estão entre as causas de fechamento de pequenos negócios.** (agência; evidência media; verificado)

*No sistema:* Tela 'Fluxo de caixa' com duas visões: Realizado (o que entrou e saiu) e Projetado para 30/60/90 dias (saldo inicial informado + títulos a receber/pagar + recorrências + provisão de imposto). Semanas com saldo projetado negativo ficam destacadas e há um botão para simular o atraso de um cliente. Sem saldo inicial, mostrar: 'Informe o saldo atual das contas para ver a projeção.'

*Fontes:* [https://istoedinheiro.com.br/sebrae-pequenos-negocios-tem-maior-taxa-de-mortalidade](https://istoedinheiro.com.br/sebrae-pequenos-negocios-tem-maior-taxa-de-mortalidade), 2021-06-27; [https://conhecimento.sebraers.com.br/wp-content/uploads/2023/12/Sebrae-RS-Mortalidade-Empresarial.pdf](https://conhecimento.sebraers.com.br/wp-content/uploads/2023/12/Sebrae-RS-Mortalidade-Empresarial.pdf), 2023-12

**FIN-06. Trabalhos de foto e vídeo são pagos em sinal, parcelas e saldo na entrega, e o controle de cada parcela se perde. A regra do sinal 'não reembolsável' gera disputa.** (fotógrafo; evidência media; verificado)

*No sistema:* No orçamento, um 'Plano de pagamento' (sinal %, parcelas com datas, saldo 'na entrega' preso a um marco do projeto). Cada parcela vira um título a receber. O projeto pode ficar 'Aguardando sinal' e a data só é confirmada depois do sinal recebido. O texto de cancelamento e remarcação vem de cláusula-modelo editável, com prazo explícito em dias. Evitar a palavra 'não reembolsável' sem explicar o que o valor cobre.

*Fontes:* [https://www.freelasemcrise.com.br/guias/como-cobrar-clientes-inadimplencia](https://www.freelasemcrise.com.br/guias/como-cobrar-clientes-inadimplencia); [https://fstoppers.com/business/deposits-are-not-optional-and-photographers-who-not-require-them-are-working-901592](https://fstoppers.com/business/deposits-are-not-optional-and-photographers-who-not-require-them-are-working-901592); [https://www.diyphotography.net/why-the-non-redundable-photography-deposit-is-a-myth/](https://www.diyphotography.net/why-the-non-redundable-photography-deposit-is-a-myth/); [https://www.shootproof.com/blog/photography-cancellation-policy-toolkit-protecting-your-time-and-your-bottom-line/](https://www.shootproof.com/blog/photography-cancellation-policy-toolkit-protecting-your-time-and-your-bottom-line/)

**FIN-07. Os ERPs e CRMs disponíveis pesam no bolso e na operação. No Brasil há reajustes grandes na renovação, suporte lento, falhas de integração bancária e de emissão de nota, e cobrança depois do cancelamento. Lá fora (HoneyBook, Dubsado, Studio Ninja) há aumentos de preço, curva de aprendizado e cobrança em moeda estrangeira, sem Pix nem NFS-e.** (agência; evidência forte; verificado)

*No sistema:* Posicionar o módulo como simples e local: funciona sem nenhuma integração bancária (importação de OFX e baixa manual são o caminho principal) e exporta CSV/planilha para o contador. NÃO tentar virar ERP fiscal (escrituração, SPED, folha, estoque). Telas de configuração mínimas, com modelos prontos (categorias, cláusulas, catálogo de serviços) pensados para agência de foto, vídeo e social.

*Fontes:* [https://www.reclameaqui.com.br/contaazul/aumento-abusivo-de-mensalidade-na-renovacao-automatica-e-desrespeito-ao-cliente-antigo_Z1LoOcSWUyT36ITG/](https://www.reclameaqui.com.br/contaazul/aumento-abusivo-de-mensalidade-na-renovacao-automatica-e-desrespeito-ao-cliente-antigo_Z1LoOcSWUyT36ITG/), 2026; [https://www.reclameaqui.com.br/contaazul/falhas-de-integracao-bancaria-e-emissao-importacao-de-notas-fiscais-alem-de-pessimo-atendimento_lmb4X8VI5tV1AyPe/](https://www.reclameaqui.com.br/contaazul/falhas-de-integracao-bancaria-e-emissao-importacao-de-notas-fiscais-alem-de-pessimo-atendimento_lmb4X8VI5tV1AyPe/), 2026; [https://www.reclameaqui.com.br/omiexperience/problemas-recorrentes-na-emissao-de-notas-de-servico-com-o-sistema-omie_NtjF6f6uYOUEU5cC/](https://www.reclameaqui.com.br/omiexperience/problemas-recorrentes-na-emissao-de-notas-de-servico-com-o-sistema-omie_NtjF6f6uYOUEU5cC/), 2026; [https://www.reclameaqui.com.br/nibo/sistema-nao-funciona-e-o-atendimento-e-um-total-descaso-com-o-cliente_LtYZcg6cRCwIIr2y/](https://www.reclameaqui.com.br/nibo/sistema-nao-funciona-e-o-atendimento-e-um-total-descaso-com-o-cliente_LtYZcg6cRCwIIr2y/), 2026; [https://fstoppers.com/business/honeybooks-price-hike-coming-heres-what-need-know-and-how-save-690584](https://fstoppers.com/business/honeybooks-price-hike-coming-heres-what-need-know-and-how-save-690584), 2025; [https://capterra.com/p/206389/Dubsado/reviews/?page=2](https://capterra.com/p/206389/Dubsado/reviews/?page=2); [https://www.studioninja.co/features/](https://www.studioninja.co/features/)

**FIN-08. Impostos do Simples e do MEI pegam de surpresa. O imposto não é provisionado sobre cada recebimento, ninguém acompanha o Fator R (Anexo III x V) e há dúvida sobre o anexo das atividades de publicidade.** (agência; evidência media; verificação: parcial)

> **Correção da verificação:** Imposto do Simples ou do MEI pega de surpresa: não se provisiona sobre cada recebimento e ninguém acompanha o Fator R (folha de 12 meses dividida pela receita de 12 meses; com 28% ou mais, Anexo III a partir de 6%; abaixo, Anexo V a partir de 15,5%). Desde 2018 não existe Anexo VI; agência de publicidade (7311-4/00) fica no V ou no III pelo Fator R. MEI não pode ter esse CNAE.

*No sistema:* Configuração 'Alíquota efetiva estimada (%)', informada pelo contador, gera uma provisão de imposto automática sobre cada recebimento, que aparece no fluxo projetado no mês do DAS. Indicador informativo 'Fator R estimado' (folha + pró-labore dos últimos 12 meses / receita dos últimos 12 meses), com o aviso 'Estimativa. Confirme com seu contador.' NÃO calcular o DAS oficial nem a alíquota por faixa: o sistema não substitui o contador.

*Fontes:* [https://agilize.com.br/blog/gestao-fiscal/anexo-iii-fator-r-6-de-imposto/](https://agilize.com.br/blog/gestao-fiscal/anexo-iii-fator-r-6-de-imposto/); [https://www.contabilizei.com.br/contabilidade-online/publicidade-simples-nacional/](https://www.contabilizei.com.br/contabilidade-online/publicidade-simples-nacional/)

**FIN-09. A conciliação bancária é manual e cansativa. Quando há integração automática com o banco, ela costuma falhar.** (agência; evidência media; verificado)

*No sistema:* Importar OFX (parser em PHP puro, sem extensão extra), com deduplicação pelo FITID. Casamento sugerido por valor + data ± 3 dias + txid do Pix quando aparecer no memo. O usuário confirma com um clique. Linha sem par vira 'Lançar como nova despesa/receita'. Upload processado em Job se o arquivo for grande (requisição de no máximo cerca de 10 s). NÃO depender de Open Finance ou API de banco na v1.

*Fontes:* [https://contaazul.com/funcionalidades/importar-arquivo-ofx/](https://contaazul.com/funcionalidades/importar-arquivo-ofx/); [https://www.facilite.co/como-exportar-arquivo-ofx-dos-principais-bancos](https://www.facilite.co/como-exportar-arquivo-ofx-dos-principais-bancos); [https://www.reclameaqui.com.br/nibo/impossibilidade-de-emitir-nota-fiscal-e-suporte-ineficiente-do-nibo_jwHXgQVWf_K8G2i8/](https://www.reclameaqui.com.br/nibo/impossibilidade-de-emitir-nota-fiscal-e-suporte-ineficiente-do-nibo_jwHXgQVWf_K8G2i8/), 2026

**ORC-01. Orçamentos incompletos (sem exclusões, nº de revisões, validade, multa/juros, condições de pagamento) geram disputa depois do aceite. Sem validade escrita, vale o prazo legal de 10 dias nas relações de consumo.** (todos; evidência forte; verificado)

*No sistema:* O editor de orçamento só deixa enviar com: itens discriminados (qtd × unidade × preço), entregáveis, revisões incluídas, prazos/datas, exclusões, plano de pagamento, multa/juros e 'Válido até dd/mm/aaaa' (padrão: hoje + 10 dias, editável). Bloqueio de envio com mensagem do tipo 'Falta a validade do orçamento. Defina até quando o preço vale.' Valores guardados em centavos inteiros (sem bcmath). Orçamento com versões (v1, v2…): a versão aceita fica imutável.

*Fontes:* [https://contaazul.com/blog/modelo-de-proposta-comercial/](https://contaazul.com/blog/modelo-de-proposta-comercial/); [https://www.serasaexperian.com.br/blog-pme/proposta-comercial](https://www.serasaexperian.com.br/blog-pme/proposta-comercial); [https://www.agendor.com.br/blog/proposta-comercial-agencia-publicidade/](https://www.agendor.com.br/blog/proposta-comercial-agencia-publicidade/); [https://www.legjur.com/legislacao/art/LEI_00080781990-40](https://www.legjur.com/legislacao/art/LEI_00080781990-40)

**ORC-02. Foto e vídeo têm itens próprios que costumam ficar de fora do orçamento: diárias, edição por peça, rodadas de revisão, deslocamento ou quilometragem, música licenciada e licença de uso das imagens (mídia, prazo).** (videomaker; evidência media; verificado)

*No sistema:* 'Catálogo de serviços' com unidade (diária, meia-diária, hora, vídeo editado, foto tratada, km, pacote mensal de posts), preço padrão e campos padrão (revisões incluídas, prazo de entrega em dias úteis). Item especial 'Licença de uso' (finalidade, mídias, prazo, território, exclusividade) que alimenta a cláusula de direitos do contrato. Deslocamento por km com valor configurável.

*Fontes:* [https://labra.com.br/?p=8706](https://labra.com.br/?p=8706); [https://www.cronoshare.com.br/quanto-custa/edicao-video](https://www.cronoshare.com.br/quanto-custa/edicao-video); [https://www.epics.com.br/blog/contrato-de-video](https://www.epics.com.br/blog/contrato-de-video)

**ORC-03. O aceite fica solto (OK no WhatsApp, e-mail) e a conversão orçamento → contrato → cobrança é redigitada à mão. O aceite por WhatsApp vale, mas a prova é frágil se não houver data, hora e conteúdo claros.** (todos; evidência forte; verificado)

*No sistema:* Link público do orçamento (ulid + token assinado, sem login) mobile-first. O cliente escolhe as opções e pacotes e clica 'Aceitar orçamento' com nome, CPF/CNPJ e e-mail confirmado por código. A Action AcceptQuote então gera o Contrato a partir do modelo (dados preenchidos), as parcelas a receber e o projeto, sem redigitação. Orçamento vencido mostra 'Este orçamento venceu em dd/mm/aaaa. Peça uma versão atualizada à agência.' com botão para pedir. Aceite manual registrado pela agência ('aceito por WhatsApp em…') é permitido, mas fica marcado como 'aceite informado pela agência', com anexo do print.

*Fontes:* [https://www.tjsc.jus.br/pt/web/imprensa/-/tjsc-reconhece-negociacao-por-whatsapp-e-condena-vendedor-por-nao-entregar-produto-](https://www.tjsc.jus.br/pt/web/imprensa/-/tjsc-reconhece-negociacao-por-whatsapp-e-condena-vendedor-por-nao-entregar-produto-); [https://jus.com.br/artigos/109848/contratacoes-por-e-mail-e-whatsapp-tem-validade-juridica](https://jus.com.br/artigos/109848/contratacoes-por-e-mail-e-whatsapp-tem-validade-juridica); [https://www.honeybook.com/blog/dubsado-vs-honeybook](https://www.honeybook.com/blog/dubsado-vs-honeybook); [https://contaazul.com/funcionalidades/controle-de-vendas/](https://contaazul.com/funcionalidades/controle-de-vendas/)

**CTR-01. Há insegurança sobre a validade da assinatura eletrônica sem certificado ICP-Brasil, e pagar por plataforma de assinatura por documento ou por plano encarece contratos pequenos e frequentes.** (agência; evidência media; verificado)

*No sistema:* Implementar assinatura eletrônica própria (simples, reforçada por OTP de e-mail e trilha de auditoria) para contratos de prestação de serviço entre particulares, sem custo por documento. O contrato-modelo traz cláusula expressa de aceite do meio eletrônico (MP 2.200-2 art. 10 §2º). A tela de assinatura explica em linguagem simples o que está sendo registrado. Também há a opção 'Baixar PDF para assinar com gov.br ou certificado digital', para clientes que exigirem assinatura qualificada. NÃO prometer na interface que a assinatura 'tem a mesma validade de cartório' nem 'é impossível de contestar'.

*Fontes:* [https://www.migalhas.com.br/depeso/456606/assinaturas-digitais-os-novos-desafios-da-seguranca-juridica](https://www.migalhas.com.br/depeso/456606/assinaturas-digitais-os-novos-desafios-da-seguranca-juridica); [https://arquivos.sfiec.org.br/boletim-gecom/files/files/Parecer(7).pdf](https://arquivos.sfiec.org.br/boletim-gecom/files/files/Parecer(7).pdf); [https://zapsign.co/plans-and-prices](https://zapsign.co/plans-and-prices)

**CTR-02. Escopo cresce sem cobrança (scope creep): 'só mais um ajuste', revisões ilimitadas, pedidos fora do pacote mensal.** (agência; evidência media; verificado)

*No sistema:* No contrato e no orçamento: campos estruturados 'peças por mês' (ex.: 12 posts, 4 reels), 'rodadas de revisão por peça' e 'valor de peça/revisão extra'. Integração com o módulo de aprovações: contar rodadas por post e avisar a agência quando o limite for passado ('Este post já teve 3 rodadas; o contrato prevê 2. Registrar como extra?'). Botão 'Gerar aditivo/orçamento extra' a partir dos extras do mês.

*Fontes:* [https://vistasocial.com/insights/scope-creep/](https://vistasocial.com/insights/scope-creep/); [https://dev.to/atlasdigital/social-media-manager-contract-template-2026-what-to-include-red-flags-45kl](https://dev.to/atlasdigital/social-media-manager-contract-template-2026-what-to-include-red-flags-45kl); [https://legalvision.com.au/social-media-management-agreement](https://legalvision.com.au/social-media-management-agreement)

**CTR-03. Direitos autorais e de imagem mal resolvidos: cessão genérica, ausência de crédito, uso em portfólio sem autorização, autorização de imagem de pacientes e equipe misturada com o contrato do serviço.** (fotógrafo; evidência forte; verificado)

*No sistema:* Cláusula de propriedade intelectual gerada a partir do item 'Licença de uso': licença ou cessão, finalidade, mídias, prazo, território, exclusividade, crédito obrigatório ou dispensado e uso em portfólio da agência (sim/não). O padrão é licença não exclusiva para as redes e o site do cliente durante a vigência, não cessão total. Documento separado 'Autorização de uso de imagem' para cada pessoa retratada (pacientes, equipe), com assinatura própria pelo mesmo fluxo de aceite e anexado ao projeto. NÃO gerar cláusula de cessão 'de todos os direitos para sempre' como padrão.

*Fontes:* [https://www.normaslegais.com.br/guia/clientes/direitos-autorais-transferencia.htm](https://www.normaslegais.com.br/guia/clientes/direitos-autorais-transferencia.htm); [https://core.ac.uk/download/128560776.pdf](https://core.ac.uk/download/128560776.pdf); [https://www.tjdft.jus.br/institucional/imprensa/campanhas-e-produtos/direito-facil/edicao-semanal/violacao-de-direito-autoral-fotografia](https://www.tjdft.jus.br/institucional/imprensa/campanhas-e-produtos/direito-facil/edicao-semanal/violacao-de-direito-autoral-fotografia); [https://www.migalhas.com.br/depeso/362552/direitos-autorais-do-fotografo](https://www.migalhas.com.br/depeso/362552/direitos-autorais-do-fotografo)

**CTR-04. Clínicas e médicos expõem dados de saúde (fotos de pacientes, antes e depois) sem consentimento específico para publicidade e sem definir no contrato as responsabilidades da agência sobre esses dados.** (cliente; evidência media; verificado)

*No sistema:* Cláusula LGPD padrão no contrato: clínica controladora, agência operadora; finalidade restrita, retenção e eliminação ao fim do contrato, incidente comunicado em X dias, sem subcontratação não autorizada. No projeto, um checklist 'Termo de consentimento do paciente anexado' antes de liberar post com imagem de paciente. O termo fica como anexo privado, servido pelo MediaController com Policy. NÃO deixar o termo visível no portal para outros usuários do cliente além do client_admin.

*Fontes:* [https://juridicocerto.com/p/thiago-reis2/artigos/posso-usar-foto-de-paciente-no-instagram-da-clinica-o-que-a-lgpd-exige-7877](https://juridicocerto.com/p/thiago-reis2/artigos/posso-usar-foto-de-paciente-no-instagram-da-clinica-o-que-a-lgpd-exige-7877); [https://www.migalhas.com.br/depeso/449916/tratamento-de-dados-em-saude-bases-legais-limites-e-boas-praticas](https://www.migalhas.com.br/depeso/449916/tratamento-de-dados-em-saude-bases-legais-limites-e-boas-praticas); [https://portal.cfm.org.br/noticias/cfm-atualiza-resolucao-da-publicidade-medica](https://portal.cfm.org.br/noticias/cfm-atualiza-resolucao-da-publicidade-medica), 2023-09

**CTR-05. Multa, juros e rescisão mal redigidos, e retaliação indevida. Sem cláusula não há multa, e a agência que bloqueia o acesso do cliente às próprias redes por atraso pode ser condenada.** (agência; evidência forte; verificado)

*No sistema:* Campos estruturados: multa moratória (%), juros de mora (% a.m.), índice de correção, aviso prévio de rescisão (dias), multa rescisória (nº de mensalidades ou %), fidelidade (meses). O título vencido calcula os encargos e mostra o valor atualizado ao cliente. Gerador de 'Notificação de cobrança' em PDF com valor, vencimento e prazo. NUNCA automatizar bloqueio de acesso do cliente a contas ou arquivos dele. Retenção de entregáveis só como opção explícita ligada a cláusula do contrato.

*Fontes:* [https://www.bemparana.com.br/justica/agencia-de-publicidade-e-condenada-no-parana-por-suspender-acesso-de-cliente-as-suas-proprias-redes-sociais/](https://www.bemparana.com.br/justica/agencia-de-publicidade-e-condenada-no-parana-por-suspender-acesso-de-cliente-as-suas-proprias-redes-sociais/); [https://www.migalhas.com.br/quentes/449272/juiz-valida-multa-por-quebra-de-contrato-sem-prova-de-falha-no-servico](https://www.migalhas.com.br/quentes/449272/juiz-valida-multa-por-quebra-de-contrato-sem-prova-de-falha-no-servico); [https://geracontratos.com.br/recursos/notificar-cliente-que-nao-paga](https://geracontratos.com.br/recursos/notificar-cliente-que-nao-paga); [https://www.sedep.com.br/?p=114865](https://www.sedep.com.br/?p=114865)

**COB-01. Cobrar por Pix sem custo e sem integração bancária. O QR estático não confirma o pagamento sozinho, e o QR dinâmico exige PSP com API (certificado, webhook, tarifa).** (agência; evidência forte; verificado)

*No sistema:* v1: gerar o BR Code estático localmente (chave Pix da agência + valor do título + txid = código curto do título, alfanumérico ≤ 25, + CRC16), mostrar o copia-e-cola e um QR PNG (lib PHP 8.2 com GD) no link do título, no e-mail de cobrança e no PDF. A baixa é manual ou via OFX. O texto da tela diz: 'Depois de pagar, a agência confirma o recebimento em até 1 dia útil.' v2 opcional: interface PaymentGateway com um PSP (cobv + webhook numa rota HTTP idempotente, sem worker). NÃO guardar certificado mTLS de banco na hospedagem compartilhada na v1.

*Fontes:* [https://www.bcb.gov.br/content/estabilidadefinanceira/spb_docs/ManualBRCode.pdf](https://www.bcb.gov.br/content/estabilidadefinanceira/spb_docs/ManualBRCode.pdf); [https://cmsarquivos.febraban.org.br/Arquivos/documentos/PDF/Comunicado_FB005-2021_Layout%20_Padr%C3%A3o_de_Arrecada%C3%A7%C3%A3o.pdf](https://cmsarquivos.febraban.org.br/Arquivos/documentos/PDF/Comunicado_FB005-2021_Layout%20_Padr%C3%A3o_de_Arrecada%C3%A7%C3%A3o.pdf); [https://www.tabnews.com.br/usrbinenv/entendendo-o-payload-do-pix-copia-e-cola-e-gerando-um-qr-code-estatico](https://www.tabnews.com.br/usrbinenv/entendendo-o-payload-do-pix-copia-e-cola-e-gerando-um-qr-code-estatico); [https://www.mercadopago.com.br/blog/qr-code-pix-estatico-dinamico-mercado-pago](https://www.mercadopago.com.br/blog/qr-code-pix-estatico-dinamico-mercado-pago); [https://dev.efipay.com.br/en/docs/api-pix/cobrancas-com-vencimento/](https://dev.efipay.com.br/en/docs/api-pix/cobrancas-com-vencimento/)

**COB-02. Boleto exige registro no banco ou PSP, tem custo por emissão ou liquidação e não pode ser gerado pelo próprio sistema.** (agência; evidência media; verificado)

*No sistema:* NÃO gerar boleto no sistema. O título aceita 'Linha digitável/URL do boleto' colada pela agência (emitido no banco) e anexo PDF, e o boleto aparece no link de cobrança do cliente. Integração com PSP só em fase futura, atrás da mesma interface do Pix dinâmico.

*Fontes:* [https://blog.asaas.com/api-de-boleto/](https://blog.asaas.com/api-de-boleto/); [https://contaazul.com/blog/taxas-de-boleto-bancario/](https://contaazul.com/blog/taxas-de-boleto-bancario/); [https://cora.com.br/boletos/](https://cora.com.br/boletos/)

**COB-03. Para o fee mensal, a cobrança recorrente automática (débito) era difícil. O Pix Automático (jun/2025) resolve, mas depende de banco ou PSP e de autorização do pagador.** (agência; evidência media; verificado)

*No sistema:* Não implementar Pix Automático na v1. No contrato recorrente, campo 'Forma de pagamento: Pix Automático (configurado no banco)', que gera a parcela como 'débito previsto' para baixa manual ou por OFX. Texto de ajuda explicando que a autorização é feita no banco da agência.

*Fontes:* [https://teletime.com.br/04/06/2025/pix-automatico-para-pagamentos-recorrentes-fica-disponivel-dia-16/](https://teletime.com.br/04/06/2025/pix-automatico-para-pagamentos-recorrentes-fica-disponivel-dia-16/), 2025-06-04; [https://www.bcb.gov.br/content/estabilidadefinanceira/pix/guia_pix_automatico.pdf](https://www.bcb.gov.br/content/estabilidadefinanceira/pix/guia_pix_automatico.pdf); [https://www.cora.com.br/blog/pix-debito-automatico/](https://www.cora.com.br/blog/pix-debito-automatico/)

**NF-01. Emitir NFS-e mudou. O MEI usa o Emissor Nacional desde 2023, e as ME/EPP do Simples passaram a ser obrigadas desde 1º/11/2026. Integrar por API exige certificado ICP-Brasil e XML assinado, e os ERPs acumulam reclamações de falha na emissão.** (agência; evidência forte; verificado)

*No sistema:* v1: NÃO emitir NFS-e. O título recebido tem a seção 'Nota fiscal' com número, chave de acesso/link da consulta nacional, data e upload do PDF/XML. Lista 'Recebimentos sem nota' com lembrete, e botão 'Abrir Emissor Nacional' (link externo) com os dados do tomador e da descrição prontos para copiar. NÃO armazenar certificado digital A1 nem a senha dele. Emissão automática só no futuro, via provedor intermediário.

*Fontes:* [https://www.gov.br/nfse/pt-br/nt-2023-001-obrigatoriedade-da-nfs-e-nacional-para-o-mei.pdf](https://www.gov.br/nfse/pt-br/nt-2023-001-obrigatoriedade-da-nfs-e-nacional-para-o-mei.pdf), 2023; [https://online.crcsp.org.br/portal/noticias/noticia.asp?c=11261](https://online.crcsp.org.br/portal/noticias/noticia.asp?c=11261), 2026-08; [https://notagateway.com.br/blog/api-nfse-nacional/](https://notagateway.com.br/blog/api-nfse-nacional/); [https://www.reclameaqui.com.br/omiexperience/problemas-recorrentes-na-emissao-de-notas-de-servico-com-o-sistema-omie_NtjF6f6uYOUEU5cC/](https://www.reclameaqui.com.br/omiexperience/problemas-recorrentes-na-emissao-de-notas-de-servico-com-o-sistema-omie_NtjF6f6uYOUEU5cC/), 2026

**NF-02. Reforma tributária: 2026 é o ano-teste da CBS e do IBS, o leiaute da NFS-e muda e as datas variam por regime. Isso gera dúvida sobre o que mostrar em orçamento e nota.** (agência; evidência media; verificado)

*No sistema:* NÃO calcular CBS/IBS nem ISS no sistema. O orçamento mostra o preço final, com um campo opcional 'Tributos estimados (%)' só informativo. O registro da nota aceita campos livres (valor de tributos destacados). Revisitar em 2027 com o contador, quando o Simples passar a destacar.

*Fontes:* [https://www.machadomeyer.com.br/inteligencia-juridica/tributario/reforma-tributaria-simples-nacional-incorpora-ibs-e-cbs-e-exige-nfs-e-nacional](https://www.machadomeyer.com.br/inteligencia-juridica/tributario/reforma-tributaria-simples-nacional-incorpora-ibs-e-cbs-e-exige-nfs-e-nacional); [https://brasil61.com/n/empresas-de-servicos-comecam-a-informar-ibs-e-cbs-na-nfs-e-a-partir-desta-quinta-1-bras2617195](https://brasil61.com/n/empresas-de-servicos-comecam-a-informar-ibs-e-cbs-na-nfs-e-a-partir-desta-quinta-1-bras2617195); [https://www.crcsp.org.br/apostilas/Painel_3.pdf](https://www.crcsp.org.br/apostilas/Painel_3.pdf)

**Regras citadas nesta frente**

- *Forma do contrato:* Código Civil art. 107: a declaração de vontade não depende de forma especial, salvo quando a lei exigir. Prestação de serviços pode ser verbal ou eletrônica (com exceções como o art. 595, contratante analfabeto). ([fonte](https://www.conjur.com.br/2023-out-14/marques-santos-eficacia-juridica-contrato-digital//?print=1)) Implicação: Contrato e aceite eletrônicos entre agência e clínica ou médico são válidos. A questão é prova, não forma. O sistema deve produzir prova robusta (trilha + hash), não exigir certificado.
- *Assinatura eletrônica sem ICP-Brasil:* MP 2.200-2/2001, art. 10: §1º dá presunção de veracidade ao documento assinado com certificado ICP-Brasil. §2º não impede outro meio de comprovar autoria e integridade, inclusive certificados fora da ICP-Brasil, desde que admitido pelas partes como válido ou aceito por quem recebe o documento. ([fonte](https://www2.camara.leg.br/legin/fed/medpro/2001/medidaprovisoria-2200-2-24-agosto-2001-391394-normaatualizada-pe.html)) Implicação: Incluir no contrato-modelo e na tela de aceite a cláusula 'As partes admitem como válida a assinatura eletrônica realizada por meio da plataforma [nome], com autenticação por código enviado ao e-mail e registro de trilha de auditoria (art. 10, §2º, MP 2.200-2/2001)'. O checkbox de concordância é obrigatório.
- *Lei 14.063/2020: alcance:* O art. 2º, parágrafo único, exclui do Capítulo II as interações entre particulares (pessoas naturais ou jurídicas de direito privado), que seguem regidas pelo CC e pela MP 2.200-2. A lei classifica as assinaturas em simples, avançada e qualificada, mas com foco nas interações com o poder público. ([fonte](https://www.migalhas.com.br/depeso/407804/validade-e-registro-de-atos-societarios-assinados-de-forma-eletronica)) Implicação: Não citar a Lei 14.063 como base de validade do contrato agência-cliente. Usar a classificação só como referência técnica: a assinatura do sistema deve buscar os requisitos da 'avançada'.
- *Requisitos técnicos da assinatura avançada (referência):* Lei 14.063, art. 4º, II: a assinatura avançada (a) está associada ao signatário de maneira unívoca, (b) usa dados de criação sob seu controle exclusivo com elevado nível de confiança e (c) está relacionada aos dados assinados de modo que qualquer modificação posterior seja detectável. ([fonte](https://www.legjur.com/legislacao/art/LEI_00140632020-4)) Implicação: Registrar: identidade (nome, CPF/CNPJ, e-mail verificado por OTP de uso único com validade curta), controle exclusivo (código enviado só ao e-mail do signatário), integridade (SHA-256 do PDF final e do conteúdo aceito, guardado e impresso no manifesto), e documento imutável após a assinatura (mudança = aditivo).
- *Jurisprudência STJ: assinatura fora da ICP-Brasil:* REsp 2.159.442/PR (3ª Turma, Min. Nancy Andrighi, 2024): o não credenciamento da certificadora na ICP-Brasil não invalida, por si, a assinatura eletrônica avançada. A presunção de veracidade é menor, mas a validade é a mesma. ([fonte](https://www.irib.org.br/noticias/detalhes/assinatura-eletronica-nao-pode-ser-invalidada-por-ausencia-de-credenciamento-de-certificadora-na-icp-brasil)) Implicação: A assinatura própria da plataforma é defensável. A força em juízo vem da qualidade das evidências, por isso a trilha é parte do produto, não detalhe técnico.
- *Jurisprudência STJ: formalismo e atuação de ofício:* REsp 2.150.278/PR (3ª T., 24/09/2024): negar validade a título eletrônico só por falta de ICP-Brasil é formalismo excessivo. REsp 2.205.708/PR (4ª T., Min. Gallotti, 04/11/2025): documentos sem ICP-Brasil valem se houver acordo entre as partes ou aceitação, e o juiz não pode afastar a eficácia de ofício por esse motivo. ([fonte](https://www.dizerodireito.com.br/2025/12/titulos-executivos-extrajudiciais.html)) Implicação: Reforça a cláusula de aceite do meio eletrônico (acordo prévio das partes) e o registro do aceite do próprio cliente na trilha.
- *Título executivo eletrônico:* CPC art. 784, §4º (Lei 14.620/2023, em vigor desde 14/07/2023): nos títulos executivos constituídos ou atestados por meio eletrônico, é admitida qualquer modalidade de assinatura eletrônica prevista em lei, dispensadas as testemunhas quando a integridade for conferida pelo provedor de assinatura. ([fonte](https://www.migalhas.com.br/quentes/390105/lei-sancionada-dispensa-testemunhas-em-titulos-executivos-eletronicos)) Implicação: Contrato assinado no sistema, com valor líquido e vencimentos definidos e integridade verificável (hash + página 'Verificar documento'), pode ajudar a cobrar sem ação de conhecimento. Mostrar no PDF o hash e o link de verificação. A controvérsia sobre quais provedores bastam continua: não prometer executividade na interface.
- *Orçamento prévio (relação de consumo):* CDC art. 40: o orçamento discrimina mão de obra, materiais e equipamentos, condições de pagamento e datas de início e término. Validade de 10 dias do recebimento, salvo estipulação em contrário. Executar serviço sem orçamento ou autorização é prática abusiva (art. 39, VI). ([fonte](https://www.legjur.com/legislacao/art/LEI_00080781990-40)) Implicação: A validade padrão do orçamento é 10 dias e sempre aparece explícita. Itens discriminados são obrigatórios. Serviço extra só com aceite registrado (aditivo ou orçamento extra). Aplica-se sobretudo quando o cliente é pessoa física consumidora.
- *Direitos autorais: cessão e licença:* Lei 9.610/98: negócios sobre direitos autorais se interpretam restritivamente (art. 4º). A cessão é por escrito e presume-se onerosa (art. 49). Vale só para modalidades de uso existentes na data do contrato (art. 49, V). No silêncio, interpreta-se pelo mínimo indispensável à finalidade (art. 49, VI). Vale só no país do contrato, salvo estipulação (art. 49, IV). Obras futuras: no máximo 5 anos. ([fonte](https://www.normaslegais.com.br/guia/clientes/direitos-autorais-transferencia.htm)) Implicação: A cláusula de PI deve listar finalidade, mídias, prazo, território e exclusividade. O padrão é licença limitada, e cessão total só se marcada de propósito e precificada. O orçamento traz a licença como item próprio (onerosa). **Verificação (parcial):** Erro de artigo: 'cessão por escrito, presumida onerosa' é o art. 50, não o 49. O art. 49 traz: III (sem estipulação escrita, prazo máximo de 5 anos), IV (vale no país do contrato), V (só modalidades existentes) e VI (interpretação restritiva). Obras futuras, máximo de 5 anos: art. 51. O art. 4º está correto.
- *Crédito do fotógrafo:* Lei 9.610, art. 79 §1º: fotografia usada por terceiros indicará de forma legível o nome do autor. §2º: vedada reprodução que não esteja em absoluta consonância com o original, salvo autorização. A omissão gera dano moral (art. 108). ([fonte](https://www.tjdft.jus.br/institucional/imprensa/campanhas-e-produtos/direito-facil/edicao-semanal/violacao-de-direito-autoral-fotografia)) Implicação: A cláusula define se o crédito é exigido ou dispensado e se edições, recortes e filtros são autorizados. O sistema pode sugerir a legenda de crédito no post quando o contrato exigir.
- *Direito de imagem:* O direito de imagem da pessoa retratada é autônomo em relação ao direito autoral do fotógrafo e exige autorização própria. ([fonte](https://www.migalhas.com.br/depeso/362552/direitos-autorais-do-fotografo)) Implicação: O documento 'Autorização de uso de imagem' é separado do contrato de serviço, um por pessoa retratada, assinado pelo mesmo fluxo e anexado ao projeto.
- *LGPD: dados de saúde:* Dado de saúde é dado pessoal sensível (LGPD art. 5º, II; art. 11). Para fins publicitários, o consentimento deve ser específico e destacado. O consentimento para prontuário não cobre publicação. ([fonte](https://juridicocerto.com/p/thiago-reis2/artigos/posso-usar-foto-de-paciente-no-instagram-da-clinica-o-que-a-lgpd-exige-7877)) Implicação: Cláusula de operador e controlador no contrato. Checklist de termo do paciente antes de publicar. Anexos privados com acesso por Policy. Prazo de eliminação ao fim do contrato. Minimizar dados: não coletar geolocalização na assinatura, IP basta.
- *Publicidade médica:* Resolução CFM 2.336/2023 (vigente desde mar/2024): permite antes e depois com finalidade educativa, mostrando evolução e possíveis complicações, sem promessa de resultado. Permite divulgar preços. ([fonte](https://portal.cfm.org.br/noticias/cfm-atualiza-resolucao-da-publicidade-medica)) Implicação: O contrato deve deixar claro que a responsabilidade ético-profissional pelo conteúdo é do médico ou clínica, que aprova cada post, e o módulo de aprovação registra isso. Assunto do contrato, não do financeiro.
- *Juros de mora legais:* Lei 14.905/2024 alterou o CC art. 406: quando não houver taxa convencionada, os juros seguem a taxa legal = Selic − IPCA (piso zero), com correção monetária pelo IPCA à parte. Vigente desde ago/2024 (Res. CMN 5.171/2024). ([fonte](https://www.migalhas.com.br/quentes/410376/sancionada-lei-que-altera-cc-e-padroniza-atualizacao-monetaria-e-juros)) Implicação: O contrato deve trazer taxa de juros e índice de correção expressos. Sem eles, o sistema mostra o aviso 'Sem juros definidos no contrato: vale a taxa legal (Selic − IPCA). Defina uma taxa para calcular o atraso automaticamente.' NÃO calcular a taxa legal automaticamente (depende de série do BCB).
- *Multa moratória e cláusula penal:* CDC art. 52 §1º limita a multa de mora a 2% em relação de consumo com outorga de crédito. Em contrato empresarial paritário vale o CC: a cláusula penal não pode exceder a obrigação principal (art. 412) e o juiz pode reduzi-la se excessiva (art. 413). ([fonte](https://juridicocerto.com/p/thiago-reis2/artigos/clausula-penal-entre-empresas-o-que-pode-ser-cobrado-e-quando-o-juiz-reduz-7846)) Implicação: Padrão seguro sugerido: multa de 2% + juros de 1% a.m. + IPCA, editável. Quando o cliente é pessoa física consumidora, travar a multa moratória em no máximo 2% com explicação. Multa rescisória com valor justificado (ex.: 1 mensalidade). **Verificação (parcial):** CDC art. 52 §1º (2%, quando há outorga de crédito ou financiamento) e CC arts. 412 e 413 estão corretos. O 'padrão seguro de juros de 1% ao mês' pode ser ilegal com cliente pessoa física: depois da Lei 14.905, a Lei de Usura (Decreto 22.626/33) limita os juros convencionados ao dobro da taxa legal, que hoje pode ficar abaixo de 1% ao mês. Para PJ com PJ, a Usura não se aplica. Validar com advogado.
- *Retaliação por inadimplência:* TJPR condenou agência que suspendeu o acesso do cliente às próprias redes sociais por atraso, porque o contrato previa só multa. ([fonte](https://www.bemparana.com.br/justica/agencia-de-publicidade-e-condenada-no-parana-por-suspender-acesso-de-cliente-as-suas-proprias-redes-sociais/)) Implicação: O sistema nunca automatiza bloqueio de acesso do cliente a contas ou arquivos próprios. Retenção de entregáveis só se houver cláusula expressa, e como ação manual da agência.
- *Pix: QR Code estático (BR Code):* O BR Code segue o padrão EMV-QRCPS definido no Manual do BR Code do BCB. O QR estático não tem registro prévio e pode ser gerado pelo recebedor seguindo os manuais do Bacen. O dinâmico (cob/cobv) exige API do PSP. ([fonte](https://www.bcb.gov.br/content/estabilidadefinanceira/spb_docs/ManualBRCode.pdf)) Implicação: Gerar o copia-e-cola e o QR estáticos localmente é permitido e não depende de banco, mas não confirma o pagamento: a baixa é manual ou via OFX. Implementar o CRC16-CCITT e os campos conforme o manual oficial, com testes unitários contra exemplos do manual.
- *Pix Automático:* Disponível desde 16/06/2025 para pagamentos recorrentes: o pagador autoriza uma vez no app do banco, e a empresa adere por um único banco ou PSP. ([fonte](https://www.bcb.gov.br/content/estabilidadefinanceira/pix/guia_pix_automatico.pdf)) Implicação: Fora do escopo da v1. Registrar como forma de pagamento informativa no contrato recorrente.
- *NFS-e: MEI:* Desde 1º/09/2023, a NFS-e do MEI é emitida exclusivamente no Ambiente Nacional (Res. CGSN 169/2022; NT 2023.001). MEI é dispensado de emitir para consumidor PF, salvo se pedir, e obrigado quando o tomador é empresa. Emissão via API exige assinatura com certificado digital qualificado. ([fonte](https://www.gov.br/nfse/pt-br/nt-2023-001-obrigatoriedade-da-nfs-e-nacional-para-o-mei.pdf)) Implicação: Se algum profissional da equipe fatura como MEI, a nota é feita no Emissor Nacional. O sistema só registra número, chave e anexo.
- *NFS-e: Simples Nacional (ME/EPP):* Res. CGSN 191/2026 (DOU 10/08/2026) adiou para 1º/11/2026 a obrigatoriedade do padrão nacional (Portal Nacional ou API) para ME/EPP do Simples, revogando a Res. 189/2026 (que previa 1º/09). Até 31/10/2026 valiam os sistemas municipais. ([fonte](https://online.crcsp.org.br/portal/noticias/noticia.asp?c=11261)) Implicação: Em dez/2026 a agência do Simples já deveria emitir no padrão nacional. O sistema traz o link para o Emissor Nacional e a lista de 'recebimentos sem nota'. Confirmar com o contador se houve nova prorrogação.
- *Reforma tributária na NFS-e:* 2026 é o ano-teste: CBS 0,9% e IBS 0,1% nos documentos do regime normal, com cronograma escalonado e nova NT 009 de leiaute. Para optantes do Simples, as regras de CBS/IBS na NFS-e só valem a partir de 1º/01/2027. ([fonte](https://www.machadomeyer.com.br/inteligencia-juridica/tributario/reforma-tributaria-simples-nacional-incorpora-ibs-e-cbs-e-exige-nfs-e-nacional)) Implicação: Não calcular CBS/IBS no sistema em 2026–2027. Campo livre para registrar tributos destacados na nota. Reavaliar quando o Simples passar a destacar.
- *Simples Nacional: Fator R:* Atividades sujeitas ao Fator R ficam no Anexo III (a partir de 6%) se folha / receita dos últimos 12 meses ≥ 28%, e no Anexo V (a partir de 15,5%) se menor. O CNAE de agência de publicidade (7311-4/00) pode ter enquadramento distinto, e as fontes divergem. ([fonte](https://agilize.com.br/blog/gestao-fiscal/anexo-iii-fator-r-6-de-imposto/)) Implicação: O sistema pode mostrar um Fator R estimado e a provisão de imposto por alíquota efetiva informada, sempre marcada como estimativa, sem substituir o cálculo do contador. **Verificação (parcial):** 28%, Anexo III a partir de 6% e Anexo V a partir de 15,5% estão corretos. A 'divergência' sobre o 7311-4/00 vem de fonte desatualizada que cita o Anexo VI, extinto desde 01/01/2018 (LC 155/2016). A agência de publicidade fica no V ou no III pelo Fator R. MEI não pode ter esse CNAE.
- *Boleto:* Boletos precisam ser registrados na instituição financeira (determinação do BC desde 2017, segundo PSP). O registro é feito por banco ou PSP, com tarifa. ([fonte](https://blog.asaas.com/api-de-boleto/)) Implicação: O sistema não gera boleto. Aceita linha digitável ou URL emitida no banco ou futura integração por PSP. Fonte secundária: confirmar com o banco da agência.
- *Prova de aceite por mensagens:* Tribunais reconhecem contratação por WhatsApp quando a vontade das partes é clara (TJSC), e aplicam o CDC a contratos firmados por mensagem (turma recursal do DF). ([fonte](https://www.tjsc.jus.br/pt/web/imprensa/-/tjsc-reconhece-negociacao-por-whatsapp-e-condena-vendedor-por-nao-entregar-produto-)) Implicação: Permitir registrar aceite feito fora da plataforma, marcado como 'informado pela agência', com anexo do print, data e hora. Incentivar o aceite pelo link, que gera prova mais forte.
