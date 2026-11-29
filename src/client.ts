import { endpoint, MiniEngineError, normalizeCode } from './api.js';
import type { AchievementEarned, Ack, AttentionChange, ActionEnvelope, Clock, ConnectionStatus, Json, Lifecycle, MutableRoomConfig, Realtime, RealtimeEmitOptions, RealtimeEventHandler, RealtimeFrom, RealtimeThrottled, RealtimeValueHandler, RoomSealed, RoomTimer, SealedOptions, SealedRevealed, SealedRounds, Snapshot, StateUpdate, TimerFired, Timers } from './types.js';

export interface SocketLike {
  readonly readyState: number;
  onopen: WebSocket['onopen'];
  onmessage: WebSocket['onmessage'];
  onclose: WebSocket['onclose'];
  onerror: WebSocket['onerror'];
  send(data: string): void;
  close(): void;
}
export interface MiniEngineOptions {
  code: string; token: string; baseUrl?: string; reconnectDelay?: number; requestTimeout?: number;
  WebSocket?: new (url: string) => SocketLike;
  /** `setInterval`: send coalesced realtime values at most this often, in ms (default 33). */
  realtime?: { setInterval?: number };
}
interface Pending { resolve: (ack: Ack) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }
interface Events<P, S, V> {
  snapshot: Snapshot<P, S, V>; action: ActionEnvelope; status: ConnectionStatus; error: Error; closed: string; throttled: RealtimeThrottled;
  achievement: AchievementEarned; timer: TimerFired; sealed: SealedRevealed; attention: AttentionChange;
}
export interface WaitOptions { timeout?: number; signal?: AbortSignal }
const transientReasons = new Set(['host_lagged', 'heartbeat_timeout', 'rate_limit', 'server_shutdown']);
/**
 * Refusals of a connection, before its first snapshot, that the next connection can overcome: `auth`
 * arrived after the engine's five seconds (a busy page or a slow phone), or the engine failed to store.
 * Any other refusal (`unauthorized`, `room_not_found`, …) stops the client.
 */
const transientRefusals = new Set(['auth_timeout', 'internal_error']);
/**
 * Back in view, a connection that still looks open must answer a ping in time, or the client connects
 * again: after a phone was locked a socket can look open but be dead. Every engine acks `ping`. The time
 * is three round trips as last measured on the connection, at least 4 s (a radio waking up) and at most 15 s.
 */
const PROBE_TIMEOUT = 4000;
const PROBE_MAX = 15000;
/** Transient refusals in a row after which the game hears of them, once, as `error`; retrying goes on. */
const REFUSALS_REPORTED = 5;
/**
 * Named in `auth`: this client merges `presence` and `version` frames into `room`, so the engine
 * (0.10+) sends those instead of a full snapshot and skips a snapshot `room` already equals.
 * An older engine ignores the field and keeps sending full snapshots.
 */
const features = ['presence', 'dedupe'];
let actionSequence = 0;
interface RealtimeLink { send(frame: Record<string, Json>): boolean; self(): RealtimeFrom | null }
interface RealtimeEntry { value: Json; from: RealtimeFrom; ts: number }
const senderOf = (from: string | RealtimeFrom): string =>
  typeof from === 'string' ? from : from.role === 'player' ? String(from.player_id ?? '') : from.role;
const fromOf = (value: unknown): RealtimeFrom => {
  const from = (value && typeof value === 'object' ? value : {}) as Partial<RealtimeFrom>;
  return { role: from.role ?? 'player', player_id: from.player_id ?? null };
};
function call<F extends (...args: never[]) => void>(handlers: Iterable<F> | undefined, ...args: Parameters<F>): void {
  for (const fn of [...(handlers ?? [])]) {
    try { fn(...args); } catch (error) { console.error(error); }
  }
}

