import test from 'node:test';
import assert from 'node:assert/strict';
import { MiniEngine, defineGame, runGame } from '../dist/mini-engine.js';
import { testGame } from '../dist/mini-engine-test.js';

// ---- client.sealed and the `sealed` event ----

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
const nested = depth => Array.from({ length: depth }).reduce(inner => [inner], 1);
/** As the engine's json_depth: arrays and objects in one another, a scalar is 0. The engine refuses a layer deeper than 64. */
const depthOf = value => (value !== null && typeof value === 'object' ? 1 + Math.max(0, ...Object.values(value).map(depthOf)) : 0);
const envelope = (fields = {}) => ({ status: 'sealed', players: ['dani', 'sam'], submitted: [], deadline: null, reveal: 'host', once: false, data: null, key: null, started_at: 1000, revealed_at: null, reason: null, ...fields });
const base = (fields = {}) => ({ code: 'ABCDEF', version: 3, status: 'running', public_state: {}, players: [], settings: {}, host_connected: true, you: { role: 'host', player_id: null }, ...fields });
function attach(room = base()) {
  const client = new MiniEngine({ code: 'ABCDEF', token: 'secret', WebSocket: Socket, baseUrl: 'https://party.test' }).connect();
  const socket = Socket.last;
  socket.open();
  socket.receive({ type: 'snapshot', room });
  return { client, socket };
}

test('client.sealed sends the commands and reads the envelopes of the latest snapshot', async () => {
  const { client, socket } = attach();
  const starting = client.sealed.start('bluf', { ms: 30000.4, data: { vraag: 1 }, reveal: 'all', once: true, players: ['dani'], key: 'k1', unused: undefined });
  const start = socket.sent.at(-1);
  assert.deepEqual(start, { type: 'sealed.start', id: 'bluf', ms: 30000, data: { vraag: 1 }, reveal: 'all', once: true, players: ['dani'], key: 'k1', request_id: start.request_id });
  socket.receive({ type: 'ack', request_id: start.request_id });
  await starting;
  client.sealed.start('plain').catch(() => {});
  assert.deepEqual(socket.sent.at(-1), { type: 'sealed.start', id: 'plain', request_id: socket.sent.at(-1).request_id }, 'nothing it was not given');
  await assert.rejects(client.sealed.start('x', { ms: Number.NaN }), error => error.code === 'invalid_request');
  client.sealed.submit('bluf', { tekst: 'Een giraf' }).catch(() => {});
  assert.deepEqual(socket.sent.at(-1), { type: 'sealed.submit', id: 'bluf', value: { tekst: 'Een giraf' }, request_id: socket.sent.at(-1).request_id });
  client.sealed.reveal('bluf').catch(() => {});
  assert.equal(socket.sent.at(-1).type, 'sealed.reveal');
  client.sealed.clear('bluf').catch(() => {});
  assert.deepEqual(socket.sent.at(-1), { type: 'sealed.clear', id: 'bluf', request_id: socket.sent.at(-1).request_id });

  assert.equal(client.sealed.get('bluf'), undefined);
  assert.equal(client.sealed.remaining('bluf'), undefined);
  const deadline = Date.now() + 20000;
  socket.receive({ type: 'snapshot', room: base({ you: { role: 'player', player_id: 'dani' }, sealed: { bluf: envelope({ deadline, submitted: ['dani'], mine: 'Een giraf' }), open: envelope() } }) });
  assert.equal(client.sealed.get('bluf').submitted[0], 'dani');
  assert.equal(client.sealed.mine('bluf'), 'Een giraf');
  assert.equal(client.sealed.mine('open'), undefined);
  const left = client.sealed.remaining('bluf');
  assert.ok(left > 19000 && left <= 20000, String(left));
  assert.equal(client.sealed.remaining('open'), undefined, 'no deadline');
  assert.equal(client.sealed.get('constructor'), undefined, 'only the room\'s own envelopes');
  assert.ok(socket.sent.some(frame => frame.type === 'ping' && frame.request_id.startsWith('clock-')), 'a deadline starts the clock');
  client.close();
});

