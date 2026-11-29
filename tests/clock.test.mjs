import test from 'node:test';
import assert from 'node:assert/strict';
import { MiniEngine } from '../dist/mini-engine.js';

class Socket {
  static sockets = [];
  readyState = 0;
  sent = [];
  constructor(url) { this.url = url; Socket.sockets.push(this); }
  send(raw) { this.sent.push(JSON.parse(raw)); }
  open() { this.readyState = 1; this.onopen?.(); }
  receive(value) { this.onmessage?.({ data: JSON.stringify(value) }); }
  close() { this.readyState = 3; this.onclose?.(); }
}
const snapshot = (extra = {}) => ({code:'ABCDEF', version:2, public_state:{}, players:[], you:{role:'host'}, settings:{}, status:'running', ...extra});
const attach = (room = snapshot()) => {
  const client = new MiniEngine({code:'ABCDEF', token:'secret', WebSocket:Socket, baseUrl:'https://party.test', reconnectDelay:1}).connect();
  const socket = Socket.sockets.at(-1);
  socket.open();
  socket.receive({type:'snapshot', room});
  return {client, socket};
};
const pings = socket => socket.sent.filter(frame => frame.type === 'ping');

/** Replaces the device clocks: `wall` is Date.now(), `mono` is performance.now(). */
function fakeClocks() {
  const realNow = Date.now;
  const realPerformance = Object.getOwnPropertyDescriptor(globalThis, 'performance');
  const clocks = { wall: 1_000_000, mono: 500, pass(ms) { this.wall += ms; this.mono += ms; } };
  Date.now = () => clocks.wall;
  Object.defineProperty(globalThis, 'performance', { configurable: true, value: { now: () => clocks.mono } });
  clocks.restore = () => { Date.now = realNow; Object.defineProperty(globalThis, 'performance', realPerformance); };
  return clocks;
}

test('the clock measures nothing until a game uses it', () => {
  const {client, socket} = attach();
  assert.deepEqual(socket.sent.map(frame => frame.type), ['auth'], 'a game that never uses the clock sends nothing extra');
  client.realtime.emit('x');
  assert.equal(pings(socket).length, 0);
  const clock = client.clock;
  assert.equal(pings(socket).length, 0, 'holding it is not using it');
  assert.equal(clock.synced, false);
  assert.equal(pings(socket).length, 1);
  assert.match(pings(socket)[0].request_id, /^clock-/);
  assert.equal(client.pending.size, 0, 'a clock ping is not a pending command');
  client.close();
});

test('the clock keeps the sample with the lowest round trip and is off by at most half of it', () => {
  const clocks = fakeClocks();
  try {
    const {client, socket} = attach();
    const clock = client.clock;
    assert.equal(clock.now(), clocks.wall, 'Date.now() before the first measurement');
    assert.equal(clock.rtt, null);
    /** Answer the outstanding ping after `rtt` ms with a server `ahead` ms ahead of this device. */
    const answer = (rtt, ahead) => {
      const ping = pings(socket).at(-1);
      clocks.pass(rtt);
      socket.receive({type:'ack', request_id:ping.request_id, ts:clocks.wall - rtt / 2 + ahead});
    };
    answer(40, 5000);
    assert.equal(clock.synced, true);
    assert.equal(clock.offset, 5000);
    assert.equal(clock.rtt, 40);
    answer(120, 5040);
    assert.equal(clock.offset, 5000, 'a slower sample does not win');
    answer(10, 4990);
    assert.deepEqual([clock.offset, clock.rtt], [4990, 10]);
    assert.equal(clock.now(), clocks.wall + 4990);
    assert.equal(clock.remaining(clocks.wall + 4990 + 1500), 1500);
    assert.equal(clock.remaining(0), 0, 'never below zero');
    answer(30, 4995);
    assert.equal(pings(socket).length, 5);
    answer(30, 4995);
    assert.equal(pings(socket).length, 5, 'after five quick pings it waits 30 s for the next');
    assert.equal(clock.offset, 4990);
    assert.equal(client.pending.size, 0);
    client.close();
  } finally {
    clocks.restore();
  }
});

test('a small step of the device clock does not move the server clock; a jump follows the wall clock and measures again', async () => {
  const clocks = fakeClocks();
  try {
    const {client, socket} = attach();
    const clock = client.clock;
    void clock.now();
    for (let i = 0; i < 5; i++) {
      const ping = pings(socket).at(-1);
      clocks.pass(10);
      socket.receive({type:'ack', request_id:ping.request_id, ts:clocks.wall - 5 + 5000});
    }
    let server = clocks.wall + 5000;
    assert.equal(clock.now(), server);
    const before = pings(socket).length;
    // The device slept 20 s: the wall clock and the server moved on, the monotonic clock stood still.
    clocks.wall += 20_000;
    server += 20_000;
    assert.equal(clock.now(), server, 'it follows the wall clock at once');
    assert.equal(pings(socket).length, before, 'never sends from inside now()');
    await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(pings(socket).length, before + 1, 'and measures again right after');
    clocks.wall += 800; // NTP corrects the device clock a little; the monotonic clock keeps going
    assert.equal(clock.now(), server, 'a correction under a second does not move it');
    client.close();
  } finally {
    clocks.restore();
  }
});

