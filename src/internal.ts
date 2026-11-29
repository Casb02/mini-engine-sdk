// Not part of the API: `mini-engine.ts` does not re-export this module, so the bundle has none of it as an export.
// Only pure helpers and limits, without state or classes: the bundle and the test entry may each carry a copy. What has an
// identity (`GameRejection`, the checks of `defineGame`, `play`) stays in the one runtime of `mini-engine.js`.
import type { Env, GameActionData, PendingSeal } from './game.js';
import type { Json } from './types.js';

export const MAX_STATE_BYTES = 65536;
/**
 * As the engine (`MAX_JSON_DEPTH`): every layer of the state, timer data, envelope data and a submission nests at most this many
 * arrays and objects deep. What the runtime keeps in `host_state` gets less, by the levels around it there:
 */
export const MAX_JSON_DEPTH = 64;
/** `host_state.state` */
export const MAX_STATE_DEPTH = MAX_JSON_DEPTH - 1;
/** `host_state.timers[id].data` */
export const MAX_TIMER_DEPTH = MAX_JSON_DEPTH - 3;
/** `host_state.sealed[id].start.data`, while the game waits for the envelope. */
export const MAX_SEAL_DATA_DEPTH = MAX_JSON_DEPTH - 4;
/** At most this many bytes per submission, and the default share of each seat. */
export const MAX_SUBMISSION_BYTES = 8192;
/** Envelope keys the runtime gives; it clears such an envelope itself once `on.sealed` ran. */
export const SEAL_KEY = 'me:';

export const isObject = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
export const byteLength = (value: unknown): number => new TextEncoder().encode(JSON.stringify(value)).length;

/**
 * A JSON copy with sorted keys, so rules see the same key order before and after a reload. Refuses what JSON cannot hold
 * (TypeError) and arrays and objects nested more than `max` levels deep (RangeError).
 */
export function json(value: unknown, path: string, depth = 0, max = 65): Json {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (depth >= max) throw new RangeError(`${path} nests more than ${max} levels deep.`);
  if (Array.isArray(value)) return value.map((item, index) => {
    if (item === undefined) throw new TypeError(`${path}[${index}] is undefined; use null.`);
    return json(item, `${path}[${index}]`, depth + 1, max);
  });
  if (isObject(value) && [Object.prototype, null].includes(Object.getPrototypeOf(value))) {
    // fromEntries defines every key as an own property, `__proto__` included, so data never reaches a prototype.
    return Object.fromEntries(Object.keys(value).sort().filter(key => value[key] !== undefined).map(key => [key, json(value[key], `${path}.${key}`, depth + 1, max)]));
  }
  const kind = typeof value === 'object' ? value.constructor?.name ?? 'object' : String(value);
  throw new TypeError(`${path} is ${kind}: state holds only plain objects, arrays, strings, finite numbers, booleans and null.`);
}
export function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((item, index) => same(item, b[index]));
  if (!isObject(a) || !isObject(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every(key => Object.hasOwn(b, key) && same(a[key], b[key]));
}
export function freeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const item of Object.values(value)) freeze(item);
  }
  return value;
}
/** Action data as a rule gets it; throws a TypeError for data JSON cannot hold or that nests too deep. */
export const dataOf = (value: unknown): GameActionData => (isObject(value) ? json(value, 'data') as GameActionData : {});

/** sfc32: small, fast and fine for party games; its four words are the stored state. */
export function draw(rng: number[]): number {
  const [a = 0, b = 0, c = 0, d = 0] = rng;
  const t = (((a + b) | 0) + d) | 0;
  rng[0] = (b ^ (b >>> 9)) >>> 0;
  rng[1] = (c + (c << 3)) >>> 0;
  rng[2] = ((((c << 21) | (c >>> 11)) + t) | 0) >>> 0;
  rng[3] = (d + 1) >>> 0;
  return (t >>> 0) / 4294967296;
}
/** Four words from any seed (cyrb128), warmed up so nearby seeds do not start alike. */
export function seedOf(seed: number | string | number[]): number[] {
  let rng: number[];
  if (Array.isArray(seed)) rng = seed.map(word => word >>> 0);
  else {
    const text = String(seed);
    let [h1, h2, h3, h4] = [1779033703, 3144134277, 1013904242, 2773480762];
    for (let i = 0; i < text.length; i++) {
      const k = text.charCodeAt(i);
      h1 = h2 ^ Math.imul(h1 ^ k, 597399067); h2 = h3 ^ Math.imul(h2 ^ k, 2869860233);
      h3 = h4 ^ Math.imul(h3 ^ k, 951274213); h4 = h1 ^ Math.imul(h4 ^ k, 2716044179);
    }
    rng = [h1, h2, h3, h4].map(word => word >>> 0);
  }
  for (let i = 0; i < 15; i++) draw(rng);
  return rng;
}
/** The seats a pending envelope names that are still at the table. */
export const namedSeats = (pending: PendingSeal, env: Env): string[] => {
  const seats = env.players.map(player => player.id);
  return pending.start.players ? pending.start.players.filter(player => seats.includes(player)) : seats;
};
/** The size of a published update, as the engine measures it against `MAX_STATE_BYTES`. */
export const bytes = (update: { public_state: unknown; host_state?: unknown; player_states?: unknown }): number =>
  byteLength({ public: update.public_state, host: update.host_state ?? null, players: update.player_states ?? {} });
