/** JSON values accepted by Mini Engine's wire protocol. */
export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
/** `T` when it serializes to JSON as it is, interfaces without an index signature included; `never` for functions, dates, maps, bigint and undefined. */
export type JsonCompatible<T> =
  T extends null | boolean | number | string ? T
  : T extends (...args: never[]) => unknown ? never
  : T extends readonly (infer Item)[] ? readonly JsonCompatible<Item>[]
  : T extends object ? { [K in keyof T]: JsonCompatible<T[K]> }
  : never;
export type Role = 'host' | 'player' | 'display';
/**
 * Who the room's creator is, chosen in the create form and fixed for the room.
 * - `playing` ("Iedereen doet mee"): the creator has a seat and plays like everyone else; the default for party games.
 * - `tv` ("TV", engine 0.5.2+): the creating device shows the game and has no seat; everyone plays on their phone. Browser-host games only.
 * - `moderator` ("Ik, als spelleider"): a person who leads without a seat, such as a quiz master.
 * - `hostless` ("Niemand"): built-in server games only; any seat may start and finish.
 */
export type HostMode = 'moderator' | 'playing' | 'tv' | 'hostless';
export type Lifecycle = 'lobby' | 'running' | 'finished';
export type ConnectionStatus = 'connecting' | 'connected' | 'reconnecting' | 'disconnected';
export interface RoomConfig { host_mode: HostMode; display_enabled: boolean; allow_late_join: boolean }
export type MutableRoomConfig = Partial<Pick<RoomConfig, 'display_enabled' | 'allow_late_join'>>;
export interface Player { id: string; name: string; connected: boolean; ready?: boolean; account_id?: string | null }
/** The saved set a room plays with. Public in every snapshot; only the host reads the content, through `gameData()`. */
export interface RoomSet { id: string; kind: string; title: string }
export interface Snapshot<PublicState = Json, Settings = Record<string, Json>, PrivateState = Json> {
  code: string; game_id: string; status: Lifecycle; version: number; max_players: number;
  /** The uploaded release the room runs; absent for built-in games. */
  game_version?: string | null;
  host_connected: boolean; players: Player[]; public_state: PublicState; settings: Settings;
  runtime?: 'host' | 'server'; config?: RoomConfig; round_id?: string;
  /** `null` when the room plays with the game's own data. */
  set?: RoomSet | null;
  /** The creator's own seat when they play along (`host_mode: 'playing'`), otherwise `null`. That seat is in `players`. */
  host_player_id?: string | null;
  you: { role: Role; player_id?: string | null };
  host_state?: Json; player_states?: Record<string, Json>; private_state?: PrivateState;
  /** Engine 0.10+: the room's timers by id, for every role. Absent when the room has none. */
  timers?: Record<string, RoomTimer>;
}
/** A room timer the host set (engine 0.10+). It belongs to the room, not to a connection, and survives an engine restart. */
export interface RoomTimer {
  /** When it runs out, in server time: ms since the Unix epoch. Count down with `client.clock`, not `Date.now()`. */
  deadline: number;
  /** What the host passed to `timers.set`, or `null`. Every role sees it: no secrets. */
  data: Json;
  /** The deadline passed on the server. The timer stays, with this flag, until the host clears or replaces it or a new lobby starts. */
  fired: boolean;
}
/**
 * The `timer` event, host only: a timer ran out. It comes right after the snapshot in which the timer has `fired: true`; a host that
 * was away gets it after its first snapshot on return. The engine sends it until the SDK confirms it (the SDK does that by itself),
 * and the SDK passes each one on once per client. After a reload it can come again: make the step idempotent.
 */
