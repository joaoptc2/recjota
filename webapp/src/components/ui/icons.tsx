import {
  Calendar,
  ChartLine,
  File,
  Handshake,
  Image,
  Images,
  LayoutDashboard,
  Link,
  ListChecks,
  LogOut,
  type LucideIcon,
  type LucideProps,
  Megaphone,
  Menu,
  PenLine,
  Settings,
  Signature,
  SquareCheckBig,
  Sun,
  Users,
  Wallet,
} from 'lucide-react';

/**
 * Ícones do Laravel (`../app/Support/Icons.php`, TELAS-038/039) com os
 * equivalentes do lucide-react: traço 1.7, 20 px (`size-5`), `aria-hidden`.
 * Os nomes são os mesmos do PHP, para as telas portadas citarem o mesmo ícone.
 */
export const ICONS = {
  dashboard: LayoutDashboard,
  clients: Users,
  calendar: Calendar,
  /** O visto sai do quadrado aberto, como no Laravel (o `SquareCheck` é outro desenho). */
  approvals: SquareCheckBig,
  media: Image,
  tasks: ListChecks,
  reports: ChartLine,
  settings: Settings,
  integrations: Link,
  files: File,
  briefs: PenLine,
  /** Novo no webapp (campanhas não tinham tela nem ícone no Laravel). */
  campaigns: Megaphone,
  /** Galerias de prova e entrega (Fase 2, ESPEC-FASES-2-4 A.18): várias fotos. */
  galleries: Images,
  /** Comercial: orçamentos e contratos (Fase 3, ESPEC-FASES-2-4 A.18). */
  commercial: Handshake,
  /** Contratos no portal: orçamentos e contratos do cliente (Fase 3, ESPEC-FASES-2-4 A.18, B25). */
  contracts: Signature,
  /** Financeiro: a receber, a pagar, fee e fluxo (Fase 4, ESPEC-FASES-2-4 A.18, B25). */
  finance: Wallet,
  menu: Menu,
  theme: Sun,
  logout: LogOut,
} as const satisfies Record<string, LucideIcon>;

export type IconName = keyof typeof ICONS;

export interface IconProps extends Omit<LucideProps, 'ref'> {
  name: IconName;
}

export function Icon({ name, size = 20, strokeWidth = 1.7, ...props }: IconProps) {
  const Component = ICONS[name];
  return <Component aria-hidden="true" size={size} strokeWidth={strokeWidth} {...props} />;
}
