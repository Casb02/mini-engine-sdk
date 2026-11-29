import test from 'node:test';
import assert from 'node:assert/strict';
import { GameRejection, MiniEngine, defineGame, runGame } from '../dist/mini-engine.js';
import * as browser from '../dist/mini-engine.js';
import * as forTests from '../dist/mini-engine-test.js';
import { readFile } from 'node:fs/promises';
import { testGame } from '../dist/mini-engine-test.js';

test('testGame lives in the test entry, not in the bundle the engine serves to every page', async () => {
  assert.equal('testGame' in browser, false);
  assert.doesNotMatch(await readFile(new URL('../dist/mini-engine.js', import.meta.url), 'utf8'), /function testGame|Rules are deterministic/);
  assert.equal(typeof forTests.testGame, 'function');
  // The test entry re-exports the bundle itself, so both share one runtime: one GameRejection, one defineGame.
  assert.equal(forTests.GameRejection, GameRejection);
  assert.equal(forTests.defineGame, defineGame);
  assert.equal(forTests.MiniEngine, MiniEngine);
  assert.match(await readFile(new URL('../dist/mini-engine-test.js', import.meta.url), 'utf8'), /from "\.\/mini-engine\.js"/);
  // No helpers as exports of the bundle: only the core that needs this runtime, frozen, under a name that says it is internal.
  for (const helper of ['openedEnvelope', 'gameInternals', 'json', 'freeze']) assert.equal(helper in browser, false, helper);
  assert.deepEqual(Object.keys(browser.__internals), ['play', 'project']);
  assert.ok(Object.isFrozen(browser.__internals));
  let rejection;
  try { testGame({ setup: ctx => ctx.reject('nope'), view: { public: state => state } }).start(); } catch (error) { rejection = error; }
  assert.ok(rejection instanceof GameRejection, 'a refusal from testGame is the GameRejection of the bundle');
});

// A small vote with a secret, a timer and every hook, used by most tests below.
const vote = {
  setup: ctx => ({ phase: 'open', round: 1, votes: {}, order: ctx.shuffle(ctx.players.map(player => player.id)), deadline: ctx.timer('close', 1000), log: [] }),
  actions: {
    vote(state, data, ctx) {
      if (state.phase !== 'open') ctx.reject('closed');
      if (typeof data.yes !== 'boolean') ctx.reject('bad_vote', { got: data.yes ?? null });
      if (Object.hasOwn(state.votes, ctx.actor)) ctx.reject('already_voted');
      state.votes[ctx.actor] = data.yes;
      if (ctx.players.every(player => Object.hasOwn(state.votes, player.id))) close(state, ctx);
    },
    roll: (state, _data, ctx) => ({ ...state, roll: Math.floor(ctx.random() * 6) + 1 }),
  },
  commands: {
    reveal: (state, _data, ctx) => close(state, ctx),
  },
  view: {
    public: state => ({ phase: state.phase, round: state.round, voted: Object.keys(state.votes), result: state.phase === 'closed' ? state.votes : null, deadline: state.deadline, roll: state.roll ?? null }),
    player: (state, id) => (Object.hasOwn(state.votes, id) ? { yes: state.votes[id] } : undefined),
  },
  on: {
    timer(state, timer, ctx) { if (timer.id === 'close') close(state, ctx); state.log.push(`timer:${timer.id}@${ctx.now}`); },
    join(state, ctx) { state.log.push(`join:${ctx.actor}`); },
    leave(state, ctx) { state.log.push(`leave:${ctx.actor}`); delete state.votes[ctx.actor]; },
    settings(state, ctx) { state.log.push(`settings:${JSON.stringify(ctx.settings)}`); },
  },
};
function close(state, ctx) {
  state.phase = 'closed';
  ctx.clearTimer('close');
  const yes = Object.values(state.votes).filter(Boolean).length;
  if (yes > 0 && yes === ctx.players.length) for (const player of ctx.players) ctx.award(player.id, 'unanimous');
  ctx.finish();
}
/** Everything public: for tests where the split does not matter. */
const all = { public: state => state };
/** As the engine's json_depth: arrays and objects in one another, a scalar is 0. The engine refuses a layer deeper than 64. */
const depthOf = value => (value !== null && typeof value === 'object' ? 1 + Math.max(0, ...Object.values(value).map(depthOf)) : 0);
const nested = depth => Array.from({ length: depth }).reduce(inner => [inner], 1);

test('defineGame checks the shape and names the mistake', () => {
  assert.equal(defineGame(vote), vote);
  assert.throws(() => defineGame({}), /setup\(ctx\) is missing/);
  assert.throws(() => defineGame({ setup() {} }), /view\.public\(state\) is missing; .*public: state => state/, 'nothing is public by accident');
  assert.throws(() => defineGame({ setup() {}, view: { player() {} } }), /view\.public\(state\) is missing/);
  assert.throws(() => defineGame({ setup() {}, view: all, action: {} }), /unknown field "action"/);
  assert.throws(() => defineGame({ setup() {}, view: all, actions: { 'no spaces': () => {} } }), /actions\.no spaces/);
  assert.throws(() => defineGame({ setup() {}, view: all, actions: { vote: 1 } }), /actions\.vote must be a function/);
  assert.throws(() => defineGame({ setup() {}, view: all, on: { joined() {} } }), /on\.joined: use join, leave, settings, timer/);
  assert.throws(() => defineGame({ setup() {}, view: { ...all, host() {} } }), /view\.host: use public, player/);
});

