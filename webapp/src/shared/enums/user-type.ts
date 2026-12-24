import { defineEnum } from './define';

/** Tipo de usuário (`../app/Support/Enums/UserType.php`). */
export const UserType = defineEnum(
  'UserType',
  {
    Agency: 'agency',
    Client: 'client',
  },
  {
    agency: 'Equipe da agência',
    client: 'Cliente',
  },
);
export type UserType = (typeof UserType.values)[number];
