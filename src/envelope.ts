// Not part of the API: `mini-engine.ts` does not re-export this module, so the bundle has no such export.
import type { Json } from './types.js';

/** What opened in an envelope: every submission, the seats that were to hand in and those that did not. */
export function openedEnvelope<R>(id: string, data: Json, reason: R, entries: Record<string, Json>, players: readonly string[]) {
  return { id, data, reason, entries, players: [...players], missing: players.filter(player => !Object.hasOwn(entries, player)) };
}