test('testGame plays moves, refuses bad ones and shows each seat only its own secret', () => {
  const game = testGame(vote, { players: ['dani', 'sander', 'pim'] });
  assert.equal(game.status, 'lobby');
  const first = game.start();
  assert.equal(first.phase, 'open');
  assert.deepEqual([...first.order].sort(), ['dani', 'pim', 'sander']);
  game.act('dani', 'vote', { yes: true });
  assert.throws(() => game.act('dani', 'vote', { yes: false }), { name: 'GameRejection', reason: 'already_voted', action: 'vote' });
  assert.throws(() => game.act('sander', 'vote', { yes: 'ja' }), error => error instanceof GameRejection && error.details.got === 'ja');
  assert.throws(() => game.act('kees', 'vote', { yes: true }), { reason: 'not_a_player' });
  assert.throws(() => game.act('sander', 'dance'), { reason: 'unknown_action' });
  assert.throws(() => game.act('sander', 'toString'), { reason: 'unknown_action' });
  assert.deepEqual(game.view('dani'), { public_state: { phase: 'open', round: 1, voted: ['dani'], result: null, deadline: 1000, roll: null }, private_state: { yes: true } });
  assert.equal(game.view('sander').private_state, null);
  assert.equal('private_state' in game.view(null), false, 'the shared screen has no private state');
  assert.doesNotMatch(JSON.stringify(game.view('sander')), /"yes":true/);
  const update = game.update();
  assert.equal(update.host_state.me, 1);
  assert.deepEqual(update.host_state.state.votes, { dani: true });
  assert.deepEqual(Object.keys(update.player_states), ['dani']);
});

test('a refused move changes nothing, and rules never see the stored state itself', () => {
  const game = testGame(vote, { players: ['dani', 'sander'] });
  game.start();
  const before = JSON.stringify(game.update());
  assert.throws(() => game.act('dani', 'vote', { yes: 3 }));
  assert.equal(JSON.stringify(game.update()), before);
  const state = game.state;
  game.act('dani', 'vote', { yes: false });
  assert.deepEqual(state.votes, {}, 'the old state object was not changed');
});

test('the seeded generator gives the same game for the same seed and keeps going after each draw', () => {
  const rolls = seed => {
    const game = testGame(vote, { players: ['a', 'b', 'c', 'd'], seed });
    const order = game.start().order.join();
    return [order, ...Array.from({ length: 6 }, () => game.act('a', 'roll').roll)].join(' ');
  };
  assert.equal(rolls(7), rolls(7));
  assert.notEqual(rolls(7), rolls(8));
  assert.match(rolls('feest'), /^[a-d,]+( [1-6]){6}$/);
});

test('strict tests refuse the clocks, Math.random and state that is not JSON', () => {
  const start = setup => testGame({ setup, view: all }).start();
  assert.throws(() => start(() => ({ n: Math.random() })), /use ctx\.random\(\)/);
  assert.doesNotThrow(() => testGame({ setup: () => ({ n: Math.random() }), view: all }, { strict: false }).start());
  assert.throws(() => start(() => ({ at: Date.now() })), /use ctx\.now instead of Date\.now\(\)/);
  assert.throws(() => start(() => ({ at: new Date().getTime() })), /use ctx\.now instead of new Date\(\)/);
  assert.throws(() => start(() => ({ at: Date() })), /use ctx\.now instead of Date\(\)/);
  assert.throws(() => start(() => ({ at: performance.now() })), /use ctx\.now instead of performance\.now\(\)/);
  assert.equal(start(() => ({ year: new Date(0).getUTCFullYear(), utc: Date.UTC(2026, 0, 1) })).year, 1970, 'a date from a given time is fine');
  assert.equal(typeof Date.now(), 'number', 'the clocks are back after the step');
  assert.equal(typeof performance.now(), 'number');
  assert.throws(() => start(() => ({ when: new Date(0) })), /state\.when is Date/);
  assert.throws(() => start(() => ({ list: [1, undefined] })), /state\.list\[1\] is undefined/);
  assert.throws(() => start(() => ({ n: NaN })), /state\.n is NaN/);
  assert.throws(() => start(() => ({ big: 'x'.repeat(70000) })), /bytes; the engine allows 65536/);
  assert.deepEqual(start(() => ({ b: 1, a: { d: 1, c: undefined } })), { a: { d: 1 }, b: 1 });
});

test('a state, its views and timer data nest exactly as deep as the engine takes them', () => {
  // The engine takes every layer up to 64 levels; host_state holds the state one level down, and a timer's data three.
  const deep = {
    setup: ctx => { ctx.timer('t', 1000, nested(61)); return { deep: nested(62) }; },
    actions: { nest: (_state, data) => ({ deep: nested(data.levels - 1) }), timer: (_state, data, ctx) => { ctx.timer('t', 1000, nested(data.levels)); } },
    view: { public: () => nested(64), player: () => nested(64) },
  };
  const tooDeep = (what, levels) => new RegExp(`^RangeError: ${what}\\S* nests more than ${levels} levels deep\\.$`);
  for (const strict of [true, false]) {
    const game = testGame(deep, { strict });
    assert.equal(depthOf(game.start()), 63, 'the deepest state');
    const { public_state, host_state, player_states } = game.update();
    assert.deepEqual([host_state, public_state, player_states.p1].map(depthOf), [64, 64, 64], 'the deepest layers the engine takes');
    assert.throws(() => game.act('p1', 'nest', { levels: 64 }), tooDeep('state\\.deep', 63), 'one more the engine refuses');
    assert.equal(depthOf(game.state), 63, 'and it is not kept');
    assert.throws(() => game.act('p1', 'timer', { levels: 62 }), tooDeep('timer t', 61));
    assert.throws(() => testGame({ ...deep, setup: () => ({ deep: nested(63) }) }, { strict }).start(), tooDeep('state\\.deep', 63));
    assert.throws(() => testGame({ ...deep, view: { public: () => nested(65) } }, { strict }).start(), tooDeep('public view', 64));
    assert.throws(() => testGame({ ...deep, view: { public: () => ({}), player: () => nested(65) } }, { strict }).start(), tooDeep('view of p1', 64));
  }
});

test('action data: __proto__ stays a plain key, and data that nests too deep is refused as invalid_data', () => {
  const game = testGame({ ...vote, actions: { ...vote.actions, keep: (state, data) => { state.kept = data; } } }, { players: ['a', 'b'] });
  game.start();
  assert.throws(() => game.act('a', 'vote', JSON.parse('{"__proto__":{"yes":true}}')), { reason: 'bad_vote' }, 'no yes through the prototype');
  game.act('a', 'keep', JSON.parse('{"__proto__":{"polluted":true}}'));
  assert.equal(({}).polluted, undefined);
  assert.deepEqual(Object.keys(game.state.kept), ['__proto__']);
  let deep = 1;
  for (let i = 0; i < 100; i++) deep = [deep];
  assert.throws(() => game.act('b', 'vote', { yes: true, deep }), { reason: 'invalid_data', action: 'vote' });
});

