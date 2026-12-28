import 'server-only';
import { Permission } from '../permissions';
import { allowsGlobally, definePolicy } from '../policy';
import { postPolicy } from './post';
import { existing, type PostChild } from './records';

/** ../app/Policies/PostMediaPolicy.php (AUTH-152): segue o post pai. */
const update = (ctx: Parameters<typeof postPolicy.view>[0], item: PostChild) => {
  const post = existing(item.post);
  return post !== null && postPolicy.update(ctx, post);
};

export const postMediaPolicy = definePolicy({
  viewAny: (ctx) => allowsGlobally(ctx, Permission.PostsView),
  view: (ctx, item: PostChild) => {
    const post = existing(item.post);
    return post !== null && postPolicy.view(ctx, post);
  },
  create: (ctx) => allowsGlobally(ctx, Permission.PostsUpdate),
  update,
  delete: update,
});