test('the sealed event comes once per client with the submissions of the snapshot before it, and the SDK confirms it', () => {
  const { client, socket } = attach();
  const seen = [];
  const errors = [];
  client.on('sealed', event => seen.push(event));
  client.on('error', error => errors.push(error));
  const open = envelope({ status: 'revealed', submitted: ['dani'], data: { vraag: 2 }, revealed_at: 5000, reason: 'deadline', entries: { dani: 'Een giraf' } });
  socket.receive({ type: 'snapshot', room: base({ sealed: { bluf: open } }) });
  const revealed = { type: 'sealed.revealed', id: 'bluf', started_at: 1000, reason: 'deadline', data: { vraag: 2 } };
  socket.receive(revealed);
  assert.deepEqual(seen, [{ id: 'bluf', started_at: 1000, reason: 'deadline', data: { vraag: 2 }, entries: { dani: 'Een giraf' }, players: ['dani', 'sam'], missing: ['sam'] }]);
  const ack = socket.sent.at(-1);
  assert.deepEqual(ack, { type: 'sealed.ack', id: 'bluf', started_at: 1000, request_id: ack.request_id });
  assert.match(ack.request_id, /^sealed-/);
  socket.receive({ type: 'ack', request_id: ack.request_id });
  socket.receive({ type: 'error', request_id: ack.request_id, error: { code: 'forbidden', message: 'x' } });
  assert.deepEqual(errors, [], 'the answers to its own acks are nothing for the game');

  socket.receive(revealed);
  assert.equal(seen.length, 1, 'a repeat is not passed on');
  assert.equal(socket.sent.filter(frame => frame.type === 'sealed.ack').length, 2, 'but confirmed again');

  // One for an envelope the host started again meanwhile: only confirmed.
  socket.receive({ type: 'sealed.revealed', id: 'bluf', started_at: 999, reason: 'host', data: null });
  assert.equal(seen.length, 1);
  assert.equal(socket.sent.filter(frame => frame.type === 'sealed.ack').length, 3);
  // A copy that still shows it sealed (it cannot, the snapshot comes first): left unconfirmed, so it comes again.
  socket.receive({ type: 'snapshot', room: base({ sealed: { stem: envelope({ started_at: 7 }) } }) });
  socket.receive({ type: 'sealed.revealed', id: 'stem', started_at: 7, reason: 'complete', data: null });
  assert.equal(seen.length, 1);
  assert.equal(socket.sent.filter(frame => frame.type === 'sealed.ack').length, 3);
  client.close();
});

// ---- testGame: envelopes as the engine keeps them ----

/** A bluff game in the style of Punchline: everyone writes a punchline, then votes for the best one but their own. */
const punchline = defineGame({
  setup: ctx => {
    ctx.seal('grap', { ms: 60000, data: { ronde: 1 } });
    return { phase: 'write', answers: [], votes: {}, scores: {}, log: [] };
  },
  actions: {},
  commands: {
    stop: (state, _data, ctx) => { ctx.reveal(state.phase === 'write' ? 'grap' : 'stem'); },
  },
  view: {
    public: state => ({ phase: state.phase, answers: state.answers.map(answer => answer.text), scores: state.scores }),
  },
  on: {
    sealed(state, envelope, ctx) {
      state.log.push(`${envelope.id}:${envelope.reason}:${envelope.missing.join(',')}`);
      if (envelope.id === 'grap') {
        state.answers = ctx.shuffle(Object.entries(envelope.entries).map(([by, text]) => ({ by, text: String(text) })));
        state.phase = 'vote';
        if (state.answers.length) ctx.seal('stem', { reveal: 'all', once: true, players: Object.keys(envelope.entries) });
        else ctx.finish();
      } else {
        for (const [voter, index] of Object.entries(envelope.entries)) {
          const answer = state.answers[index];
          if (answer && answer.by !== voter) state.scores[answer.by] = (state.scores[answer.by] ?? 0) + 1;
        }
        state.phase = 'done';
        ctx.finish();
      }
    },
  },
});

