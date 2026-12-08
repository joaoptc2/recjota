import NextLink from 'next/link';
import type { ComponentProps, MouseEvent, MouseEventHandler, ReactNode } from 'react';
import { cn } from './cn';

/**
 * Botões com as classes do Laravel (`.btn-primary`, `.btn-secondary`,
 * TELAS-046) e duas variantes novas (perigo para ação destrutiva, discreto
 * para ícone). Servem em Server e Client Components.
 */
export type ButtonVariant = 'primary' | 'secondary' | 'danger' | 'ghost';

const VARIANT_CLASS: Record<ButtonVariant, string> = {
  primary: 'btn-primary',
  secondary: 'btn-secondary',
  danger: 'btn-danger',
  ghost: 'btn-ghost',
};

export function buttonClasses(
  variant: ButtonVariant = 'primary',
  options: { block?: boolean; className?: string } = {},
): string {
  return cn(VARIANT_CLASS[variant], options.block && 'w-full', options.className);
}

/**
 * Controle indisponível **sem tirar o foco** (docs/ARQUITETURA.md, seção 15,
 * "Foco em controle que fica indisponível"): o atributo `disabled` faz o
 * navegador largar o foco no `<body>` no instante em que o botão focado fica
 * desabilitado (durante o envio, na ponta de um carrossel, quando a seleção
 * esvazia), e quem usa teclado ou leitor de tela recomeça do topo. Aqui o
 * controle continua focável, com `aria-disabled="true"` (o leitor de tela diz
 * "indisponível"), e a ativação é recusada: o clique, o Enter e o Espaço (que
 * o navegador transforma em clique) e o envio implícito do formulário (também
 * um clique no botão de envio) recebem `preventDefault` e não chamam o
 * `onClick`. Só para componentes cliente (o manipulador é uma função).
 */
export function unavailableProps<E extends Element>(
  unavailable: boolean,
  onClick?: MouseEventHandler<E>,
): { 'aria-disabled'?: true; onClick?: MouseEventHandler<E> } {
  if (!unavailable) {
    return onClick === undefined ? {} : { onClick };
  }
  return {
    'aria-disabled': true,
    onClick: (event: MouseEvent<E>) => {
      event.preventDefault();
    },
  };
}

export interface ButtonProps extends ComponentProps<'button'> {
  variant?: ButtonVariant;
  /** Largura total (formulários das telas públicas). */
  block?: boolean;
  /**
   * Envio em andamento: mostra o texto de espera e recusa outro clique, mas
   * continua focável (`aria-disabled` + `aria-busy`, não `disabled`): o foco
   * de quem enviou pelo teclado fica no botão em vez de cair no `<body>`.
   */
  pending?: boolean;
  pendingLabel?: ReactNode;
  /**
   * Com `disabled`, fica focável e indisponível (`aria-disabled`) em vez do
   * atributo `disabled`: para o botão que pode estar com o foco no instante
   * em que fica indisponível (a seta na ponta, o "Salvar rascunho" com o
   * salvamento parado). Sem ele, `disabled` é o atributo de sempre (o botão
   * que já nasce indisponível e sai da ordem do Tab).
   */
  focusableWhenDisabled?: boolean;
}

export function Button({
  variant = 'primary',
  block,
  pending = false,
  pendingLabel = 'Enviando…',
  focusableWhenDisabled = false,
  className,
  children,
  disabled,
  onClick,
  type = 'button',
  ...props
}: ButtonProps) {
  const softDisabled = pending || (disabled === true && focusableWhenDisabled);
  return (
    <button
      type={type}
      className={buttonClasses(variant, { block, className })}
      disabled={disabled === true && !softDisabled}
      aria-busy={pending || undefined}
      {...props}
      {...unavailableProps(softDisabled, onClick)}
    >
      {pending ? pendingLabel : children}
    </button>
  );
}

export interface LinkButtonProps extends ComponentProps<typeof NextLink> {
  variant?: ButtonVariant;
  block?: boolean;
}

/** Link com cara de botão ("Voltar ao login", ação do estado vazio). */
export function LinkButton({ variant = 'primary', block, className, ...props }: LinkButtonProps) {
  return <NextLink className={buttonClasses(variant, { block, className })} {...props} />;
}
