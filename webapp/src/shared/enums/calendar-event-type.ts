import { defineEnum } from './define';

/** Tipo de evento do calendário (`../app/Support/Enums/CalendarEventType.php`). */
export const CalendarEventType = defineEnum(
  'CalendarEventType',
  {
    Meeting: 'meeting',
    Deadline: 'deadline',
    Campaign: 'campaign',
    Holiday: 'holiday',
    Custom: 'custom',
  },
  {
    meeting: 'Reunião',
    deadline: 'Prazo',
    campaign: 'Campanha',
    holiday: 'Data comemorativa',
    custom: 'Outro',
  },
);
export type CalendarEventType = (typeof CalendarEventType.values)[number];