test('testGame: nobody sees a submission before everyone handed in, the host who plays along neither', () => {
  const game = testGame(punchline, { players: ['sam', 'dani', 'ilse'], hostPlayerId: 'sam' });
  game.start();
  assert.equal(game.sealed.grap.status, 'sealed');
  assert.deepEqual(game.sealed.grap.players, ['sam', 'dani', 'ilse']);
  assert.equal(game.sealed.grap.deadline, 60000);
  assert.deepEqual(game.sealed.grap.data, { ronde: 1 });
  assert.match(game.sealed.grap.key, /^me:/);

  game.submit('dani', 'grap', 'Een giraf met hoogtevrees');
  assert.deepEqual(game.view('dani').sealed.grap.mine, 'Een giraf met hoogtevrees');
  for (const seat of ['sam', 'ilse', null]) {
    const seen = game.view(seat);
    assert.equal(seen.sealed.grap.mine, undefined);
    assert.deepEqual(seen.sealed.grap.submitted, ['dani']);
    assert.ok(!JSON.stringify(seen).includes('giraf'), JSON.stringify(seen));
  }
  assert.ok(!JSON.stringify(game.sealed).includes('giraf'), 'not even what the host page gets');
  assert.ok(!JSON.stringify(game.update()).includes('giraf'), 'nor what it publishes');
  game.submit('dani', 'grap', 'Een giraf met hoogtevrees!');
  game.submit('sam', 'grap', 'Een walrus in de sauna');
  assert.equal(game.state.phase, 'write');
  game.submit('ilse', 'grap', 'Een mol met een bril');

  assert.equal(game.state.phase, 'vote', 'the last one opened it, and on.sealed ran');
  assert.deepEqual(game.state.log, ['grap:complete:']);
  assert.deepEqual(game.state.answers.map(answer => answer.text).sort(), ['Een giraf met hoogtevrees!', 'Een mol met een bril', 'Een walrus in de sauna']);
  assert.equal(game.sealed.grap, undefined, 'handled, so the runtime cleared it, as runGame does');
  assert.equal(game.view('dani').public_state.answers.length, 3, 'the seats get the answers from the host');
  assert.equal(game.sealed.stem.status, 'sealed');
  assert.equal(game.sealed.stem.once, true);

  const own = game.state.answers.findIndex(answer => answer.by === 'dani');
  const other = (by, not) => game.state.answers.findIndex(answer => answer.by === by && by !== not);
  game.submit('dani', 'stem', other('ilse'));
  assert.throws(() => game.submit('dani', 'stem', own), error => error.code === 'sealed_submitted');
  game.submit('sam', 'stem', other('ilse'));
  game.submit('ilse', 'stem', other('sam'));
  assert.equal(game.status, 'finished');
  assert.deepEqual(game.state.scores, { ilse: 2, sam: 1 });
  assert.deepEqual(game.view(null).sealed.stem.entries, { dani: other('ilse'), ilse: other('sam'), sam: other('ilse') }, 'reveal all: the screen sees the votes');
  assert.throws(() => game.submit('dani', 'stem', 1), error => error.code === 'sealed_closed', 'the game finished, so the last one stays');
  assert.throws(() => game.submit('dani', 'grap', 'Te laat'), error => error.code === 'sealed_not_found');
});

