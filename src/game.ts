import { ApiClient, MiniEngineError } from './api.js';
import type { MiniEngine } from './client.js';
import type { Json, Lifecycle, Player, RoomSet, StateUpdate } from './types.js';

/** Action data as a rule receives it: always an object. Anything else a player sent arrives as `{}`. */
export type GameActionData = { readonly [key: string]: Json | undefined };
/** A timer that is due: the id and data given to `ctx.timer`. */
export interface GameTimer { id: string; data: Json }
/** What a view may read. Nothing in it changes during one step. */
export interface GameViewContext<Settings = Record<string, Json>, Data = null> {
  /** The seated players now, the host's own seat included when it plays along. */
  readonly players: readonly Player[];
  /** The creator's seat when they play along (`playing`), otherwise `null`. */
  readonly hostPlayerId: string | null;
  readonly settings: Readonly<Settings>;
  /** What `gameData` made of data.json or the room's own set; `null` without `gameData`. */
  readonly gameData: Data;
  /** The set the room plays with, or `null`. */
  readonly set: RoomSet | null;
  /**
   * The time of this step in ms since the epoch. Rules use this, never `Date.now()`. With `runGame` it is the host's
   * clock when the step runs (a timer can be late); with `testGame` a timer step runs at the timer's own due time.
   */
  readonly now: number;
}
/** What a rule may read and do. Everything it does takes effect only when the step is published. */
export interface GameContext<Settings = Record<string, Json>, Data = null> extends GameViewContext<Settings, Data> {
  /** The seat that made this move; `null` in `setup`, timers, settings and commands of a host without a seat. */
  readonly actor: string | null;
  /** A number in [0, 1) from the room's seeded generator, stored with the state, so a reloaded host draws the same. */
  random(): number;
  /** A shuffled copy, drawn with `random()`. */
  shuffle<T>(items: readonly T[]): T[];
  /** Refuse the move: throws, nothing of this step is kept, and the seat that sent it hears `reason`. Do not catch it in the rule. */
  reject(reason: string, details?: Json): never;
  /** Start (or restart) timer `id`: `on.timer` gets it after `ms`. Returns the due time, for a deadline in the state. */
  timer(id: string, ms: number, data?: Json): number;
  clearTimer(id: string): void;
  /** Grant a declared achievement once this step is published. Guests are skipped. */
  award(playerId: string, achievementId: string): void;
  /** End the game (`lifecycle('finished')`) once this step is published. */
  finish(): void;
}
/** The context of a seat's move, a join or a leave: `actor` is that seat. */
export interface GameSeatContext<Settings = Record<string, Json>, Data = null> extends GameContext<Settings, Data> {
  readonly actor: string;
}
/** Change the draft and return nothing, or return a new state. */
export type GameResult<State> = State | void;
/** How the state is split over the room. Views get a frozen copy and must not change it. */
export interface GameView<State, Settings = Record<string, Json>, Data = null> {
  /** `public_state`: everyone sees it. Required, so nothing is public by accident; `public: state => state` makes all of it public. */
  public(state: State, ctx: GameViewContext<Settings, Data>): unknown;
  /** `player_states[playerId]`: that seat (and the host) sees it. `undefined` gives the seat nothing. */
  player?(state: State, playerId: string, ctx: GameViewContext<Settings, Data>): unknown;
}
export interface GameHooks<State, Settings = Record<string, Json>, Data = null> {
  /** A player took a seat while the game runs (late join). */
  join?(state: State, ctx: GameSeatContext<Settings, Data>): GameResult<State>;
  /** A player left or was removed while the game runs; `ctx.players` no longer has them. */
  leave?(state: State, ctx: GameSeatContext<Settings, Data>): GameResult<State>;
  /** The host changed the settings while the game runs. */
  settings?(state: State, ctx: GameContext<Settings, Data>): GameResult<State>;
  /** A timer from `ctx.timer` is due. */
  timer?(state: State, timer: GameTimer, ctx: GameContext<Settings, Data>): GameResult<State>;
}
/** A game as deterministic rules: the SDK runs the host loop around them (`runGame`), or a test does (`testGame`). */
export interface GameDefinition<State = Json, Settings = Record<string, Json>, Data = null> {
  /** Check data.json or the room's own set once; without it the SDK loads nothing and `ctx.gameData` is `null`. */
  gameData?(raw: unknown, info: { set: RoomSet | null }): Data;
  /** The first state when the room starts. `ctx.reject` here ends the game. */
  setup(ctx: GameContext<Settings, Data>): State;
  /** Moves of seats, by action name: players' actions and the host's own moves (`game.act`). */
  actions?: { readonly [name: string]: (state: State, data: GameActionData, ctx: GameSeatContext<Settings, Data>) => GameResult<State> };
  /** Buttons of the host page (`game.command`); players cannot send them. */
  commands?: { readonly [name: string]: (state: State, data: GameActionData, ctx: GameContext<Settings, Data>) => GameResult<State> };
  view: GameView<State, Settings, Data>;
  on?: GameHooks<State, Settings, Data>;
}

