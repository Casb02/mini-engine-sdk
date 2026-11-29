// The SDK for tests and Node: everything of the browser bundle (`./mini-engine.js`, which it imports, so both share one copy of the
// runtime and of `GameRejection`), plus `testGame`. Game pages never load it: the engine serves only `/sdk/mini-engine.js`.
import { GameRejection, MiniEngineError, __internals, defineGame } from './mini-engine.js';
import type { AnyDefinition, Env, GameActionData, GameDefinition, Json, Lifecycle, PendingSeal, Player, RoomSealed, RoomSet, SealedReason, Step, Stored } from './mini-engine.js';
// Stateless helpers and limits: this entry carries its own copy, the bundle does not export them.
import { MAX_JSON_DEPTH, MAX_STATE_BYTES, MAX_SUBMISSION_BYTES, SEAL_KEY, byteLength, bytes, dataOf, freeze, json, namedSeats, same, seedOf } from './internal.js';
export * from './mini-engine.js';

const { play, project } = __internals;

export interface GameTestOptions<Settings = Record<string, Json>> {
  /** Seats by id, or as players; default `['p1', 'p2']`. Every seat counts as connected and ready. */
  players?: (string | (Partial<Player> & { id: string }))[];
  /** The seat of a host who plays along; it must be one of `players`. */
  hostPlayerId?: string | null;
  settings?: Settings;
  /** What data.json or the set would hold; it goes through the definition's `gameData`. */
  gameData?: unknown;
  set?: RoomSet | null;
  /** The generator's seed; the same seed plays the same game. Default 1. */
  seed?: number | string;
  /** The clock at the start, in ms. Default 0. */
  now?: number;
  /** Default true: `Math.random()`, `Date.now()`, `new Date()` and `performance.now()` throw inside rules and views, and every state must be JSON within 64 KiB. */
  strict?: boolean;
}
export interface GameTest<State, Settings = Record<string, Json>> {
  readonly status: Lifecycle;
  /** The whole current state; `null` before `start()`. */
  readonly state: State | null;
  readonly now: number;
  readonly players: readonly Player[];
  /** Running timers by id, with their due time. */
  readonly timers: Readonly<Record<string, { at: number; data: Json }>>;
  /** Every `ctx.award` so far, guests included. */
  readonly awards: readonly { player_id: string; achievement_id: string }[];
  /** Run `setup`, as when the host starts the room. */
  start(): State;
  /** A seat's move. Throws a `GameRejection` when the rule refuses it, or the rule's own exception. */
  act(playerId: string, name: string, data?: Json): State;
  /** A host button (`commands[name]`). Throws a `GameRejection` when refused. */
  command(name: string, data?: Json): State;
  /**
   * Move the clock on. Due timers fire in order, each with `ctx.now` at its own due time. With `{ away: true }` the
   * clock jumps first and the overdue timers fire at the end time, as on a host page that was away or reloaded.
   */
  advance(ms: number, options?: { away?: boolean }): State;
  /** A late joiner takes a seat. */
  join(player: string | (Partial<Player> & { id: string })): State | null;
  /** A seat leaves or is removed. */
  leave(playerId: string): State | null;
  changeSettings(settings: Settings): State | null;
  /** What a seat sees (`public_state` and its `private_state`, and `sealed` when the room has envelopes), or the shared screen with `null`. */
  view(playerId: string | null): { public_state: Json; private_state?: Json; sealed?: Record<string, RoomSealed> };
  /** The room's envelopes as the host sees them, as the engine keeps them (engine 0.11+): who handed in, and every submission once open. */
  readonly sealed: Readonly<Record<string, RoomSealed>>;
  /**
   * A seat hands in for envelope `id`, as `game.submit` does. Throws a `MiniEngineError` with the engine's code when the engine would
   * refuse it (`sealed_not_found`, `forbidden`, `sealed_closed`, `sealed_submitted`, `invalid_request`, `rate_limit`, `sealed_too_large`).
   * The last seat to hand in opens it, and `on.sealed` runs.
   */
  submit(playerId: string, id: string, value: Json): State | null;
  /** The host opens envelope `id` now, as `client.sealed.reveal` does, and `on.sealed` runs. */
  reveal(id: string): State | null;
  /** What the host would publish now: `public_state`, `host_state` and `player_states`. */
  update(): { public_state: Json; host_state: Json; player_states: Record<string, Json> };
}