class RealtimeChannel implements Realtime {
  private readonly events = new Map<string, Set<RealtimeEventHandler>>();
  private readonly watchers = new Map<string, Set<RealtimeValueHandler>>();
  private values = new Map<string, Map<string, RealtimeEntry>>();
  private readonly pending = new Map<string, Json>();
  /** Keys this connection set before its `rt.values` arrived; that frame cannot know them. */
  private readonly early = new Set<string>();
  private synced = false;
  /** Own `rt.reset` frames still to come back, and the keys set since the last one was sent. */
  private resets = 0;
  private readonly kept = new Set<string>();
  private timer?: ReturnType<typeof setTimeout>;
  private flushed = 0;
  constructor(private readonly link: RealtimeLink, private readonly interval: number) {}
  emit(channel: string, data: Json = null, { to, echo }: RealtimeEmitOptions = {}): boolean {
    const frame: Record<string, Json> = { type: 'rt.emit', channel, data };
    if (to !== undefined) frame.to = to;
    if (echo) frame.echo = true;
    return this.link.send(frame);
  }
  on(channel: string, fn: RealtimeEventHandler): () => void { return listen(this.events, channel, fn); }
  onValue(key: string, fn: RealtimeValueHandler): () => void { return listen(this.watchers, key, fn); }
  value(from: string | RealtimeFrom, key: string): Json | undefined { return this.values.get(senderOf(from))?.get(key)?.value; }
  set(key: string, value: Json): void {
    const self = this.link.self();
    if (!self) return;
    if (!this.synced) this.early.add(key);
    if (this.resets) this.kept.add(key);
    this.pending.set(key, value);
    this.store(key, value, self, Date.now());
    if (this.timer !== undefined) return;
    const wait = this.flushed + this.interval - Date.now();
    if (wait <= 0) this.flush();
    else this.timer = setTimeout(() => this.flush(), wait);
  }
  reset(): void {
    this.unsent();
    if (this.link.send({ type: 'rt.reset' }) && this.link.self()?.role === 'host') {
      this.resets++;
      this.kept.clear();
    }
  }
  /** The server sends all values again (this screen wakes up): send what waits first, and keep what this client sets before they come. */
  resync(): void {
    if (this.timer !== undefined) this.flush();
    this.synced = false;
  }
  /** The answer to the wake-up came: the values came before it, or none come (a host never rests, an older engine). */
  resynced(): void {
    this.early.clear();
    this.synced = true;
  }
  private unsent(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.pending.clear();
  }
  private flush(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.flushed = Date.now();
    for (const [key, value] of this.pending) this.link.send({ type: 'rt.set', key, value });
    this.pending.clear();
  }
  private store(key: string, value: Json, from: RealtimeFrom, ts: number): void {
    const sender = senderOf(from);
    if (value === null) {
      this.values.get(sender)?.delete(key);
      if (this.values.get(sender)?.size === 0) this.values.delete(sender);
    } else {
      if (!this.values.has(sender)) this.values.set(sender, new Map());
      this.values.get(sender)!.set(key, { value, from, ts });
    }
    this.notify(key, value, from, ts);
  }
  private notify(key: string, value: Json, from: RealtimeFrom, ts: number): void {
    call(this.watchers.get(key), value, from, ts, key);
    call(this.watchers.get('*'), value, from, ts, key);
  }
  receive(message: Record<string, unknown>): void {
    const ts = Number(message.ts) || 0;
    if (message.type === 'rt.event') {
      const channel = String(message.channel);
      const from = fromOf(message.from);
      call(this.events.get(channel), (message.data ?? null) as Json, from, ts, channel);
      call(this.events.get('*'), (message.data ?? null) as Json, from, ts, channel);
    } else if (message.type === 'rt.value') {
      this.store(String(message.key), (message.value ?? null) as Json, fromOf(message.from), ts);
    } else if (message.type === 'rt.values' && Array.isArray(message.values)) {
      const previous = this.values;
      this.values = new Map();
      for (const item of message.values as Record<string, unknown>[]) {
        const from = fromOf(item?.from);
        if (item?.value === null || item?.value === undefined) continue;
        if (!this.values.has(senderOf(from))) this.values.set(senderOf(from), new Map());
        this.values.get(senderOf(from))!.set(String(item.key), { value: item.value as Json, from, ts: Number(item.ts) || 0 });
      }
      const self = this.link.self();
      if (self) {
        const sender = senderOf(self);
        // Keys set before these values could know them, and keys still waiting to be sent: the engine also sends
        // rt.values to a connection that fell behind, in the middle of a connection.
        for (const key of new Set([...this.early, ...this.pending.keys()])) {
          const entry = previous.get(sender)?.get(key);
          if (entry) {
            if (!this.values.has(sender)) this.values.set(sender, new Map());
            this.values.get(sender)!.set(key, entry);
          } else this.values.get(sender)?.delete(key);
        }
        if (this.values.get(sender)?.size === 0) this.values.delete(sender);
      }
      this.early.clear();
      this.synced = true;
      for (const [sender, entries] of previous) {
        for (const [key, entry] of entries) if (!this.values.get(sender)?.has(key)) this.notify(key, null, entry.from, entry.ts);
      }
      for (const [sender, entries] of this.values) {
        for (const [key, entry] of entries) if (previous.get(sender)?.get(key) !== entry) this.notify(key, entry.value, entry.from, entry.ts);
      }
    } else if (message.type === 'rt.reset') {
      const self = this.link.self();
      const own = self && this.resets && senderOf(fromOf(message.from)) === senderOf(self) ? senderOf(self) : null;
      const previous = this.values;
      this.values = new Map();
      for (const [sender, entries] of previous) {
        for (const [key, entry] of entries) {
          if (sender === own && this.kept.has(key)) {
            if (!this.values.has(sender)) this.values.set(sender, new Map());
            this.values.get(sender)!.set(key, entry);
          } else this.notify(key, null, entry.from, ts);
        }
      }
      if (own !== null && --this.resets === 0) this.kept.clear();
    }
  }
  /** Forget unsent values; they are never sent after a reconnect. */
  drop(): void {
    this.unsent();
    this.early.clear();
    this.synced = false;
    this.resets = 0;
    this.kept.clear();
  }
  clear(): void {
    this.drop();
    this.values = new Map();
  }
}
/** Pings measured per connection before settling down, the window of samples kept, and the pause between pings after that. */
const CLOCK_BURST = 5;
const CLOCK_WINDOW = 8;
const CLOCK_INTERVAL = 30000;
/** Two honest samples agree within half their round trips; this covers clock drift and whole-ms `ts` on top. */
const CLOCK_SLACK = 25;
/** The wall clock and the monotonic clock may drift apart this much since the best sample before one of them must have jumped. */
const CLOCK_JUMP = 1000;
/** A ping slower than this says too little about the server's time to use. */
const CLOCK_SLOW = 5000;
const monotonic = (): number => globalThis.performance?.now?.() ?? Date.now();
interface ClockLink { send(frame: Record<string, Json>): boolean; connected(): boolean; measured?(rtt: number): void }
interface ClockSample { offset: number; rtt: number; wall: number; mono: number }
/**
 * Estimates the server clock from the `ts` on ping acks, NTP-style: offset = ts − (sent + rtt / 2).
 * Offsets are kept against this device's monotonic clock, so a small step of the wall clock does not
 * move `now()`. The sample with the lowest round trip wins, because its error (at most rtt / 2) is
 * smallest. A sample that cannot be true together with the best one means a clock moved: then the
 * window starts over from that sample. When the wall clock and the monotonic clock drift apart by
 * more than a second since the best sample, one of them jumped: most often the monotonic clock stood
 * still while the device slept. Then `now()` follows the wall clock and the clock measures again at
 * once, as it does when the page becomes visible again. Samples also restart with every connection.
 */