test('timers fire in order at their own time, and a new round can restart them', () => {
  const game = testGame(vote, { players: ['dani', 'sander'], now: 5000 });
  assert.equal(game.start().deadline, 6000);
  assert.deepEqual(game.timers, { close: { at: 6000, data: null } });
  game.advance(999);
  assert.equal(game.state.phase, 'open');
  game.advance(1);
  assert.equal(game.state.phase, 'closed');
  assert.deepEqual(game.state.log, ['timer:close@6000']);
  assert.equal(game.status, 'finished');
  assert.throws(() => game.act('dani', 'vote', { yes: true }), { reason: 'not_running' });

  const chain = testGame({
    setup: ctx => ({ ticks: [], a: ctx.timer('a', 300, 'A'), b: ctx.timer('b', 100, 'B') }),
    view: all,
    on: { timer(state, timer, ctx) { state.ticks.push(`${timer.data}${ctx.now}`); if (timer.id === 'b' && state.ticks.length < 3) ctx.timer('b', 100, 'B'); } },
  });
  chain.start();
  chain.advance(1000);
  assert.deepEqual(chain.state.ticks, ['B100', 'B200', 'A300', 'B300']);
  assert.equal(chain.now, 1000);

  // A host page that was away for a minute: the clock jumps, then the overdue timer fires late, as with runGame.
  const away = testGame(vote, { players: ['dani'], now: 5000 });
  away.start();
  away.advance(60_000, { away: true });
  assert.deepEqual(away.state.log, ['timer:close@65000']);
});

test('joins, leaves and settings run their hooks before the next move', () => {
  const game = testGame(vote, { players: ['dani', 'sander'], settings: { rounds: 3 } });
  game.start();
  game.act('sander', 'vote', { yes: true });
  game.leave('sander');
  game.join({ id: 'pim', name: 'Pim', account_id: 'acc-pim' });
  game.changeSettings({ rounds: 5 });
  assert.deepEqual(game.state.log, ['leave:sander', 'join:pim', 'settings:{"rounds":5}']);
  assert.deepEqual(game.state.votes, {});
  assert.deepEqual(game.players.map(player => player.id), ['dani', 'pim']);
});

// Review S1/S2: a hook that throws is rolled back and reported once; the game goes on.
const buggy = {
  setup: ctx => ({ picks: {}, owner: ctx.players[0].id, n: 0, deadline: ctx.timer('t', 10) }),
  actions: { pick(state, _data, ctx) { state.picks[ctx.actor] = 1; state.n += 1; } },
  view: all,
  on: {
    leave(state, ctx) { if (ctx.actor === state.owner) state.owner = ctx.players.find(player => player.id === 'nobody').id; },
    timer() { throw new Error('timer bug'); },
  },
};
test('testGame: a hook that throws reports once, and the seat, settings and timer are settled anyway', () => {
  const game = testGame(buggy, { players: ['dani', 'sander'] });
  game.start();
  assert.throws(() => game.leave('dani'), TypeError);
  assert.equal(game.act('sander', 'pick').n, 1, 'the next move works');
  assert.equal(game.state.owner, 'dani', 'the hook was rolled back');
  assert.throws(() => game.advance(10), /timer bug/);
  assert.deepEqual(game.timers, {}, 'the timer is gone, so it does not fire again');
  assert.equal(game.act('sander', 'pick').n, 2);
  const rule = testGame({ ...buggy, actions: { pick() { throw new RangeError('rule bug'); } } });
  rule.start();
  assert.throws(() => rule.act('p1', 'pick'), RangeError, 'a test sees the rule’s own exception');
});

test('commands come from the host page only, and effects wait for a published step', () => {
  const game = testGame(vote, { players: ['dani', 'sander'], hostPlayerId: 'dani' });
  game.start();
  assert.throws(() => game.act('sander', 'reveal'), { reason: 'unknown_action' }, 'players cannot send commands');
  game.act('dani', 'vote', { yes: true });
  game.act('sander', 'vote', { yes: true });
  assert.equal(game.status, 'finished');
  assert.deepEqual(game.awards, [{ player_id: 'dani', achievement_id: 'unanimous' }, { player_id: 'sander', achievement_id: 'unanimous' }]);
  const early = testGame(vote, { players: ['dani'] });
  early.start();
  early.command('reveal');
  assert.equal(early.state.phase, 'closed');
  assert.deepEqual(early.awards, []);
});

test('gameData is checked once and reaches setup, rules and views', () => {
  const quiz = {
    gameData(raw, { set }) {
      if (!Array.isArray(raw?.questions)) throw new Error('no questions');
      return { questions: raw.questions, from: set?.title ?? 'data.json' };
    },
    setup: ctx => ({ index: 0, picked: ctx.shuffle(ctx.gameData.questions.map((_, i) => i)) }),
    view: { public: (state, ctx) => ({ question: ctx.gameData.questions[state.picked[state.index]], from: ctx.gameData.from }) },
  };
  assert.throws(() => testGame(quiz), /no questions/);
  const set = { id: 's1', kind: 'questions', title: 'Mijn set' };
  const game = testGame(quiz, { gameData: { questions: ['a?', 'b?'] }, set });
  game.start();
  assert.equal(game.view(null).public_state.from, 'Mijn set');
  assert.ok(['a?', 'b?'].includes(game.view(null).public_state.question));
  assert.equal(Object.isFrozen(set), false, 'the caller’s own objects are not frozen');
  const refused = testGame({ setup: ctx => ctx.reject('no_questions'), view: all });
  assert.throws(() => refused.start(), { reason: 'no_questions', action: 'setup' });
  assert.equal(refused.status, 'finished');
});

// ---- runGame against a stand-in for the engine's socket ----

