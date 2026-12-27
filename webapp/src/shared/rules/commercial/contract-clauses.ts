import type { InstallmentDueKind } from '../../enums/installment-due-kind';
import { PaymentMethodHint } from '../../enums/payment-method-hint';
import { formatBps, formatBrl } from '../money';
import type { ContractTerms } from './contract-terms';
import { describeLicense } from './license';
import { type ContratadaSnapshot, type PartySnapshot, partyDocumentLabel } from './party';

/**
 * Cláusulas do contrato montadas pelos campos (ESPEC-FASES-2-4, G.5.5; modelo `contrato-v1`).
 *
 * **Minuta a revisar com advogado (C-D1).** Base da assinatura: MP 2.200-2/2001, art. 10, §2º
 * (assinatura eletrônica simples com evidências: código por e-mail, IP, hora do banco e hash
 * encadeado). Nenhum texto promete validade de cartório, título executivo ou que a assinatura é
 * impossível de contestar, nem cita a Lei 14.063/2020 como base; nunca "cessão de todos os
 * direitos para sempre" nem sinal "não reembolsável" (um teste confere).
 *
 * As 16 cláusulas existem sempre, na mesma ordem: a 15 é a do meio eletrônico, citada na tela de
 * assinatura ("As partes admitem a assinatura eletrônica na cláusula 15"). O texto de cada uma
 * muda com os campos (pessoa física ou jurídica, licença ou cessão, pacote mensal ou projeto,
 * sinal, fidelidade). Código puro e determinístico: os mesmos termos dão os mesmos bytes.
 */

export const CONTRACT_TEMPLATE_VERSION = 'contrato-v1';

/** Aviso interno (agência) sobre o modelo: não vai no documento do cliente. */
export const CONTRACT_TEMPLATE_NOTE =
  'Minuta contrato-v1: texto a revisar com advogado antes do uso. As cláusulas são montadas pelos campos do contrato.';

/** Número da cláusula da assinatura eletrônica (fixo no modelo `contrato-v1`). */
export const ESIGN_CLAUSE_NUMBER = 15;

export interface ContractClause {
  n: number;
  title: string;
  text: string;
}

export interface ContractClauseInstallment {
  label: string;
  amountCents: number;
  dueKind: InstallmentDueKind;
  dueDays: number | null;
  dueDate: string | null;
  milestoneLabel: string | null;
  methodHint: PaymentMethodHint;
}