test('testGame: the deadline opens it with what is in it, a host button opens it early and a leave can complete it', () => {
  const late = testGame(punchline, { players: ['dani', 'ilse', 'kim'] });
  late.start();
  late.submit('dani', 'grap', 'Een giraf');
  late.advance(59999);
  assert.equal(late.state.phase, 'write');
  late.advance(1);
  assert.equal(late.state.phase, 'vote');
  assert.deepEqual(late.state.log, ['grap:deadline:ilse,kim']);
  assert.deepEqual(late.sealed.stem.players, ['dani'], 'only who wrote something votes');

  const away = testGame(punchline, { players: ['dani', 'ilse'] });
  away.start();
  away.advance(120000, { away: true });
  assert.deepEqual(away.state.log, ['grap:deadline:dani,ilse'], 'a host that was away opens it when it is back');

  const early = testGame(punchline, { players: ['dani', 'ilse'] });
  early.start();
  early.submit('ilse', 'grap', 'Een mol');
  early.command('stop');
  assert.deepEqual(early.state.log, ['grap:host:dani']);
  assert.equal(early.status, 'running', 'ilse wrote one, so there is a vote');

  const leaving = testGame(punchline, { players: ['dani', 'ilse', 'kim'] });
  leaving.start();
  leaving.submit('dani', 'grap', 'Een giraf');
  leaving.submit('kim', 'grap', 'Een mol');
  leaving.submit('ilse', 'grap', 'Een walrus');
  leaving.submit('kim', 'stem', 0);
  leaving.leave('ilse');
  leaving.leave('dani');
  assert.equal(leaving.status, 'finished', 'kim was the last one left and had voted');
  assert.deepEqual(leaving.sealed.stem.players, ['kim']);
});

test('testGame refuses what the engine refuses, and ctx.seal checks its options in the rule', () => {
  const game = testGame(punchline, { players: ['dani', 'ilse'] });
  game.start();
  const code = (fn, expected) => assert.throws(fn, error => error.code === expected, expected);
  code(() => game.submit('dani', 'onbekend', 1), 'sealed_not_found');
  code(() => game.submit('zoe', 'grap', 1), 'forbidden');
  code(() => game.submit('dani', 'grap', null), 'invalid_request');
  code(() => game.submit('dani', 'grap', 'x'.repeat(8191)), 'sealed_too_large');
  code(() => game.submit('dani', 'grap', nested(65)), 'invalid_request');
  game.submit('dani', 'grap', [nested(63)]);
  // Four attempts so far, two of them refused: fifteen more, and the twentieth is refused too.
  for (let i = 0; i < 15; i++) game.submit('dani', 'grap', i);
  code(() => game.submit('dani', 'grap', null), 'invalid_request');
  code(() => game.submit('dani', 'grap', 'nog een'), 'rate_limit', 'refused attempts count too');
  game.submit('dani', 'grap', 14);
  code(() => game.reveal('onbekend'), 'sealed_not_found');

  const seal = options => () => testGame(defineGame({ setup: ctx => { ctx.seal(...options); return {}; }, view: { public: () => ({}) } })).start();
  for (const [options, message] of [
    [['a b'], /id "a b"/],
    [['x', { deadline: 5 }], /no option "deadline"/],
    [['x', { ms: 999 }], /ms must be 1000/],
    [['x', { ms: 604800001 }], /ms must be 1000/],
    [['x', { reveal: 'later' }], /reveal is 'host' or 'all'/],
    [['x', { once: 'ja' }], /once must be true or false/],
    [['x', { players: [] }], /players must be a list/],
    [['x', { players: ['p1', 'p1'] }], /names a seat twice/],
    [['x', { data: 'x'.repeat(300) }], /more than 256 bytes/],
    [['x', { players: ['zoe'] }], /names zoe, who has no seat in ctx.players/],
    // The game waits for it in host_state, four levels down: host_state.sealed.x.start.data.
    [['x', { data: nested(61) }], /x\.data\S* nests more than 60 levels/],
    [['x', { max_bytes: 0 }], /max_bytes must be a whole number/],
  ]) assert.throws(seal(options), message, String(message));
});