/** One envelope as the engine keeps it, in a test. Every opened envelope counts as confirmed, as the SDK does that by itself. */
interface TestEnvelope {
  players: string[]; entries: Map<string, Json>; submits: Map<string, number>; max_bytes: number; deadline: number | null; reveal: 'host' | 'all'; once: boolean;
  data: Json; key: string | null; started_at: number; revealed_at: number | null; reason: SealedReason | null;
}
/** The engine's limits for envelopes. */
const MAX_SEALED = 8;
const MAX_SEALED_BYTES = 65536;
/** The smallest share a new envelope gives a seat, or what was asked when less. */
const MIN_SUBMISSION_BYTES = 64;
const MAX_SUBMITS = 20;
const seatOf = (player: string | (Partial<Player> & { id: string })): Player => {
  const base = typeof player === 'string' ? { id: player } : player;
  return { name: base.id, connected: true, ready: true, account_id: null, ...base };
};
/** Inside rules and views of a strict test, the clocks and Math.random throw. */
function guarded<T>(strict: boolean, run: () => T): T {
  if (!strict) return run();
  const deny = (what: string, use: string) => () => { throw new Error(`Rules are deterministic: use ${use} instead of ${what}.`); };
  const { random } = Math;
  const RealDate = globalThis.Date;
  const performance = globalThis.performance as (Performance & { now?: () => number }) | undefined;
  const ownNow = performance ? Object.getOwnPropertyDescriptor(performance, 'now') : undefined;
  Math.random = deny('Math.random()', 'ctx.random()');
  globalThis.Date = new Proxy(RealDate, {
    construct: (target, args, newTarget) => (args.length ? Reflect.construct(target, args, newTarget) : deny('new Date()', 'ctx.now')()),
    apply: deny('Date()', 'ctx.now'),
    get: (target, key, receiver) => (key === 'now' ? deny('Date.now()', 'ctx.now') : Reflect.get(target, key, receiver)),
  });
  try {
    if (performance) Object.defineProperty(performance, 'now', { value: deny('performance.now()', 'ctx.now'), configurable: true, writable: true });
  } catch { /* a host that does not let us replace it */ }
  try { return run(); } finally {
    Math.random = random;
    globalThis.Date = RealDate;
    try {
      if (performance && ownNow) Object.defineProperty(performance, 'now', ownNow);
      else if (performance) Reflect.deleteProperty(performance, 'now');
    } catch { /* see above */ }
  }
}