/** O que as cláusulas leem do orçamento aceito e das partes (o retrato congelado). */
export interface ContractClauseContext {
  contratante: PartySnapshot;
  contratada: ContratadaSnapshot;
  /** Número do orçamento aceito ("2026/113") e a versão. */
  quoteNumber: string;
  quoteVersion: number;
  totalOnceCents: number;
  totalMonthlyCents: number;
  monthlyDueDay: number | null;
  installments: readonly ContractClauseInstallment[];
  specialConditions: string | null;
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

function dateBr(date: string): string {
  const [year, month, day] = date.split('-');
  return `${day}/${month}/${year}`;
}

function dueText(installment: ContractClauseInstallment): string {
  switch (installment.dueKind) {
    case 'on_acceptance':
      return 'no aceite';
    case 'days_after_acceptance':
      return `${plural(installment.dueDays ?? 0, 'dia', 'dias')} após o aceite`;
    case 'fixed_date':
      return installment.dueDate === null
        ? 'em data a combinar'
        : `em ${dateBr(installment.dueDate)}`;
    case 'on_delivery':
      return `na ${installment.milestoneLabel?.trim() || 'entrega'}`;
  }
}

function partiesClause(context: ContractClauseContext): string {
  const { contratada, contratante } = context;
  const contratadaDoc = partyDocumentLabel({ kind: 'cnpj', document: contratada.document });
  const contratadaPlace = [contratada.address, contratada.cityUf].filter(Boolean).join(', ');
  const contratadaSigner =
    contratada.signerName === null
      ? ''
      : `, neste ato representada por ${contratada.signerName}${contratada.signerTitle ? `, ${contratada.signerTitle}` : ''}`;
  const contratanteDoc = partyDocumentLabel(contratante);
  const contratantePlace = [contratante.address, contratante.cityUf].filter(Boolean).join(', ');
  const contratanteSigner =
    contratante.kind === 'cnpj' && contratante.representativeName
      ? `, neste ato representada por ${contratante.representativeName}${contratante.representativeRole ? `, ${contratante.representativeRole}` : ''}`
      : '';
  return [
    `CONTRATADA: ${contratada.legalName}${contratadaDoc ? `, ${contratadaDoc}` : ''}${contratadaPlace ? `, com sede em ${contratadaPlace}` : ''}${contratadaSigner}.`,
    `CONTRATANTE: ${contratante.name}${contratanteDoc ? `, ${contratanteDoc}` : ''}${contratantePlace ? `, ${contratantePlace}` : ''}${contratanteSigner}.`,
    `O objeto deste contrato é a prestação dos serviços de produção de conteúdo descritos no orçamento ${context.quoteNumber}, versão ${context.quoteVersion}, aceito pelo contratante, que passa a fazer parte deste contrato.`,
  ].join('\n');
}

function scopeClause(terms: ContractTerms): string {
  const lines = [`Os serviços contratados são:\n${terms.scopeSummary.trim()}`];
  const monthly = terms.monthly;
  if (monthly !== null) {
    const parts: string[] = [];
    if (monthly.piecesPerMonth !== null) {
      parts.push(`${plural(monthly.piecesPerMonth, 'peça', 'peças')} por mês`);
    }
    if (monthly.revisionRoundsPerPiece !== null) {
      parts.push(
        `${plural(monthly.revisionRoundsPerPiece, 'rodada', 'rodadas')} de revisão por peça`,
      );
    }
    if (parts.length > 0) {
      lines.push(`No pacote mensal estão incluídas ${parts.join(', com ')}.`);
    }
    const extras: string[] = [];
    if (monthly.extraPieceCents !== null) {
      extras.push(`peça extra, ${formatBrl(monthly.extraPieceCents)}`);
    }
    if (monthly.extraRoundCents !== null) {
      extras.push(`rodada extra, ${formatBrl(monthly.extraRoundCents)}`);
    }
    if (extras.length > 0) {
      lines.push(`Valores dos extras: ${extras.join('; ')}.`);
    }
    if (monthly.photosIncluded !== null) {
      lines.push(
        `Estão incluídas ${plural(monthly.photosIncluded, 'foto tratada', 'fotos tratadas')}${monthly.extraPhotoCents !== null ? `; cada foto extra custa ${formatBrl(monthly.extraPhotoCents)}` : ''}.`,
      );
    }
  }
  // Pacote de fotos (ESPEC-FASE-5, G5-D6): só nos contratos com o item; os de antes não mudam.
  const photoPackage = terms.photoPackage ?? null;
  if (photoPackage !== null) {
    lines.push(
      `O pacote de fotos "${photoPackage.name}" inclui ${plural(photoPackage.photosIncluded, 'foto tratada', 'fotos tratadas')}${photoPackage.extraPhotoCents !== null ? `; cada foto extra custa ${formatBrl(photoPackage.extraPhotoCents)}` : ''}.`,
    );
  }
  lines.push('Serviços fora deste escopo são orçados à parte, por escrito, antes de começar.');
  return lines.join('\n');
}

function deadlinesClause(terms: ContractTerms): string {
  const { deadlines } = terms;
  const start =
    deadlines.startDate === null
      ? 'contados do aceite e do recebimento do material necessário'
      : `contados a partir de ${dateBr(deadlines.startDate)}`;
  const delivery =
    deadlines.deliveryBusinessDays === null
      ? 'As entregas saem nos prazos indicados em cada item do orçamento'
      : `As entregas saem em até ${plural(deadlines.deliveryBusinessDays, 'dia útil', 'dias úteis')}`;
  return [
    `${delivery}, ${start}.`,
    `O contratante aprova ou pede ajustes em até ${plural(deadlines.clientFeedbackBusinessDays, 'dia útil', 'dias úteis')} de cada entrega.`,
    'O atraso do contratante no envio de material, nas aprovações ou nos pagamentos prorroga os prazos da contratada pelo mesmo período.',
  ].join('\n');
}

function revisionsClause(terms: ContractTerms): string {
  const rounds = terms.monthly?.revisionRoundsPerPiece ?? null;
  const included =
    rounds === null
      ? 'Cada peça inclui o número de rodadas de revisão indicado no orçamento.'
      : `Cada peça inclui ${plural(rounds, 'rodada', 'rodadas')} de revisão.`;
  return [
    included,
    'Pedidos de ajuste além das rodadas incluídas, ou depois da aprovação da peça, são orçados à parte antes de serem feitos.',
  ].join('\n');
}

const MEDICAL_ADVERTISING =
  'O contratante é o responsável técnico pelo conteúdo de saúde divulgado e aprova cada peça antes da publicação, observando as normas do seu conselho profissional, em especial a Resolução CFM nº 2.336/2023, quando aplicável. A contratada não publica peça sem a aprovação do contratante e não promete resultado de tratamento.';

function rightsClause(terms: ContractTerms): string {
  const lines = [describeLicense(terms.license)];
  if (terms.license.kind === 'cessao') {
    lines.push(
      'A cessão abrange somente os usos, as mídias e o prazo descritos acima (Lei 9.610/1998, arts. 49 e 50); usos não descritos dependem de acordo escrito.',
    );
  }
  lines.push(
    'A contratada declara ter cessão escrita dos fotógrafos e videomakers envolvidos para licenciar estas obras (Lei 9.610/1998, art. 50). Os direitos morais dos autores são preservados.',
  );
  lines.push(
    terms.license.portfolioUse
      ? 'A contratada pode mostrar as obras no seu portfólio, sem imagem de paciente.'
      : 'A contratada não usa as obras no seu portfólio sem autorização escrita do contratante.',
  );
  return lines.join('\n');
}

function dataProtectionClause(terms: ContractTerms): string {
  const { lgpd } = terms;
  const suboperators = lgpd.suboperators?.trim()
    ? `Suboperadores autorizados: ${lgpd.suboperators.trim()}.`
    : 'A contratada usa apenas os serviços de armazenamento, e-mail e hospedagem necessários à execução do contrato, como suboperadores.';
  const lines = [
    'Para os fins da LGPD (Lei 13.709/2018), o contratante é o controlador dos dados pessoais de seus pacientes e clientes tratados na execução deste contrato, e a contratada atua como operadora, tratando esses dados somente conforme as instruções do contratante e para a finalidade deste contrato.',
    `A contratada avisa o contratante sobre incidente de segurança que envolva esses dados em até ${plural(lgpd.incidentNoticeBusinessDays, 'dia útil', 'dias úteis')} da ciência.`,
    suboperators,
    `Ao fim do contrato, a contratada elimina ou devolve os dados em até ${plural(lgpd.retentionAfterEndDays, 'dia', 'dias')}, salvo obrigação legal de guarda.`,
  ];
  if (lgpd.patientImages) {
    lines.push(
      'Imagens de pacientes só são captadas e usadas com autorização escrita do paciente, colhida pelo contratante.',
    );
  }
  return lines.join('\n');
}

function priceClause(context: ContractClauseContext): string {
  const parts: string[] = [];
  if (context.totalOnceCents > 0) {
    parts.push(`${formatBrl(context.totalOnceCents)}`);
  }
  if (context.totalMonthlyCents > 0) {
    parts.push(
      `${formatBrl(context.totalMonthlyCents)} por mês (fee mensal)${context.monthlyDueDay !== null ? `, com vencimento todo dia ${context.monthlyDueDay}` : ''}`,
    );
  }
  const lines = [`Pelos serviços, o contratante paga ${parts.join(' e ')}.`];
  if (context.installments.length > 0) {
    lines.push('Plano de pagamento:');
    for (const installment of context.installments) {
      lines.push(
        `- ${installment.label}: ${formatBrl(installment.amountCents)}, ${dueText(installment)}, por ${PaymentMethodHint.label(installment.methodHint)}.`,
      );
    }
  }
  lines.push('Os valores e o plano são os do orçamento aceito.');
  return lines.join('\n');
}

function lateClause(terms: ContractTerms): string {
  const { payment } = terms;
  const interest =
    payment.interestMode === 'legal' || payment.interestMonthlyBps === null
      ? 'juros de mora pela taxa legal (Código Civil, art. 406)'
      : `juros de ${formatBps(payment.interestMonthlyBps)} ao mês, proporcionais aos dias de atraso`;
  const lines = [
    `Em caso de atraso, incidem multa de ${formatBps(payment.lateFeeBps)} sobre o valor em aberto, ${interest} e correção monetária pelo ${payment.correctionIndex}.`,
    'A inadimplência não autoriza a contratada a bloquear o acesso do contratante às suas contas, perfis e arquivos.',
  ];
  if (terms.retainDeliverablesOnDefault) {
    lines.push(
      'Com atraso superior a 30 dias, a contratada pode suspender novas entregas até a regularização, mediante aviso prévio por escrito.',
    );
  }
  return lines.join('\n');
}

function depositClause(terms: ContractTerms): string {
  switch (terms.deposit.kind) {
    case 'confirmatorias':
      return 'O sinal pago no aceite tem natureza de arras confirmatórias (Código Civil, arts. 417 e 419): integra o preço e é abatido do valor total.';
    case 'penitenciais':
      return 'O sinal tem natureza de arras penitenciais (Código Civil, art. 420): se o contratante desistir, o sinal fica com a contratada; se a contratada desistir, devolve o sinal em dobro; nenhuma outra indenização é devida pela desistência.';
    case 'sem_sinal':
      return 'Não há sinal neste contrato.';
  }
}

function withdrawalClause(terms: ContractTerms): string {
  if (terms.consumer.isConsumer) {
    return `Como consumidor que contrata por meio eletrônico, o contratante pode desistir deste contrato em até ${plural(terms.consumer.withdrawalDays, 'dia', 'dias')} da assinatura, com devolução integral dos valores pagos (Código de Defesa do Consumidor, art. 49).`;
  }
  return 'O contratante declara contratar para a sua atividade profissional, fora de uma relação de consumo; por isso não se aplica o direito de arrependimento do art. 49 do Código de Defesa do Consumidor.';
}

function termClause(terms: ContractTerms): string {
  const { term } = terms;
  if (term.kind === 'projeto') {
    return 'Este contrato vale da assinatura até a conclusão das entregas e dos pagamentos.';
  }
  const start =
    terms.deadlines.startDate === null
      ? 'da assinatura'
      : `de ${dateBr(terms.deadlines.startDate)}`;
  const lines = [
    `Este contrato vale por ${plural(term.months ?? 0, 'mês', 'meses')}, a partir ${start}.`,
  ];
  if (term.fidelityMonths !== null && term.fidelityMonths > 0) {
    lines.push(`Há fidelidade de ${plural(term.fidelityMonths, 'mês', 'meses')}.`);
  }
  lines.push(
    term.autoRenew
      ? `Renova-se automaticamente por períodos iguais, salvo aviso escrito de qualquer das partes com ${plural(terms.termination.noticeDays, 'dia', 'dias')} de antecedência.`
      : 'Ao fim, a renovação depende de novo acordo escrito.',
  );
  return lines.join('\n');
}

function terminationClause(terms: ContractTerms): string {
  const { termination } = terms;
  const lines = [
    `Qualquer das partes pode encerrar este contrato com aviso escrito de ${plural(termination.noticeDays, 'dia', 'dias')}; são devidos os serviços prestados até o fim do aviso.`,
  ];
  switch (termination.penaltyKind) {
    case 'sem_multa':
      lines.push('Não há multa por encerramento.');
      break;
    case 'mensalidades':
      lines.push(
        `Se o contratante encerrar durante a fidelidade, paga multa de ${plural(termination.penaltyValue ?? 1, 'mensalidade', 'mensalidades')}.`,
      );
      break;
    case 'percentual_restante':
      lines.push(
        `Se o contratante encerrar antes do fim da vigência, paga multa de ${formatBps(termination.penaltyValue ?? 0)} sobre o valor que faltava pagar.`,
      );
      break;
  }
  lines.push(
    'Em caso de descumprimento grave, a parte prejudicada pode encerrar o contrato de imediato, por escrito.',
  );
  return lines.join('\n');
}

const ESIGN_TEXT = [
  'As partes admitem como válida a assinatura deste contrato por meio eletrônico, com a identificação de cada signatário por código enviado ao seu e-mail, nos termos do art. 10, §2º, da Medida Provisória nº 2.200-2/2001.',
  'Para cada assinatura ficam registrados o nome, o CPF, o e-mail confirmado, a data e a hora, o endereço IP, o navegador e o código deste documento, encadeados por hash na página de evidências.',
  'A cópia assinada pode ser conferida pelo código de verificação impresso no documento.',
].join('\n');

function forumClause(terms: ContractTerms): string {
  const exception =
    terms.forum.consumerDomicileException && terms.consumer.isConsumer
      ? ', ressalvado ao contratante consumidor o direito de propor ação no foro do seu domicílio (Código de Defesa do Consumidor, art. 101, I)'
      : '';
  return `Fica eleito o foro da comarca de ${terms.forum.cityUf} para resolver questões deste contrato${exception}.`;
}

/** As 16 cláusulas do `contrato-v1`, na ordem e com os números fixos. */
export function buildContractClauses(
  terms: ContractTerms,
  context: ContractClauseContext,
): ContractClause[] {
  const special = context.specialConditions?.trim() ?? '';
  const clauses: Array<[string, string]> = [
    ['Partes e objeto', partiesClause(context)],
    ['Escopo dos serviços', scopeClause(terms)],
    ['Prazos', deadlinesClause(terms)],
    ['Revisões e aprovação das peças', revisionsClause(terms)],
    ['Publicidade médica', MEDICAL_ADVERTISING],
    ['Direitos de uso das obras', rightsClause(terms)],
    ['Proteção de dados pessoais', dataProtectionClause(terms)],
    ['Preço e pagamento', priceClause(context)],
    ['Atraso no pagamento', lateClause(terms)],
    ['Sinal', depositClause(terms)],
    ['Direito de arrependimento', withdrawalClause(terms)],
    ['Vigência e renovação', termClause(terms)],
    ['Encerramento', terminationClause(terms)],
    [
      'Condições especiais',
      special === '' ? 'Não há condições especiais além das previstas neste contrato.' : special,
    ],
    ['Assinatura eletrônica', ESIGN_TEXT],
    ['Foro', forumClause(terms)],
  ];
  return clauses.map(([title, text], index) => ({ n: index + 1, title, text }));
}