test('the deepest submission the engine takes opens without a fault, in testGame and in runGame', async () => {
  // ctx.seal data waits in host_state four levels down, so 60 levels is the deepest the engine takes there.
  const keep = defineGame({
    setup: ctx => { ctx.seal('diep', { reveal: 'all', data: nested(60) }); return { depth: null }; },
    on: { sealed: (state, envelope) => { state.depth = depthOf(envelope.entries.dani); } },
    view: { public: state => state },
  });
  const game = testGame(keep, { players: ['dani'] });
  game.start();
  assert.equal(depthOf(game.update().host_state), 64, 'the deepest envelope data: host_state as deep as the engine takes it');
  assert.throws(() => game.submit('dani', 'diep', nested(65)), error => error.code === 'invalid_request', 'one level more is refused when it is handed in, as by the engine');
  game.submit('dani', 'diep', nested(64));
  assert.equal(game.state.depth, 64, 'on.sealed got the deepest submission the engine takes');

  const room = engine({ players: players('dani') });
  const client = room.client();
  const errors = [];
  const running = runGame(client, keep, { onError: error => errors.push(error) });
  client.connect();
  await tick(5);
  assert.equal(depthOf(room.state.room.host_state), 64);
  room.open('diep', { dani: nested(64) });
  await tick(10);
  assert.deepEqual(errors, []);
  assert.equal(running.state.depth, 64, 'the host runtime opened it and goes on');
  assert.ok(room.log.includes('clear diep'));
  assert.ok(!room.log.includes('set_state too deep'), 'the engine refused nothing');
  running.stop();
  client.close();
});

test('a game without envelopes publishes exactly what it did before', () => {
  const plain = testGame({ setup: () => ({ n: 0 }), actions: { add: state => { state.n++; } }, view: { public: state => state } });
  plain.start();
  plain.act('p1', 'add');
  assert.equal(Object.hasOwn(plain.update().host_state, 'sealed'), false);
  assert.equal(Object.hasOwn(plain.view('p1'), 'sealed'), false);
  assert.deepEqual(plain.sealed, {});
});

// ---- runGame against a stand-in engine that keeps envelopes ----

