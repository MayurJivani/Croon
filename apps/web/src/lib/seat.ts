// Seat and host tokens per room, kept apart from room.ts so pages that only save a token skip Socket.IO.
export const tokenKey = (code: string, stage: boolean) => `croon:${stage ? 'stage' : 'seat'}:${code}`;
export const saveHostToken = (code: string, token: string) => {
  try {
    localStorage.setItem(tokenKey(code, false), token);
  } catch {
    /* private mode: the host simply rejoins as a guest */
  }
};
export const roomToken = (code: string, stage: boolean) => {
  try {
    return localStorage.getItem(tokenKey(code, stage)) ?? undefined;
  } catch {
    return undefined;
  }
};