/** Play a game definition in a test, without engine or network, with a fake clock and a fixed seed. */
export function testGame<State, Settings = Record<string, Json>, Data = null>(definition: GameDefinition<State, Settings, Data>, options: GameTestOptions<Settings> = {}): GameTest<State, Settings> {
  const def = defineGame(definition) as unknown as AnyDefinition;
  const strict = options.strict ?? true;
  let players = (options.players ?? ['p1', 'p2']).map(seatOf);
  const hostPlayerId = options.hostPlayerId ?? null;
  if (hostPlayerId !== null && !players.some(player => player.id === hostPlayerId)) throw new Error(`testGame: hostPlayerId ${hostPlayerId} is not one of the players.`);
  let settings = freeze(json(options.settings ?? {}, 'settings'));
  const set = options.set ? freeze({ ...options.set }) : null;
  const gameData = def.gameData ? guarded(strict, () => (def.gameData as unknown as (raw: unknown, info: object) => unknown)(options.gameData ?? null, { set })) : null;
  let now = options.now ?? 0;
  let status: Lifecycle = 'lobby';
  let stored: Stored | null = null;
  const awards: { player_id: string; achievement_id: string }[] = [];
  // The room's envelopes, kept as the engine keeps them.
  const envelopes = new Map<string, TestEnvelope>();
  const refuse = (code: string, message: string): never => { throw new MiniEngineError(message, code); };
  const complete = (envelope: TestEnvelope) => envelope.players.every(player => envelope.entries.has(player));
  const open = (envelope: TestEnvelope, reason: SealedReason) => { envelope.revealed_at = now; envelope.reason = reason; };
  /** What an envelope holds of the room's 64 KiB: every seat's share, sealed or open, until it is cleared, as the engine counts. */
  const reservedOf = (envelope: TestEnvelope) => envelope.max_bytes * envelope.players.length;
  const sealedView = (seat: string | null, host: boolean): Record<string, RoomSealed> => Object.fromEntries([...envelopes].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([id, envelope]) => {
    const view: RoomSealed = {
      status: envelope.revealed_at === null ? 'sealed' : 'revealed', players: [...envelope.players], submitted: envelope.players.filter(player => envelope.entries.has(player)),
      max_bytes: envelope.max_bytes, deadline: envelope.deadline, reveal: envelope.reveal, once: envelope.once, data: envelope.data, key: envelope.key,
      started_at: envelope.started_at, revealed_at: envelope.revealed_at, reason: envelope.reason,
    };
    if (seat !== null && envelope.entries.has(seat)) view.mine = envelope.entries.get(seat)!;
    if (envelope.revealed_at !== null && (host || envelope.reveal === 'all')) view.entries = Object.fromEntries(envelope.entries);
    // A submission (at most MAX_JSON_DEPTH) sits two levels down: entries, seat.
    return [id, freeze(json(view, `sealed ${id}`, 0, MAX_JSON_DEPTH + 2)) as unknown as RoomSealed];
  }));
  /** Start a pending envelope as the engine would, for these seats; returns the engine's code when it would refuse. */
  const startSeal = (id: string, pending: PendingSeal, named: string[]): string | null => {
    const previous = envelopes.get(id);
    if (!previous && envelopes.size >= MAX_SEALED) return 'sealed_limit';
    const wanted = pending.start.max_bytes ?? MAX_SUBMISSION_BYTES;
    const others = [...envelopes].filter(([other]) => other !== id).reduce<number>((sum, [, envelope]) => sum + reservedOf(envelope), 0);
    const share = Math.min(wanted, Math.floor(Math.max(0, MAX_SEALED_BYTES - others) / named.length));
    if (share < Math.min(wanted, MIN_SUBMISSION_BYTES)) return 'sealed_too_large';
    envelopes.set(id, {
      players: named, entries: new Map(), submits: new Map(), max_bytes: share, deadline: pending.start.ms === undefined ? null : now + pending.start.ms,
      reveal: pending.start.reveal, once: pending.start.once, data: pending.start.data, key: pending.key,
      started_at: previous ? Math.max(now, previous.started_at + 1) : now, revealed_at: null, reason: null,
    });
    return null;
  };
  let settling = false;
  /**
   * After a published step, what runGame does: clear what on.sealed handled, start and open what the state asks for (a refused
   * start is settled as `failed`), then one more step for what opened or has no seat left, until nothing does.
   */
  const settle = () => {
    if (settling) return;
    settling = true;
    try {
      for (let rounds = 0; status === 'running' && stored; rounds++) {
        if (rounds > 1000) throw new Error('testGame: envelopes keep opening; does on.sealed open the envelope it starts?');
        const waiting = stored.sealed ?? {};
        for (const [id, envelope] of [...envelopes]) {
          if (envelope.revealed_at !== null && envelope.key?.startsWith(SEAL_KEY) && !Object.hasOwn(waiting, id)) envelopes.delete(id);
        }
        let next: Step | null = null;
        for (const [id, pending] of Object.entries(waiting)) {
          if (envelopes.get(id)?.key !== pending.key) {
            const named = namedSeats(pending, env());
            const error = named.length ? startSeal(id, pending, named) : null;
            if (!named.length) next ??= { kind: 'sync' };
            if (error) next ??= { kind: 'sealfail', id, key: pending.key, error };
            if (!named.length || error) continue;
          }
          const live = envelopes.get(id)!;
          if (pending.open && live.revealed_at === null) open(live, 'host');
          if (live.revealed_at !== null) next ??= { kind: 'sync' };
        }
        if (!next) return;
        run(next);
      }
    } finally {
      settling = false;
    }
  };
  const env = (): Env => ({ players: freeze(players.map(player => ({ ...player }))), hostPlayerId, settings, gameData, set, now, sealed: envelopes.size ? sealedView(hostPlayerId, true) : null });
  /** Every view, for every seat; a view that throws fails the test here, not on the host page. */
  const published = () => {
    if (!stored) throw new Error('testGame: call start() first.');
    const { layers, faults } = guarded(strict, () => project(def, stored!, env()));
    if (faults[0]) throw faults[0];
    if (strict && bytes(layers) > MAX_STATE_BYTES) throw new Error(`testGame: the published state is ${bytes(layers)} bytes; the engine allows ${MAX_STATE_BYTES}.`);
    return layers;
  };
  /** Like the host: keep what the step settled, then throw the first refusal or exception. */
  const run = (step: Step): State => {
    if (step.kind !== 'setup' && status !== 'running') {
      throw new GameRejection('not_running', { action: step.kind === 'action' || step.kind === 'command' ? step.name : '' });
    }
    const outcome = guarded(strict, () => play(def, stored, env(), step));
    if (step.kind === 'setup' && outcome.rejection) {
      status = 'finished';
      throw outcome.faults[0] ?? outcome.rejection;
    }
    if (outcome.changed) stored = outcome.stored;
    for (const effect of outcome.effects) {
      if (effect.type === 'finish') status = 'finished';
      else awards.push({ player_id: effect.player_id, achievement_id: effect.achievement_id });
    }
    if (outcome.faults[0]) throw outcome.faults[0];
    published();
    settle();
    if (outcome.rejection) throw outcome.rejection;
    return stored!.state as State;
  };
  const sync = () => (status === 'running' ? run({ kind: 'sync' }) : (stored?.state ?? null) as State | null);
  const move = (kind: 'action' | 'command', name: string, actor: string | null, data: Json) => {
    let checked: GameActionData;
    try { checked = dataOf(data); } catch { throw new GameRejection('invalid_data', { action: name }); }
    return run({ kind, name, actor, data: checked });
  };
  return {
    get status() { return status; },
    get state() { return (stored?.state ?? null) as State | null; },
    get now() { return now; },
    get players() { return freeze(players.map(player => ({ ...player }))); },
    get timers() { return freeze(json(stored?.timers ?? {}, 'timers') as Record<string, { at: number; data: Json }>); },
    get awards() { return [...awards]; },
    start() {
      if (status !== 'lobby') throw new Error('testGame: the game already started.');
      status = 'running';
      return run({ kind: 'setup', seed: seedOf(options.seed ?? 1) });
    },
    act(playerId, name, data = {}) { return move('action', name, playerId, data); },
    command(name, data = {}) { return move('command', name, hostPlayerId, data); },
    advance(ms, { away = false } = {}) {
      const until = now + ms;
      if (away) now = until;
      for (let fired = 0; status === 'running' && stored; fired++) {
        if (fired > 10000) throw new Error('testGame: timers keep firing; does a timer restart itself with 0 ms?');
        const timer = Math.min(...Object.values(stored.timers).map(entry => entry.at));
        // An envelope opens at its deadline on the engine's clock, with what is in it.
        const deadline = Math.min(...[...envelopes.values()].filter(envelope => envelope.revealed_at === null && envelope.deadline !== null).map(envelope => envelope.deadline!));
        const due = Math.min(timer, deadline);
        if (!(due <= until)) break;
        now = Math.max(now, due);
        if (timer <= deadline) run({ kind: 'timer' });
        else {
          for (const envelope of envelopes.values()) if (envelope.revealed_at === null && envelope.deadline !== null && envelope.deadline <= now) open(envelope, 'deadline');
          settle();
        }
      }
      now = until;
      return (stored?.state ?? null) as State;
    },
    join(player) {
      const seat = seatOf(player);
      if (players.some(entry => entry.id === seat.id)) throw new Error(`testGame: ${seat.id} already has a seat.`);
      players = [...players, seat];
      return sync();
    },
    leave(playerId) {
      if (playerId === hostPlayerId) throw new Error('testGame: the host’s own seat cannot leave.');
      players = players.filter(player => player.id !== playerId);
      // As the engine: a sealed envelope no longer waits for that seat, and one that now has everything opens.
      for (const envelope of envelopes.values()) {
        if (envelope.revealed_at !== null || !envelope.players.includes(playerId)) continue;
        envelope.players = envelope.players.filter(player => player !== playerId);
        envelope.entries.delete(playerId);
        envelope.submits.delete(playerId);
        if (complete(envelope)) open(envelope, 'complete');
      }
      return sync();
    },
    changeSettings(next) {
      settings = freeze(json(next, 'settings'));
      return sync();
    },
    view(playerId) {
      const update = published();
      const seen: { public_state: Json; private_state?: Json; sealed?: Record<string, RoomSealed> } = playerId === null ? { public_state: update.public_state } : { public_state: update.public_state, private_state: update.player_states[playerId] ?? null };
      // The seat of a host who plays along sees the envelopes as the host page does.
      if (envelopes.size) seen.sealed = sealedView(playerId, playerId !== null && playerId === hostPlayerId);
      return seen;
    },
    get sealed() { return freeze(sealedView(hostPlayerId, true)); },
    submit(playerId, id, value) {
      const envelope = envelopes.get(id) ?? refuse('sealed_not_found', 'Deze envelop bestaat niet.');
      if (!envelope.players.includes(playerId)) refuse('forbidden', 'Je levert niet in voor deze envelop.');
      if (envelope.revealed_at !== null) refuse('sealed_closed', 'Deze envelop is al open.');
      const previous = envelope.entries.get(playerId);
      if (previous !== undefined && value !== null && value !== undefined && same(previous, value)) return (stored?.state ?? null) as State | null;
      const tries = envelope.submits.get(playerId) ?? 0;
      if (tries >= MAX_SUBMITS) refuse('rate_limit', 'Je hebt te vaak ingeleverd voor deze envelop.');
      // Every attempt counts, also one the engine refuses.
      envelope.submits.set(playerId, tries + 1);
      if (value === null || value === undefined) refuse('invalid_request', 'Een inzending kan niet null zijn.');
      let entry: Json;
      try { entry = json(value, 'submission', 0, MAX_JSON_DEPTH); } catch (error) {
        if (error instanceof RangeError) refuse('invalid_request', 'Een inzending mag hoogstens 64 niveaus diep zijn.');
        throw error;
      }
      if (byteLength(entry) > envelope.max_bytes) refuse('sealed_too_large', `Een inzending in deze envelop mag hoogstens ${envelope.max_bytes} bytes zijn.`);
      if (previous !== undefined && envelope.once) refuse('sealed_submitted', 'Je hebt al ingeleverd. Bij deze envelop kun je dat niet meer veranderen.');
      envelope.entries.set(playerId, entry);
      if (complete(envelope)) open(envelope, 'complete');
      return sync();
    },
    reveal(id) {
      const envelope = envelopes.get(id) ?? refuse('sealed_not_found', 'Deze envelop bestaat niet.');
      if (envelope.revealed_at === null) open(envelope, 'host');
      return sync();
    },
    update() { return published(); },
  };
}
