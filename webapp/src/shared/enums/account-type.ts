import { defineEnum } from './define';

/** Tipo da conta do Instagram (`../app/Support/Enums/AccountType.php`). */
const base = defineEnum(
  'AccountType',
  {
    Business: 'business',
    Creator: 'creator',
  },
  {
    business: 'Business',
    creator: 'Creator',
  },
);
export type AccountType = (typeof base.values)[number];

export const AccountType = Object.freeze({
  ...base,

  canPublishStories(type: AccountType): boolean {
    return type === base.Business;
  },
});