/** A refused move. `reason` is the code the rule gave, `action` the move it refused. */
export class GameRejection extends Error {
  readonly reason: string;
  readonly action: string;
  readonly details: Json;
  constructor(reason: string, { action = '', details = null }: { action?: string; details?: Json } = {}) {
    super(`${action ? `${action}: ` : ''}${reason}`);
    this.name = 'GameRejection';
    this.reason = reason;
    this.action = action;
    this.details = details;
  }
}

// ---- The pure core: the same steps for runGame, testGame and a later server runtime. ----

type Effect = { id: string; type: 'award'; player_id: string; achievement_id: string } | { id: string; type: 'finish' };
/** `host_state` as the runtime writes it. `token` names the write; `effects` are those of the last step that had any. */
interface Stored { me: 1; state: Json; rng: number[]; seq: number; token: string; seats: string[]; settings: Json; timers: Record<string, { at: number; data: Json }>; effects: Effect[] }
interface Env { players: readonly Player[]; hostPlayerId: string | null; settings: Json; gameData: unknown; set: RoomSet | null; now: number }
type Step =
  | { kind: 'setup'; seed: number[] }
  | { kind: 'action' | 'command'; name: string; actor: string | null; data: GameActionData }
  | { kind: 'timer' }
  | { kind: 'sync' };
/** `effects`: new in this step. `faults`: exceptions of rules and hooks, rolled back; the step itself goes on. */
interface Outcome { stored: Stored; effects: Effect[]; changed: boolean; rejection: GameRejection | null; faults: Error[] }
type NewEffect = { type: 'award'; player_id: string; achievement_id: string } | { type: 'finish' };
interface Work { state: Json; rng: number[]; timers: Stored['timers']; effects: NewEffect[] }
type Rule = (state: Json, ...args: never[]) => unknown;
type AnyDefinition = GameDefinition<never, never, never>;

const MAX_STATE_BYTES = 65536;
/** The engine's limit for one realtime message's data. */
const MAX_REALTIME_BYTES = 2048;
const HOOKS = ['join', 'leave', 'settings', 'timer'];
const NAME = /^[A-Za-z0-9_.-]{1,64}$/;
const REJECTED = 'me:reject';
const checked = new WeakSet<object>();
const isObject = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const toError = (error: unknown): Error => (error instanceof Error ? error : new Error(String(error)));
const byteLength = (value: unknown): number => new TextEncoder().encode(JSON.stringify(value)).length;

/** A JSON copy with sorted keys, so rules see the same key order before and after a reload. Refuses what JSON cannot hold. */
function json(value: unknown, path: string, depth = 0): Json {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (depth > 64) throw new TypeError(`${path} is nested more than 64 levels deep.`);
  if (Array.isArray(value)) return value.map((item, index) => {
    if (item === undefined) throw new TypeError(`${path}[${index}] is undefined; use null.`);
    return json(item, `${path}[${index}]`, depth + 1);
  });
  if (isObject(value) && [Object.prototype, null].includes(Object.getPrototypeOf(value))) {
    // fromEntries defines every key as an own property, `__proto__` included, so data never reaches a prototype.
    return Object.fromEntries(Object.keys(value).sort().filter(key => value[key] !== undefined).map(key => [key, json(value[key], `${path}.${key}`, depth + 1)]));
  }
  const kind = typeof value === 'object' ? value.constructor?.name ?? 'object' : String(value);
  throw new TypeError(`${path} is ${kind}: state holds only plain objects, arrays, strings, finite numbers, booleans and null.`);
}
function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((item, index) => same(item, b[index]));
  if (!isObject(a) || !isObject(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every(key => Object.hasOwn(b, key) && same(a[key], b[key]));
}
function freeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const item of Object.values(value)) freeze(item);
  }
  return value;
}
/** Action data as a rule gets it; throws a TypeError for data JSON cannot hold or that nests too deep. */
const dataOf = (value: unknown): GameActionData => (isObject(value) ? json(value, 'data') as GameActionData : {});

