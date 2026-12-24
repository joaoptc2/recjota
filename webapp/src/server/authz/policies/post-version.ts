import 'server-only';
import { Permission } from '../permissions';
import { allowsGlobally, definePolicy } from '../policy';
import { postPolicy } from './post';
import { existing, type PostChild } from './records';

/** ../app/Policies/PostVersionPolicy.php (AUTH-155): histórico imutável. */
export const postVersionPolicy = definePolicy({
  viewAny: (ctx) => allowsGlobally(ctx, Permission.PostsView),
  view: (ctx, version: PostChild) => {
    const post = existing(version.post);
    return post !== null && postPolicy.view(ctx, post);
  },
  create: () => false,
  update: (_ctx, _version: PostChild) => false,
  delete: (_ctx, _version: PostChild) => false,
});
