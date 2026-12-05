<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/banner-donker.png">
  <img alt="Miniengine✱ SDK" src=".github/assets/banner-licht.png" width="100%">
</picture>

# Miniengine✱ SDK

Typed, dependency-free browser client and game scaffolder for Mini Engine 0.5, published as the GitHub npm package [**@casb02/mini-engine-sdk**](https://github.com/Casb02/mini-engine-sdk/pkgs/npm/mini-engine-sdk) under the MIT license.

Documentation (Dutch): [docs.miniengine.nl](https://docs.miniengine.nl/). Start with [Je eerste game](https://docs.miniengine.nl/game-bouwen/eerste-game.html). What goes over the wire (every HTTP route, the WebSocket messages, limits and error codes) is in the [API section](https://docs.miniengine.nl/api/overzicht.html) and the printable [API reference, public edition 0.6 (PDF)](https://docs.miniengine.nl/downloads/MiniEngine-API-v0.6.pdf).

## Install

The package lives in GitHub Packages. Point the `@casb02` scope at it once, in your project's `.npmrc` (or `~/.npmrc`):

```ini
@casb02:registry=https://npm.pkg.github.com
//npm.pkg.github.com/:_authToken=${GITHUB_TOKEN}
```

GitHub Packages asks for a token even for public packages: create a [personal access token (classic)](https://github.com/settings/tokens) with only `read:packages`, and export it as `GITHUB_TOKEN` (or `gh auth token` if you use the GitHub CLI with that scope). Then:

```sh
npm install @casb02/mini-engine-sdk
```

**Without a token** you can install straight from the repository; npm builds it on install:

```sh
npm install github:Casb02/mini-engine-sdk           # latest main
npm install github:Casb02/mini-engine-sdk#v0.9.1    # a release tag
```

Requires Node.js 22+. The package ships the ESM client (`dist/`), one bundled declaration file (`types/`), the `create-mini-game` scaffolder (`bin/`) and the AI agent skills (`skills/`).

## Build a game in five minutes

Use the [Mini Engine CLI](https://github.com/Casb02/mini-engine-cli). It vendors this scaffolder and plays the game on your own computer with `me dev`, a local stand-in for Mini Engine:

```sh
npm install -g github:Casb02/mini-engine-cli
mkdir my-game && cd my-game
me init
```

`me init` asks for a title, the number of players, how the room is played (*Iedereen doet mee*, TV or both), the look, a starter template and the language, with a default for every question, and then offers to start `me dev`. `me dev` opens the host and two players side by side. You play along on the host page (the default mode); ready the players, start on the host and play on every seat. Saving a file reloads the seats and keeps the room. The generated pages use the SDK at `/sdk/mini-engine.js`, which both `me dev` and Mini Engine serve.

To play it with friends, publish it with a dev key from whoever runs the Mini Engine server you publish to: `me auth`, then `me game upload`. The first upload of a new game is live at once, for everyone on that server; with `me game upload --private` (Mini Engine 0.9+) you keep it to yourself and the accounts you invite with `me game invite <id> <username>`, while anyone with the room code still joins. Later versions need `me game upload --activate` (or `me game activate`).

Without the CLI, the scaffolder is in this package:

```sh
npx -p @casb02/mini-engine-sdk create-mini-game my-quiz --template quiz --look mini-engine-ui
npx -p @casb02/mini-engine-sdk create-mini-game --list
npx -p @casb02/mini-engine-sdk create-mini-game --help
```

### Starter templates

| Template | What it is | Shows |
| --- | --- | --- |
| `stemmen` (default) | Everyone votes yes or no on one question; every screen shows the count. | The queue, a host who plays along, settings shown as text, a shared display |
| `quiz` | Multiple-choice questions on a timer, points and a final board. | Secret answers in `host_state`, `player_states`, `data.json` and own sets (a block per question with an optional picture, Mini Engine 0.8+), timers on the host, an achievement |
| `buzzer` | Who presses first after the signal? | `client.realtime` presses ranked by the engine's `ts`, a 150 ms window, false starts, the host deciding with `setState` |
| `beurten` | Take turns rolling a die; a 1 loses the turn's points. | A turn order, dice thrown by the host, players who leave, the offline skip after 30 seconds |
| `leeg` | A bare start: lobby, start, one example move and an end. | The smallest complete loop of action → referee → state |
| `quiz-regels` | The quiz, with its rules written as one definition (Mini Engine 0.10+). | [`defineGame`](#rules-as-one-definition-definegame): pure rules, `runGame` as the referee, `testGame` in the tests (the scaffold adds a copy of the SDK as `types/mini-engine.js` for them) |

Every template declares `host_modes: ["playing", "tv"]` with `playing` as the default, and contains `manifest.json`, the role pages, `assets/app.js` (views and the host's referee), `assets/logic.js` (pure rules) with `tests/logic.test.mjs`, `assets/room.js` (session, connection, room code, lobby), `assets/texts.js` (every word, Dutch or English), `assets/style.css`, `assets/icon.svg`, a README in the chosen language, `jsconfig.json` with `types/`, and `.meignore`. With `--look mini-engine-ui` the [MiniEngineUI](skills/mini-engine-ui/SKILL.md) kit is copied to `assets/ui/` and applied with the chosen theme (`kalk`, `nacht`, `vilt` or `studio`).

Scaffolder options: `--template`, `--title`, `--players 2-8`, `--modes playing,tv` (the first is the default), `--look plain|mini-engine-ui`, `--theme`, `--lang en|nl` and `--directory`. The destination must not exist and its final directory name must match the slug. Slugs use at most 48 lowercase letters, digits and single hyphens, starting with a letter. The scaffolder rejects unsafe slugs and never overwrites an existing directory.

From code, `gameFiles(slug, options)` in `bin/templates.mjs` returns every file of a new game by path; `templateList(language)` lists the templates.

## Build a game with an AI agent

The `skills/` directory contains [Agent Skills](https://agentskills.io/specification) (a `SKILL.md` with YAML frontmatter plus `references/`, `scripts/` or a `kit/`) that let a coding agent scaffold, implement, run and verify a Mini Engine game without guessing at the engine's rules:

| Skill | Use |
| --- | --- |
| [`build-mini-engine-game`](skills/build-mini-engine-game/SKILL.md) | The workflow: scaffold with `create-mini-game`, manifest and settings schema, host modes (the host plays along by default) and roles, host-runtime state (public, host-only and per-player secrets), rounds, the shared display, testing with `me dev` and then a test upload with several real seats. References cover the SDK API, manifest/settings rules (including achievements and set kinds), host-runtime recipes (including realtime buzzers and positions, and awarding achievements) and troubleshooting; `scripts/play.mjs` drives a whole room with Playwright, against `me dev` or a server. |
| [`design-mini-engine-game-ui`](skills/design-mini-engine-game-ui/SKILL.md) | Player (phone), display (TV across the room) and host (console) pages: each game's own atmosphere, touch targets, readability, self-hosted fonts, no inline scripts under the engine's CSP, reduced motion. |
| [`mini-engine-ui`](skills/mini-engine-ui/SKILL.md) | **MiniEngineUI**: the calm style of the Mini Engine demo games as a copy-in kit (stylesheet, Space Grotesk and DM Sans, host/player/display pages that fit the scaffold) with four themes (`kalk`, `nacht`, `vilt`, `studio`) and room for one signature element. The build skill asks whether you want it, and uses it when you only have an idea. |

The quickest way to install them for **Claude Code** is the CLI: `me skill install` (all projects) or `me skill install --project` (this project). Or copy them from the installed package:

```sh
mkdir -p ~/.claude/skills
cp -R node_modules/@casb02/mini-engine-sdk/skills/* ~/.claude/skills/   # all projects
mkdir -p .claude/skills
cp -R node_modules/@casb02/mini-engine-sdk/skills/* .claude/skills/     # this project only
```

Restart the agent session, then ask for example: *"Build a Mini Engine game where everyone secretly picks a number and the closest to 2/3 of the average wins; show the results on the shared screen."* The skill triggers on such requests; you can also name it (`/build-mini-engine-game` in Claude Code). It asks once whether to use MiniEngineUI; say *"use MiniEngineUI"* up front to skip the question.

**Other agents:** Codex, Gemini CLI, Copilot CLI and other agents that read the SKILL.md format also look in `~/.agents/skills/` (copy or symlink the same directories there, or into the location your agent documents). Agents without skill support can be pointed at the files directly: *"Read skills/build-mini-engine-game/SKILL.md in the Mini Engine SDK and follow it."* The skills scaffold with `me game new` or `npx -p @casb02/mini-engine-sdk create-mini-game`, test a game first with `me dev` from the Mini Engine CLI (a local stand-in for Mini Engine) and then as a test release uploaded with `me game upload`.

## Using the client

In a bundled app or a Node script, import the package:

```js
import { ApiClient, MiniEngine } from '@casb02/mini-engine-sdk';
```

For browser game packages served by the engine, import the copy the engine serves, so the client always matches that engine:

```js
import { MiniEngine, loadSession } from '/sdk/mini-engine.js';

const code = new URLSearchParams(location.search).get('room');
const session = loadSession(code, 'player');
if (!session) throw new Error('Open this page through the room launcher.');
const client = new MiniEngine(session);
client.on('snapshot', room => {
  console.log(room.status, room.players, room.public_state);
});
client.connect();
await client.waitForSnapshot();
await client.ready(true);
// After the host starts the generated vote game:
// await client.action('vote', { yes: true });
```

Do not open generated HTML with file:// or a static server: the pages need the API, room sessions, WebSockets and game asset routes. Use `me dev` on your own computer. Games run as trusted code on the server's origin, so only people with a dev key can publish. Host-private data belongs in `data.json`, loaded through the authenticated game-data API, rather than public assets. A room can play with a player's own [set](#sets) instead; the same API then returns that set.

## HTTP and accounts

```ts
import { ApiClient, MiniEngine, saveSession } from '@casb02/mini-engine-sdk';

const api = new ApiClient({ baseUrl: 'https://miniengine.nl' });
const { games } = await api.getGames();
const { token } = await api.login({ username: 'sander', password: 'your-password' });
api.accountToken = token;
const credentials = await api.createRoom({
  game_id: 'common-dice',
  name: 'Sander',
  config: { host_mode: 'hostless', display_enabled: false },
});
saveSession(credentials); // Browser sessionStorage; an explicit Storage adapter is also supported.
const client = new MiniEngine({ ...credentials, baseUrl: api.baseUrl }).connect();
await client.waitForSnapshot();
await client.ready(true);
// Once every participant is ready, a hostless participant may start:
await client.action('start');
await client.action('roll', { held: [] });
console.log(await api.stats());
```

Accounts are optional. Omitting `accountToken` creates/joins as a guest. Create/join requests use the account bearer, and so do `getGames()` and `getGame(id)` since SDK 0.7.2: with it, Mini Engine 0.9+ also returns the private games that account owns or was invited to (`private: true`, with the icon as a `data:` URL in `icon_data`, typed as `GameInfo`); an older engine ignores the header. Inside a room, `getGame(id, {room: code})` answers for anyone with the release that room plays, also for a private game. Room snapshot and game-data requests use their explicit room bearer. Register/login return `{account,token}` without storing credentials automatically. Set `api.accountToken` after login/register and choose your own persistence. Logout clears it after server success.

`ApiClient` methods: `getGames()`, `getGame(id,{room?}?)`, `createRoom(options)`, `joinRoom(code,name)`, `getRoom(code,roomToken)`, `roomInfo(code)`, `gameData(code,hostToken)`, `displayToken(code,hostToken)`, `accountConfig()`, `register({username,password,display_name,email},{turnstileToken?}?)`, `verifyEmail(token)`, `setEmail(email,{turnstileToken?}?)`, `login({username,password})`, `me()`, `stats()`, `achievements(accountToken?)`, `listSets({game_id?,kind?}?)`, `getSet(id)`, `createSet({game_id,kind,title,data})`, `updateSet(id,{title,data})`, `deleteSet(id)`, `uploadMedia(file,{contentType?}?)`, `listMedia()`, `deleteMedia(id)`, `requestMediaSpace({message?}?)`, `logout()`.

`achievements` needs Mini Engine 0.5 (see [Achievements](#achievements)); so do the set methods and `createRoom({set_id})` (see [Sets](#sets)). The media methods need Mini Engine 0.8, `requestMediaSpace` 0.8.1 (see [Images in sets](#images-in-sets)). An older engine answers the new routes with 404 and refuses `set_id` with 400. When the server asks for a robot check, `accountConfig()` returns the Cloudflare Turnstile site key; pass the widget's token to `register` or `setEmail` as `{turnstileToken}` and the SDK sends it in the `X-Turnstile-Token` header (see the [Accounts](https://docs.miniengine.nl/api/accounts.html#robotcheck) API page). Since engine v0.4 registration needs an email address; the engine mails a confirmation link (`?verify=<token>`), which `verifyEmail` confirms while signed in to that account (set `accountToken` first). `Account` includes `email` and `email_verified`. `displayToken` rotates the display credential and returns `{token}`; only share it through the room launcher's URL fragment.

The original same-origin `http(path,{token,...fetchOptions})`, `getGames()`, `createRoom(options)` and `joinRoom(code,name)` exports remain available. `getGames()` returns `{games}` and never sends an account bearer, so it lists public games only. `ApiClient({baseUrl,accountToken,fetch})` supports a separate server and custom fetch implementation; cross-origin browser requests require the server's CORS support.

Game metadata can declare `supports_late_join: false` when its rules cannot admit players after start. The optional capability defaults to true for legacy custom packages. Built-in Jeopardy disables late joining; Common Dice supports it. A room can enable `allow_late_join` only when its game supports the capability.

Since Mini Engine 0.13.2 a manifest can say what is in the box with `contents` (`ContentEntry[]` in the types, SDK 0.9.1): 1–6 items, each a `ContentKind` (`phones`, `controllers`, `cards`, `dice`, `board`, `pawns`, `tiles`, `money`, `drawing_sheet`, `timer`, each at most once) or an object `{kind, count?, label?}` with `count` an integer 1–999 and `label` 1–24 characters, such as `["board", { "kind": "dice", "count": 2 }, { "kind": "pawns", "label": "huizen en hotels" }]`. The site draws the first four in the open box on `/home/new/<id>`, with the line *In de doos: …*; without the field the box holds cards. `getGames()` and `getGame(id)` return it with every item as an object (`ContentItem`). `me dev`, `me game upload` (CLI 0.11.1+) and the server check it; an older server ignores it. Every starter template declares it. Rules and the Dutch names: the build skill's [manifest reference](skills/build-mini-engine-game/references/manifest-and-settings.md).

## WebSocket client

`new MiniEngine({code,token,baseUrl?,reconnectDelay?,requestTimeout?,WebSocket?,realtime?})` works in a browser or Node with a WebSocket implementation. Node callers must supply `baseUrl`; credentials are sent only in the first socket authentication frame. Room codes are normalized automatically. `realtime: {setInterval}` sets how often coalesced realtime values are sent (see [Realtime](#realtime)).

| Method | Behavior |
| --- | --- |
| `connect()` / `resume()` | Connect or explicitly resume a closed client; returns the client. |
| `on(type,fn)` / `once(type,fn)` | Subscribe; returns unsubscribe. `once` runs the callback once. |
| `waitForSnapshot(predicate?,{timeout?,signal?}?)` | Resolve with a matching current/future connected snapshot; timeout defaults to requestTimeout. |
| `ready(ready=true)` | Set your participant readiness in the lobby. |
| `action(name,data={}, {actionId}={})` | Send an action with a fresh action_id by default. |
| `configure({display_enabled?,allow_late_join?})` | Host lobby configuration, using latest version. Host mode is chosen on creation. |
| `setSettings(settings)` | Host settings update using latest version. |
| `setState({expected_version,public_state,host_state?,player_states?})` | Host-runtime state publishing. Server-runtime rooms reject this. |
| `lifecycle('running' / 'finished' / 'lobby')` | Host lifecycle update. |
| `award(playerId,achievementId)` | Host of a browser-host game: grant a declared achievement (Mini Engine 0.5, see [Achievements](#achievements)). |
| `realtime` | Ephemeral events and values (Mini Engine 0.5, see [Realtime](#realtime)). |
| `timers` | Room timers the server keeps: `set(id,ms,data?)` and `clear(id)` for the host, `get(id)` and `remaining(id)` for everyone (Mini Engine 0.10, see [Timers and the server clock](#timers-and-the-server-clock)). |
| `clock` | The server's clock on this device: `now()`, `remaining(deadline)`, `offset`, `rtt`, `synced` (Mini Engine 0.10). |
| `sealed` | Sealed envelopes the server keeps shut until everyone handed in: `start(id,options?)`, `reveal(id)` and `clear(id)` for the host, `submit(id,value)` for the seats it names, `get(id)`, `mine(id)` and `remaining(id)` for everyone (Mini Engine 0.11, see [Sealed envelopes](#sealed-envelopes)). |
| `attention(awake=true)` / `awake` | Let this screen rest while it waits, or wake it; `awake` says whether it is awake now (Mini Engine 0.11, see [Resting screens](#resting-screens)). |
| `request(type,payload={})` | Raw correlated request, resolves with ack. |
| `close()` | Stop automatic retries, reject outstanding requests/waiters and forget realtime values. |

Events: `snapshot` receives the projected room itself, `action` the attributed host-runtime action envelope, `status` one of `connecting/connected/reconnecting/disconnected`, `error` an Error with server code, `closed` the terminal reason, `throttled` `{dropped}` when the engine dropped realtime messages of this connection, `achievement` `{player_id,achievement}` when someone in the room earns an achievement, `timer` `{id,deadline,data}` on the host when one of the room's timers ran out (Mini Engine 0.10), `sealed` `{id,started_at,reason,data,entries,players,missing}` on the host when an envelope opened, and `attention` `{awake,by}` when this screen woke up or went to rest (Mini Engine 0.11). `client.room` holds the latest snapshot and `client.connected` becomes true only after authentication produces a snapshot. Snapshot generic parameters are `MiniEngine<PublicState,Settings,PrivateState>`.

Server-runtime mutations send a fresh projected snapshot before their success ack. An ack carries correlation, not state. Presence, readiness, timers and envelopes can change without a version increment. Subscribe to snapshots instead of assuming every snapshot has a new version. Role projections determine which private fields are present.

Since SDK 0.8 the client asks for less traffic at `auth` (`features: ['presence', 'dedupe']`). Mini Engine 0.10+ then sends a small `presence` frame (`PresenceUpdate`) when only presence or readiness changed, skips a snapshot your room already equals, and sends a `version` frame (`VersionUpdate`) when only `version` changed, for example on the display when the host updated one player's private state. The SDK merges these frames into a new `client.room` and emits `snapshot` as if a full snapshot came, so game code needs no change: `room` is always the full projection for your role, `version` included, and a phone that locks no longer costs the whole room a snapshot. An older engine ignores the field and keeps sending full snapshots. Consequences: a snapshot that would be identical to `client.room` is not sent, also not before the ack of your own command (a player action in a browser-host game, or `ready()` when you were already ready), so wait for a state with `waitForSnapshot(predicate)`, not for "the next snapshot"; and an unchanged `room` no longer fires `snapshot` again.

Treat `client.room` and everything in it as read-only. After a small frame the SDK makes a new `room` object but shares the parts that did not change with the previous one: `public_state`, `private_state`, `settings`, `config`, `you` and the `players` entries that stayed the same. Two `snapshot` events can therefore hand you the same nested objects, and a change you make in place (`room.players.sort(…)`, `reverse()`, `splice()`, assigning to `public_state`) shows up in the next `room` too. Copy first: `[...room.players].sort(…)`.

Outstanding commands reject on disconnect or timeout. Transient closures reconnect with bounded exponential backoff and fresh authentication; the SDK **never automatically replays commands**. After an uncertain result, inspect the latest snapshot. For an intentional retry of the same server-runtime action, reuse its explicit `actionId` (1–64 characters); server deduplication is scoped to actor and round and retains its last 256 ids. Host-runtime action acknowledgements confirm delivery to the host queue, not durable gameplay processing.

Before its first snapshot the engine can refuse a connection with an `error` without `request_id`. Two refusals are transient: `auth_timeout`, when `auth` arrived after the engine's five seconds (a page whose main thread was busy as the socket opened, such as a slow phone still parsing a large script), and `internal_error`. After those the client reconnects with the same backoff and emits no `error`, except once after five in a row (with that code), so a game can tell the player that connecting does not work yet, for example on a link with round trips over five seconds; it keeps trying, and a connection that gets its snapshot starts the count again. Any other refusal (`unauthorized`, `room_not_found`, …) emits `error`, sets status `disconnected` and stops retrying. Up to SDK 0.7 `auth_timeout` stopped the client too.

A client waiting out the backoff tries again at once when the page comes back into view, such as a phone that was locked. Back in view with a connection that still looks open, it sends a `ping`, which every engine acknowledges. Without an answer within three round trips as last measured on that connection (`auth` to the first snapshot, a clock ping or an earlier check), at least 4 s and at most 15 s, it closes that socket and connects again at once: after a phone was unlocked a socket can look open and be dead, and its close event can take a minute. Coming back into view never connects within the cooldown after `rate_limit`, never opens a second socket (`visibilitychange` and `pageshow` together count once), and does nothing after `close()` or a final close; the `pagehide`/`pageshow` pattern with `close()` and `resume()` keeps working.

`MiniEngineError` exposes `.code` and optional HTTP `.status`. Explicitly handle errors from returned promises. An `error` event does not consume a rejected request promise.

## Rules as one definition: defineGame

Since SDK 0.8. Game pages load the SDK the engine serves, and Mini Engine 0.10 is the first to serve SDK 0.8: a game that uses `runGame` needs a server with Mini Engine 0.10 or later. `me game upload` and `me doctor` warn when the server is older. A host-runtime game can write its rules as pure functions, `(state, move) → next state`, and leave the host loop to the SDK. The rules never touch the network, the DOM, `Math.random()` or the clock, so a unit test plays them without an engine, and the same object could later run on a server.

```js
// assets/logic.js: imports nothing at runtime, so Node loads it too.
/** @type {import('/sdk/mini-engine.js').GameDefinition<{ votes: Record<string, boolean>, open: boolean, deadline: number }>} */
export default {
  setup: ctx => ({ votes: {}, open: true, deadline: ctx.timer('close', 60_000) }),
  actions: {
    vote(state, data, ctx) {
      if (!state.open) return ctx.reject('closed');
      if (typeof data.yes !== 'boolean') return ctx.reject('bad_vote');
      state.votes[ctx.actor] = data.yes;            // change the draft, or return a new state
    },
  },
  on: { timer: (state, timer, ctx) => { state.open = false; ctx.finish(); } },
  view: {
    public: state => ({ open: state.open, count: Object.keys(state.votes).length }),   // required
    player: (state, playerId) => (playerId in state.votes ? { yes: state.votes[playerId] } : undefined),
  },
};
```

```js
// assets/app.js, on every page
import { runGame } from '/sdk/mini-engine.js';
import rules from './logic.js';
const game = runGame(client, rules, { onError: showError });
game.onReject(({ action, reason }) => showError(new Error(`${action}: ${reason}`)));
yesButton.onclick = () => game.act('vote', { yes: true }); // a player's action, or the host's own move
```

| Export | Behavior |
| --- | --- |
| `defineGame(def)` | Checks `{gameData?, setup, actions?, commands?, view, on?}` and returns it, typed (`GameDefinition<State, Settings, Data>`). `view.public` is required, so nothing is public by accident; `public: state => state` makes the whole state public. `runGame` and `testGame` call it themselves. |
| `runGame(client, def, {onError?, loadGameData?, now?})` | On the host page the referee; on other pages a thin sender. Returns `{act(name, data?), command(name, data?), submit(id, value), onReject(fn), state, privateState(), stop()}`. `state` is a frozen copy; `submit` hands in for an envelope (Mini Engine 0.11). |
| `testGame(def, {players?, hostPlayerId?, settings?, gameData?, set?, seed?, now?, strict?})` | From `@casb02/mini-engine-sdk/test` (in Node also from the package root), not from the bundle the engine serves; see below. Plays the same steps synchronously on a fake clock: `start()`, `act(seat, name, data?)`, `command(name, data?)`, `advance(ms, {away?})`, `join(player)`, `leave(seat)`, `changeSettings(settings)`, `view(seat \| null)`, `update()`, envelopes with `submit(seat, id, value)` and `reveal(id)`, plus `state`, `status`, `timers`, `awards` and `sealed`. |
| `GameRejection` | `{reason, action, details}`: what `ctx.reject(reason, details?)` throws, what `testGame` throws, and what `onReject` receives. |

- **Rules.** `setup(ctx)` returns the first state when the room runs without one. `actions[name](state, data, ctx)` handles a seat's move (`ctx.actor`), `commands[name]` a host button (players cannot send those), `on.timer`, `on.join`, `on.leave` and `on.settings` the rest. A rule gets a JSON draft: change it and return nothing, or return a new state. A refusal (`ctx.reject`) or an exception leaves the state, the generator, the timers and the effects as they were. `ctx.reject` throws: a `try`/`catch` around it in a rule swallows the refusal. `data` is always an object (anything else arrives as `{}`; data nested more than 64 levels is refused as `invalid_data`); check every field.
- **Bugs.** A rule that throws refuses the move as `error`; a hook (`on.*`) that throws is rolled back; a `setup` that throws ends the game like `ctx.reject` there. Each goes to `onError` once per step, and the game goes on: seats, settings and the due timer are settled anyway, so a broken hook does not run again for the same event.
- **ctx.** `actor`, `players`, `hostPlayerId`, `settings`, `gameData` (what `def.gameData(raw, {set})` made of data.json or the room's set; loaded once), `set`, `now`, `random()` and `shuffle(list)` (sfc32, seeded with `crypto.getRandomValues` at setup and stored in `host_state`), `reject(reason, details?)`, `timer(id, ms, data?)` (returns the due time) and `clearTimer(id)`, `seal(id, options?)` and `reveal(id)` (a sealed envelope, settled in `on.sealed`; Mini Engine 0.11), `award(playerId, achievementId)` and `finish()`. `ctx.now` is the host's clock when the step runs, so a timer step can be late; in `testGame` a timer step runs at the timer's own due time, and `advance(ms, {away: true})` plays a host that was away (the clock jumps first, then the overdue timers fire).
- **Views.** `view.public(state, ctx)` becomes `public_state`, `view.player(state, playerId, ctx)` becomes `player_states[playerId]` for each seat in the room (`undefined`: nothing). A view must handle every state, also right after a seat left (the state may still name a player `ctx.players` no longer has). One that throws does not stop the game: that layer keeps what was published before, and `onError` hears it once; `testGame` computes every view after every step, so a test finds it first. `host_state` belongs to the runtime: `{me: 1, state, rng, seq, token, seats, settings, timers, effects}`, plus `sealed` while the game waits for an envelope, the whole state included, so a state counts about twice against the 64 KiB limit. Nesting too: the engine takes 64 levels per layer, and `host_state` keeps a state one level down, a timer's data three and the `data` of `ctx.seal` four. So a state nests at most 63 levels, timer data 61, envelope data 60 and a view 64. Deeper is a bug in the rule (a `RangeError`; `ctx.seal` throws a `TypeError`), never a write the engine refuses.
- **The host loop.** Actions, the host's own moves, commands, timers and snapshot syncs run one at a time in one queue, each on the latest snapshot. After `version_conflict`, `invalid_request` (a seat left between reading and writing) or an unsure write (`disconnected`, `not_connected`, `request_timeout`, `closed`), the step waits for a newer snapshot and runs again on it, at most three times. Every write carries its own `token`; when one of a step's writes turns out to have landed after all, that write counts and none is applied twice. A reloaded host page continues from `host_state`, also when `runGame` starts after the first snapshot; overdue timers fire at once.
- **Effects.** `award` and `finish` are stored in `host_state` with the step that made them and run after it is published, and again after a lost connection or a host reload while the room is still `running`. An award twice is harmless: the engine answers `already_earned` and tells the room only once. Guests are skipped; `not_eligible` and `rate_limit` are quiet.
- **What the host tab does not do.** Timers run on the host page with `setTimeout`: while that tab is closed, reloading or held in the background by the browser, they wait (a countdown on the phones keeps running), and the overdue ones fire when it is back. Actions that were queued in a host tab that reloads are lost; players send them again. Stopping the referee (`stop()`) ends writes and effects.
- **Refusals.** The host sends `{action, reason, details}` on the realtime channel `me:reject` to that player only, within the engine's 2 KiB per message (`reason` cut to 64 characters, `details` dropped when too large); `game.onReject` there accepts it only from the host. Like all realtime it can be lost; the state is the truth. Bugs and failed publishes go to `onError` (the player hears `error` or `failed`).
- **Where `testGame` lives.** Since SDK 0.9 it is not in `dist/mini-engine.js`, the bundle the engine serves to every page at `/sdk/mini-engine.js`, but in the test entry `dist/mini-engine-test.js`: `import { testGame } from '@casb02/mini-engine-sdk/test'`. That entry imports `./mini-engine.js` and re-exports all of it, so it shares one runtime with it (one `GameRejection`, one `defineGame`). In Node, `import { testGame } from '@casb02/mini-engine-sdk'` keeps working: the package root's `node` condition is the test entry. Browser code and bundlers get the root without it. A game from the `quiz-regels` template has both files in `types/` and imports `../types/mini-engine-test.js` in its tests.
- **Determinism.** Keys are sorted on every step, so a rule sees the same order before and after a reload. `testGame` (with `strict`, the default) makes `Math.random()`, `Date.now()`, `Date()`, `new Date()` without arguments and `performance.now()` throw inside rules and views, and checks that every published state is JSON within 64 KiB.

## Realtime

Needs Mini Engine 0.5. `client.realtime` carries fast, short-lived messages next to the room state: buzzers, reactions, sound cues, positions, cursors. Nothing is stored, versioned or put in a snapshot, and the SDK never queues or replays it.

```js
// Events: fire and forget.
client.realtime.emit('buzz', { question: 3 }, { to: 'host' }); // false when not connected
const off = client.realtime.on('buzz', (data, from, ts, channel) => {
  console.log(from.player_id, ts); // from and ts are set by the server
});

// Values: the latest value per sender and key wins; late joiners get the current values.
client.realtime.set('kart', { x: 12, y: 40 }); // null deletes the key
client.realtime.onValue('kart', (value, from, ts, key) => draw(from.player_id, value));
client.realtime.value(playerId, 'kart'); // or 'host', 'display' or a from object
client.realtime.reset(); // host only: clear every value in the room
client.on('throttled', ({ dropped }) => console.warn(`${dropped} realtime messages dropped`));
```

| Member | Behavior |
| --- | --- |
| `emit(channel,data=null,{to?,echo?}?)` | Send an event. Returns `false` when not connected: the event is dropped, not queued. `to` is `'all'` (default), `'host'`, `'players'`, `'display'` or an array of at most 16 player ids. The sender does not receive its own event unless `echo: true`. |
| `on(channel,fn)` | `fn(data, from, ts, channel)`; `'*'` listens to every channel. Returns an unsubscribe function. |
| `set(key,value)` | Set this connection's value for a key; `null` deletes it. Coalesced per key and sent at most every 33 ms (`new MiniEngine({…, realtime: {setInterval: 50}})` changes that). Your own value is visible locally at once. Does nothing while not connected. |
| `value(from,key)` | The latest value of a key from a sender: `'host'`, `'display'`, a player id or a `from` object. `undefined` when there is none. |
| `onValue(key,fn)` | `fn(value, from, ts, key)`; `'*'` listens to every key. `value` is `null` when the key was deleted, also when its player left or the host reset the values. Your own `set()` fires your own handlers right away, with your device's clock as `ts`; compare `from.player_id` with your own id to skip them. |
| `reset()` | Host only: clear every value in the room; every `onValue` handler gets `null` for each key. Values the host sets after calling it are kept. Other roles get a `forbidden` error event. |

`from` is `{role, player_id}` and `ts` is the time the engine received the message, in milliseconds since the Unix epoch. The engine sets both; clients cannot. Because `ts` is arrival time, network latency counts: every phone is judged on one clock, but a slow connection arrives later. Every role may emit and set (host, players and display); values are kept per sender, so nobody can overwrite another sender's values. Event and value handlers that throw are logged and do not stop the others.

Limits:

- Channel and key names are 1–64 of `A–Z a–z 0–9 _ . : -`; `data` and `value` are any JSON up to 2 KiB serialized. An invalid message produces an `error` event with code `invalid_request`; the socket stays open.
- Each connection may send 60 realtime messages per second, with bursts up to 120, separate from the command budget. Messages over the budget are dropped silently; the `throttled` event reports how many, at most once per 5 seconds. The socket is never closed for realtime traffic.
- Values: at most 64 keys per sender and 256 KiB per room. A `set` over either cap is dropped for everyone else (your own local copy still shows it) and reported through `throttled` too.

Loss and ordering:

- Realtime may lose messages under load: a slow receiver skips realtime frames and keeps its state up to date. Since Mini Engine 0.11 it then gets the current values again (`onValue` hears every key); lost events stay lost. There is no ordering relative to snapshots and acks. When order matters, as with buzzers, sort by `ts` instead of arrival.
- Never let a realtime message be the only record of something that counts. Decide on the host (or the server), then publish the outcome in the room state.
- Values survive reconnects: after the first snapshot of a new connection the engine sends the current values, and `onValue` handlers fire for what changed in the meantime. Values set while disconnected are not sent later. A player's values disappear when they leave or are removed; all values disappear when the room closes or expires or the engine restarts. `close()` forgets the local copy.

## Resting screens

Needs Mini Engine 0.11; an older engine and room page ignore it. In a turn game most phones wait most of the time. `client.attention(false)` lets this screen rest until the game needs it again, and `client.attention()` wakes it.

```js
// A turn game: every phone that waits for someone else rests; its own turn wakes it.
client.on('snapshot', room => {
  const me = room.you.player_id;
  // Only a seat rests. A screen without one (the TV in a `tv` room, the display) stays awake.
  if (me) client.attention(room.status !== 'running' || room.public_state.turn === me);
});
// Stop your own animations and render loops while the screen rests, and let go of your own wake lock.
client.on('attention', ({ awake }) => (awake ? board.start() : board.stop()));
```

| Who | While the screen rests |
| --- | --- |
| Room page | Dims the game with a quiet screen ("Even rust.") and lets a player's phone lock: it releases the screen wake lock and stops its silent video. A tap looks along: the game shows again and realtime comes back (`attention` event with `by: 'player'`), but the screen is not held on; the look ends when the page goes out of view. When the game wakes the screen, the page lights up, holds the screen on again and, when it is in view, vibrates briefly where the browser allows it. A host page and the display keep the screen on and only dim. |
| Server | Sends this connection no realtime meant for the whole room: no `rt.value`, no `rt.reset`, no `rt.event` to `'all'` or `'players'`. Snapshots, `presence` and `version` frames, `timer.fired`, achievements, events addressed to this seat (`to: [id]`, `'host'`, `'display'`) and its own `echo: true` events keep coming, so the game sees its turn. On waking it sends the current `rt.values` before its ack; value frames those already hold are skipped, events addressed to this seat that were still underway still arrive. A rest asked within 250 ms of waking up begins when that time is up, so `rt.values` comes at most four times a second. |
| SDK | Tells every new connection again (a phone that locked and reconnects). On waking it first sends your waiting `realtime.set()` values, so `realtime.value()` is current at once and `onValue` hears every key again with its current value. While resting, `realtime.value()` keeps what it had. The `attention` event says `awake: false` only once the engine confirmed the rest: against an older engine nothing dims and the event never comes. |

- `attention(awake = true)` acts only on a change, so a game can call it on every snapshot. While the player looks along, `attention(false)` again does nothing; the next change of what the game wants does.
- `client.awake` is `true` unless the game let the screen rest, the engine confirmed it and the player is not looking along. `client.close()` wakes the screen, so a closed client leaves no dimmed page behind.
- A page that keeps its own wake lock (for `me dev` or servers before 0.6.1, as the scaffold does) must release it while `client.awake` is false and ask again on the `attention` event, or the phone never locks.
- Nobody else sees that a screen rests: it is not in `players` or any snapshot. A phone that really locks and loses its connection shows `connected: false`, as before.
- The host is the referee of a browser game: its connection keeps every frame, also after `attention(false)`. On the creator's phone (`playing`) the page dims, but the screen stays on, so the referee stays connected.
- A phone whose screen went off does not wake up by itself (that would need Web Push): the player sees the turn when they unlock it. Back in view, the client checks its connection and reconnects at once when it died (see [WebSocket client](#websocket-client)); every new connection hears the rest again, once.

## Timers and the server clock

Needs Mini Engine 0.10. The server keeps the deadlines, so a countdown runs the same on every phone and the TV, and it does not stop when the host tab stalls, sleeps or reloads. The host sets a timer; the snapshot carries its deadline in server time; when it runs out the server marks it `fired` and tells the host.

```js
// Host, inside the queue: put the time on the question first, then open it. A host that drops out in
// between leaves a timer for a question that is not open, which its data makes harmless.
await client.timers.set('answer', 20_000, { question: 3 }); // the same id replaces the timer
await publish(room, { ...game, phase: 'answering', question: 3 });

// Host: time is up. Right after the snapshot that shows fired: true; once per client, confirmed by the SDK.
client.on('timer', ({ id, data }) => enqueue(() => closeQuestion(id, data)));

// Everyone: count down on the server clock, never on Date.now().
const timer = client.room?.timers?.answer;      // { deadline, data, fired }
const left = client.timers.remaining('answer'); // ms, 0 once it ran out, undefined without that timer
const same = timer && client.clock.remaining(timer.deadline);
```

| Member | Behavior |
| --- | --- |
| `timers.set(id,ms,data=null)` | Host of a browser-host game: (re)arm a timer that runs out `ms` after the engine receives this. Resolves with the ack, after the snapshot that shows it. `ms` is rounded; 1 s to 7 days. |
| `timers.clear(id)` | Host: remove a timer, running or fired. An unknown id still acks. |
| `timers.get(id)` | The timer in `client.room.timers`, or `undefined`. |
| `timers.remaining(id)` | ms left by `client.clock`; 0 once it ran out; `undefined` when the room has no such timer. |
| `clock.now()` | Server time in ms since the Unix epoch, estimated on this device. `Date.now()` until the first measurement. A correction of the device clock under a second does not move it; a bigger jump (such as a device that slept) follows the device clock until the next measurement, which comes right away. |
| `clock.remaining(deadline)` | ms until a server time such as `timer.deadline`; never below 0. |
| `clock.offset` / `clock.rtt` / `clock.synced` | Server minus device clock in ms; the round trip of the measurement in use (`null` before the first); whether one arrived. |

- **The snapshot is the source.** `room.timers` lists every timer by id, for every role, as `{deadline, data, fired}`; a room without timers has no `timers` field. A fired timer stays, with `fired: true`, until the host clears or replaces it or a new lobby starts.
- **At least once, once per client.** The engine sends `timer.fired` when a timer runs out and again after the first snapshot of every new host connection until the host confirms it, so a frozen tab, a half-open connection, a replaced session or an engine restart cannot lose it. The SDK confirms it by itself (`timer.ack`) right after the `timer` event and passes each one (per id and deadline) on once per client (one `MiniEngine`, normally one page). After a reload it can come again: make the step idempotent by phase like every host step, and let the host also move on when a snapshot shows `fired: true` in a phase that still waits for it. When a reloaded host sees an open question without a timer for it, it sets the timer again.
- **Tag a timer with `data`.** Put the question or turn it belongs to in `data` (at most 256 bytes of JSON, public to every role) and check it against your state when it fires and when you draw the countdown, so a timer from an earlier question never closes the current one.
- **Limits.** Only the host of a browser-host game sets timers; players, the display and server-runtime rooms get `forbidden`. Ids are 1–64 of `A–Z a–z 0–9 _ . : -`. At most 16 timers per room, fired ones included; when the room is full, a new id pushes out the confirmed fired timer that ran out first (never one the host did not confirm), otherwise the command fails with `timer_limit`. Timers count toward the normal command budget; the engine's HTTP routes for timers allow 60 per minute per address.
- **Rounds and restarts.** `lifecycle('lobby')` clears every timer; `running` and `finished` keep them. `realtime.reset()` does not touch them. Deadlines survive an engine restart; one that ran out while the engine was down fires right after loading. A running timer keeps its room alive, but at most 72 hours after the room's last activity: the room expires twelve hours after its last activity or after the deadline of its last timer, whichever is later, and never more than 72 hours after its last activity. A command or a connected page counts as activity, so a turn of up to three days works while every phone is locked.
- **Versions.** Timers never change `room.version`, so they never conflict with `setState`. Do not drop snapshots whose version did not change.

The clock measures nothing until a game uses it: reading `client.clock` in any way, or a snapshot with a timer, starts it. It then sends five pings right after each connection and one every 30 seconds. Each ping's ack carries the server time `ts`; the offset is `ts − (sent + rtt / 2)`, and the measurement with the lowest round trip of the last eight on that connection wins. Its error is at most `clock.rtt / 2`: typically 5–50 ms on wifi or 4G, under a millisecond on the same computer. The offset is kept against the device's monotonic clock, so a small correction of the device clock does not move `clock.now()`. When the wall clock and the monotonic clock drift more than a second apart since the best measurement, one of them jumped, most often because the device slept: `clock.now()` then follows the wall clock and the clock measures again right away, as it also does when the page becomes visible again (`visibilitychange`, `pageshow`). A new measurement that cannot be true together with the best one starts the window over, and a ping slower than five seconds does not count. Clock pings are not pending commands and never produce `error` events. Against an engine before 0.10 the acks have no `ts`: then `clock.synced` stays `false` and `clock.now()` is `Date.now()`.

## Sealed envelopes

Needs Mini Engine 0.11. Secret answers that everyone hands in at once (bluffs, votes, guesses) cannot go through actions when the host plays along: actions reach the host page, and with `host_mode: 'playing'` that page belongs to a player. A sealed envelope does not pass the host. The host starts it, every seat it names hands in straight to the server, and until it opens every role, the host included, sees only who handed in. It opens when the last seat hands in, when its deadline passes on the server clock, or when the host opens it.

```js
// Host: start the round. Without players every seat takes part, the host's own seat included.
await client.sealed.start('bluf', { ms: 60_000, data: { round: 2 } });
// Every seat, the host's own too: hand in. Until it opens you may replace it (not with once: true).
await client.sealed.submit('bluf', 'Een giraf met hoogtevrees');
// Everyone: who is done, and your own.
const envelope = client.sealed.get('bluf');   // { status, players, submitted, deadline, reveal, once, data, key, started_at, revealed_at, reason, mine?, entries? }
client.sealed.mine('bluf');
// Host: it opened. Right after the snapshot that holds the entries; once per client, confirmed by the SDK.
client.on('sealed', ({ id, entries, missing, reason }) => enqueue(() => showAnswers(id, entries)));
```

With `runGame` the rule asks for it and a hook gets the result: `ctx.seal('bluf', { ms: 60_000 })` in a rule, `game.submit('bluf', text)` on the pages, and `on: { sealed(state, { id, entries, missing, reason }, ctx) { … } }`. `ctx.reveal(id)` opens it early from a rule or command. `runGame` starts the envelope after the step is published, with a `key`, so a start that is repeated after a reload changes nothing; it runs `on.sealed` once from the snapshot, also when the host page reloaded in between, and clears the envelope once that write landed. A start the engine refuses for good reaches `onError` and `on.sealed` with `reason: 'failed'`; one whose seats all left first opens with nothing. `testGame` keeps envelopes as the engine does: `test.submit(seat, id, value)`, `test.reveal(id)`, `test.sealed`, deadlines in `advance`.

| Member | Behavior |
| --- | --- |
| `sealed.start(id,{players?,ms?,data?,reveal?,once?,key?,max_bytes?}?)` | Host: start envelope `id`; again with the same id empties it. `players`: the seats that hand in, default every seat now. `ms`: open by itself on the server clock (1 s to 7 days). `reveal`: `'host'` (default, only the host gets the submissions) or `'all'` (every role at once). `once`: no replacing. `max_bytes`: a smaller share per seat (1–8192). `key`: the same id and key again changes nothing. |
| `sealed.submit(id,value)` | A seat the envelope names: any JSON but `null`, at most `max_bytes` (the seat's own share) and 64 levels deep. The last one opens it. Every attempt counts against the 20, refused ones too. |
| `sealed.reveal(id)` / `sealed.clear(id)` | Host: open it now, with what is in it / remove it. Both still ack for an envelope that is open or unknown. The engine never drops an open envelope by itself: clear what the game handled. |
| `sealed.get(id)` / `sealed.mine(id)` / `sealed.remaining(id)` | The envelope in `client.room.sealed`; your own submission; ms to its deadline by `client.clock`. |

- **Who sees what.** Every role sees `players`, `submitted`, `deadline`, `status` and `data` (public: no secrets); a seat that handed in sees its own `mine`. `entries`, every submission by seat, only once it is open: for the host, and with `reveal: 'all'` for every role. With `reveal: 'host'` the host publishes what the game shows, such as the answers shuffled and without names. After opening the host has the authors too: a host who plays along can see them in the devtools, so for a game where that matters also offer `tv`.
- **Clear what you handled.** The engine keeps an open envelope, with every submission, until the host clears it (`sealed.clear(id)`). With `reveal: 'all'` its `entries` travel with every projection to every phone until then, so clear it as soon as the game has published what it needs from it. `runGame` does that by itself for the envelopes it started.
- **At least once, once per client.** Like `timer.fired`: the engine sends `sealed.revealed` after the snapshot that shows the envelope open and again at every host connection until the SDK confirmed it (`sealed.ack`); the SDK passes each on once per client. The snapshot is the source: handle `sealed` and a snapshot with `status: 'revealed'` with one idempotent step.
- **Leaving and joining.** A seat that leaves while it is sealed drops out, with its submission; when everyone left handed in, it opens (`reason: 'complete'`). A late joiner is not in an envelope that already runs.
- **Limits.** All submissions of a room share 64 KiB, but every seat gets its own share at the start (`max_bytes` in the snapshot: 8192, or less when other envelopes hold the rest; an envelope holds its shares, sealed or open, until it is cleared), so nobody fills the room for the others and neither a refusal nor a share says anything about them. With 8 or more seats the default 8192 lets one sealed envelope hold the whole room: for two at once ask less, such as `max_bytes: 2048` and `max_bytes: 64`; a submission over it is `sealed_too_large`, a start with less than 64 bytes per seat left too. At most 8 envelopes per room (`sealed_limit`), and **the engine never drops an open one by itself: clear what the game handled** (`runGame` does that itself). Submissions and `data` nest at most 64 levels; at most 20 attempts per seat per envelope (`rate_limit`). Errors: `sealed_not_found`, `sealed_closed`, `sealed_submitted`, `forbidden` (not the host, not a named seat, the display, a server runtime, also for the ack). Envelopes never change the version, survive an engine restart and are cleared by `lifecycle('lobby')`. A client that names no `features` sees *that* someone replaced a submission (it gets a snapshot for every change); the SDK names `dedupe`, so it gets nothing.
- **Show what the host did.** When a host who plays along opens an envelope early (`reason: 'host'`), starts it again or removes players, show it on every screen.

## Achievements

Needs Mini Engine 0.5. A game declares achievements in its manifest; players with an account earn them, and they stay on that account.

```json
"achievements": [
  { "id": "winnaar", "title": "Winnaar", "description": "Win een show met je team." },
  { "id": "foutloos", "title": "Foutloos", "description": "Geef minstens drie goede antwoorden in één show, zonder fout." }
]
```

`Manifest.achievements` is optional: at most 50 per game, `id` matches `^[a-z0-9][a-z0-9_-]{0,47}$` and is unique, `title` has 1–60 characters and `description` 1–160. `me dev`, `me game upload` and the server check them, and `api.getGames()` lists them.

Built-in server games (Common Dice, Jeopardy) award their own achievements at the end of a round, with `source: 'server'`. In a browser-host game the host awards them:

```js
await client.award(player.id, 'winnaar'); // also acks when the player already had it
client.on('achievement', ({ player_id, achievement }) => {
  celebrate(player_id, achievement.title); // every connection in the room receives this
});
const { achievements } = await api.achievements(); // the signed-in account, newest first
```

`client.award(playerId, achievementId)` sends the `award` command; `POST /api/v1/rooms/{code}/achievements` with the host token and `{player_id, achievement_id}` does the same over HTTP and answers `{player_id, achievement, already_earned}`.

Trust rules: the engine checks every award from a browser-host game.

- Only the host of a browser-host room awards; a server-runtime room answers `forbidden`.
- The room is `running` or `finished` (`game_not_running` otherwise).
- The player has a seat in the room (`player_not_found` otherwise) and plays with an account (`not_eligible` for a guest). A moderator and the display have no seat and never earn achievements; since 0.5.1 a host who plays along has a seat (`Snapshot.host_player_id`) and earns them like any player. The engine takes the account from its own seat record, never from the client.
- The achievement is declared in the release the room is pinned to (`achievement_unknown`). A new achievement works in rooms created after its release is active.
- The room was created by someone who was logged in, and the receiving account is not that creator's own account (`not_eligible`): no awards to yourself. Since 0.5.1 the host's own seat is the exception, and since 0.5.2 so is any seat in a `tv` room (the TV is a device, not a player); another seat with the host's account in a moderator room is still refused.
- At most 30 awards per room per minute (`rate_limit`).
- Awarding an achievement a second time changes nothing and still acks. Title and description are stored at the moment of the award, so they survive later releases.

Game code runs in the host's browser, so the engine cannot verify why a browser-host game gave an award. Those awards are stored with `source: 'game'`, and the account page shows them in a separate group, "Toegekend door eigen spellen". Statistics stay server-only.

The `achievement` event reaches every connection in the room the first time a player earns an achievement: `{player_id, achievement: {id, title, description}}`. It is not versioned or part of a snapshot and, like realtime, can be lost under load.

`api.achievements(accountToken?)` reads `GET /api/v1/accounts/achievements` with the given token or the client's `accountToken`: newest first, each `{game_id, game_title, id, title, description, source, awarded_at}`. `game_title` is `null` when the engine no longer knows the game; `awarded_at` is in seconds since the Unix epoch.

## Sets

Needs Mini Engine 0.5. A game can let players save their own content on their account, such as their own Jeopardy board, and pick it when they create a room.

```json
"set_kinds": [{
  "id": "board",
  "title": "Vragenbord",
  "description": "Eén tot zes categorieën met elk vijf vragen.",
  "schema": {
    "type": "object",
    "additionalProperties": false,
    "required": ["categories"],
    "properties": {
      "categories": {
        "type": "array", "minItems": 1, "maxItems": 6,
        "items": {
          "type": "object",
          "additionalProperties": false,
          "required": ["title", "clues"],
          "properties": {
            "title": { "type": "string", "minLength": 1, "maxLength": 40 },
            "clues": {
              "type": "array", "minItems": 5, "maxItems": 5,
              "items": {
                "type": "object",
                "additionalProperties": false,
                "required": ["question", "answer"],
                "properties": {
                  "question": { "type": "string", "minLength": 1, "maxLength": 240 },
                  "answer": { "type": "string", "minLength": 1, "maxLength": 240 }
                }
              }
            }
          }
        }
      }
    }
  }
}]
```

`Manifest.set_kinds` is optional: at most 4 kinds per game, `id` follows the achievement id rules, `title` has 1–60 characters and `description` 1–160. `schema` uses the set schema dialect, a small part of JSON Schema (typed as `SetSchema`):

| `type` | Allowed keys |
| --- | --- |
| `object` | `properties` (required), `required` (unique names of its own properties), `additionalProperties: false` (required) |
| `array` | `items` (required), `minItems`, `maxItems` |
| `string` | `minLength`, `maxLength` (in characters), `enum` (at most 256 unique strings, each within the length bounds); or only `format: "image"` (engine 0.8+, see [Images in sets](#images-in-sets)) |
| `integer`, `number` | `minimum`, `maximum` |
| `boolean` | none |

Every node may also have a `title` and a `description`. Counts are whole numbers of 0 or more, and a minimum is never above its maximum. Anything else, such as `$ref`, `pattern`, `default` or a `null` type, makes `me dev`, `me game upload` and the server refuse the game. A schema is at most 8 levels deep and has at most 256 nodes. A property that is not `required` may be left out, but not set to `null`. When data does not fit, the error names the place, for example `categories[0].clues[2].question: gebruik 1–240 tekens.` `settings_schema` keeps its own, flat rules.

Saving sets uses the account token; a confirmed email address is not needed.

```ts
interface Board { categories: { title: string; clues: { question: string; answer: string }[] }[] }

api.accountToken = token;
const created = await api.createSet<Board>({ game_id: 'jeopardy', kind: 'board', title: 'Filmavond', data: board });
const { sets } = await api.listSets({ game_id: 'jeopardy', kind: 'board' });
const saved = await api.getSet<Board>(created.id);
await api.updateSet(saved.id, { title: 'Filmavond met Pim', data: saved.data });
```

| Method | Route | Notes |
| --- | --- | --- |
| `listSets({game_id?,kind?}?)` | `GET /api/v1/accounts/sets` | `{sets}` without content: `{id, game_id, kind, title, size, created_at, updated_at}`, most recently changed first. |
| `getSet(id)` | `GET /api/v1/accounts/sets/{id}` | The set with its `data`. Another account's set answers 404 `set_not_found`. |
| `createSet({game_id,kind,title,data})` | `POST /api/v1/accounts/sets` | The kind must be declared by the game's active release; the data must match its schema and the game's own checks (Jeopardy: unique category titles). |
| `updateSet(id,{title,data})` | `PUT /api/v1/accounts/sets/{id}` | Replaces title and content, checked again; game and kind never change. Rooms that already use the set keep their copy. |
| `deleteSet(id)` | `DELETE /api/v1/accounts/sets/{id}` | Resolves to `null`. |

Limits: a title has 1–80 characters, `data` is at most 64 KiB serialized (413 `set_too_large`), an account keeps at most 50 sets (409 `quota_sets`), and one address makes at most 30 set changes per minute. `size` is in bytes; times are seconds since the Unix epoch. `createSet` and `updateSet` accept any JSON-shaped type, interfaces included (`JsonCompatible<T>`); functions, dates, maps and `undefined` are type errors.

To play with a set, pass its id when you create the room:

```ts
const credentials = await api.createRoom({ game_id: 'jeopardy', set_id: saved.id }); // with api.accountToken set
```

- `CreateRoomOptions.set_id` needs the account token (401 `unauthorized` for a guest). The set must belong to that account (404 `set_not_found`) and to the same game, and its kind must be declared in the release the room is pinned to; the content is checked again. If the game gets a new release at that very moment, the engine answers 409 `release_changed`: try again.
- The room keeps its own copy. Editing or deleting the saved set later does not change a running room.
- `Snapshot.set` is `{id, kind, title}` for every role, or `null` without a set, so a lobby or display can show "Bord: Filmavond". The content is never part of a snapshot.
- The set replaces the game's `data.json` for that room. A built-in game plays with it; in a browser-host game the host reads it with `api.gameData(code, hostToken)`, which returns the set's `data` instead of `data.json`. Give `data.json` the shape of your set kind, or check `room.set?.kind`, so one code path reads both.

### Images in sets

Needs Mini Engine 0.8. A string field with `"format": "image"` holds a picture, such as a photo with a quiz question. It takes no `minLength`, `maxLength` or `enum`; leave it out of `required` to make it optional (an empty string is not an image).

```json
"properties": {
  "question": { "type": "string", "minLength": 1, "maxLength": 240, "title": "Vraag" },
  "image": { "type": "string", "format": "image", "title": "Afbeelding" }
}
```

- In a saved set the value is `/media/<id>`: an image the same account uploaded. The set editor at `/home/sets` uploads it for the player; from code, `uploadMedia` returns it as `media.url`.
- In the game's own `data.json` the value is a file in the package under `assets/`, such as `assets/vragen/1.png` (relative, no `..`), so a game can ship default pictures.
- Show it with a plain `<img src>`: `/media/…` is on the engine's own origin, so the game CSP (`img-src 'self'`) allows it. An `assets/…` path is relative to the package root: resolve it from your own module, for example `new URL(value.slice('assets/'.length), import.meta.url).href` in `assets/app.js`.

```ts
const { media, used_bytes, limit_bytes } = await api.uploadMedia(file); // a File from <input type="file">, with api.accountToken set
const data = { questions: [{ question: 'Wie is dit?', image: media.url }] };
```

| Method | Route | Notes |
| --- | --- | --- |
| `uploadMedia(file,{contentType?}?)` | `POST /api/v1/accounts/media` | `file` is a `Blob`, `ArrayBuffer` or `Uint8Array`, sent as the raw request body with `contentType`, else the Blob's type. Resolves to `{media, used_bytes, limit_bytes}`. |
| `listMedia()` | `GET /api/v1/accounts/media` | `{media, used_bytes, limit_bytes, request}`, newest first. `request` is the account's latest request for space or `null` (engine 0.8.1+). |
| `requestMediaSpace({message?}?)` | `POST /api/v1/accounts/media/requests` | Asks the admins for space, with an optional note of at most 500 characters (else 400 `invalid_request`). Resolves to `{request}`. Once per 7 days: sooner is 429 `media_request_wait`; a new request replaces one that is still pending. Needs Mini Engine 0.8.1; an older engine answers 404. |
| `deleteMedia(id)` | `DELETE /api/v1/accounts/media/{id}` | Resolves to `null`. 409 `media_in_use` while one of the account's sets uses it; 404 `media_not_found`, also for another account's image. |

`MediaItem` is `{id, url, content_type, width, height, size, created_at}`; `url` is `/media/<id>` and is public (the 32-hex id is unguessable), so guests in a room can load it. `MediaRequest` is `{id, status, message, requested_at, next_request_at, decided_at, granted_mb}`: `status` is `pending`, `granted` or `rejected`, times are seconds since 1970, `next_request_at` is when the account may ask again and `granted_mb` the space granted in MiB (`decided_at` and `granted_mb` are `null` until decided).

| Limit | Value |
| --- | --- |
| Upload | PNG, JPEG, WebP or GIF (first frame), detected from the bytes; at most 10 MiB (413 `media_too_large`). Anything else, such as SVG or HEIC: 415 `media_unsupported`. Undecodable or over 40 million pixels: 400 `media_invalid`. |
| Stored image | Re-encoded as JPEG, or PNG when it has transparency, without metadata (EXIF, GPS), upright, longest side at most 1920 px (never enlarged), at most 1 MiB. |
| Per account | `limit_bytes`, which depends on the account since engine 0.8.1 and may be 0: unless an admin chose an amount, an admin has 1 GiB, an account with a working dev key 250 MiB and everyone else nothing. Admins can give any whole number of MiB from 0 to 1048576. An upload beyond it: 409 `quota_media`. Lowering the space keeps the images already stored (and the sets using them); only new uploads are refused. Ask for more with `requestMediaSpace`. |
| Per set | At most 100 distinct images and 50 MiB together (409 `quota_set_media` on `createSet`/`updateSet`). |
| Unused images | An image that none of the account's sets uses and that is older than 24 hours is deleted at the account's next upload or set save: save the set within a day of uploading. |
| Uploads | 60 per minute per address (429 `rate_limit`). |

## Releasing

Bump `version` in `package.json`, merge, then tag: `git tag v0.9.1 && git push origin v0.9.1`. The [publish workflow](.github/workflows/publish.yml) runs the full check and publishes the tag to GitHub Packages with the repository's own `GITHUB_TOKEN`; the tag must match the package version.

## Sessions and distribution

`sessionKey(code,role)`, `saveSession(credentials,storage?)`, `loadSession(code,role,storage?)`, `removeSession(code,role,storage?)` retain the existing `mini-engine:CODE:ROLE` sessionStorage format. Storage helpers never put secrets into URL query strings. The room launcher consumes display credentials from the URL fragment before loading the game iframe.

`dist/mini-engine.js` is one bundled ES module; it has no runtime package dependencies. Its declarations are the committed file `types/mini-engine.d.ts` (see [TypeScript types](#typescript-types)). Mini Engine and `me dev` serve a pinned copy at `/sdk/mini-engine.js` (declarations at `/sdk/mini-engine.d.ts`); game packages import that copy. `dist/mini-engine-test.js` (declarations `types/mini-engine-test.d.ts`) is the test entry with `testGame`: it imports `./mini-engine.js`, is never served by Mini Engine, and `me dev` serves it at `/sdk/mini-engine-test.js` only so a game can refresh its copy in `types/`.

```sh
npm run check         # Types up to date, build, strict typed consumer, transport/API/CLI tests
npm run test:package  # Pack, install without scripts, import and run installed CLI
```

## TypeScript types

The whole public API is described by one self-contained declaration file, [`types/mini-engine.d.ts`](types/mini-engine.d.ts): no imports, no other files needed. It is generated from `src/` by `npm run build` (`scripts/build-types.mjs` type-checks the sources, stitches tsc's per-module declarations into one module and compiles the result on its own) and committed, so it is readable on GitHub without a build. `npm run check` starts with `npm run types:check`, which regenerates it in memory and fails when the committed file is stale; after changing `src/`, run `npm run build` and commit `types/mini-engine.d.ts` with your change. Do not edit it by hand.

Where the types are picked up:

- **npm/tarball consumers:** `package.json` `types` and `exports["."].types` point at `types/mini-engine.d.ts`, so `import { MiniEngine } from '@casb02/mini-engine-sdk'` is typed in TypeScript and in JavaScript editors. `exports["./test"]`, and `exports["."].node` for Node resolution, point at `types/mini-engine-test.d.ts`: the same, plus `testGame`.
- **Scaffolded games:** `create-mini-game` writes `jsconfig.json` and a copy of the declarations in `types/mini-engine.d.ts`. Game code keeps importing the rooted browser path `/sdk/mini-engine.js`; TypeScript applies `compilerOptions.paths` to that specifier and resolves it to the game's own `types/mini-engine.d.ts`. `checkJs` and `strict` are on, so VS Code and other TypeScript-based editors give completion and underline wrong SDK calls in plain JavaScript without a build step or an import map. The generated `assets/app.js` declares its state and settings shapes with JSDoc (`@typedef`, `@type {MiniEngine<PublicState, Settings>}`) and passes the check, as do `assets/logic.js`, `assets/room.js` and `assets/texts.js`. From a terminal: `npx -p typescript tsc -p jsconfig.json` inside the game directory. Only `assets/` is served, so `jsconfig.json` and `types/` never reach browsers; the scaffold also lists them in `.meignore`.

CI runs those checks on Node 22 and 24. Publishing only happens from a version tag (see [Releasing](#releasing)).

`npm run test:engine` is an optional integration check for the maintainers of Mini Engine itself: it needs the private engine repository. Skip it; `npm run check` and `npm run test:package` are what CI and releases rely on. To check a generated game end to end, play it with `me dev` and the build skill's `scripts/play.mjs`.
