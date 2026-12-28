import { defineEnum } from './define';

/** Canal do aceite informado pela agência (ESPEC-FASES-2-4, G.2.2, item 9). */
const base = defineEnum(
  'ReportedAcceptanceChannel',
  { Whatsapp: 'whatsapp', Email: 'email', Presencial: 'presencial' },
  { whatsapp: 'WhatsApp', email: 'E-mail', presencial: 'Presencial' },
);
export type ReportedAcceptanceChannel = (typeof base.values)[number];

export const ReportedAcceptanceChannel = base;