export interface TimerFired { id: string; deadline: number; data: Json }
/** Server time on this device, measured with pings (engine 0.10+). Measuring starts the first time you use `client.clock` or a snapshot carries a timer. */
export interface Clock {
  /** Server time in ms since the Unix epoch; `Date.now()` until the first measurement. Off by at most `rtt / 2`; a correction of this device's clock under a second does not move it. */
  now(): number;
  /** ms left until a server time such as a timer's `deadline`; never below 0. */
  remaining(deadline: number): number;
  /** Server clock minus this device's clock, in ms; 0 before the first measurement. */
  readonly offset: number;
  /** Round trip of the measurement in use, in ms; `null` before the first one. */
  readonly rtt: number | null;
  /** Whether at least one measurement arrived. An engine before 0.10 sends none: then `now()` stays `Date.now()`. */
  readonly synced: boolean;
}
/** Room timers (engine 0.10+). Only the host of a browser-host game sets and clears them; every role reads them. */
export interface Timers {
  /** (Re)arm a timer: it runs out `ms` after the engine receives this (1 s to 7 days). Setting an id again replaces it. At most 16 per room; ids are 1–64 of `A–Z a–z 0–9 _ . : -`; `data` is at most 256 bytes of JSON. */
  set(id: string, ms: number, data?: Json): Promise<Ack>;
  /** Remove a timer, running or fired. An unknown id still acks. */
  clear(id: string): Promise<Ack>;
  /** The timer in the latest snapshot. */
  get(id: string): RoomTimer | undefined;
  /** ms left by the server clock: 0 once it ran out, `undefined` when the room has no such timer. */
  remaining(id: string): number | undefined;
}
/** What `roomInfo()` shows before joining: no players, no state. */
export interface RoomInfo {
  code: string; game_id: string; game_version?: string | null; status: Lifecycle;
  player_count: number; max_players: number; runtime?: 'host' | 'server'; config?: RoomConfig;
  set?: RoomSet | null;
}
export interface SettingsProperty {
  type: 'integer' | 'number' | 'string' | 'boolean'; enum?: Json[];
  minimum?: number; maximum?: number; maxLength?: number;
  title?: string; description?: string; default?: Json;
}
/** An achievement a game declares in its manifest; at most 50 per game. */
export interface AchievementDefinition {
  /** `^[a-z0-9][a-z0-9_-]{0,47}$`, unique within the game. */
  id: string;
  /** 1–60 characters. */
  title: string;
  /** 1–160 characters. */
  description: string;
}
interface SetSchemaNode { title?: string; description?: string }
/** The set schema dialect, a bounded JSON Schema subset: at most 8 levels and 256 nodes; objects forbid extra properties, arrays declare items. */
export type SetSchema =
  | (SetSchemaNode & { type: 'object'; properties: Record<string, SetSchema>; required?: string[]; additionalProperties: false })
  | (SetSchemaNode & { type: 'array'; items: SetSchema; minItems?: number; maxItems?: number })
  | (SetSchemaNode & { type: 'string'; minLength?: number; maxLength?: number; enum?: string[]; format?: never })
  /** An image of the account (`/media/<id>`), or `assets/…` in the game's own `data.json`. Engine 0.8+. */
  | (SetSchemaNode & { type: 'string'; format: 'image'; minLength?: never; maxLength?: never; enum?: never })
  | (SetSchemaNode & { type: 'integer' | 'number'; minimum?: number; maximum?: number })
  | (SetSchemaNode & { type: 'boolean' });