const players = (...ids) => ids.map(id => ({ id, name: id, connected: true, ready: true, account_id: null }));
/** One room and its host connection: the snapshot before the ack, envelopes kept as the engine keeps them (host view). */
function engine(room, { refuseStart = null, ignoreStart = false } = {}) {
  const state = { room: { code: 'ABCDEF', status: 'running', version: 4, round_id: 'r1', settings: {}, public_state: {}, host_state: null, player_states: {}, host_player_id: null, host_connected: true, config: { host_mode: 'tv' }, set: null, you: { role: 'host', player_id: null }, ...room } };
  const log = [];
  const sockets = [];
  const current = () => sockets.at(-1);
  const snapshot = () => current()?.receive({ type: 'snapshot', room: structuredClone(state.room) });
  let clock = 1000;
  const handle = (frame, socket) => {
    if (socket !== current() || socket.readyState !== 1) return;
    const ack = () => socket.receive({ type: 'ack', request_id: frame.request_id });
    if (frame.type === 'auth') {
      snapshot();
      for (const [id, sealed] of Object.entries(state.room.sealed ?? {})) if (sealed.status === 'revealed' && !sealed.acked) socket.receive({ type: 'sealed.revealed', id, started_at: sealed.started_at, reason: sealed.reason, data: sealed.data });
      return;
    }
    if (frame.type === 'set_state') {
      if (frame.expected_version !== state.room.version) return socket.receive({ type: 'error', request_id: frame.request_id, error: { code: 'version_conflict', message: 'x' } });
      if ([frame.public_state, frame.host_state ?? null, ...Object.values(frame.player_states ?? {})].some(layer => depthOf(layer) > 64)) { log.push('set_state too deep'); return socket.receive({ type: 'error', request_id: frame.request_id, error: { code: 'invalid_request', message: 'too deep' } }); }
      Object.assign(state.room, { public_state: frame.public_state, host_state: frame.host_state ?? null, player_states: frame.player_states ?? {}, version: state.room.version + 1 });
      snapshot();
      return ack();
    }
    if (frame.type === 'sealed.start') {
      if (ignoreStart) return log.push(`start ${frame.id} lost`);
      if (refuseStart) { log.push(`start ${frame.id} refused`); return socket.receive({ type: 'error', request_id: frame.request_id, error: { code: refuseStart, message: refuseStart } }); }
      const sealed = (state.room.sealed ??= {});
      if (frame.key && sealed[frame.id]?.key === frame.key) { log.push(`start ${frame.id} again`); return ack(); }
      log.push(`start ${frame.id} ${JSON.stringify({ players: frame.players, ms: frame.ms, reveal: frame.reveal, once: frame.once, data: frame.data })}`);
      sealed[frame.id] = { status: 'sealed', players: frame.players ?? state.room.players.map(player => player.id), submitted: [], deadline: frame.ms ? clock + frame.ms : null, reveal: frame.reveal ?? 'host', once: frame.once ?? false, data: frame.data ?? null, key: frame.key ?? null, started_at: ++clock, revealed_at: null, reason: null };
      snapshot();
      return ack();
    }
    if (frame.type === 'sealed.reveal') { log.push(`reveal ${frame.id}`); open(frame.id, {}, 'host'); return ack(); }
    if (frame.type === 'sealed.clear') { log.push(`clear ${frame.id}`); delete state.room.sealed?.[frame.id]; snapshot(); return ack(); }
    if (frame.type === 'sealed.ack') { const sealed = state.room.sealed?.[frame.id]; if (sealed?.started_at === frame.started_at) sealed.acked = true; return ack(); }
    if (frame.type === 'lifecycle') { Object.assign(state.room, { status: frame.status, version: state.room.version + 1 }); snapshot(); return ack(); }
  };
  /** The engine opens envelope `id`: first the snapshot, then `sealed.revealed`. */
  function open(id, entries, reason = 'complete', { event = true } = {}) {
    const sealed = state.room.sealed[id];
    Object.assign(sealed, { status: 'revealed', entries: { ...(sealed.entries ?? {}), ...entries }, submitted: sealed.players.filter(player => Object.hasOwn(entries, player)), revealed_at: ++clock, reason });
    snapshot();
    if (event) current()?.receive({ type: 'sealed.revealed', id, started_at: sealed.started_at, reason, data: sealed.data });
  }
  class EngineSocket extends Socket {
    constructor(url) { super(url); this.engine = handle; sockets.push(this); queueMicrotask(() => this.open()); }
  }
  const client = () => new MiniEngine({ code: 'ABCDEF', token: 'host-secret', WebSocket: EngineSocket, baseUrl: 'https://party.test', reconnectDelay: 5 });
  /** A seat leaves: the engine drops it from the room (and from sealed envelopes, not modelled here). */
  const leave = id => { state.room.players = state.room.players.filter(player => player.id !== id); snapshot(); };
  return { client, state, log, open, leave, sent: () => sockets.flatMap(socket => socket.sent) };
}

test('runGame starts the envelope after the step is published, once, and on.sealed runs when the engine opens it', async () => {
  const room = engine({ players: players('dani', 'ilse') });
  const client = room.client();
  const game = runGame(client, punchline, { onError: error => assert.fail(error) });
  client.connect();
  await tick(5);
  const start = room.sent().find(frame => frame.type === 'sealed.start');
  assert.equal(start.id, 'grap');
  assert.equal(start.ms, 60000);
  assert.match(start.key, /^me:1\.0$/);
  assert.equal(room.state.room.host_state.sealed.grap.key, start.key, 'what the game waits for is in host_state');
  assert.deepEqual(room.log, ['start grap {"ms":60000,"reveal":"host","once":false,"data":{"ronde":1}}']);
  await tick(5);
  assert.equal(room.sent().filter(frame => frame.type === 'sealed.start').length, 1, 'not again once the snapshot shows it');

  room.open('grap', { dani: 'Een giraf', ilse: 'Een mol' });
  await tick(10);
  assert.equal(game.state.phase, 'vote');
  assert.deepEqual(game.state.log, ['grap:complete:']);
  assert.equal(room.state.room.host_state.sealed.grap, undefined, 'settled: no longer waited for');
  assert.ok(room.state.room.host_state.sealed.stem, 'the next envelope');
  assert.ok(room.log.includes('clear grap'), 'handled and published, so runGame cleared it: the engine never drops it by itself');
  assert.equal(room.state.room.sealed.grap, undefined);
  assert.equal(room.state.room.sealed.stem.once, true);

  // A player page hands in through the server, never through the host.
  const seat = new MiniEngine({ code: 'ABCDEF', token: 'player-secret', WebSocket: Socket, baseUrl: 'https://party.test' }).connect();
  const playerSocket = Socket.last;
  playerSocket.open();
  playerSocket.receive({ type: 'snapshot', room: { ...structuredClone(room.state.room), you: { role: 'player', player_id: 'dani' }, host_state: undefined } });
  const player = runGame(seat, punchline);
  player.submit('stem', 1).catch(() => {});
  assert.deepEqual(playerSocket.sent.at(-1), { type: 'sealed.submit', id: 'stem', value: 1, request_id: playerSocket.sent.at(-1).request_id });
  assert.equal(playerSocket.sent.filter(frame => frame.type === 'action').length, 0);
  player.stop();
  seat.close();
  game.stop();
  client.close();
});