test('a ping slower than five seconds is no measurement', () => {
  const clocks = fakeClocks();
  try {
    const {client, socket} = attach();
    const clock = client.clock;
    void clock.now();
    const ping = pings(socket).at(-1);
    clocks.pass(6000);
    socket.receive({type:'ack', request_id:ping.request_id, ts:clocks.wall + 2000});
    assert.equal(clock.synced, false);
    assert.equal(clock.now(), clocks.wall);
    client.close();
  } finally {
    clocks.restore();
  }
});

test('the page becoming visible again measures again, and closing stops listening', async () => {
  const listeners = new Map();
  const document = {
    visibilityState: 'visible',
    addEventListener: (type, fn) => listeners.set(type, fn),
    removeEventListener: (type, fn) => { if (listeners.get(type) === fn) listeners.delete(type); },
  };
  Object.defineProperty(globalThis, 'document', { configurable: true, value: document });
  try {
    const {client, socket} = attach();
    void client.clock.now();
    socket.receive({type:'ack', request_id:pings(socket).at(-1).request_id, ts:Date.now()});
    await new Promise(resolve => setTimeout(resolve, 5));
    for (let i = 0; i < 4; i++) socket.receive({type:'ack', request_id:pings(socket).at(-1).request_id, ts:Date.now()});
    const settled = pings(socket).length;
    document.visibilityState = 'hidden';
    listeners.get('visibilitychange')();
    await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(pings(socket).length, settled, 'hidden: nothing');
    document.visibilityState = 'visible';
    listeners.get('visibilitychange')();
    await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(pings(socket).length, settled + 1, 'visible again: a new burst starts');
    client.close();
    assert.equal(listeners.has('visibilitychange'), false, 'close() removes the listener');
  } finally {
    delete globalThis.document;
  }
});

test('a sample that cannot be true together with the best one starts the window over', () => {
  const clocks = fakeClocks();
  try {
    const {client, socket} = attach();
    const clock = client.clock;
    void clock.now();
    const answer = (rtt, ahead) => {
      const ping = pings(socket).at(-1);
      clocks.pass(rtt);
      socket.receive({type:'ack', request_id:ping.request_id, ts:clocks.wall - rtt / 2 + ahead});
    };
    answer(10, 5000);
    answer(40, 5020);
    assert.equal(clock.offset, 5000, 'within both round trips: the faster one stays');
    // The device slept 20 s and its monotonic clock stood still meanwhile: the old best is wrong now.
    clocks.wall += 20_000;
    answer(80, 5000);
    assert.deepEqual([clock.offset, clock.rtt], [5000, 80], 'the old fast sample is dropped');
    assert.equal(clock.now(), clocks.wall + 5000);
    answer(30, 5010);
    assert.deepEqual([clock.offset, clock.rtt], [5010, 30], 'and the window fills again');
    client.close();
  } finally {
    clocks.restore();
  }
});

test('clock pings stay out of game events, actions and older engines', () => {
  const {client, socket} = attach();
  const errors = [];
  const actions = [];
  client.on('error', error => errors.push(error));
  client.on('action', action => actions.push(action));
  void client.clock.offset;
  const first = pings(socket).at(-1);
  socket.receive({type:'action', player_id:'p', name:'vote', data:{}, request_id:first.request_id});
  assert.equal(actions.length, 1, 'a player action is never taken for a clock answer');
  socket.receive({type:'error', request_id:first.request_id, error:{code:'rate_limit', message:'Te veel.'}});
  assert.deepEqual(errors, [], 'a failed clock ping is not a game error');
  assert.equal(pings(socket).length, 1, 'and the next one waits');
  client.close();

  const old = attach();
  old.client.clock.now();
  old.socket.receive({type:'ack', request_id:pings(old.socket).at(-1).request_id});
  assert.equal(old.client.clock.synced, false, 'an engine before 0.10 has no ts');
  assert.equal(pings(old.socket).length, 1, 'so the client stops asking');
  old.client.close();
});

test('a snapshot with a timer starts the clock, also after a reconnect', async () => {
  const {client, socket} = attach(snapshot({timers:{answer:{deadline:Date.now() + 5000, data:null, fired:false}}}));
  assert.equal(pings(socket).length, 1);
  socket.close();
  await new Promise(resolve => setTimeout(resolve, 20));
  const again = Socket.sockets.at(-1);
  assert.notEqual(again, socket);
  again.open();
  again.receive({type:'snapshot', room:snapshot()});
  assert.equal(pings(again).length, 1, 'every connection measures again');
  client.close();
});

