import 'server-only';
import { PostStatus } from '@/shared/enums';

/**
 * Textos do módulo de posts no servidor. Os do Laravel ficam literais
 * (SyncPostMedia, ReschedulePost, composer); os novos dizem o que aconteceu
 * e o que fazer.
 */
export const POST_MESSAGES = Object.freeze({
  postNotFound:
    'Este post não existe ou foi excluído. Volte para a página do cliente e abra o post de novo.',
  clientNotFound:
    'Este cliente não existe ou foi arquivado. Escolha outro cliente e tente de novo.',
  /**
   * Editar, salvar ou comentar post de cliente arquivado (só owner/admin
   * chegam a ele, pela URL; o cliente arquivado hoje só nasce da importação).
   */
  clientArchivedEdit:
    'O cliente deste post foi arquivado, e o post não pode mais ser editado nem comentado. Volte para a lista de clientes.',
  /** Reagendar post de cliente arquivado (o calendário não o mostra; o ULID veio à mão). */
  clientArchived:
    'O cliente deste post foi arquivado, e os posts dele não mudam mais de data. Atualize a página para ver o calendário atual.',
  accountNotFound:
    'A conta escolhida não existe mais ou não é deste cliente. Escolha a conta de novo na lista.',
  campaignNotFound:
    'A campanha escolhida não existe mais ou não é deste cliente. Escolha outra campanha na lista.',
  extraAccountNotFound:
    'Uma das contas marcadas em "Publicar também em" não existe mais ou não é deste cliente. Desmarque-a e tente de novo.',
  mediaNotFound:
    'Uma das mídias escolhidas não existe mais. Remova-a da seleção e escolha outra na biblioteca.',
  /** SyncPostMedia (POSTS-138), literal. */
  mediaOtherClient: 'Há mídia de outro cliente nesta seleção.',
  mediaDuplicated: 'A mesma mídia foi adicionada duas vezes.',
  mediaDeleted: (filename: string) =>
    `A mídia "${filename}" foi excluída da biblioteca. Remova-a do post e escolha outra.`,
  scheduleNotAllowed:
    'Seu papel não define nem muda a data de publicação: deixe "Agendar para" como estava e peça a um gestor para agendar o post.',
  notEditable: (status: PostStatus) =>
    `Este post está ${PostStatus.label(status).toLowerCase()} e não pode mais ser editado.`,
  /**
   * Edição simultânea (POSTS-331): o token de concorrência (`lock_version`) mudou desde que
   * o composer abriu. A versão pode ser a mesma da tela (troca só de campanha, envio,
   * aprovação que agendou): por isso a frase diz também a situação atual. Neutra quanto à
   * causa (VS-03): pode ter sido esta mesma aba (o envio para aprovação e depois o Voltar
   * do navegador), não só outra pessoa. Os campos do composer são controlados: o que foi
   * digitado continua na tela depois da recusa.
   */
  versionConflict: (post: { currentVersion: number; status: PostStatus }) =>
    `Este post mudou depois que esta tela abriu, em outra aba, por outra pessoa, por um envio para aprovação ou por uma decisão do cliente (agora está na versão ${post.currentVersion}, com a situação "${PostStatus.label(post.status)}"). Recarregue a página para ver a versão atual; o que você mudou aqui ainda não foi salvo e continua na tela para você copiar.`,
  siblingsAlreadyCreated:
    'Os posts das outras contas deste post já foram criados. Abra cada um deles para editar.',
  siblingsOnlyForDraft:
    'Só um rascunho novo pode ser publicado em outras contas. Crie um post novo para a outra conta.',
  draftSaved: 'Rascunho salvo.',
});