test('a host page that reloads before it settled an opened envelope still runs on.sealed once, and repeats a start safely', async () => {
  const room = engine({ players: players('dani', 'ilse') });
  const first = room.client();
  const before = runGame(first, punchline, { onError: error => assert.fail(error) });
  first.connect();
  await tick(5);
  before.stop();
  first.close();
  // The engine opens it while no host page runs the game; the event goes nowhere.
  room.open('grap', { dani: 'Een giraf' }, 'deadline', { event: false });
  room.state.room.sealed.grap.acked = true;

  const second = room.client();
  const after = runGame(second, punchline, { onError: error => assert.fail(error) });
  second.connect();
  await tick(10);
  assert.equal(after.state.phase, 'vote', 'the snapshot is the source, the event is only a nudge');
  assert.deepEqual(after.state.log, ['grap:deadline:ilse']);
  after.stop();
  second.close();

  // Should the start of `stem` not have landed, the next host page sends it again, with the same key.
  const third = room.client();
  delete room.state.room.sealed.stem;
  const again = runGame(third, punchline, { onError: error => assert.fail(error) });
  third.connect();
  await tick(10);
  const starts = room.sent().filter(frame => frame.type === 'sealed.start' && frame.id === 'stem');
  assert.equal(starts.length, 2);
  assert.equal(starts[0].key, starts[1].key, 'the same key both times');
  again.stop();
  third.close();
});

test('runGame opens an envelope early with ctx.reveal, after its start landed', async () => {
  const room = engine({ players: players('dani', 'ilse') });
  const client = room.client();
  const game = runGame(client, punchline, { onError: error => assert.fail(error) });
  client.connect();
  await tick(5);
  await game.command('stop');
  await tick(10);
  assert.deepEqual(room.log.slice(-2), ['reveal grap', 'clear grap'], 'opened early, then cleared once handled');
  assert.equal(game.state.phase, 'vote');
  assert.deepEqual(game.state.log, ['grap:host:dani,ilse']);
  assert.equal(room.state.room.status, 'finished', 'nobody wrote anything');
  game.stop();
  client.close();
});

