/**
 * O que o painel inicial da agência (`/painel`) recebe do servidor — só
 * ULID e textos prontos, nunca id inteiro. Código puro: as telas importam
 * daqui, não de `src/server`.
 */

export const DASHBOARD_PATH = '/painel';

export type DashboardTone = 'default' | 'good' | 'warn' | 'alert';

export interface DashboardStat {
  label: string;
  value: number;
  hint: string;
  tone: DashboardTone;
  /** O indicador leva à fila filtrada (no Laravel não era link, APROVACAO-316). */
  href: string | null;
}

/** Linha de "Travado com o cliente" e de "Próximas publicações": leva à página do post. */
export interface DashboardPostRow {
  ulid: string;
  href: string;
  caption: string;
  metaLine: string;
  statusLabel: string;
  statusClasses: string;
  /** Prazo de decisão (só em "Travado com o cliente"). */
  deadline: { text: string; overdue: boolean } | null;
}

/** Linha de "Publicações com falha": a legenda e o erro, como no Blade (sem o cliente). */
export interface DashboardFailedRow {
  ulid: string;
  href: string;
  caption: string;
  error: string;
}

export interface DashboardAccountRow {
  ulid: string;
  handle: string;
  clientName: string;
  expiryLabel: string;
}

export interface DashboardTaskRow {
  ulid: string;
  title: string;
  clientName: string;
  dueLabel: string;
  overdue: boolean;
  /** Quadro de tarefas no cliente da tarefa, só as minhas (no Laravel a linha não levava a lugar nenhum). */
  href: string | null;
}

export interface DashboardVolumeRow {
  clientUlid: string;
  clientName: string;
  /** Página do cliente (quem abre Clientes). */
  href: string | null;
  published: number;
  /**
   * Mês contado, no fuso do cliente, quando não é o do subtítulo (fuso da
   * agência): perto da virada um cliente em Tóquio já conta abril enquanto o
   * subtítulo diz março. `null` = o mesmo mês do subtítulo.
   */
  monthLabel: string | null;
}

export interface DashboardShortcut {
  label: string;
  href: string;
  primary: boolean;
}

export interface AgencyDashboard {
  /**
   * `automatic`: publicação automática ligada (`INSTAGRAM_ENABLED`), o painel de sempre, com
   * "Publicações com falha" e "Contas que vão parar de publicar". `organizer` (Fase 1,
   * ARQUITETURA §34): no lugar deles, "Para publicar hoje" e "Atrasados".
   */
  mode: 'automatic' | 'organizer';
  hasClients: boolean;
  seesEveryClient: boolean;
  /** "Ir para Clientes" no vazio de quem vê todos os clientes e pode abrir a lista. */
  clientsHref: string | null;
  stats: DashboardStat[];
  shortcuts: DashboardShortcut[];
  stuck: DashboardPostRow[];
  /** Só no modo `automatic` (vazio no organizador). */
  failed: DashboardFailedRow[];
  /** Só no modo `automatic` (vazio no organizador). */
  expiringAccounts: DashboardAccountRow[];
  /**
   * Modo `organizer`: aprovados ou agendados para o resto de hoje (no fuso de cada cliente), na
   * ordem em que vão sair. Vazio no modo `automatic`.
   */
  today: DashboardPostRow[];
  /**
   * Modo `organizer`: aprovados ou agendados cuja hora já passou sem serem marcados como
   * publicados, do mais recente ao mais antigo. Vazio no modo `automatic`.
   */
  overdue: DashboardPostRow[];
  myTasks: DashboardTaskRow[];
  upcoming: DashboardPostRow[];
  volume: DashboardVolumeRow[];
  /**
   * Mês de "Volume publicado no mês" no fuso da agência ("dezembro de 2026");
   * cada linha conta o mês no fuso do próprio cliente e, quando ele é outro,
   * diz qual (`DashboardVolumeRow.monthLabel`).
   */
  monthLabel: string;
  /**
   * "Avisos neste aparelho" (Web Push): só para quem recebe algum push hoje
   * — gestor ou criador vinculado a um cliente, que recebe a decisão do
   * cliente (`decisionTeamOf`); `null` para o resto (owner e admin não
   * recebem nada até a Fase C). `publicKey` nula = push desligado no servidor.
   */
  push: { publicKey: string | null } | null;
}
