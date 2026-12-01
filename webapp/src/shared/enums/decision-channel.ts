import { defineEnum } from './define';

/** Por onde a decisão de aprovação chegou (`DecisionChannel.php`). */
export const DecisionChannel = defineEnum(
  'DecisionChannel',
  {
    Portal: 'portal',
    MagicLink: 'magic_link',
    Email: 'email',
  },
  {
    portal: 'Portal',
    magic_link: 'Link mágico',
    email: 'E-mail',
  },
);
export type DecisionChannel = (typeof DecisionChannel.values)[number];