class Socket {
  static last = null;
  readyState = 0;
  sent = [];
  constructor(url) { this.url = url; Socket.last = this; }
  send(raw) { const frame = JSON.parse(raw); this.sent.push(frame); queueMicrotask(() => this.engine?.(frame, this)); }
  open() { this.readyState = 1; this.onopen?.(); }
  receive(value) { if (this.readyState === 1) this.onmessage?.({ data: JSON.stringify(value) }); }
  close() { if (this.readyState === 3) return; this.readyState = 3; this.onclose?.(); }
}
const tick = (ms = 0) => new Promise(resolve => setTimeout(resolve, ms));
const players = (...ids) => ids.map(id => ({ id, name: id, connected: true, ready: true, account_id: id === 'guest' ? null : `acc-${id}` }));

/**
 * One room and its host connection, close to the engine: a snapshot after `auth`, the version and seat checks,
 * the snapshot before the ack. `onSetState(frame, {n, state, snapshot})` returns 'apply' (default), 'conflict'
 * (someone else wrote first), 'silent' (stored, the ack never comes) or 'drop' (stored, then the connection drops).
 * `onLifecycle` may return 'drop'. Every reconnect is a new socket on the same room.
 */
function engine(room, { onSetState = () => 'apply', onLifecycle = () => 'apply', clientOptions = {} } = {}) {
  const state = { room: { code: 'ABCDEF', status: 'running', version: 4, round_id: 'r1', settings: {}, public_state: {}, host_state: null, player_states: {}, host_player_id: null, host_connected: true, config: { host_mode: 'tv' }, set: null, you: { role: 'host', player_id: null }, ...room } };
  const log = [];
  const sockets = [];
  const current = () => sockets.at(-1);
  const snapshot = (socket = current()) => socket?.receive({ type: 'snapshot', room: structuredClone(state.room) });
  let writes = 0;
  const handle = (frame, socket) => {
    if (socket !== current() || socket.readyState !== 1) return; // a closed connection's frames are never handled
    const ack = () => socket.receive({ type: 'ack', request_id: frame.request_id });
    const fail = code => socket.receive({ type: 'error', request_id: frame.request_id, error: { code, message: code } });
    if (frame.type === 'auth') { snapshot(socket); socket.receive({ type: 'rt.values', values: [] }); return; }
    if (frame.type === 'set_state') {
      const n = ++writes;
      const decide = onSetState(frame, { n, state, snapshot });
      if (decide === 'conflict') { state.room.version += 1; snapshot(); log.push(`write ${n}: conflict`); return fail('version_conflict'); }
      if (frame.expected_version !== state.room.version) { log.push(`write ${n}: version_conflict`); return fail('version_conflict'); }
      if (Object.keys(frame.player_states ?? {}).some(id => !state.room.players.some(player => player.id === id))) { log.push(`write ${n}: invalid_request`); return fail('invalid_request'); }
      if ([frame.public_state, frame.host_state ?? null, ...Object.values(frame.player_states ?? {})].some(layer => depthOf(layer) > 64)) { log.push(`write ${n}: too deep`); return fail('invalid_request'); }
      Object.assign(state.room, { public_state: frame.public_state, host_state: frame.host_state ?? null, player_states: frame.player_states ?? {}, version: state.room.version + 1 });
      log.push(`write ${n}: stored`);
      if (decide === 'drop') return socket.close();
      snapshot();
      if (decide !== 'silent') ack();
      return;
    }
    if (frame.type === 'lifecycle') {
      if (onLifecycle(frame) === 'drop') return socket.close();
      Object.assign(state.room, { status: frame.status, version: state.room.version + 1 });
      log.push(`lifecycle ${frame.status}`);
      snapshot();
      return ack();
    }
    if (frame.type === 'award') { log.push(`award ${frame.player_id} ${frame.achievement_id}`); return ack(); }
    if (frame.type === 'rt.emit') log.push(`refuse ${frame.to} ${frame.data.reason}`);
  };
  class EngineSocket extends Socket {
    constructor(url) { super(url); this.engine = handle; sockets.push(this); queueMicrotask(() => this.open()); }
  }
  const client = new MiniEngine({ code: 'ABCDEF', token: 'host-secret', WebSocket: EngineSocket, baseUrl: 'https://party.test', reconnectDelay: 5, ...clientOptions });
  return {
    client, state, log, snapshot, socket: current,
    sent: () => sockets.flatMap(socket => socket.sent),
    writes: () => sockets.flatMap(socket => socket.sent).filter(frame => frame.type === 'set_state'),
    action: (player_id, name, data, request_id = '1') => current()?.receive({ type: 'action', player_id, name, data, request_id }),
    presence: () => { state.room.players = state.room.players.map(player => ({ ...player })); snapshot(); },
  };
}

test('runGame on the host: setup on start, actions published with expected_version, refusals sent to that player', async () => {
  const room = engine({ players: players('dani', 'sander') });
  const game = runGame(room.client, vote, { onError: error => assert.fail(error) });
  room.client.connect();
  await tick(5);
  assert.equal(room.writes().length, 1);
  assert.equal(room.writes()[0].expected_version, 4);
  assert.equal(room.writes()[0].public_state.phase, 'open');
  assert.equal(room.writes()[0].host_state.me, 1);
  assert.equal(game.state.phase, 'open');

  room.action('dani', 'vote', { yes: true });
  room.action('dani', 'vote', { yes: false });
  room.action('sander', 'vote', 'nonsense');
  await tick(5);
  assert.equal(room.writes().length, 2, 'only the valid vote is published');
  assert.equal(room.writes()[1].expected_version, 5);
  assert.deepEqual(room.writes()[1].player_states, { dani: { yes: true } });
  assert.deepEqual(room.sent().filter(frame => frame.type === 'rt.emit'), [
    { type: 'rt.emit', channel: 'me:reject', data: { action: 'vote', reason: 'already_voted', details: null }, to: ['dani'] },
    { type: 'rt.emit', channel: 'me:reject', data: { action: 'vote', reason: 'bad_vote', details: { got: null } }, to: ['sander'] },
  ]);
  game.stop();
  room.client.close();
});

