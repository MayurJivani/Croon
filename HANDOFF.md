# Handoff: swarm/2026-12-25

Maintenance pass on branch `swarm/2026-12-25`. Not merged, not deployed.

## What changed

- **Dependencies:** every package on its latest version, Node 26 LTS base image in the Dockerfile and CI, `ws` pinned inside `engine.io-client` via overrides for the pong DoS advisory. `npm outdated` is empty and `npm audit` reports 0 vulnerabilities.
- **Security**
  - Room-code guessing is throttled per address at both entry points (`GET /api/rooms/:code` and the socket `join`). An address that is blocked still gets through if it shows a seat or host token for that room. This way a party or venue behind one NAT cannot lock out real players or the host. The client now sends its seat token on the room lookup.
  - Guest file uploads check the seat before the body is read. All rooms together share a 600 MB memory ceiling, and the server answers 507 once it is full.
  - Skip votes from guests who were removed are refused.
  - Sign-in, recovery and password change count only failed attempts (`skipSuccessfulRequests`), so a group signing in together on one NAT is never blocked.
- **Bugs:** a party room whose host is disconnected for 90 seconds passes to a connected guest. Before, the room was stuck with nobody able to start songs.
- **Performance**
  - The Noto fonts for Hindi, Punjabi, Japanese and Korean (about 500 `@font-face` rules) load after first paint. Main CSS went from 437 kB to 54 kB.
  - Socket.IO is no longer in the home bundle. Main JS went from 466 kB to 423 kB.
  - Migration `008_lookup_indexes.sql` adds indexes on `sessions(user_id)` and `follows(followee)`.
- **UI:** tab rows wrap on phones, so labels are no longer cut off. When the preview song is missing, the home tape says so on its label instead of showing an error toast. Checked at 390 px and 1280 px with no horizontal overflow.
- **Features:** a guest who takes over a room sees "The host left, so you run the room now". On plain http, where there is no clipboard, the share button shows the invite link instead of failing silently.
- **Word content:** skipped. Croon has no word, prompt or card lists. Its data is a song catalogue and a set of verified YouTube video ids, and padding either with invented entries would break the "never fake a source" rule.
- **Unfinished work:** there was no earlier HANDOFF, TODO or unchecked box. The `shortcut:` comments are deliberate limits, so they stay.

## What failed and the fix

| What failed | Fix |
| --- | --- |
| The previous agent was cut off with the guess throttle uncommitted. That throttle would have locked a whole NAT'd party out of its own room. | Added `Room.knows(token)`: a seat or host token bypasses the block, with a test. |
| Socket join keyed the guess limit on a raw IPv6 address, so one /64 could rotate addresses forever. | The key now goes through `ipKeyGenerator`, the same key the HTTP side uses. |
| `npm test` needs Postgres, and the dev DB on 5442 belongs to the owner. | Tests ran against the `croon-swarm-test-db` container on 5443. |

## Left for the owner

- Review and merge `swarm/2026-12-25`. Migration 008 runs on the next start (`npm start` migrates first).
- Decide whether 90 seconds is the right grace period before host handover (`HOST_AWAY_MS` in `apps/server/src/rooms/room.ts`). Event rooms never hand over.
- Add the NAT trap to `~/Projects/FRC/GUIDELINES.md`: a per-IP lockout must accept a proof of membership. This pass did not edit files outside this repo.

## Next-session prompt

Continue Croon on a new branch from `main` after `swarm/2026-12-25` is merged. Read HANDOFF.md, CLAUDE.md and ../GUIDELINES.md. Run tests with DATABASE_URL pointing at a throwaway Postgres, never the dev DB on 5442. Ideas: play a full room with the frc-multiplayer-playthrough skill (host phone, guest phone, stage). Check that host handover works live when the host's tab closes. Look at lazy-loading `motion` on the home page.