test('timers are host commands, read from the snapshot, and fire as an event', async () => {
  const {client, socket} = attach();
  const setting = client.timers.set('answer', 1500.4, {question:3});
  const set = socket.sent.at(-1);
  assert.deepEqual(set, {type:'timer.set', id:'answer', ms:1500, data:{question:3}, request_id:set.request_id});
  socket.receive({type:'ack', request_id:set.request_id});
  await setting;
  const clearing = client.timers.clear('answer');
  const clear = socket.sent.at(-1);
  assert.deepEqual(clear, {type:'timer.clear', id:'answer', request_id:clear.request_id});
  socket.receive({type:'ack', request_id:clear.request_id});
  await clearing;
  await assert.rejects(client.timers.set('answer', Number.NaN), error => error.code === 'invalid_request');
  const plain = client.timers.set('plain', 2000);
  assert.equal(socket.sent.at(-1).data, null);
  socket.receive({type:'ack', request_id:socket.sent.at(-1).request_id});
  await plain;

  assert.equal(client.timers.get('answer'), undefined);
  assert.equal(client.timers.remaining('answer'), undefined);
  const deadline = Date.now() + 1000;
  socket.receive({type:'snapshot', room:snapshot({timers:{answer:{deadline, data:{question:3}, fired:false}}})});
  assert.deepEqual(client.timers.get('answer'), {deadline, data:{question:3}, fired:false});
  const left = client.timers.remaining('answer');
  assert.ok(left > 0 && left <= 1000, String(left));
  socket.receive({type:'snapshot', room:snapshot({timers:{answer:{deadline:Date.now() - 1, data:null, fired:true}}})});
  assert.equal(client.timers.remaining('answer'), 0);

  assert.equal(client.timers.get('constructor'), undefined, 'only the room\'s own timers');
  assert.equal(client.timers.remaining('toString'), undefined);

  const fired = [];
  const errors = [];
  client.on('timer', timer => fired.push([timer, client.timers.get(timer.id)?.fired]));
  client.on('error', error => errors.push(error));
  const pending = client.pending.size;
  socket.receive({type:'timer.fired', id:'answer', deadline:123, data:{question:3}});
  assert.deepEqual(fired, [[{id:'answer', deadline:123, data:{question:3}}, true]]);
  const ack = socket.sent.at(-1);
  assert.deepEqual(ack, {type:'timer.ack', id:'answer', deadline:123, request_id:ack.request_id}, 'the SDK confirms it by itself');
  assert.match(ack.request_id, /^timer-/);
  assert.equal(client.pending.size, pending, 'the confirmation is not a pending command');
  socket.receive({type:'ack', request_id:ack.request_id});
  socket.receive({type:'error', request_id:ack.request_id, error:{code:'forbidden', message:'x'}});
  assert.deepEqual(errors, [], 'nor are its answers game events');

  // The engine repeats it until it hears the confirmation, for instance after a reconnect.
  socket.receive({type:'timer.fired', id:'answer', deadline:123, data:{question:3}});
  assert.equal(fired.length, 1, 'once per page');
  assert.equal(socket.sent.at(-1).type, 'timer.ack', 'but confirmed again');
  assert.notEqual(socket.sent.at(-1).request_id, ack.request_id);
  socket.receive({type:'timer.fired', id:'answer', deadline:456, data:{question:4}});
  assert.equal(fired.length, 2, 'a timer set again is another one');
  client.close();
});

test('a timer that fires while the host cannot send is confirmed when it comes again', async () => {
  const {client, socket} = attach();
  const fired = [];
  client.on('timer', timer => fired.push(timer.id));
  socket.readyState = 2; // closing: the confirmation cannot go out
  socket.receive({type:'timer.fired', id:'turn', deadline:1, data:null});
  assert.equal(fired.length, 1);
  assert.equal(socket.sent.filter(frame => frame.type === 'timer.ack').length, 0);
  socket.close();
  await new Promise(resolve => setTimeout(resolve, 20));
  const again = Socket.sockets.at(-1);
  again.open();
  again.receive({type:'snapshot', room:snapshot()});
  again.receive({type:'timer.fired', id:'turn', deadline:1, data:null});
  assert.deepEqual(fired, ['turn'], 'the game hears it once');
  assert.equal(again.sent.filter(frame => frame.type === 'timer.ack').length, 1, 'the engine hears the confirmation');
  client.close();
});

test('a game may still put its own clock on the client', () => {
  const {client} = attach();
  client.clock = { now: () => 1 };
  assert.equal(client.clock.now(), 1);
  client.close();
});