test('runGame publishes the deepest state, views and timer data the engine takes, and never one level more', async () => {
  const errors = [];
  const room = engine({ players: players('dani') });
  const game = runGame(room.client, {
    setup: ctx => { ctx.timer('t', 60_000, nested(61)); return { deep: nested(62), view: 64 }; },
    actions: {
      nest: (state, data) => ({ ...state, deep: nested(data.levels - 1) }),
      timer: (_state, data, ctx) => { ctx.timer('t', 60_000, nested(data.levels)); },
      view: (state, data) => { state.view = data.levels; },
    },
    view: { public: state => nested(state.view), player: state => nested(state.view) },
  }, { onError: error => errors.push(error.message) });
  room.client.connect();
  await tick(5);
  const [first] = room.writes();
  assert.deepEqual([first.host_state, first.public_state, first.player_states.dani].map(depthOf), [64, 64, 64]);
  room.action('dani', 'nest', { levels: 64 }, '2');
  room.action('dani', 'timer', { levels: 62 }, '3');
  room.action('dani', 'view', { levels: 65 }, '4');
  await tick(10);
  assert.equal(room.log.filter(entry => entry.endsWith('too deep')).length, 0, 'the engine refused nothing');
  for (const pattern of [/^state\.deep\S* nests more than 63/, /^timer t\S* nests more than 61/, /^public view\S* nests more than 64/, /^view of dani\S* nests more than 64/]) {
    assert.ok(errors.some(message => pattern.test(message)), String(pattern));
  }
  assert.equal(game.state.view, 65, 'the step itself goes on; the views keep what was published');
  assert.deepEqual(room.writes().at(-1).public_state, nested(64));
  game.stop();
  room.client.close();
});

test('runGame retries a version conflict on the newer state, without bothering onError', async () => {
  const room = engine({ players: players('dani', 'guest') }, { onSetState: (_frame, { n, state }) => (n === 1 ? (state.room.settings = { changed: true }, 'conflict') : 'apply') });
  const errors = [];
  const game = runGame(room.client, vote, { onError: error => errors.push(error) });
  room.client.connect();
  await tick(5);
  assert.deepEqual(room.writes().map(write => write.expected_version), [4, 5], 'the second try uses the version that won');
  assert.deepEqual(room.writes()[1].host_state.settings, { changed: true });
  assert.deepEqual(errors, []);
  game.stop();
  room.client.close();
});

test('the setup write does not use up the tries of the step that needed it', async () => {
  // The first write (setup) and the next three of the action conflict; the fourth retry of the action lands.
  const room = engine({ players: players('dani', 'sander') }, { onSetState: (_frame, { n }) => ([1, 3, 4, 5].includes(n) ? 'conflict' : 'apply') });
  const game = runGame(room.client, vote);
  room.client.connect();
  room.client.once('snapshot', () => room.action('dani', 'vote', { yes: true }));
  await tick(20);
  assert.deepEqual(room.log.filter(line => line.startsWith('write')), ['write 1: conflict', 'write 2: stored', 'write 3: conflict', 'write 4: conflict', 'write 5: conflict', 'write 6: stored']);
  assert.deepEqual(room.state.room.host_state.state.votes, { dani: true });
  game.stop();
  room.client.close();
});

test('effects run after the step is published, in the rule’s order, awards only for accounts', async () => {
  const room = engine({ players: players('dani', 'guest') });
  const game = runGame(room.client, vote);
  room.client.connect();
  await tick(5);
  room.action('dani', 'vote', { yes: true });
  room.action('guest', 'vote', { yes: true });
  await tick(10);
  assert.deepEqual(room.log.filter(line => !line.startsWith('write')), ['award dani unanimous', 'lifecycle finished']);
  assert.equal(room.state.room.status, 'finished');
  game.stop();
  room.client.close();
});

test('a reloaded host continues from host_state: no new setup, and overdue timers fire', async () => {
  const first = testGame(vote, { players: ['dani', 'sander'], now: 1000 });
  first.start();
  const update = first.update();
  const room = engine({ players: players('dani', 'sander'), ...update });
  const game = runGame(room.client, vote, { now: () => 5000 });
  room.client.connect();
  await tick(10);
  assert.equal(room.writes().length, 1, 'only the overdue close timer is published');
  assert.equal(room.writes()[0].public_state.phase, 'closed');
  assert.deepEqual(room.writes()[0].host_state.state.order, update.host_state.state.order);
  assert.deepEqual(room.writes()[0].host_state.state.log, ['timer:close@5000']);
  game.stop();
  room.client.close();
});

// Review S3: the page connects first and starts the referee after the first snapshot.
test('runGame started after the first snapshot settles at once: setup, and overdue timers', async () => {
  const def = { setup: ctx => ({ open: true, deadline: ctx.timer('close', 50) }), view: all, on: { timer: state => { state.open = false; } } };
  const fresh = engine({ players: players('dani') });
  fresh.client.connect();
  await fresh.client.waitForSnapshot();
  const game = runGame(fresh.client, def);
  await tick(10);
  assert.equal(fresh.writes().length, 1, 'setup ran without waiting for another snapshot');
  game.stop();
  fresh.client.close();

  const before = testGame(def, { players: ['dani'], now: 1000 });
  before.start();
  const reloaded = engine({ players: players('dani'), ...before.update() });
  reloaded.client.connect();
  await reloaded.client.waitForSnapshot();
  const again = runGame(reloaded.client, def);
  await tick(10);
  assert.equal(reloaded.state.room.host_state.state.open, false, 'the timer that was due long ago fired');
  again.stop();
  reloaded.client.close();
});

test('timers run on the host clock and a leave is settled in the next write', async () => {
  const short = { ...vote, setup: ctx => ({ ...vote.setup(ctx), deadline: ctx.timer('close', 30) }) };
  const room = engine({ players: players('dani', 'sander') });
  const game = runGame(room.client, short);
  room.client.connect();
  await tick(5);
  room.state.room.players = players('dani');
  room.snapshot();
  await tick(5);
  assert.deepEqual(room.writes().at(-1).host_state.state.log, ['leave:sander']);
  assert.equal(room.writes().at(-1).public_state.phase, 'open');
  await tick(60);
  assert.equal(room.writes().at(-1).public_state.phase, 'closed');
  game.stop();
  room.client.close();
});