/** A kind of set players can save for a game; at most 4 per game. */
export interface SetKind {
  /** `^[a-z0-9][a-z0-9_-]{0,47}$`, unique within the game. */
  id: string;
  /** 1–60 characters. */
  title: string;
  /** 1–160 characters. */
  description: string;
  schema: SetSchema;
}
export interface Manifest<Settings = Record<string, Json>> {
  id: string; title: string; description: string; version: string;
  min_players: number; max_players: number; has_display: boolean;
  default_settings: Settings;
  settings_schema: { type: 'object'; properties: Record<string, SettingsProperty>; required?: string[]; additionalProperties: false; title?: string; description?: string; default?: Settings };
  runtime?: 'host' | 'server'; host_modes?: HostMode[]; default_host_mode?: HostMode;
  /** Whether the game can support joins after start; omitted legacy packages default to true. */
  supports_late_join?: boolean;
  achievements?: AchievementDefinition[];
  set_kinds?: SetKind[];
  /** Optional package path `assets/<name>.svg`: a square SVG tile of at most 64 KiB, without scripts, event attributes or `<foreignObject>`. Absent → the engine's own mark. */
  icon?: string;
  /** Uploaded games only: the uploader's display name, set by the server (Mini Engine 0.6.1+). A manifest cannot set it. */
  author?: string;
}
/** A game as the engine lists it: the manifest plus what only the server sets. */
export interface GameInfo<Settings = Record<string, Json>> extends Manifest<Settings> {
  /** Mini Engine 0.9+: true for a private game, which only its owner and the accounts it invited see and start; anyone with a room code still joins. Set with `me game upload --private` or `me game private`, never in manifest.json: the engine refuses an upload whose manifest says `"private": true` unless the upload itself asks for it. */
  private?: boolean;
  /** Mini Engine 0.9+, private games only: the icon as a `data:` URL, because its asset address answers 404 without a session, and an `<img>` sends none. */
  icon_data?: string;
}
export interface RoomCredentials { code: string; token: string; role: Role; player_id?: string | null; display_token?: string }
export interface CreateRoomOptions {
  game_id: string; max_players?: number; settings?: Record<string, Json>; name?: string; config?: Partial<RoomConfig>;
  /** A set of the signed-in account for this game; needs the account token. The room keeps a copy. */
  set_id?: string;
}
/** A set saved on an account, as listed: without its content. */
export interface SetSummary {
  id: string; game_id: string; kind: string; title: string;
  /** Bytes of the serialized content; at most 64 KiB. */
  size: number;
  /** Seconds since the Unix epoch. */
  created_at: number; updated_at: number;
}
export interface SavedSet<Data = Json> extends SetSummary { data: Data }
export interface NewSet<Data = Json> {
  game_id: string; kind: string;
  /** 1–80 characters. */
  title: string;
  data: Data;
}
export interface SetFilter { game_id?: string; kind?: string }
/** An image stored on an account, for image fields in its sets. Engine 0.8+. */
export interface MediaItem {
  /** 32 lowercase hex characters. */
  id: string;
  /** `/media/<id>`: the value for an image field, and a same-origin `<img src>`. */
  url: string;
  /** The server re-encodes every upload: transparent images as PNG, the rest as JPEG. */
  content_type: 'image/jpeg' | 'image/png';
  width: number; height: number;
  /** Stored bytes, at most 1 MiB. */
  size: number;
  /** Seconds since the Unix epoch. */
  created_at: number;
}
/**
 * `used_bytes` counts every image of the account; `limit_bytes` is that account's space and may be 0.
 * Since engine 0.8.1 it depends on the account: unless an admin chose an amount, an admin has 1 GiB,
 * an account with a working dev key 250 MiB and everyone else nothing.
 */
export interface MediaUpload { media: MediaItem; used_bytes: number; limit_bytes: number }
/** A request to the admins for image space. Engine 0.8.1+. Times are seconds since the Unix epoch. */
export interface MediaRequest {
  id: number;
  status: 'pending' | 'granted' | 'rejected';
  /** The player's note, empty when none was given. */
  message: string;
  requested_at: number;
  /** From this moment the account may ask again (one request per 7 days). */
  next_request_at: number;
  decided_at: number | null;
  /** The space an admin granted, in MiB. */
  granted_mb: number | null;
}
export interface MediaList {
  media: MediaItem[]; used_bytes: number; limit_bytes: number;
  /** The account's latest request for space, or `null`. Engine 0.8.1+. */
  request: MediaRequest | null;
}
export interface Account { id: string; username: string; display_name: string; created_at: string | number; email: string | null; email_verified: boolean }
export interface AccountSession { account: Account; token: string }
export interface AccountStats {
  totals: { games_played: number; wins: number };
  games: { game_id: string; games_played: number; wins: number; total_score: number; best_score: number | null; counters: Record<string, number> }[];
  recent: Json[];
}
/** `server`: decided by a built-in server runtime. `game`: granted by a browser-host game itself, not verified by the server. */
export type AchievementSource = 'server' | 'game';
/** One achievement of the signed-in account; title and description are kept from the moment it was earned. */
export interface AccountAchievement {
  game_id: string;
  /** The game's current title, or null when the engine no longer knows the game. */
  game_title: string | null;
  id: string; title: string; description: string;
  source: AchievementSource;
  /** Seconds since the Unix epoch. */
  awarded_at: number;
}
/** Broadcast to the whole room when a player earns an achievement for the first time. Not versioned, not in the snapshot. */
export interface AchievementEarned { player_id: string; achievement: AchievementDefinition }
export interface Ack {
  type: 'ack'; request_id?: string;
  /** Engine 0.10+, on the ack of a `ping` only: the server time it was sent, in ms since the Unix epoch. */
  ts?: number;
}
/**
 * Mini Engine 0.10+, to a client that names `presence` at auth (the SDK does): only presence or readiness changed.
 * It replaces `host_connected` and, for each listed player, `connected` and `ready` in your copy of the room; the SDK merges it and emits `snapshot`.
 */
