import { ApiClient, MiniEngine, type Account, type AccountAchievement, type AchievementEarned, type Ack, type ContentItem, type ContentKind, type GameInfo, type Manifest, type MediaItem, type MediaList, type MediaRequest, type MediaUpload, type ActionPayloads, type Json, type JsonCompatible, type Realtime, type RealtimeFrom, type RoomSet, type SavedSet, type SetKind, type SetSchema, type SetSummary, type Snapshot, type Clock, type RoomTimer, type TimerFired, type Timers, type PresenceUpdate, type VersionUpdate } from '@casb02/mini-engine-sdk';
const api = new ApiClient({ baseUrl: 'http://localhost:3000', accountToken: 'secret' });
void api.createRoom({ game_id: 'vote', config: { host_mode: 'moderator' } });
// 0.5.2: the creating device is the TV and has no seat.
void api.createRoom({ game_id: 'vote', config: { host_mode: 'tv' } });
const client = new MiniEngine<{ votes: Record<string, boolean> }, { prompt: string }>({ code: 'ABCDEF', token: 'secret' });
const injected = new MiniEngine({ code: 'ABCDEF', token: 'secret', WebSocket: globalThis.WebSocket });
void injected;
client.on('snapshot', room => { const prompt: string = room.settings.prompt; void prompt; });
client.once('status', status => { const typed: string = status; void typed; });
void client.setSettings({ prompt: 'Yes?' });
void client.waitForSnapshot(room => room.status === 'running');
const payload: ActionPayloads['judge'] = { correct: true };
void client.action('judge', payload, { actionId: 'known' });
const manifest: Manifest = { id:'vote', title:'Vote', description:'Vote', version:'1', min_players:1, max_players:10, has_display:true, default_settings:{}, settings_schema:{type:'object',title:'Settings',description:'Game settings',default:{prompt:'Vote?'},properties:{prompt:{type:'string',title:'Question',description:'Shown on screen',default:'Vote?'}},additionalProperties:false} };
void manifest;
const noLateJoin: Manifest = { ...manifest, supports_late_join: false };
void noLateJoin;
// @ts-expect-error late-join support is a capability boolean
const invalidLateJoin: Manifest = { ...manifest, supports_late_join: 'false' };
void invalidLateJoin;
// @ts-expect-error settings retain their semantic type
void client.setSettings({ prompt: 1 });
// @ts-expect-error host_mode is immutable after creation
void client.configure({ host_mode: 'playing' });
// The bundled declaration keeps internal helper types private.
// @ts-expect-error Pending is not part of the public API
import type { Pending } from '@casb02/mini-engine-sdk';
// @ts-expect-error lifecycle states are a closed union
void client.lifecycle('started');

const account: Account = { id: 'a', username: 'sander', display_name: 'Sander', created_at: 1, email: 'sander@example.com', email_verified: false };
void account;
// @ts-expect-error registration needs an email address since engine v0.4
void new ApiClient().register({ username: 'sander', password: 'correct horse battery', display_name: 'Sander' });

const realtime: Realtime = client.realtime;
const emitted: boolean = realtime.emit('buzz', { at: 1 }, { to: ['p1'], echo: true });
void emitted;
void realtime.emit('pressed');
void realtime.emit('cue', null, { to: 'display' });
const offEvent = realtime.on('*', (data, from, ts, channel) => {
  const role: 'host' | 'player' | 'display' = from.role; const id: string | null = from.player_id;
  const at: number = ts; const name: string = channel; const payload: Json = data;
  void role; void id; void at; void name; void payload;
});
offEvent();
realtime.set('kart', { x: 1, y: 2 });
realtime.set('kart', null);
const sender: RealtimeFrom = { role: 'player', player_id: 'p1' };
const kart: Json | undefined = realtime.value(sender, 'kart') ?? realtime.value('host', 'kart');
void kart;
const offValue = realtime.onValue('kart', (value, from, ts, key) => { void value; void from; void ts; void key; });
offValue();
realtime.reset();
client.on('throttled', ({ dropped }) => { const count: number = dropped; void count; });
void new MiniEngine({ code: 'ABCDEF', token: 'secret', realtime: { setInterval: 50 } });
// @ts-expect-error targets are a role, everyone or a list of player ids
void realtime.emit('buzz', null, { to: 'everyone' });
// @ts-expect-error realtime values must be JSON
realtime.set('kart', () => 1);
// @ts-expect-error the server stamps the sender; emit has no from option
void realtime.emit('buzz', null, { from: sender });
// @ts-expect-error the realtime implementation stays private
import type { RealtimeChannel } from '@casb02/mini-engine-sdk';