test('runGame: a hook that throws is reported once and rolled back; the game goes on', async () => {
  const room = engine({ players: players('dani', 'sander') });
  const errors = [];
  const game = runGame(room.client, buggy, { onError: error => errors.push(error.message) });
  room.client.connect();
  await tick(30);
  room.action('sander', 'pick', {});
  await tick(5);
  room.state.room.players = players('sander'); // dani, the owner, leaves: on.leave throws
  room.snapshot();
  await tick(5);
  for (let i = 0; i < 3; i++) { room.action('sander', 'pick', {}); await tick(5); }
  assert.equal(room.state.room.host_state.state.n, 4, 'every pick counts');
  assert.deepEqual(room.state.room.host_state.seats, ['sander']);
  assert.deepEqual(room.state.room.host_state.timers, {}, 'the timer whose hook threw is not fired again');
  assert.deepEqual(errors, ['timer bug', "Cannot read properties of undefined (reading 'id')"]);
  assert.equal(room.log.filter(line => line.startsWith('refuse')).length, 0);
  game.stop();
  room.client.close();
});

test('a rule that throws refuses the move as error and reports the bug', async () => {
  const room = engine({ players: players('dani') });
  const errors = [];
  const game = runGame(room.client, { ...vote, actions: { boom() { throw new RangeError('rule bug'); } } }, { onError: error => errors.push(error.message) });
  room.client.connect();
  await tick(5);
  room.action('dani', 'boom', {});
  await tick(5);
  assert.deepEqual(errors, ['rule bug']);
  assert.deepEqual(room.log.filter(line => line.startsWith('refuse')), ['refuse dani error']);
  game.stop();
  room.client.close();
});

test('runGame tries again when a player left between reading and writing', async () => {
  const room = engine({ players: players('dani', 'sander') }, {
    onSetState: (_frame, { n, state, snapshot }) => {
      if (n === 2) { state.room.players = players('dani'); snapshot(); } // sander leaves just before the write lands
      return 'apply';
    },
  });
  const errors = [];
  const game = runGame(room.client, vote, { onError: error => errors.push(error.message) });
  room.client.connect();
  await tick(5);
  room.action('sander', 'vote', { yes: true });
  await tick(10);
  assert.equal(room.writes().length, 3);
  assert.deepEqual(room.writes()[1].player_states, { sander: { yes: true } }, 'the refused write');
  assert.deepEqual(room.writes()[2].player_states, {}, 'the retry no longer names sander');
  assert.deepEqual(room.writes()[2].host_state.state.log, ['leave:sander']);
  assert.deepEqual(errors, []);
  game.stop();
  room.client.close();
});

// Review S4: an unsure write that lands late is never applied a second time.
test('a slow write that lands after its timeout is recognised by its token, not applied twice', async () => {
  const room = { code: 'ABCDEF', status: 'running', version: 4, round_id: 'r1', settings: {}, public_state: {}, host_state: null, player_states: {}, host_player_id: null, players: players('dani', 'sander'), config: { host_mode: 'tv' }, set: null, you: { role: 'host', player_id: null } };
  const log = [];
  let chain = Promise.resolve();
  let slow = false;
  class Ordered extends Socket {
    // One connection's frames are handled in order, as by the engine.
    constructor(url) { super(url); this.engine = frame => { chain = chain.then(() => this.handle(frame)); }; queueMicrotask(() => this.open()); }
    snapshot() { this.receive({ type: 'snapshot', room: structuredClone(room) }); }
    async handle(frame) {
      if (frame.type === 'auth') return this.snapshot();
      if (frame.type !== 'set_state') return;
      if (slow) {
        slow = false;
        setTimeout(() => this.snapshot(), 30); // a presence snapshot made before the slow write lands
        await tick(60);                       // the write waits; the host's request times out at 20 ms
      }
      if (frame.expected_version !== room.version) { log.push('conflict'); return this.receive({ type: 'error', request_id: frame.request_id, error: { code: 'version_conflict', message: 'x' } }); }
      Object.assign(room, { public_state: frame.public_state, host_state: frame.host_state, player_states: frame.player_states ?? {}, version: room.version + 1 });
      log.push(`stored rolls=${frame.host_state.state.rolls}`);
      this.snapshot();
      this.receive({ type: 'ack', request_id: frame.request_id });
    }
  }
  let clock = 1000;
  const def = { setup: () => ({ rolls: 0, last: 0 }), view: all, actions: { roll(state, _data, ctx) { state.rolls += 1; state.last = ctx.now; } } };
  const client = new MiniEngine({ code: 'ABCDEF', token: 'h', WebSocket: Ordered, baseUrl: 'https://party.test', requestTimeout: 20 });
  const errors = [];
  const game = runGame(client, def, { onError: error => errors.push(error.code ?? error.message), now: () => (clock += 7) });
  client.connect();
  await tick(10);
  slow = true;
  Socket.last.receive({ type: 'action', player_id: 'dani', name: 'roll', data: {}, request_id: '1' });
  await tick(200);
  assert.deepEqual(log, ['stored rolls=0', 'stored rolls=1', 'conflict']);
  assert.equal(room.host_state.state.rolls, 1, 'one roll was sent, one counted');
  assert.deepEqual(errors, []);
  game.stop();
  client.close();
});

// Review S5: finish and award survive a lost connection, a pagehide and a reload.
const ending = { setup: () => ({ done: false }), view: all, actions: { end(state, _data, ctx) { state.done = true; ctx.award(ctx.actor, 'winner'); ctx.finish(); } } };
test('effects survive a connection that drops right after the write landed', async () => {
  const room = engine({ players: players('dani') }, { onSetState: (_frame, { n }) => (n === 2 ? 'drop' : 'apply') });
  const errors = [];
  const game = runGame(room.client, ending, { onError: error => errors.push(error.code) });
  room.client.connect();
  await tick(10);
  room.action('dani', 'end', {});
  await tick(60);
  assert.deepEqual(room.log, ['write 1: stored', 'write 2: stored', 'award dani winner', 'lifecycle finished']);
  assert.deepEqual(errors, []);
  game.stop();
  room.client.close();
});