class ServerClock implements Clock {
  /** Wall time at monotonic zero, fixed when the client is made. */
  private readonly origin = Date.now() - monotonic();
  private best: ClockSample | null = null;
  private wanted = false;
  private samples: ClockSample[] = [];
  private count = 0;
  private serial = 0;
  private outstanding?: { id: string; mono: number };
  private timer?: ReturnType<typeof setTimeout>;
  private listening = false;
  private readonly onVisible = (): void => {
    if (globalThis.document?.visibilityState !== 'hidden') this.again();
  };
  constructor(private readonly link: ClockLink) {}
  private base(): number { return this.origin + monotonic(); }
  // Reading the clock in any way starts the measurement.
  get offset(): number { this.want(); return this.best ? Math.round(this.base() + this.best.offset - Date.now()) || 0 : 0; }
  get rtt(): number | null { this.want(); return this.best?.rtt ?? null; }
  get synced(): boolean { return this.rtt !== null; }
  now(): number {
    this.want();
    this.watch();
    return this.best ? Math.round(this.base() + this.best.offset) : Date.now();
  }
  remaining(deadline: number): number { return Math.max(0, deadline - this.now()); }
  /** Start measuring now or at the next connection; nothing is sent before a game needs the clock. */
  want(): void {
    if (this.wanted) return;
    this.wanted = true;
    this.listen();
    if (this.link.connected()) this.ping();
  }
  connected(): void {
    this.stop();
    this.samples = [];
    this.count = 0;
    if (this.wanted) {
      this.listen();
      this.ping();
    }
  }
  stop(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.outstanding = undefined;
  }
  /** The client closed: stop listening to the page as well. */
  release(): void {
    this.stop();
    if (!this.listening) return;
    this.listening = false;
    globalThis.document?.removeEventListener?.('visibilitychange', this.onVisible);
    globalThis.removeEventListener?.('pageshow', this.onVisible);
  }
  private listen(): void {
    if (this.listening || !globalThis.document?.addEventListener) return;
    this.listening = true;
    globalThis.document.addEventListener('visibilitychange', this.onVisible);
    globalThis.addEventListener?.('pageshow', this.onVisible);
  }
  /** The page is back, or a clock jumped: measure again right away (never from inside `now()` itself), a full burst. */
  private again(): void {
    this.watch();
    this.count = 0;
    this.later(1);
  }
  /** When the wall and monotonic clocks drifted apart since the best sample, follow the wall clock and start over. */
  private watch(): void {
    const best = this.best;
    if (!best) return;
    const wall = Date.now();
    const mono = monotonic();
    const drift = wall - best.wall - (mono - best.mono);
    if (Math.abs(drift) <= CLOCK_JUMP) return;
    this.best = { ...best, offset: best.offset + drift, wall, mono };
    this.samples = [];
    if (this.wanted && this.link.connected()) this.again();
  }
  /** Handles the ack or error of one of its own pings; returns false for anything else. */
  receive(message: Record<string, unknown>): boolean {
    if ((message.type !== 'ack' && message.type !== 'error') || typeof message.request_id !== 'string' || !message.request_id.startsWith('clock-')) return false;
    const sent = this.outstanding;
    if (!sent || sent.id !== message.request_id) return true;
    this.outstanding = undefined;
    if (message.type === 'ack') this.link.measured?.(Math.max(0, monotonic() - sent.mono));
    const ts = Number(message.ts);
    if (message.type !== 'ack') this.later(CLOCK_INTERVAL);
    else if (!Number.isFinite(ts) || ts <= 0) return true; // An engine before 0.10: no server time to sync to.
    else {
      const mono = monotonic();
      const rtt = Math.max(0, mono - sent.mono);
      if (rtt > CLOCK_SLOW) {
        this.later(1000);
        return true;
      }
      this.watch();
      const sample = { offset: ts - (this.origin + sent.mono + rtt / 2), rtt, wall: Date.now(), mono };
      const best = this.best;
      if (best && this.samples.length && Math.abs(sample.offset - best.offset) > (sample.rtt + best.rtt) / 2 + CLOCK_SLACK) this.samples = [];
      this.samples.push(sample);
      if (this.samples.length > CLOCK_WINDOW) this.samples.shift();
      this.best = this.samples.reduce((a, b) => (b.rtt < a.rtt ? b : a));
      this.later(++this.count < CLOCK_BURST ? 0 : CLOCK_INTERVAL);
    }
    return true;
  }
  private later(wait: number): void {
    clearTimeout(this.timer);
    this.timer = wait ? setTimeout(() => this.ping(), wait) : undefined;
    if (!wait) this.ping();
  }
  private ping(): void {
    if (this.outstanding || !this.link.connected()) return;
    const id = `clock-${++this.serial}`;
    const sent = { id, mono: monotonic() };
    if (this.link.send({ type: 'ping', request_id: id })) this.outstanding = sent;
  }
}
class RoomTimers implements Timers {
  constructor(private readonly host: { request(type: string, payload: Record<string, unknown>): Promise<Ack>; timer(id: string): RoomTimer | undefined; readonly clock: Clock }) {}
  set(id: string, ms: number, data: Json = null): Promise<Ack> {
    if (!Number.isFinite(ms)) return Promise.reject(new MiniEngineError('ms must be a finite number.', 'invalid_request'));
    return this.host.request('timer.set', { id, ms: Math.round(ms), data });
  }
  clear(id: string): Promise<Ack> { return this.host.request('timer.clear', { id }); }
  get(id: string): RoomTimer | undefined { return this.host.timer(id); }
  remaining(id: string): number | undefined {
    const timer = this.host.timer(id);
    return timer ? this.host.clock.remaining(timer.deadline) : undefined;
  }
}
class RoomSealedRounds implements SealedRounds {
  constructor(private readonly host: { request(type: string, payload: Record<string, unknown>): Promise<Ack>; envelope(id: string): RoomSealed | undefined; readonly clock: Clock }) {}
  start(id: string, options: SealedOptions = {}): Promise<Ack> {
    const payload: Record<string, unknown> = { id };
    for (const [name, value] of Object.entries(options)) if (value !== undefined) payload[name] = value;
    if (options.ms !== undefined) {
      if (!Number.isFinite(options.ms)) return Promise.reject(new MiniEngineError('ms must be a finite number.', 'invalid_request'));
      payload.ms = Math.round(options.ms);
    }
    return this.host.request('sealed.start', payload);
  }
  submit(id: string, value: Json): Promise<Ack> { return this.host.request('sealed.submit', { id, value }); }
  reveal(id: string): Promise<Ack> { return this.host.request('sealed.reveal', { id }); }
  clear(id: string): Promise<Ack> { return this.host.request('sealed.clear', { id }); }
  get(id: string): RoomSealed | undefined { return this.host.envelope(id); }
  mine(id: string): Json | undefined { return this.host.envelope(id)?.mine; }
  remaining(id: string): number | undefined {
    const deadline = this.host.envelope(id)?.deadline;
    return typeof deadline === 'number' ? this.host.clock.remaining(deadline) : undefined;
  }
}
/** `room` with a `presence` frame merged in: `host_connected` and, per listed player, `connected` and `ready`. */
function withPresence<P, S, V>(room: Snapshot<P, S, V>, frame: Record<string, unknown>): Snapshot<P, S, V> {
  const updates = new Map<string, Record<string, unknown>>();
  for (const item of Array.isArray(frame.players) ? frame.players as unknown[] : []) {
    if (item && typeof item === 'object') updates.set(String((item as Record<string, unknown>).id), item as Record<string, unknown>);
  }
  return {
    ...room,
    host_connected: typeof frame.host_connected === 'boolean' ? frame.host_connected : room.host_connected,
    players: room.players.map(player => {
      const update = updates.get(player.id);
      if (!update) return player;
      return {
        ...player,
        connected: typeof update.connected === 'boolean' ? update.connected : player.connected,
        ready: typeof update.ready === 'boolean' ? update.ready : player.ready,
      };
    }),
  };
}
/** The page around this one when the game runs in a frame, such as the room page; `null` at the top. */
function framer(): Window | null {
  const parent = (globalThis as { parent?: Window }).parent;
  return parent && (parent as unknown) !== globalThis ? parent : null;
}
/** Adds `key` to a set that keeps the latest 1024; false when it was in it already. */
function remember(set: Set<string>, key: string): boolean {
  if (set.has(key)) return false;
  set.add(key);
  if (set.size > 1024) set.delete(set.values().next().value as string);
  return true;
}
/** @internal What opened in an envelope: every submission, the seats that were to hand in and those that did not. */
export function openedEnvelope<R>(id: string, data: Json, reason: R, entries: Record<string, Json>, players: readonly string[]) {
  return { id, data, reason, entries, players: [...players], missing: players.filter(player => !Object.hasOwn(entries, player)) };
}
function listen<F>(map: Map<string, Set<F>>, name: string, fn: F): () => void {
  if (!map.has(name)) map.set(name, new Set());
  map.get(name)!.add(fn);
  return () => { map.get(name)?.delete(fn); };
}
function actionId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${++actionSequence}`;
}

/** Commands are never automatically replayed, including after a timeout or reconnect. */
export class MiniEngine<P = Json, S = Record<string, Json>, V = Json> {
  readonly code: string;
  readonly token: string;
  room: Snapshot<P, S, V> | null = null;
  connected = false;
  readonly pending = new Map<string, Pending>();
  /** Ephemeral events and values for this room. */
  readonly realtime: Realtime;
  /** Room timers: the host sets them, every role counts down to them (engine 0.10+). */
  readonly timers: Timers;
  /** Sealed envelopes: the host starts them, the seats they name hand in, and nobody sees a submission before they open (engine 0.11+). */
  readonly sealed: SealedRounds;
  /** The server's clock on this device (engine 0.10+). Reading it starts the measurement: a few pings per connection, then one every 30 s. */
  readonly clock: Clock;
  private readonly live: RealtimeChannel;
  // True private fields: a game may put properties of its own on the client, such as `client.fired`.
  readonly #sync: ServerClock;
  /** `timer.fired` this client already passed on, as `id`␀`deadline`: the engine repeats one until it is confirmed. */
  readonly #fired = new Set<string>();
  /** `sealed.revealed` this client already passed on, as `id`␀`started_at`. */
  readonly #revealed = new Set<string>();
  /** What the game asked with `attention()`: false while it lets this screen rest. */
  #wanted = true;
  /** The player tapped the resting screen to look along; it ends when the game wakes the screen or the page goes out of view. */
  #looking = false;
  /** What this connection's server knows: every new connection starts awake. */
  #told = true;
  /** The request id of the wake-up still to be answered; its `rt.values`, if any, come before the answer. */
  #waking: string | null = null;
  /** Whether the engine lets a screen rest: true once it acked an `attention`, false when an engine before 0.11 refused one. */
  #rests: boolean | null = null;
  /** Who changed what the screen wants last, and what the `attention` event last said. */
  #by: 'game' | 'player' = 'game';
  #said = true;
  /** The room page around the game (engine 0.11+): the player tapped the resting screen, or that look ended. */
  readonly #onShell = (event: MessageEvent): void => {
    const data = event.data as { type?: unknown; awake?: unknown; by?: unknown } | null;
    if (!event.source || event.source !== framer() || event.origin !== globalThis.location?.origin) return;
    if (data?.type !== 'mini-engine:attention' || data.by !== 'player' || typeof data.awake !== 'boolean') return;
    if (this.#wanted || data.awake === this.#looking) return;
    this.#looking = data.awake;
    this.#by = 'player';
    // A room page that dims proves an engine that rests.
    this.#rests ??= true;
    this.#tell();
    this.#announce();
  };
  private readonly options: MiniEngineOptions;
  private readonly listeners = new Map<string, Set<(value: never) => void>>();
  private readonly waiters = new Set<(error: Error) => void>();
  private socket?: SocketLike;
  private serial = 0;
  private attempt = 0;
  private stopped = true;
  private retry?: ReturnType<typeof setTimeout>;
  private cooldown = 0;
  /** A reconnect waits at least until then, also when the page comes back into view (the cooldown after `rate_limit`). */
  #earliest = 0;
  #listening = false;
  /** Back in view with an open connection: the deadline of the ping that has to come back, and that ping. */
  #probe?: ReturnType<typeof setTimeout>;
  #probing?: { id: string; mono: number };
  /** The last round trip measured on the connection: `auth` to the first snapshot, a clock ping or a probe. */
  #rtt?: number;
  #authSent?: number;
  /** Transient refusals since the last connection that got its snapshot. */
  #refusals = 0;
  /** Back in view, such as a phone that was unlocked: connect now instead of waiting out the backoff, or check an open connection. */
  readonly #onVisible = (): void => {
    if (globalThis.document?.visibilityState === 'hidden') return this.#unprobe();
    if (this.stopped) return;
    if (this.socket) return this.#check(this.socket);
    if (Date.now() < this.#earliest) return;
    clearTimeout(this.retry);
    this.open();
  };

  constructor(options: MiniEngineOptions) {
    this.options = options;
    this.code = normalizeCode(options.code);
    this.token = options.token;
    this.live = new RealtimeChannel({
      send: frame => this.sendRealtime(frame),
      self: () => this.connected && this.room ? { role: this.room.you.role, player_id: this.room.you.player_id ?? null } : null,
    }, Math.max(0, options.realtime?.setInterval ?? 33));
    this.realtime = this.live;
    this.#sync = new ServerClock({ send: frame => this.sendRealtime(frame), connected: () => this.connected && this.socket?.readyState === 1, measured: rtt => { this.#rtt = rtt; } });
    this.clock = this.#sync;
    this.timers = new RoomTimers({ request: (type, payload) => this.request(type, payload), timer: id => { const timers = this.room?.timers; return timers && Object.hasOwn(timers, id) ? timers[id] : undefined; }, clock: this.#sync });
    this.sealed = new RoomSealedRounds({ request: (type, payload) => this.request(type, payload), envelope: id => { const sealed = this.room?.sealed; return sealed && Object.hasOwn(sealed, id) ? sealed[id] : undefined; }, clock: this.#sync });
  }
  on<K extends keyof Events<P, S, V>>(type: K, fn: (value: Events<P, S, V>[K]) => void): () => void {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(fn as (value: never) => void);
    return () => { this.listeners.get(type)?.delete(fn as (value: never) => void); };
  }
  once<K extends keyof Events<P, S, V>>(type: K, fn: (value: Events<P, S, V>[K]) => void): () => void {
    const off = this.on(type, value => { off(); fn(value); });
    return off;
  }
  private emit<K extends keyof Events<P, S, V>>(type: K, value: Events<P, S, V>[K]): void {
    for (const fn of [...(this.listeners.get(type) ?? [])]) {
      try { fn(value as never); } catch (error) { console.error(error); }
    }
  }
  connect(): this {
    if (!this.stopped) return this;
    this.stopped = false;
    this.attempt = 0;
    this.#listen(true);
    this.open();
    return this;
  }
  /**
   * Whether this screen is awake (engine 0.11+): the game wants attention, the player tapped the resting screen to look
   * along, or the engine cannot let it rest. `false` only once the engine confirmed the rest.
   */
  get awake(): boolean { return this.#wanted || this.#looking || this.#rests !== true; }
  /**
   * Let this screen rest (`false`) while there is nothing to do here, such as during someone else's turn, and ask for attention
   * again (`true`, the default) when there is (engine 0.11+). Resting, the room page dims the game and lets a player's phone
   * lock, and the server stops sending realtime events and values meant for the whole room. Snapshots, presence and events
   * addressed to this seat keep coming, so the game sees when it is its turn. Waking, the page lights up and vibrates briefly
   * when it is in view, and the realtime values are current again before anything else arrives. The same value twice does
   * nothing, so a game can call it on every snapshot. The host stays connected as the referee: its frames never stop.
   * The `attention` event says `awake: false` only once the engine confirmed it; an older engine never does, and nothing rests.
   */
  attention(awake = true): void {
    const wanted = Boolean(awake);
    if (wanted === this.#wanted) return;
    this.#wanted = wanted;
    this.#looking = false;
    this.#by = 'game';
    this.#shell(wanted);
    this.#tell();
    this.#announce();
  }
  /** Fire the `attention` event when `awake` changed since it last did. */
  #announce(): void {
    const awake = this.awake;
    if (awake === this.#said) return;
    this.#said = awake;
    this.emit('attention', { awake, by: this.#by });
  }
  /** Tell the room page around the game what the game wants. Same origin only; without a room page nothing happens. */
  #shell(awake: boolean): void {
    const parent = framer();
    if (!parent) return;
    try { parent.postMessage({ type: 'mini-engine:attention', awake }, globalThis.location.origin); } catch { /* an opaque origin has no room page */ }
  }
  /** Tell the server whether this connection rests. Its ack, or the error of an older engine, stays inside the SDK. */
  #tell(): void {
    const awake = this.#wanted || this.#looking;
    if (awake === this.#told || this.#rests === false || !this.connected || this.socket?.readyState !== 1) return;
    const id = `attention-${++this.serial}`;
    if (awake) this.live.resync();
    if (!this.sendRealtime({ type: 'attention', awake, request_id: id })) return;
    this.#told = awake;
    this.#waking = awake ? id : null;
  }
  /** The room page's messages around a framed game (engine 0.11+), and the page coming back into view. */
  #listen(on: boolean): void {
    if (on === this.#listening) return;
    this.#listening = on;
    if (on) {
      if (framer()) globalThis.addEventListener?.('message', this.#onShell);
      globalThis.document?.addEventListener?.('visibilitychange', this.#onVisible);
      globalThis.addEventListener?.('pageshow', this.#onVisible);
    } else {
      this.#unprobe();
      globalThis.removeEventListener?.('message', this.#onShell);
      globalThis.document?.removeEventListener?.('visibilitychange', this.#onVisible);
      globalThis.removeEventListener?.('pageshow', this.#onVisible);
    }
  }
  /** A connection can look open after a phone was locked and still be dead: a ping has to come back in time. */
  #check(socket: SocketLike): void {
    if (this.#probe !== undefined || !this.connected || socket.readyState !== 1) return;
    const id = `alive-${++this.serial}`;
    if (!this.sendRealtime({ type: 'ping', request_id: id })) return;
    this.#probing = { id, mono: monotonic() };
    const wait = Math.min(PROBE_MAX, Math.max(PROBE_TIMEOUT, 3 * (this.#rtt ?? 0)));
    this.#probe = setTimeout(() => {
      this.#probe = undefined;
      if (this.socket !== socket || this.stopped) return;
      // Its close event can take a minute on a dead socket: let it go now and connect again at once.
      socket.close();
      this.#lost(socket);
      this.#onVisible();
    }, wait);
  }
  /** Something came in on the connection, or the page went out of view before the answer could come. */
  #unprobe(): void {
    clearTimeout(this.#probe);
    this.#probe = undefined;
  }
  /** The ack of an `alive-` ping: a round trip measured on this connection. Nothing for the game. */
  #probed(message: Record<string, unknown>): boolean {
    if (message.type !== 'ack' || typeof message.request_id !== 'string' || !message.request_id.startsWith('alive-')) return false;
    if (message.request_id === this.#probing?.id) this.#rtt = monotonic() - this.#probing.mono;
    this.#probing = undefined;
    return true;
  }
  /** Explicitly reconnect; saved room state is retained until a fresh snapshot arrives. */
  resume(): this { return this.connect(); }
  private open(): void {
    if (this.stopped) return;
    if (!this.attempt) this.emit('status', 'connecting');
    let socket: SocketLike;
    try {
      const base = this.options.baseUrl || globalThis.location?.origin || (globalThis.location?.host ? `${globalThis.location.protocol}//${globalThis.location.host}` : '');
      if (!base) throw new MiniEngineError('Set baseUrl outside a browser.', 'missing_base_url');
      const url = new URL(endpoint(base, `/api/v1/rooms/${encodeURIComponent(this.code)}/ws`));
      url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
      const Socket = this.options.WebSocket ?? globalThis.WebSocket;
      socket = new Socket(url.toString()) as SocketLike;
    } catch (error) {
      this.close();
      this.emit('error', error instanceof Error ? error : new Error(String(error)));
      return;
    }
    this.socket = socket;
    this.#told = true;
    socket.onopen = () => {
      if (this.socket !== socket || this.stopped) return;
      this.#authSent = monotonic();
      socket.send(JSON.stringify({ type: 'auth', token: this.token, features }));
    };
    socket.onmessage = event => {
      if (this.socket !== socket || this.stopped) return;
      this.#unprobe(); // Whatever comes in, also the ack of an `alive-` ping, shows the connection is alive.
      let message: Record<string, unknown>;
      try { message = JSON.parse(event.data) as Record<string, unknown>; } catch { return; }
      if (!message || typeof message !== 'object') return;
      if (this.#sync.receive(message) || this.#probed(message)) return;
      // The answer to our own timer.ack, sealed.ack or attention: nothing for the game. An engine before 0.11 answers attention with an error.
      if ((message.type === 'ack' || message.type === 'error') && typeof message.request_id === 'string' && /^(timer|sealed|attention)-/.test(message.request_id)) {
        if (message.request_id === this.#waking) {
          this.#waking = null;
          this.live.resynced();
        }
        if (message.request_id.startsWith('attention-') && this.#rests === null) {
          this.#rests = message.type === 'ack';
          this.#announce();
        }
        return;
      }
      if (message.type === 'snapshot' && message.room && typeof message.room === 'object') {
        this.room = message.room as Snapshot<P, S, V>;
        const wasConnected = this.connected;
        this.connected = true;
        this.attempt = 0;
        if (!wasConnected) {
          if (this.#authSent !== undefined) this.#rtt = monotonic() - this.#authSent;
          this.#refusals = 0;
          this.#sync.connected();
        }
        if (this.room.timers && Object.keys(this.room.timers).length) this.#sync.want();
        if (this.room.sealed && Object.values(this.room.sealed).some(envelope => typeof envelope?.deadline === 'number')) this.#sync.want();
        if (!wasConnected) this.emit('status', 'connected');
        this.emit('snapshot', this.room);
        // A screen that rests tells every new connection again.
        if (!wasConnected) this.#tell();
      } else if (message.type === 'presence' || message.type === 'version') {
        // Part of a snapshot: the rest of the projection is what `room` already holds.
        if (!this.connected || !this.room) return;
        if (message.type === 'version' && typeof message.version !== 'number') return;
        this.room = message.type === 'presence' ? withPresence(this.room, message) : { ...this.room, version: message.version as number };
        this.emit('snapshot', this.room);
      } else if (message.type === 'ack') {
        const pending = this.pending.get(String(message.request_id));
        if (pending) {
          clearTimeout(pending.timer);
          this.pending.delete(String(message.request_id));
          pending.resolve(message as unknown as Ack);
        }
      } else if (message.type === 'error' && !this.connected && !message.request_id && transientRefusals.has(String((message.error as { code?: string } | undefined)?.code))) {
        // As a transient close: a new connection after the backoff. Only five in a row are an `error` for the game, once.
        if (++this.#refusals === REFUSALS_REPORTED) {
          const body = message.error as { code?: string; message?: string };
          this.emit('error', new MiniEngineError(body.message || 'Verbinden lukt nog niet.', body.code));
        }
        socket.close();
      } else if (message.type === 'error') {
        const body = message.error as { code?: string; message?: string } | undefined;
        const error = new MiniEngineError(body?.message || 'Verzoek mislukt.', body?.code);
        const pending = this.pending.get(String(message.request_id));
        if (pending) {
          clearTimeout(pending.timer);
          this.pending.delete(String(message.request_id));
          pending.reject(error);
        }
        this.emit('error', error);
        if (!this.connected && !message.request_id) this.close();
      } else if (message.type === 'closed') {
        const reason = String(message.reason);
        if (transientReasons.has(reason)) {
          if (reason === 'rate_limit') this.cooldown = 1200;
          socket.close();
        } else {
          this.close();
          this.emit('closed', reason);
        }
      } else if (message.type === 'action') this.emit('action', message as unknown as ActionEnvelope);
      else if (message.type === 'timer.fired') this.#timerFired({ id: String(message.id), deadline: Number(message.deadline) || 0, data: (message.data ?? null) as Json });
      else if (message.type === 'sealed.revealed') this.#sealedRevealed(String(message.id), Number(message.started_at) || 0);
      else if (message.type === 'rt.throttled') this.emit('throttled', { dropped: Number(message.dropped) || 0 });
      else if (message.type === 'achievement' && message.achievement && typeof message.achievement === 'object') {
        this.emit('achievement', { player_id: String(message.player_id), achievement: message.achievement as AchievementEarned['achievement'] });
      }
      else if (typeof message.type === 'string' && message.type.startsWith('rt.')) this.live.receive(message);
    };
    socket.onerror = () => {}; // Close drives request rejection and backoff.
    socket.onclose = () => this.#lost(socket);
  }
  /** The connection went: reject what waits, and connect again after the backoff or as soon as the page is back in view. */
  #lost(socket: SocketLike): void {
    if (this.socket !== socket) return;
    this.socket = undefined;
    this.connected = false;
    this.#unprobe();
    this.live.drop();
    this.#waking = null;
    this.#sync.stop();
    this.rejectPending(new MiniEngineError('Verbinding verbroken. Probeer opnieuw zodra je verbonden bent.', 'disconnected'));
    if (this.stopped) return;
    this.emit('status', 'reconnecting');
    const delay = Math.max(this.cooldown, Math.min(15000, (this.options.reconnectDelay ?? 500) * 2 ** Math.min(this.attempt++, 6)));
    this.#earliest = Date.now() + this.cooldown;
    this.cooldown = 0;
    this.retry = setTimeout(() => this.open(), delay + Math.random() * delay * 0.2);
  }
  /** At least once from the engine, at most once per client to the game; then confirmed, also a repeat. */
  #timerFired(fired: TimerFired): void {
    if (remember(this.#fired, `${fired.id}\u0000${fired.deadline}`)) this.emit('timer', fired);
    this.sendRealtime({ type: 'timer.ack', id: fired.id, deadline: fired.deadline, request_id: `timer-${++this.serial}` });
  }
  /**
   * At least once from the engine, at most once per client to the game, with the submissions from the snapshot that came first;
   * then confirmed, also a repeat. One for an envelope that was cleared or started again since is only confirmed.
   */
  #sealedRevealed(id: string, startedAt: number): void {
    const key = `${id}\u0000${startedAt}`;
    const envelope = this.room?.sealed && Object.hasOwn(this.room.sealed, id) ? this.room.sealed[id] : undefined;
    // The snapshot comes first; should this copy still show it sealed, leave it unconfirmed so it comes again.
    if (envelope?.started_at === startedAt && envelope.status !== 'revealed') return;
    if (envelope?.started_at === startedAt && remember(this.#revealed, key)) {
      this.emit('sealed', { ...openedEnvelope(id, envelope.data ?? null, envelope.reason ?? 'host', { ...(envelope.entries ?? {}) }, envelope.players), started_at: startedAt });
    }
    this.sendRealtime({ type: 'sealed.ack', id, started_at: startedAt, request_id: `sealed-${++this.serial}` });
  }
  private rejectPending(error: Error): void {
    for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(error); }
    this.pending.clear();
  }
  private sendRealtime(frame: Record<string, Json>): boolean {
    if (!this.connected || this.socket?.readyState !== 1) return false;
    try { this.socket.send(JSON.stringify(frame)); return true; } catch { return false; }
  }
  request(type: string, payload: Record<string, unknown> = {}): Promise<Ack> {
    if (!this.connected || this.socket?.readyState !== 1) return Promise.reject(new MiniEngineError('Je bent nog niet verbonden.', 'not_connected'));
    const request_id = String(++this.serial);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(request_id);
        reject(new MiniEngineError('Geen bevestiging ontvangen. Controleer de actuele spelstand voordat je opnieuw probeert.', 'request_timeout'));
      }, this.options.requestTimeout ?? 10000);
      this.pending.set(request_id, { resolve, reject, timer });
      try { this.socket!.send(JSON.stringify({ ...payload, type, request_id })); }
      catch (error) { clearTimeout(timer); this.pending.delete(request_id); reject(error); }
    });
  }
  action(name: string, data: Json = {}, { actionId: id = actionId() }: { actionId?: string } = {}): Promise<Ack> {
    if (!id || id.length > 64) return Promise.reject(new MiniEngineError('actionId must contain 1–64 characters.', 'invalid_action_id'));
    return this.request('action', { name, data, action_id: id });
  }
  setState(state: StateUpdate<P>): Promise<Ack> { return this.request('set_state', { ...state }); }
  lifecycle(status: Lifecycle): Promise<Ack> { return this.request('lifecycle', { status }); }
  setSettings(settings: S): Promise<Ack> { return this.request('settings', { expected_version: this.room?.version, settings }); }
  ready(ready = true): Promise<Ack> { return this.request('ready', { ready }); }
  configure(config: MutableRoomConfig): Promise<Ack> { return this.request('configure', { expected_version: this.room?.version, config }); }
  /** Host of a browser-host game: grant a declared achievement to a seated player with an account. Awarding twice still acks. */
  award(playerId: string, achievementId: string): Promise<Ack> { return this.request('award', { player_id: playerId, achievement_id: achievementId }); }
  waitForSnapshot(predicate: (room: Snapshot<P, S, V>) => boolean = () => true, { timeout = this.options.requestTimeout ?? 10000, signal }: WaitOptions = {}): Promise<Snapshot<P, S, V>> {
    if (signal?.aborted) return Promise.reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
    if (this.connected && this.room && predicate(this.room)) return Promise.resolve(this.room);
    return new Promise((resolve, reject) => {
      const cleanup = () => { off(); clearTimeout(timer); signal?.removeEventListener('abort', abort); this.waiters.delete(fail); };
      const fail = (error: Error) => { cleanup(); reject(error); };
      const abort = () => fail(signal?.reason ?? new DOMException('Aborted', 'AbortError'));
      const off = this.on('snapshot', room => {
        try { if (predicate(room)) { cleanup(); resolve(room); } } catch (error) { fail(error instanceof Error ? error : new Error(String(error))); }
      });
      const timer = setTimeout(() => fail(new MiniEngineError('Timed out waiting for a snapshot.', 'snapshot_timeout')), timeout);
      signal?.addEventListener('abort', abort, { once: true });
      this.waiters.add(fail);
    });
  }
  close(): void {
    this.stopped = true;
    clearTimeout(this.retry);
    this.connected = false;
    const error = new MiniEngineError('Verbinding gesloten.', 'closed');
    this.rejectPending(error);
    this.live.clear();
    this.#sync.release();
    this.#listen(false);
    // A closed client leaves no dimmed page behind.
    if (!this.#wanted) {
      this.#wanted = true;
      this.#looking = false;
      this.#by = 'game';
      this.#shell(true);
      this.#announce();
    }
    for (const fail of [...this.waiters]) fail(error);
    const socket = this.socket;
    this.socket = undefined;
    socket?.close();
    this.emit('status', 'disconnected');
  }
}
