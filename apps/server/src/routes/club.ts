// "Sign in with Futile Club" (Club/SSO.md). Club proves who the player is; Croon keeps its own session.
import { Router } from 'express';
import { env } from '../env.ts';
import { logger } from '../logger.ts';
import { bindUser, isHttps } from '../auth/session.ts';
import { asyncH } from '../middleware/http.ts';
import { clubUser } from '../services/users.ts';
import { createClubSso, STATE_COOKIE } from '../auth/club-sso.js';

const RETURN_COOKIE = 'club_sso_return';
export type ClubSso = ReturnType<typeof createClubSso>;

export function clubRouter(club: ClubSso = createClubSso({ client: 'croon', publicUrl: env.PUBLIC_URL, clubUrl: env.CLUB_URL })) {
  const router = Router();
  const cookie = (req: Parameters<typeof isHttps>[0]) => ({ httpOnly: true, sameSite: 'lax', secure: isHttps(req), path: '/auth/club' }) as const;
  // Same-origin paths only, so the return can never bounce a player off-site.
  const local = (p: unknown) => (typeof p === 'string' && /^\/(?![/\\])/.test(p) ? p : '/');

  router.get('/start', (req, res) => {
    const { url, state } = club.start();
    res.cookie(STATE_COOKIE, state, { ...cookie(req), maxAge: 600_000 });
    res.cookie(RETURN_COOKIE, local(req.query.return), { ...cookie(req), maxAge: 600_000 });
    res.redirect(303, url);
  });

  router.get('/callback', asyncH(async (req, res) => {
    const state = req.cookies?.[STATE_COOKIE];
    const back = local(req.cookies?.[RETURN_COOKIE]);
    res.clearCookie(STATE_COOKIE, cookie(req));
    res.clearCookie(RETURN_COOKIE, cookie(req));
    try {
      const player = await club.finish(req.query, state);
      const userId = await clubUser(player, req.session.userId);
      if (userId !== req.session.userId) await bindUser(req, res, userId);
      res.redirect(303, back);
    } catch (err) {
      logger.warn({ reason: (err as Error).message }, 'club sign-in failed');
      res.redirect(303, '/?club=failed');
    }
  }));
  return router;
}