const withAchievements: Manifest = { ...manifest, achievements: [{ id: 'winnaar', title: 'Winnaar', description: 'Win een show.' }] };
void withAchievements;
// @ts-expect-error an achievement needs a description
const missingDescription: Manifest = { ...manifest, achievements: [{ id: 'winnaar', title: 'Winnaar' }] };
void missingDescription;
const awarded: Promise<Ack> = client.award('p1', 'winnaar');
void awarded;
// @ts-expect-error the server finds the account from the seat; award takes no account id
void client.award('p1', 'winnaar', 'account-id');
client.on('achievement', ({ player_id, achievement }: AchievementEarned) => {
  const who: string = player_id; const title: string = achievement.title; void who; void title;
});
void api.achievements().then(({ achievements }) => {
  const first: AccountAchievement | undefined = achievements[0];
  if (first) {
    const source: 'server' | 'game' = first.source; const game: string | null = first.game_title;
    const at: number = first.awarded_at; void source; void game; void at;
  }
});
void api.achievements('other-account-token');
const serverSource: AccountAchievement['source'] = 'server';
// @ts-expect-error source is server or game
const invalidSource: AccountAchievement['source'] = 'host';
void serverSource; void invalidSource;

const boardSchema: SetSchema = { type: 'object', properties: { categories: { type: 'array', minItems: 1, maxItems: 6, items: { type: 'object', properties: { title: { type: 'string', maxLength: 40 }, clues: { type: 'array', items: { type: 'object', properties: { question: { type: 'string' }, answer: { type: 'string' } }, required: ['question', 'answer'], additionalProperties: false } } }, required: ['title', 'clues'], additionalProperties: false } } }, required: ['categories'], additionalProperties: false };
const board: SetKind = { id: 'board', title: 'Vragenbord', description: 'Zes categorieën met vijf vragen.', schema: boardSchema };
const withSets: Manifest = { ...manifest, set_kinds: [board] };
void withSets;
// @ts-expect-error objects in a set schema must forbid additional properties
const openObject: SetSchema = { type: 'object', properties: {} };
void openObject;
// @ts-expect-error arrays in a set schema need items
const bareArray: SetSchema = { type: 'array' };
void bareArray;
// @ts-expect-error string bounds belong to strings, not numbers
const wrongBound: SetSchema = { type: 'integer', maxLength: 3 };
void wrongBound;
// @ts-expect-error a set kind needs a schema
const noSchema: SetKind = { id: 'board', title: 'Vragenbord', description: 'Bord.' };
void noSchema;
void api.createRoom({ game_id: 'jeopardy', set_id: 'set-id' });
// @ts-expect-error set ids are strings
void api.createRoom({ game_id: 'jeopardy', set_id: 1 });
type Board = { categories: { title: string; clues: { question: string; answer: string }[] }[] };
void api.listSets({ game_id: 'jeopardy', kind: 'board' }).then(({ sets }) => {
  const first: SetSummary | undefined = sets[0];
  // @ts-expect-error listings leave out the content
  void first?.data;
  if (first) { const size: number = first.size; const at: number = first.updated_at; void size; void at; }
});
void api.listSets();
void api.getSet<Board>('set-id').then((set: SavedSet<Board>) => { const title: string | undefined = set.data.categories[0]?.title; void title; });
void api.createSet({ game_id: 'jeopardy', kind: 'board', title: 'Filmavond', data: { categories: [] } });
// @ts-expect-error a new set needs a title
void api.createSet({ game_id: 'jeopardy', kind: 'board', data: {} });
void api.updateSet('set-id', { title: 'Filmavond', data: { categories: [] } });
// @ts-expect-error the game and kind of a set never change
void api.updateSet('set-id', { title: 'Filmavond', data: {}, kind: 'deck' });
interface Clue { question: string; answer: string; hint?: string }
interface BoardData { categories: { title: string; clues: Clue[] }[]; tags: readonly string[] }
declare const boardData: BoardData;
const asJson: JsonCompatible<BoardData> = boardData;
void asJson;
void api.getSet<BoardData>('set-id').then(async saved => {
  const updated: SavedSet<BoardData> = await api.updateSet('set-id', { title: saved.title, data: saved.data });
  void updated;
  const copy: SavedSet<BoardData> = await api.createSet({ game_id: saved.game_id, kind: saved.kind, title: 'Kopie', data: saved.data });
  void copy;
});
void api.createSet<BoardData>({ game_id: 'jeopardy', kind: 'board', title: 'Filmavond', data: boardData });
void api.getSet('set-id').then(saved => api.updateSet('set-id', { title: saved.title, data: saved.data }));
// @ts-expect-error functions are not JSON
void api.createSet({ game_id: 'jeopardy', kind: 'board', title: 'Filmavond', data: { score: () => 1 } });
// @ts-expect-error dates are not JSON
void api.updateSet('set-id', { title: 'Filmavond', data: { at: new Date() } });
// @ts-expect-error a map is not JSON
void api.updateSet('set-id', { title: 'Filmavond', data: new Map<string, string>() });
// @ts-expect-error undefined is not JSON
void api.createSet({ game_id: 'jeopardy', kind: 'board', title: 'Filmavond', data: undefined });
const deleted: Promise<null> = api.deleteSet('set-id');
void deleted;
client.on('snapshot', (room: Snapshot) => {
  const set: RoomSet | null | undefined = room.set;
  if (set) { const name: string = set.title; const kind: string = set.kind; void name; void kind; }
});
const withIcon: Manifest = { ...manifest, icon: 'assets/icon.svg', runtime: 'host', host_modes: ['moderator', 'playing'], default_host_mode: 'playing' };
void withIcon;
client.on('snapshot', (room: Snapshot) => {
  const hostSeat: string | null | undefined = room.host_player_id;
  const isHost = (playerId: string) => playerId === room.host_player_id;
  void hostSeat; void isHost;
});
const partyGame: Manifest = { ...manifest, runtime: 'host', host_modes: ['playing', 'tv'], default_host_mode: 'playing' };
void partyGame;
const privateGame: GameInfo = { ...manifest, icon: 'assets/icon.svg', author: 'Cas', private: true, icon_data: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=' };
void privateGame;
void api.getGames().then(({ games }: { games: GameInfo[] }) => games.filter(game => game.private === true).map(game => game.icon_data ?? `/games/${game.id}/${game.icon}`));
void api.getGame('geheimspel', { room: 'ABCDEF' }).then((game: GameInfo) => game.private);
const asManifest: Manifest = privateGame;
void asManifest;
// @ts-expect-error private is a boolean
const privateText: GameInfo = { ...manifest, private: 'true' };
void privateText;
// 0.13.2: what is in the box, as a kind or an object; the engine returns objects only.
const boxed: Manifest = { ...manifest, contents: ['board', { kind: 'dice', count: 2 }, { kind: 'pawns', label: 'huizen en hotels' }] };
void boxed;
const allKinds: ContentKind[] = ['phones', 'controllers', 'cards', 'dice', 'board', 'pawns', 'tiles', 'money', 'drawing_sheet', 'timer'];
void allKinds;
// @ts-expect-error contents knows ten kinds, and card is not one
const unknownKind: Manifest = { ...manifest, contents: ['card'] };
void unknownKind;
// @ts-expect-error count is a number
const textCount: Manifest = { ...manifest, contents: [{ kind: 'dice', count: '2' }] };
void textCount;
// @ts-expect-error an item has kind, count and label, nothing else
const extraKey: Manifest = { ...manifest, contents: [{ kind: 'dice', colour: 'red' }] };
void extraKey;
const listedBox: GameInfo = { ...manifest, contents: [{ kind: 'board' }, { kind: 'dice', count: 2 }] };
const firstFour: ContentItem[] = (listedBox.contents ?? []).slice(0, 4).map(item => (typeof item === 'string' ? { kind: item } : item));
void firstFour;
const boxedInfo: GameInfo = boxed;
void boxedInfo;
// @ts-expect-error a manifest cannot make a game private: that is the upload's own private
const privateManifest: Manifest = { ...manifest, private: true };
void privateManifest;
const pictureSchema: SetSchema = { type: 'object', properties: { question: { type: 'string', minLength: 1, maxLength: 240 }, image: { type: 'string', format: 'image', title: 'Afbeelding' } }, required: ['question'], additionalProperties: false };
void pictureSchema;
// @ts-expect-error an image field has no length bounds
const boundedImage: SetSchema = { type: 'string', format: 'image', maxLength: 80 };
void boundedImage;
// @ts-expect-error image is the only format
const otherFormat: SetSchema = { type: 'string', format: 'email' };
void otherFormat;
// @ts-expect-error formats belong to strings
const numberFormat: SetSchema = { type: 'integer', format: 'image' };
void numberFormat;
declare const picture: Blob;
void api.uploadMedia(picture).then((uploaded: MediaUpload) => {
  const item: MediaItem = uploaded.media;
  const src: string = item.url; const type: 'image/jpeg' | 'image/png' = item.content_type; const left: number = uploaded.limit_bytes - uploaded.used_bytes;
  void src; void type; void left;
});
void api.uploadMedia(new Uint8Array(4), { contentType: 'image/png' });
void api.uploadMedia(new ArrayBuffer(4));
// @ts-expect-error uploads take bytes, not a URL
void api.uploadMedia('https://example.com/cat.png');
void api.listMedia().then((list: MediaList) => { const ids: string[] = list.media.map(item => item.id); void ids; });
// 0.7.1: the account's space and its latest request for more.
void api.listMedia().then((list: MediaList) => {
  const request: MediaRequest | null = list.request;
  if (request) { const status: 'pending' | 'granted' | 'rejected' = request.status; const granted: number | null = request.granted_mb; const decided: number | null = request.decided_at; const next: number = request.next_request_at; void status; void granted; void decided; void next; }
});
void api.requestMediaSpace({ message: 'For my quiz' }).then(({ request }: { request: MediaRequest }) => { const id: number = request.id; const message: string = request.message; void id; void message; });
void api.requestMediaSpace({ message: null });
void api.requestMediaSpace();
// @ts-expect-error the message is text
void api.requestMediaSpace({ message: 500 });
const removed: Promise<null> = api.deleteMedia('0123456789abcdef0123456789abcdef');
void removed;
// Engine 0.10: room timers and the server clock.
const clock: Clock = client.clock;
const serverNow: number = clock.now();
const left: number = clock.remaining(serverNow + 1000);
const accuracy: number | null = clock.rtt === null ? null : clock.rtt / 2;
const synced: boolean = clock.synced;
void left; void accuracy; void synced; void clock.offset;
const timers: Timers = client.timers;
void timers.set('answer', 20_000, { question: 3 }).then((ack: Ack) => { const ts: number | undefined = ack.ts; void ts; });
void timers.set('turn', 60_000);
void timers.clear('answer');
const timer: RoomTimer | undefined = client.room?.timers?.answer ?? timers.get('answer');
if (timer) { const deadline: number = timer.deadline; const fired: boolean = timer.fired; const data: Json = timer.data; void deadline; void fired; void data; }
const remaining: number | undefined = timers.remaining('answer');
void remaining;
const offTimer = client.on('timer', (fired: TimerFired) => { const id: string = fired.id; const at: number = fired.deadline; void id; void at; });
offTimer();
// @ts-expect-error timer data must be JSON
void timers.set('answer', 1000, () => 1);
// @ts-expect-error the deadline is set by the server
void timers.set('answer', { deadline: 1 });
// @ts-expect-error the clock is read-only
client.clock.offset = 5;
// Engine 0.10+: the small frames the client merges into `room` itself.
const presence: PresenceUpdate = { type: 'presence', host_connected: true, players: [{ id: 'p1', connected: false, ready: true }] };
const versionOnly: VersionUpdate = { type: 'version', version: 4 };
void presence; void versionOnly;

// 0.8: rules as one definition; the SDK runs the host loop.
// In Node the package root also has testGame (its "node" condition is the test entry); everywhere the test entry has it.
import { GameRejection, defineGame, runGame, testGame, type GameDefinition, type GameSeatContext, type RunningGame } from '@casb02/mini-engine-sdk';
import { testGame as testGameFromEntry, type GameTest } from '@casb02/mini-engine-sdk/test';
// @ts-expect-error the runtime's internals are not part of the API
import { __internals } from '@casb02/mini-engine-sdk';
// @ts-expect-error nor are its stored shapes
import type { Stored } from '@casb02/mini-engine-sdk/test';
interface Tally { open: boolean; votes: Record<string, boolean>; deadline: number }
const tallyGame = defineGame<Tally, { prompt: string }>({
  setup: ctx => ({ open: true, votes: {}, deadline: ctx.timer('close', 30_000) }),
  actions: {
    vote(state, data, ctx) {
      const seat: string = ctx.actor; void seat;
      if (!state.open) ctx.reject('closed');
      if (typeof data.yes !== 'boolean') return ctx.reject('bad_vote', { got: data.yes ?? null });
      state.votes[ctx.actor] = data.yes;
    },
    reset: state => ({ ...state, votes: {} }),
  },
  commands: { close: (state, _data, ctx) => { const prompt: string = ctx.settings.prompt; void prompt; ctx.finish(); return { ...state, open: false }; } },
  view: { public: state => ({ open: state.open, count: Object.keys(state.votes).length }), player: (state, id) => state.votes[id] },
  on: { timer: (state, timer) => { const id: string = timer.id; void id; state.open = false; }, leave: (state, ctx) => { delete state.votes[ctx.actor]; } },
});
const typedDefinition: GameDefinition<Tally, { prompt: string }> = tallyGame;
void typedDefinition;
const running: RunningGame<Tally> = runGame(client, tallyGame, { onError: error => { const message: string = error.message; void message; } });
void running.act('vote', { yes: true });
const current: Tally | null = running.state; void current;
const mine: { yes: boolean } | null = running.privateState<{ yes: boolean }>(); void mine;
running.onReject(rejection => { const reason: string = rejection.reason; const isRejection: boolean = rejection instanceof GameRejection; void reason; void isRejection; });
const tested = testGame(tallyGame, { players: ['dani', { id: 'sander', name: 'Sander' }], settings: { prompt: 'Ja?' }, seed: 'feest' });
const started: Tally = tested.start(); void started;
tested.advance(30_000);
tested.advance(60_000, { away: true });
const seen: Json = tested.view('dani').public_state; void seen;
declare const seatContext: GameSeatContext<{ prompt: string }>;
const pickedOne: number[] = seatContext.shuffle([1, 2, 3]); void pickedOne;
// @ts-expect-error settings keep their type
void testGame(tallyGame, { settings: { prompt: 1 } });
// @ts-expect-error a rule returns the state or nothing
defineGame<Tally>({ setup: () => ({ open: true, votes: {}, deadline: 0 }), actions: { vote: () => 42 } });
// @ts-expect-error setup is required
defineGame<Tally>({ actions: {} });
// @ts-expect-error view.public is required, so nothing is public by accident
defineGame<Tally>({ setup: () => ({ open: true, votes: {}, deadline: 0 }), view: { player: () => undefined } });
const sameTestGame: typeof testGame = testGameFromEntry;
const typedTest: GameTest<Tally, { prompt: string }> = testGameFromEntry(tallyGame, { settings: { prompt: 'Ja?' } });
void sameTestGame; void typedTest; void __internals;