test('effects survive a pagehide during the write (closed) and run after pageshow', async () => {
  const room = engine({ players: players('dani') }, { onSetState: (_frame, { n }) => (n === 2 ? 'silent' : 'apply') });
  const errors = [];
  const game = runGame(room.client, ending, { onError: error => errors.push(error.code) });
  room.client.connect();
  await tick(10);
  room.action('dani', 'end', {});
  await tick(5);
  room.client.close();  // pagehide: room.js closes the client
  await tick(5);
  room.client.resume(); // pageshow
  await tick(60);
  assert.deepEqual(room.log, ['write 1: stored', 'write 2: stored', 'award dani winner', 'lifecycle finished']);
  assert.equal(room.state.room.status, 'finished');
  assert.deepEqual(errors, []);
  game.stop();
  room.client.close();
});

test('a reloaded host runs the effects the last page did not get to', async () => {
  const room = engine({ players: players('dani') }, { onLifecycle: () => 'drop' });
  const game = runGame(room.client, ending, { onError: () => {} });
  room.client.connect();
  await tick(10);
  room.action('dani', 'end', {});
  await tick(20);
  game.stop();
  room.client.close();
  assert.equal(room.state.room.status, 'running', 'the finish never reached the engine');
  const again = engine(room.state.room);
  const reloaded = runGame(again.client, ending);
  again.client.connect();
  await tick(20);
  assert.deepEqual(again.log, ['award dani winner', 'lifecycle finished'], 'the award again (the server ignores a repeat), and the finish');
  await tick(10);
  again.presence();
  await tick(10);
  assert.deepEqual(again.log, ['award dani winner', 'lifecycle finished'], 'and only once on this page');
  reloaded.stop();
  again.client.close();
});

test('refusals stay within the engine’s 2 KiB per realtime message', async () => {
  const room = engine({ players: players('dani') });
  const def = { ...vote, actions: { long: (_state, _data, ctx) => ctx.reject('x'.repeat(300), { note: 'é'.repeat(1200) }) } };
  const game = runGame(room.client, def);
  room.client.connect();
  await tick(5);
  room.action('dani', 'long', {});
  await tick(5);
  const emit = room.sent().find(frame => frame.type === 'rt.emit');
  assert.ok(new TextEncoder().encode(JSON.stringify(emit.data)).length <= 2048);
  assert.equal(emit.data.reason.length, 64);
  assert.equal(emit.data.details, null);
  room.action('dani', 'vote', JSON.parse(`{"yes":true,"deep":${'['.repeat(80)}1${']'.repeat(80)}}`));
  await tick(5);
  assert.deepEqual(room.log.filter(line => line.startsWith('refuse')).at(-1), 'refuse dani invalid_data');
  game.stop();
  room.client.close();
});

// Review S7: the referee leaves the client's snapshot alone, and game.state is a frozen copy.
test('runGame does not freeze the client’s snapshot, and game.state cannot change the stored state', async () => {
  const room = engine({ players: players('dani'), settings: { rounds: 3 }, set: { id: 's', kind: 'k', title: 't' } });
  const game = runGame(room.client, { setup: () => ({ n: 0 }), view: all, actions: { bump: state => { state.n += 1; } } });
  room.client.connect();
  await tick(10);
  assert.equal(Object.isFrozen(room.client.room.settings), false);
  assert.equal(Object.isFrozen(room.client.room.set), false);
  assert.notEqual(game.state, room.client.room.host_state.state);
  assert.throws(() => { game.state.n = 99; }, TypeError);
  assert.equal(game.state, game.state, 'the same copy until the state changes');
  room.action('dani', 'bump', {});
  await tick(10);
  assert.equal(room.state.room.host_state.state.n, 1);
  game.stop();
  room.client.close();
});

test('the host plays its own seat without sending actions, and loads gameData once', async () => {
  let loads = 0;
  const withData = { ...vote, gameData: raw => raw, setup: ctx => ({ ...vote.setup(ctx), title: ctx.gameData.title }) };
  const room = engine({ players: players('dani', 'sander'), host_player_id: 'dani', you: { role: 'host', player_id: 'dani' }, config: { host_mode: 'playing' } });
  const game = runGame(room.client, withData, { loadGameData: async () => { loads += 1; return { title: 'Avond' }; } });
  const refused = [];
  game.onReject(rejection => refused.push(rejection.reason));
  room.client.connect();
  await tick(5);
  await game.act('vote', { yes: true });
  await game.act('vote', { yes: true });
  await game.command('nope');
  await game.act('vote', { yes: true, deep: JSON.parse(`${'['.repeat(80)}1${']'.repeat(80)}`) });
  assert.equal(room.sent().filter(frame => frame.type === 'action').length, 0);
  assert.deepEqual(room.writes().at(-1).player_states, { dani: { yes: true } });
  assert.deepEqual(game.privateState(), { yes: true });
  assert.equal(game.state.title, 'Avond');
  assert.deepEqual(refused, ['already_voted', 'unknown_action', 'invalid_data']);
  assert.equal(loads, 1);
  game.stop();
  room.client.close();
});

test('runGame on a player page sends actions and hears only the host’s refusals', async () => {
  const client = new MiniEngine({ code: 'ABCDEF', token: 'p', WebSocket: Socket, baseUrl: 'https://party.test' });
  client.connect();
  const socket = Socket.last;
  socket.engine = frame => {
    if (frame.type === 'auth') socket.receive({ type: 'snapshot', room: { code: 'ABCDEF', status: 'running', version: 9, players: players('sander'), public_state: {}, private_state: { yes: false }, settings: {}, you: { role: 'player', player_id: 'sander' } } });
    if (frame.type === 'action') socket.receive({ type: 'ack', request_id: frame.request_id });
  };
  socket.open();
  await client.waitForSnapshot();
  const game = runGame(client, vote);
  const heard = [];
  game.onReject(rejection => heard.push([rejection.action, rejection.reason]));
  await game.act('vote', { yes: true });
  assert.deepEqual(socket.sent.filter(frame => frame.type === 'action').map(frame => [frame.name, frame.data]), [['vote', { yes: true }]]);
  socket.receive({ type: 'rt.event', channel: 'me:reject', data: { action: 'vote', reason: 'already_voted' }, from: { role: 'player', player_id: 'kees' }, ts: 1 });
  socket.receive({ type: 'rt.event', channel: 'me:reject', data: { action: 'vote', reason: 'already_voted' }, from: { role: 'host', player_id: null }, ts: 2 });
  assert.deepEqual(heard, [['vote', 'already_voted']]);
  assert.deepEqual(game.privateState(), { yes: false });
  assert.equal(game.state, null);
  await assert.rejects(game.command('reveal'), { reason: 'host_only' });
  game.stop();
  client.close();
});

