import { defineEnum } from './define';

/** Quem gerou o evento da trilha comercial (ESPEC-FASES-2-4, G.3.2, `commercial_events.actor_kind`). */
const base = defineEnum(
  'CommercialActorKind',
  { User: 'user', Signer: 'signer', System: 'system' },
  { user: 'Equipe', signer: 'Cliente', system: 'Sistema' },
);
export type CommercialActorKind = (typeof base.values)[number];

export const CommercialActorKind = base;