/** sfc32: small, fast and fine for party games; its four words are the stored state. */
function draw(rng: number[]): number {
  const [a = 0, b = 0, c = 0, d = 0] = rng;
  const t = (((a + b) | 0) + d) | 0;
  rng[0] = (b ^ (b >>> 9)) >>> 0;
  rng[1] = (c + (c << 3)) >>> 0;
  rng[2] = ((((c << 21) | (c >>> 11)) + t) | 0) >>> 0;
  rng[3] = (d + 1) >>> 0;
  return (t >>> 0) / 4294967296;
}
/** Four words from any seed (cyrb128), warmed up so nearby seeds do not start alike. */
function seedOf(seed: number | string | number[]): number[] {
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
function randomWords(): number[] {
  const words = new Uint32Array(4);
  if (globalThis.crypto?.getRandomValues) globalThis.crypto.getRandomValues(words);
  else for (let i = 0; i < 4; i++) words[i] = Math.floor(Math.random() * 4294967296);
  return [...words];
}
const randomToken = (): string => randomWords().map(word => word.toString(36)).join('');

function decode(value: unknown): Stored | null {
  if (!isObject(value) || value.me !== 1 || !Array.isArray(value.rng) || value.rng.length !== 4 || typeof value.seq !== 'number') return null;
  if (!Array.isArray(value.seats) || !isObject(value.timers)) return null;
  const stored = value as unknown as Stored;
  return { ...stored, token: typeof stored.token === 'string' ? stored.token : '', effects: Array.isArray(stored.effects) ? stored.effects : [] };
}

function context(env: Env, work: Work, action: string, actor: string | null): GameSeatContext<Json, unknown> {
  return Object.freeze({
    players: env.players, hostPlayerId: env.hostPlayerId, settings: env.settings, gameData: env.gameData, set: env.set, now: env.now,
    actor: actor as string,
    random: () => draw(work.rng),
    shuffle<T>(items: readonly T[]): T[] {
      const list = [...items];
      for (let i = list.length - 1; i > 0; i--) {
        const j = Math.floor(draw(work.rng) * (i + 1));
        [list[i], list[j]] = [list[j] as T, list[i] as T];
      }
      return list;
    },
    reject(reason: string, details: Json = null): never {
      throw new GameRejection(String(reason), { action, details: json(details, 'details') });
    },
    timer(id: string, ms: number, data: Json = null): number {
      if (typeof id !== 'string' || !NAME.test(id)) throw new TypeError(`ctx.timer: id "${id}" must be 1–64 of A–Z a–z 0–9 _ . -`);
      if (typeof ms !== 'number' || !Number.isFinite(ms)) throw new TypeError(`ctx.timer: ${id} needs a number of ms.`);
      const at = env.now + Math.max(0, Math.round(ms));
      work.timers[id] = { at, data: json(data, `timer ${id}`) };
      return at;
    },
    clearTimer(id: string): void { delete work.timers[id]; },
    award(playerId: string, achievementId: string): void {
      work.effects.push({ type: 'award', player_id: String(playerId), achievement_id: String(achievementId) });
    },
    finish(): void { if (!work.effects.some(effect => effect.type === 'finish')) work.effects.push({ type: 'finish' }); },
  });
}

/**
 * Run one rule on a draft. A refusal or an exception rolls back the state, the generator, the timers and the
 * effects of that rule; the exception comes back as `fault`, never thrown.
 */
function apply(env: Env, work: Work, action: string, actor: string | null, call: (draft: Json, ctx: GameSeatContext<Json, unknown>) => unknown): { rejection: GameRejection | null; fault: Error | null } {
  const saved = { rng: [...work.rng], timers: { ...work.timers }, effects: work.effects.length };
  try {
    const draft = json(work.state, 'state');
    const result = call(draft, context(env, work, action, actor));
    work.state = json(result === undefined ? draft : result, 'state');
    return { rejection: null, fault: null };
  } catch (error) {
    Object.assign(work, { rng: saved.rng, timers: saved.timers, effects: work.effects.slice(0, saved.effects) });
    return error instanceof GameRejection ? { rejection: error, fault: null } : { rejection: null, fault: toError(error) };
  }
}

/** One step: settle joins, leaves and settings first, then the step itself. Deterministic for the same input. */
function play(def: AnyDefinition, stored: Stored | null, env: Env, step: Step): Outcome {
  const seats = env.players.map(player => player.id);
  const faults: Error[] = [];
  if (step.kind === 'setup') {
    const work: Work = { state: null, rng: [...step.seed], timers: {}, effects: [] };
    const result = apply(env, work, 'setup', null, (_draft, ctx) => {
      const first = (def.setup as unknown as (ctx: unknown) => unknown)(ctx);
      if (first === undefined) throw new TypeError('setup(ctx) returned nothing; return the first state.');
      return first;
    });
    if (result.fault) faults.push(result.fault);
    const failed = result.rejection ?? (result.fault ? new GameRejection('error', { action: 'setup' }) : null);
    const effects = failed ? [] : work.effects.map((effect, index) => ({ ...effect, id: `1.${index}` }));
    const next: Stored = { me: 1, state: work.state, rng: work.rng, seq: 1, token: '', seats, settings: json(env.settings, 'settings'), timers: work.timers, effects };
    return { stored: next, effects, changed: !failed, rejection: failed, faults };
  }
  if (!stored) throw new Error('This room has no game state yet.');
  const work: Work = { state: stored.state, rng: [...stored.rng], timers: { ...stored.timers }, effects: [] };
  const on = (def.on ?? {}) as Record<string, Rule | undefined>;
  // A hook that refuses or throws changes nothing; seats, settings and the due timer are settled anyway, so it does not run again.
  const hook = (action: string, actor: string | null, call: (draft: Json, ctx: GameSeatContext<Json, unknown>) => unknown) => {
    const { fault } = apply(env, work, action, actor, call);
    if (fault) faults.push(fault);
  };
  for (const id of stored.seats) if (!seats.includes(id) && on.leave) hook('leave', id, (draft, ctx) => on.leave!(draft, ctx as never));
  for (const id of seats) if (!stored.seats.includes(id) && on.join) hook('join', id, (draft, ctx) => on.join!(draft, ctx as never));
  if (!same(stored.settings, env.settings) && on.settings) hook('settings', null, (draft, ctx) => on.settings!(draft, ctx as never));
  let rejection: GameRejection | null = null;
  if (step.kind === 'action' || step.kind === 'command') {
    const rules = ((step.kind === 'action' ? def.actions : def.commands) ?? {}) as unknown as Record<string, Rule>;
    const rule = Object.hasOwn(rules, step.name) && typeof rules[step.name] === 'function' ? rules[step.name] : null;
    if (!rule) rejection = new GameRejection('unknown_action', { action: step.name });
    else if (step.kind === 'action' && !seats.includes(step.actor ?? '')) rejection = new GameRejection('not_a_player', { action: step.name });
    else {
      const result = apply(env, work, step.name, step.actor, (draft, ctx) => rule(draft, step.data as never, ctx as never));
      if (result.fault) faults.push(result.fault);
      rejection = result.rejection ?? (result.fault ? new GameRejection('error', { action: step.name }) : null);
    }
  } else if (step.kind === 'timer') {
    const due = Object.entries(work.timers).filter(([, timer]) => timer.at <= env.now).sort(([a, x], [b, y]) => x.at - y.at || (a < b ? -1 : 1))[0];
    if (due) {
      const [id, timer] = due;
      delete work.timers[id];
      if (on.timer) hook(id, null, (draft, ctx) => on.timer!(draft, { id, data: timer.data } as never, ctx as never));
    }
  }
  const seq = stored.seq + 1;
  const effects = work.effects.map((effect, index) => ({ ...effect, id: `${seq}.${index}` }));
  const next: Stored = { me: 1, state: work.state, rng: work.rng, seq, token: '', seats, settings: json(env.settings, 'settings'), timers: work.timers, effects: effects.length ? effects : stored.effects };
  const bare = (value: Stored) => ({ ...value, seq: 0, token: '' });
  const changed = effects.length > 0 || !same(bare(stored), bare(next));
  return { stored: changed ? next : stored, effects, changed, rejection, faults };
}

/**
 * The three layers the host publishes. Views get one frozen copy of the state. A view that throws is a fault, not a
 * stop: its layer keeps what `previous` published (nothing new leaks), and the state itself moves on.
 */
function project(def: AnyDefinition, stored: Stored, env: Env, previous?: { public_state?: unknown; player_states?: Record<string, unknown> }): { layers: Omit<StateUpdate, 'expected_version'> & { host_state: Json; player_states: Record<string, Json> }; faults: Error[] } {
  const faults: Error[] = [];
  const state = freeze(json(stored.state, 'state'));
  const view = def.view as unknown as { public: Rule; player?: Rule };
  const ctx = { players: env.players, hostPlayerId: env.hostPlayerId, settings: env.settings, gameData: env.gameData, set: env.set, now: env.now };
  let public_state: Json;
  try {
    public_state = json(view.public(state, ctx as never), 'public view');
  } catch (error) {
    faults.push(toError(error));
    public_state = json(previous?.public_state ?? {}, 'public_state');
  }
  const player_states: Record<string, Json> = {};
  for (const player of env.players) {
    try {
      const own = view.player?.(state, player.id as never, ctx as never);
      if (own !== undefined) player_states[player.id] = json(own, `view of ${player.id}`);
    } catch (error) {
      faults.push(toError(error));
      const kept = previous?.player_states?.[player.id];
      if (kept !== undefined) player_states[player.id] = json(kept, `player_states.${player.id}`);
    }
  }
  return { layers: { public_state, host_state: stored as unknown as Json, player_states }, faults };
}
const bytes = (update: { public_state: unknown; host_state?: unknown; player_states?: unknown }): number =>
  byteLength({ public: update.public_state, host: update.host_state ?? null, players: update.player_states ?? {} });

/** Check the shape of a game definition once and return it, typed. `runGame` and `testGame` call it themselves. */
export function defineGame<State, Settings = Record<string, Json>, Data = null>(definition: GameDefinition<State, Settings, Data>): GameDefinition<State, Settings, Data> {
  if (!isObject(definition)) throw new TypeError('defineGame needs an object: { setup, actions, view }.');
  if (checked.has(definition)) return definition;
  const fail = (message: string): never => { throw new TypeError(`defineGame: ${message}`); };
  const known = ['gameData', 'setup', 'actions', 'commands', 'view', 'on'];
  for (const key of Object.keys(definition)) if (!known.includes(key)) fail(`unknown field "${key}"; use ${known.join(', ')}.`);
  if (typeof definition.setup !== 'function') fail('setup(ctx) is missing; it returns the first state.');
  if (typeof definition.view?.public !== 'function') fail('view.public(state) is missing; it decides what everyone sees. Write public: state => state to make all of it public.');
  if (definition.gameData !== undefined && typeof definition.gameData !== 'function') fail('gameData must be a function (raw) => data.');
  const group = (name: string, value: unknown, names: readonly string[] | null) => {
    if (value === undefined) return;
    if (!isObject(value)) fail(`${name} must be an object of functions.`);
    for (const [key, rule] of Object.entries(value as object)) {
      if (names ? !names.includes(key) : !NAME.test(key)) fail(`${name}.${key}: ${names ? `use ${names.join(', ')}` : 'names are 1–64 of A–Z a–z 0–9 _ . -'}.`);
      if (typeof rule !== 'function') fail(`${name}.${key} must be a function.`);
    }
  };
  group('actions', definition.actions, null);
  group('commands', definition.commands, null);
  group('view', definition.view, ['public', 'player']);
  group('on', definition.on, HOOKS);
  checked.add(definition);
  return definition;
}

// ---- runGame: the host loop in the browser. ----

export interface RunGameOptions {
  /** Errors the game cannot show as a refusal: a bug in a rule or hook, a publish that keeps failing. Default `console.error`. */
  onError?(error: Error): void;
  /** How the host reads data.json or the room's set; default `new ApiClient().gameData(client.code, client.token)`. */
  loadGameData?(): Promise<unknown>;
  /** The clock for `ctx.now` and timers, in ms since the epoch. Default `Date.now`. */
  now?(): number;
}
export interface RunningGame<State, Private = Json> {
  /** This seat's move. A player sends it as an action (resolves when queued at the host); the host applies its own move (resolves when published). Refusals go to `onReject`. */
  act(name: string, data?: Json): Promise<void>;
  /** A host button: runs `commands[name]` on the host. Other pages get a `GameRejection` (`host_only`). */
  command(name: string, data?: Json): Promise<void>;
  /** Refusals of this page's own moves; on the host also a failed `setup`. Returns an unsubscribe function. */
  onReject(fn: (rejection: GameRejection) => void): () => void;
  /** A frozen copy of the whole current state on the host page; `null` elsewhere. */
  readonly state: State | null;
  /** This seat's own view: `private_state` for a player, its own entry of `player_states` for a host who plays along, else `null`. */
  privateState<T = Private>(): T | null;
  /** Stop refereeing: unsubscribe, clear the timer and run no more effects. */
  stop(): void;
}

/** Errors after which a write may or may not have landed: wait for the connection and look. */
const UNSURE = new Set(['disconnected', 'not_connected', 'request_timeout', 'closed']);
/** Errors a newer snapshot resolves: run the step again on it. */
const RETRY = new Set(['version_conflict', 'invalid_request', ...UNSURE]);
const QUIET_AWARDS = new Set(['not_eligible', 'rate_limit']);
const codeOf = (error: unknown): string => String((error as { code?: unknown })?.code ?? '');
/** Who hears a refusal: the player who sent the action, or this page (the host's own move or button). Steps of the runtime itself have no one. */
type Asker = { player: string } | 'page' | null;
/** One write of a step: its outcome and the faults of its views. */
interface Attempt { outcome: Outcome; views: Error[] }

/**
 * Run a game definition on a page. On the host page it is the referee: it queues every action, applies the rule,
 * publishes the three layers with `expected_version`, retries after a conflict, keeps timers and restores all of it
 * after a reload. On other pages `act` sends actions and `onReject` hears refusals. The client's own behaviour does not change.
 */
export function runGame<State, Settings = Record<string, Json>, Data = null, Private = Json>(client: MiniEngine<any, any, Private>, definition: GameDefinition<State, Settings, Data>, options: RunGameOptions = {}): RunningGame<State, Private> {
  const def = defineGame(definition) as unknown as AnyDefinition;
  const now = options.now ?? (() => Date.now());
  const report = (error: unknown) => (options.onError ?? (e => console.error(e)))(toError(error));
  const listeners = new Set<(rejection: GameRejection) => void>();
  const tell = (rejection: GameRejection) => {
    for (const fn of [...listeners]) {
      try { fn(rejection); } catch (error) { console.error(error); }
    }
  };
  /** Send a refusal to one player over realtime, within the engine's 2 KiB per message. */
  const send = (playerId: string, rejection: GameRejection) => {
    const reason = rejection.reason.slice(0, 64);
    let payload: Json = { action: rejection.action.slice(0, 64), reason, details: rejection.details };
    if (byteLength(payload) > MAX_REALTIME_BYTES) payload = { ...payload, details: null };
    client.realtime.emit(REJECTED, payload, { to: [playerId] });
  };
  const refuse = (asker: Asker, rejection: GameRejection) => {
    if (asker === 'page') tell(rejection);
    else if (asker) send(asker.player, rejection);
  };

  let queue: Promise<unknown> = Promise.resolve();
  const enqueue = (task: () => Promise<void>): Promise<void> => {
    const run = queue.then(task);
    queue = run.catch(report);
    return run;
  };
  let loaded: Promise<unknown> | null = null;
  const gameData = () => {
    if (!def.gameData) return Promise.resolve(null);
    loaded ??= Promise.resolve()
      .then(() => options.loadGameData?.() ?? new ApiClient().gameData(client.code, client.token))
      .then(raw => (def.gameData as unknown as (raw: unknown, info: object) => unknown)(raw, { set: client.room?.set ? { ...client.room.set } : null }))
      .catch(error => { loaded = null; throw error; });
    return loaded;
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  let syncing = false;
  let stopped = false;
  const isHost = () => client.room?.you.role === 'host';

  const arm = (stored: Stored | null) => {
    clearTimeout(timer);
    timer = undefined;
    const due = stored ? Math.min(...Object.values(stored.timers).map(entry => entry.at)) : Infinity;
    if (stopped || !Number.isFinite(due)) return;
    timer = setTimeout(() => enqueue(() => step({ kind: 'timer' })), Math.min(2147483647, Math.max(0, due - now())));
  };

  /**
   * Effects are stored in host_state with the step that made them, and run here after it is published: again after a
   * lost connection or a reload, as long as the room runs. Awards are idempotent on the server; `finish` only runs while running.
   */
  const done = new Set<string>();
  const runEffects = async () => {
    const room = client.room;
    const stored = decode(room?.host_state);
    if (stopped || !room || room.status !== 'running' || !stored) return;
    for (const effect of stored.effects) {
      const key = `${room.round_id ?? ''}:${effect.id}`;
      if (stopped || done.has(key)) continue;
      done.add(key);
      if (effect.type === 'finish') {
        if (client.room?.status !== 'running') continue;
        await client.lifecycle('finished').catch(error => {
          if (UNSURE.has(codeOf(error))) done.delete(key);
          else report(error);
        });
      } else if (client.room?.players.find(player => player.id === effect.player_id)?.account_id) {
        client.award(effect.player_id, effect.achievement_id).catch(error => {
          if (UNSURE.has(codeOf(error))) done.delete(key);
          else if (!QUIET_AWARDS.has(codeOf(error))) report(error);
        });
      }
    }
  };

  /** A view that keeps throwing is reported once, not on every write. */
  const viewFaults = new Set<string>();
  const settle = ({ outcome, views }: Attempt) => {
    outcome.faults.forEach(report);
    for (const fault of views) {
      const key = `${fault.name}: ${fault.message}`;
      if (!viewFaults.has(key)) { viewFaults.add(key); report(fault); }
    }
  };

  /** One queued step against the latest snapshot. */
  async function step(input: Step, asker: Asker = null): Promise<void> {
    const named = input.kind === 'action' || input.kind === 'command';
    /** Every write this step sent whose fate is open, by token: whichever one landed decides refusal, effects and faults. */
    const sent = new Map<string, Attempt>();
    for (let tries = 0; ; ) {
      let data: unknown = null;
      try {
        if (client.room?.status === 'running') data = await gameData();
      } catch (error) {
        report(error);
        if (named) refuse(asker, new GameRejection('failed', { action: input.name }));
        return;
      }
      const room = client.room;
      if (stopped || !room || room.you.role !== 'host') return;
      if (room.status !== 'running') {
        arm(null);
        if (named) refuse(asker, new GameRejection('not_running', { action: input.name }));
        return;
      }
      const stored = decode(room.host_state);
      const setup = !stored;
      let outcome: Outcome;
      let env: Env;
      try {
        env = {
          players: freeze(room.players.map(player => ({ ...player }))), hostPlayerId: room.host_player_id ?? null,
          settings: freeze(json(room.settings, 'settings')), gameData: data, set: room.set ? freeze({ ...room.set }) : null, now: now(),
        };
        outcome = play(def, stored, env, setup ? { kind: 'setup', seed: seedOf(randomWords()) } : input);
      } catch (error) {
        report(error);
        if (named) refuse(asker, new GameRejection('error', { action: input.name }));
        return;
      }
      if (setup && outcome.rejection) {
        outcome.faults.forEach(report);
        tell(outcome.rejection);
        await client.lifecycle('finished').catch(report);
        return;
      }
      if (!outcome.changed) {
        outcome.faults.forEach(report);
        if (outcome.rejection) refuse(asker, outcome.rejection);
        await runEffects();
        return arm(stored);
      }
      outcome.stored = { ...outcome.stored, token: randomToken() };
      const { layers, faults: views } = project(def, outcome.stored, env, room);
      const update: StateUpdate = { expected_version: room.version, ...layers };
      let attempt: Attempt = { outcome, views };
      if (bytes(update) > MAX_STATE_BYTES) {
        settle(attempt);
        report(new MiniEngineError(`De spelstand is groter dan 64 KiB (${bytes(update)} bytes).`, 'state_too_large'));
        if (named) refuse(asker, new GameRejection('error', { action: input.name }));
        return;
      }
      sent.set(outcome.stored.token, attempt);
      try {
        await client.setState(update);
      } catch (error) {
        const code = codeOf(error);
        const fresh = RETRY.has(code) && await client.waitForSnapshot(next => next !== room, { timeout: UNSURE.has(code) ? 15000 : 5000 }).then(() => true, () => false);
        const latest = decode(client.room?.host_state);
        const landed = latest && sent.get(latest.token);
        if (landed) attempt = landed;
        else if (fresh && ++tries <= 3) continue;
        else {
          settle(attempt);
          report(error);
          if (named) refuse(asker, new GameRejection('failed', { action: input.name }));
          return arm(latest);
        }
      }
      // Faults are reported once per step: those of the write that counted, not of every try.
      settle(attempt);
      outcome = attempt.outcome;
      await runEffects();
      if (setup) {
        // The first state is out; now the step that asked for it, with its own tries.
        sent.clear();
        tries = 0;
        continue;
      }
      if (outcome.rejection) refuse(asker, outcome.rejection);
      return arm(decode(client.room?.host_state) ?? outcome.stored);
    }
  }

  const sync = () => {
    if (syncing || stopped) return;
    syncing = true;
    void enqueue(() => { syncing = false; return step({ kind: 'sync' }); });
  };
  /** A move from this page or a player; data JSON cannot hold, or nested too deep, is refused as `invalid_data`. */
  const move = (kind: 'action' | 'command', name: string, actor: string | null, raw: unknown, asker: Asker) => enqueue(() => {
    let data: GameActionData;
    try { data = dataOf(raw); } catch {
      refuse(asker, new GameRejection('invalid_data', { action: name }));
      return Promise.resolve();
    }
    return step({ kind, name, actor, data }, asker);
  });

  const offs = [
    client.on('snapshot', room => {
      if (room.you.role !== 'host' || stopped) return;
      if (room.status !== 'running') return arm(null);
      sync();
    }),
    client.on('action', action => {
      if (!isHost() || stopped) return;
      const player = String(action.player_id);
      void move('action', String(action.name), player, action.data, { player });
    }),
    client.realtime.on(REJECTED, (data, from) => {
      if (from.role !== 'host' || !isObject(data)) return;
      tell(new GameRejection(String(data.reason), { action: String(data.action ?? ''), details: (data.details ?? null) as Json }));
    }),
  ];
  // Started after the first snapshot: settle now, so setup and overdue timers do not wait for the next one.
  if (client.room?.you.role === 'host' && client.room.status === 'running') sync();

  let copied: { from: unknown; state: State | null } = { from: undefined, state: null };
  return {
    act(name: string, data: Json = {}): Promise<void> {
      const room = client.room;
      if (!room || room.you.role !== 'host') return client.action(name, data).then(() => {});
      const own = room.you.player_id;
      if (!own) {
        tell(new GameRejection('no_seat', { action: name }));
        return Promise.resolve();
      }
      return move('action', name, own, data, 'page');
    },
    command(name: string, data: Json = {}): Promise<void> {
      if (!isHost()) return Promise.reject(new GameRejection('host_only', { action: name }));
      return move('command', name, client.room?.you.player_id ?? null, data, 'page');
    },
    onReject(fn) {
      listeners.add(fn);
      return () => { listeners.delete(fn); };
    },
    get state() {
      const stored = isHost() ? client.room?.host_state : undefined;
      if (copied.from !== stored) copied = { from: stored, state: freeze(json(decode(stored)?.state ?? null, 'state')) as State | null };
      return copied.state;
    },
    privateState<T = Private>(): T | null {
      const room = client.room;
      if (!room) return null;
      const own = room.you.role === 'host' ? room.player_states?.[room.you.player_id ?? ''] : room.private_state;
      return (own ?? null) as T | null;
    },
    stop() {
      stopped = true;
      clearTimeout(timer);
      for (const off of offs) off();
      listeners.clear();
    },
  };
}

// ---- testGame: play the rules without a network. ----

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
  /** What a seat sees (`public_state` and its `private_state`), or the shared screen with `null`. */
  view(playerId: string | null): { public_state: Json; private_state?: Json };
  /** What the host would publish now: `public_state`, `host_state` and `player_states`. */
  update(): { public_state: Json; host_state: Json; player_states: Record<string, Json> };
}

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
  const env = (): Env => ({ players: freeze(players.map(player => ({ ...player }))), hostPlayerId, settings, gameData, set, now });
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
        const due = Math.min(...Object.values(stored.timers).map(entry => entry.at));
        if (!(due <= until)) break;
        now = Math.max(now, due);
        run({ kind: 'timer' });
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
      return sync();
    },
    changeSettings(next) {
      settings = freeze(json(next, 'settings'));
      return sync();
    },
    view(playerId) {
      const update = published();
      return playerId === null ? { public_state: update.public_state } : { public_state: update.public_state, private_state: update.player_states[playerId] ?? null };
    },
    update() { return published(); },
  };
}