test('testGame: every seat has its own share, and a start the engine would refuse settles as failed', () => {
  const ten = Array.from({ length: 10 }, (_, i) => `s${i}`);
  const game = testGame(punchline, { players: ten });
  game.start();
  const share = Math.floor(65536 / 10);
  assert.equal(game.sealed.grap.max_bytes, share);
  assert.throws(() => game.submit('s0', 'grap', 'x'.repeat(share - 1)), error => error.code === 'sealed_too_large');
  game.submit('s0', 'grap', 'x'.repeat(share - 2));

  const greedy = defineGame({
    setup: ctx => { ctx.seal('a', ctx.settings.small ? { max_bytes: 10 } : {}); return { log: [] }; },
    commands: {
      second: (_state, _data, ctx) => ctx.seal('b', { max_bytes: 100 }),
      many: (_state, _data, ctx) => { for (let i = 0; i < 8; i++) ctx.seal(`e${i}`, { max_bytes: 10 }); },
    },
    on: { sealed: (state, envelope) => { state.log.push(`${envelope.id}:${envelope.reason}:${envelope.error ?? ''}:${envelope.missing.join(',')}`); } },
    view: { public: state => state },
  });
  const room = testGame(greedy, { players: ten });
  room.start();
  room.command('second');
  assert.deepEqual(room.state.log, ['b:failed:sealed_too_large:' + ten.join(',')], 'the first took every share: refused, so the game hears it');
  const small = testGame(greedy, { players: ten, settings: { small: true } });
  small.start();
  small.command('many');
  assert.deepEqual(small.state.log.map(line => line.split(':').slice(0, 3).join(':')), ['e7:failed:sealed_limit'], 'a ninth envelope is refused');
  assert.equal(Object.keys(small.sealed).length, 8);
});

test('testGame: the host who plays along sees its own side, also in view()', () => {
  const game = testGame(punchline, { players: ['sam', 'dani'], hostPlayerId: 'sam' });
  game.start();
  game.submit('dani', 'grap', 'Een giraf');
  assert.equal(game.view('sam').sealed.grap.entries, undefined, 'sealed: not even the host');
  game.submit('sam', 'grap', 'Een mol');
  assert.ok(game.view('sam').sealed.stem, 'the host page sees the envelopes');
});

test('runGame opens an envelope with nothing when every seat it names left before it started', async () => {
  const pair = defineGame({
    setup: ctx => { ctx.seal('duel', { players: ['dani'] }); return { log: [] }; },
    on: { sealed: (state, envelope) => { state.log.push(`${envelope.id}:${envelope.reason}:${envelope.players.length}`); } },
    view: { public: state => state },
  });
  const room = engine({ players: players('dani', 'ilse') }, { ignoreStart: true });
  const client = room.client();
  const game = runGame(client, pair, { onError: error => assert.fail(error) });
  client.connect();
  await tick(5);
  assert.deepEqual(room.log, ['start duel lost']);
  room.leave('dani');
  await tick(10);
  assert.deepEqual(game.state.log, ['duel:complete:0'], 'it does not wait for a seat that is gone');
  assert.equal(room.state.room.host_state.sealed, undefined);
  game.stop();
  client.close();
});

test('runGame settles a start the engine refuses for good as failed, and tells onError', async () => {
  const room = engine({ players: players('dani', 'ilse') }, { refuseStart: 'sealed_limit' });
  const client = room.client();
  const errors = [];
  const game = runGame(client, punchline, { onError: error => errors.push(error.code) });
  client.connect();
  await tick(15);
  assert.deepEqual(errors, ['sealed_limit']);
  assert.deepEqual(game.state.log, ['grap:failed:dani,ilse']);
  assert.equal(room.state.room.status, 'finished', 'no answers: the sample game ends');
  assert.equal(room.sent().filter(frame => frame.type === 'sealed.start').length, 1, 'not tried again');
  game.stop();
  client.close();
});

test('testGame: the share of the next envelope is the same whatever was handed in before', () => {
  const ten = Array.from({ length: 10 }, (_, i) => `s${i}`);
  const two = defineGame({
    setup: ctx => { ctx.seal('bluf', { max_bytes: 4000, players: ['s0'] }); return {}; },
    on: { sealed: (_state, envelope, ctx) => { if (envelope.id === 'bluf') ctx.seal('stem'); } },
    view: { public: () => ({}) },
  });
  const shares = [1, 500, 3000].map(secret => {
    const game = testGame(two, { players: ten });
    game.start();
    game.submit('s0', 'bluf', 'x'.repeat(secret));
    assert.equal(game.sealed.bluf, undefined, 'handled, so cleared before the next one starts, as runGame does');
    return game.view('s1').sealed.stem.max_bytes;
  });
  assert.deepEqual(shares, Array(3).fill(Math.floor(65536 / 10)));
});
