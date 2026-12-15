import { cleanupTeamDrafts, handler } from './durable.mjs';

export default {
  fetch: handler(),
  scheduled(_event, env, ctx) {
    ctx.waitUntil(cleanupTeamDrafts(env));
  }
};