export interface PresenceUpdate { type: 'presence'; host_connected: boolean; players: { id: string; connected: boolean; ready: boolean }[] }
/** Mini Engine 0.10+, to a client that names `dedupe` at auth (the SDK does): only `version` changed in your projection; the SDK merges it and emits `snapshot`. */
export interface VersionUpdate { type: 'version'; version: number }
/** Who sent a realtime event or value. The server stamps it; clients cannot set it. */
export interface RealtimeFrom { role: Role; player_id: string | null }
/** Receivers of a realtime event: everyone, one role, or up to 16 player ids. */
export type RealtimeTarget = 'all' | 'host' | 'players' | 'display' | string[];
export interface RealtimeEmitOptions { to?: RealtimeTarget; echo?: boolean }
export interface RealtimeThrottled { dropped: number }
/**
 * The `attention` event: this screen woke up or went to rest (engine 0.11+). `by: 'game'` when the game called
 * `client.attention()`, `by: 'player'` when the player tapped the resting screen to look along, or that look
 * ended because the page went out of view. Stop your own animations while `awake` is false.
 */
export interface AttentionChange { awake: boolean; by: 'game' | 'player' }
/** `ts` is the server receive time in ms since the Unix epoch. */
export type RealtimeEventHandler = (data: Json, from: RealtimeFrom, ts: number, channel: string) => void;
/** `value` is `null` when the key was deleted. */
export type RealtimeValueHandler = (value: Json, from: RealtimeFrom, ts: number, key: string) => void;
/** Ephemeral events and latest-wins values. Never stored, versioned, queued or replayed. */
export interface Realtime {
  /** Send an event; returns false when not connected (the event is dropped, not queued). */
  emit(channel: string, data?: Json, options?: RealtimeEmitOptions): boolean;
  /** Listen to one channel, or to every channel with '*'. Returns an unsubscribe function. */
  on(channel: string, fn: RealtimeEventHandler): () => void;
  /** Set this connection's value for a key; `null` deletes it. Coalesced per key. */
  set(key: string, value: Json): void;
  /** Latest value of a key from a sender: 'host', 'display', a player id or a `from` object. */
  value(from: string | RealtimeFrom, key: string): Json | undefined;
  /** Listen to one key, or to every key with '*'. Returns an unsubscribe function. */
  onValue(key: string, fn: RealtimeValueHandler): () => void;
  /** Host only: clear every value in the room. Values you set after calling it are kept. */
  reset(): void;
}
export interface ActionEnvelope { type: 'action'; player_id: string; name: string; data: Json; request_id?: string; action_id?: string }
export interface StateUpdate<PublicState = Json> { expected_version: number; public_state: PublicState; host_state?: Json; player_states?: Record<string, Json> }
export interface ActionPayloads {
  roll: { held?: number[] }; clear_history: Record<string, never>; start: Record<string, never>; finish: Record<string, never>;
  choose_team: { team_id: string }; buzz: Record<string, never>; select_clue: { clue_id: string };
  judge: { correct: boolean }; reveal: Record<string, never>; reopen: Record<string, never>; close_clue: Record<string, never>;
}