test('after stop() the referee writes nothing and runs no effects', async () => {
  const room = engine({ players: players('dani') });
  const game = runGame(room.client, ending);
  room.client.connect();
  await tick(5);
  game.stop();
  room.action('dani', 'end', {});
  await tick(10);
  assert.deepEqual(room.log, ['write 1: stored']);
  room.client.close();
});

// Review round 2, N1: a fault is reported once per step, not once per try.
test('a hook fault whose write conflicts is reported once', async () => {
  const def = { setup: () => ({ n: 0 }), view: all, actions: { bump: state => { state.n += 1; } }, on: { leave() { throw new Error('leave bug'); } } };
  const room = engine({ players: players('dani', 'sander') }, { onSetState: (_frame, { n }) => (n === 2 ? 'conflict' : 'apply') });
  const errors = [];
  const game = runGame(room.client, def, { onError: error => errors.push(error.message) });
  room.client.connect();
  await tick(5);
  room.state.room.players = players('dani');
  room.snapshot();
  await tick(20);
  assert.deepEqual(room.log, ['write 1: stored', 'write 2: conflict', 'write 3: stored']);
  assert.deepEqual(errors, ['leave bug']);
  game.stop();
  room.client.close();
});

// Review round 2, N2: a view that cannot handle a state after a leave.
const turns = {
  setup: ctx => ({ turn: ctx.players[0].id, n: 0 }),
  actions: { bump: state => { state.n += 1; } },
  view: {
    public: (state, ctx) => ({ n: state.n, turnName: ctx.players.find(player => player.id === state.turn).name }),
    player: (state, id) => ({ mine: id === state.turn }),
  },
};
test('a view that throws after a leave keeps the old layer, reports once, and the game goes on', async () => {
  const room = engine({ players: players('dani', 'sander') });
  const errors = [];
  const game = runGame(room.client, turns, { onError: error => errors.push(error.message) });
  room.client.connect();
  await tick(5);
  room.state.room.players = players('sander'); // dani held the turn
  room.snapshot();
  await tick(5);
  for (let i = 0; i < 3; i++) { room.action('sander', 'bump', {}); await tick(5); }
  assert.equal(room.state.room.host_state.state.n, 3, 'every move counts');
  assert.deepEqual(room.state.room.public_state, { n: 0, turnName: 'dani' }, 'the public layer stays what was published before');
  assert.deepEqual(room.state.room.player_states, { sander: { mine: false } }, 'views that work still update');
  assert.equal(errors.length, 1);
  assert.match(errors[0], /Cannot read properties of undefined/);
  assert.equal(room.log.filter(line => line.startsWith('refuse')).length, 0);
  game.stop();
  room.client.close();
});
test('testGame computes every view after every step, so a view that breaks on a leave fails the test', () => {
  const game = testGame(turns, { players: ['dani', 'sander'] });
  game.start();
  assert.throws(() => game.leave('dani'), /Cannot read properties of undefined/);
  const fixed = testGame({ ...turns, view: { ...turns.view, public: (state, ctx) => ({ n: state.n, turnName: ctx.players.find(player => player.id === state.turn)?.name ?? null }) } }, { players: ['dani', 'sander'] });
  fixed.start();
  fixed.leave('dani');
  assert.deepEqual(fixed.view(null).public_state, { n: 0, turnName: null });
});
test('a setup that throws ends the game at once, like ctx.reject', async () => {
  const room = engine({ players: players('dani') });
  const errors = [];
  const heard = [];
  const game = runGame(room.client, { setup: () => { throw new Error('setup bug'); }, view: all }, { onError: error => errors.push(error.message) });
  game.onReject(rejection => heard.push(`${rejection.action}:${rejection.reason}`));
  room.client.connect();
  await tick(10);
  assert.deepEqual(room.log, ['lifecycle finished']);
  assert.deepEqual(errors, ['setup bug']);
  assert.deepEqual(heard, ['setup:error']);
  game.stop();
  room.client.close();
});

// Release 0.8.0: the client merges presence and version frames into a new `room` that shares the unchanged parts.
test('runGame copes with presence and version frames and never changes the shared room objects', async () => {
  const room = engine({ players: players('dani', 'sander') });
  const errors = [];
  const game = runGame(room.client, vote, { onError: error => errors.push(error.message) });
  room.client.connect();
  await tick(5);
  const before = room.client.room;
  const copy = JSON.stringify(before);
  // A phone locks: only presence changes. Nothing to publish.
  room.socket().receive({ type: 'presence', host_connected: true, players: [{ id: 'sander', connected: false, ready: true }] });
  await tick(5);
  assert.equal(room.writes().length, 1, 'presence alone writes nothing');
  assert.equal(room.client.room.public_state, before.public_state, 'the client shares the unchanged parts');
  // Only the version moved (another write that this projection does not show): the next write uses it.
  room.state.room.version += 1;
  room.socket().receive({ type: 'version', version: room.state.room.version });
  await tick(5);
  assert.equal(room.writes().length, 1);
  room.action('dani', 'vote', { yes: true });
  await tick(10);
  assert.equal(room.writes().at(-1).expected_version, room.state.room.version - 1, 'built on the merged version');
  assert.deepEqual(room.state.room.host_state.state.votes, { dani: true });
  void game.state;
  assert.equal(JSON.stringify(before), copy, 'runGame did not change a room object it was handed');
  assert.equal(Object.isFrozen(before.players[0]), false);
  assert.deepEqual(errors, []);
  game.stop();
  room.client.close();
});
