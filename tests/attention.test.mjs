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
const room = (role = 'player') => ({ code: 'ABCDEF', version: 1, public_state: {}, players: [{ id: 'p1', name: 'Ada', connected: true }], you: { role, player_id: role === 'player' ? 'p1' : null }, settings: {}, status: 'running' });
const sent = (socket, type) => socket.sent.filter(frame => frame.type === type);
function attach(role = 'player', options = {}) {
  const client = new MiniEngine({ code: 'ABCDEF', token: 'secret', WebSocket: Socket, baseUrl: 'https://party.test', reconnectDelay: 60000, ...options }).connect();
  const socket = Socket.sockets.at(-1);
  socket.open();
  socket.receive({ type: 'snapshot', room: room(role) });
  socket.receive({ type: 'rt.values', values: [] });
  return { client, socket };
}

/** A room page around the game: a parent window on the same origin, and the game's own window events. */
function framed() {
  const posted = [];
  const listeners = new Map();
  const parent = { postMessage: (message, origin) => posted.push({ message, origin }) };
  const document = { visibilityState: 'visible', addEventListener(type, fn) { listeners.set(`document:${type}`, fn); }, removeEventListener(type) { listeners.delete(`document:${type}`); } };
  Object.assign(globalThis, {
    parent,
    location: { origin: 'https://party.test' },
    document,
    addEventListener: (type, fn) => listeners.set(type, fn),
    removeEventListener: type => listeners.delete(type),
  });
  const fromShell = (data, { source = parent, origin = 'https://party.test' } = {}) => listeners.get('message')?.({ data, source, origin });
  const restore = () => { for (const name of ['parent', 'location', 'document', 'addEventListener', 'removeEventListener']) delete globalThis[name]; };
  return { posted, listeners, document, parent, fromShell, restore };
}

test('attention tells the server once per change, keeps its acks to itself and says it rests once the engine confirms', () => {
  const { client, socket } = attach();
  const events = [], errors = [];
  client.on('attention', change => events.push(change));
  client.on('error', error => errors.push(error));
  assert.equal(client.awake, true);
  client.attention(true);
  assert.deepEqual(sent(socket, 'attention'), [], 'awake is the default');
  client.attention(false);
  client.attention(false);
  const [rest] = sent(socket, 'attention');
  assert.equal(sent(socket, 'attention').length, 1);
  assert.equal(rest.awake, false);
  assert.match(rest.request_id, /^attention-\d+$/);
  // Not before the engine said yes: an older engine dims nothing, so the game keeps its animations.
  assert.equal(client.awake, true);
  assert.deepEqual(events, []);
  socket.receive({ type: 'ack', request_id: rest.request_id });
  assert.equal(client.awake, false);
  assert.deepEqual(events, [{ awake: false, by: 'game' }]);
  assert.deepEqual(errors, []);
  assert.equal(client.pending.size, 0);
  client.attention();
  assert.deepEqual(sent(socket, 'attention').map(frame => frame.awake), [false, true]);
  assert.deepEqual(events.at(-1), { awake: true, by: 'game' }, 'waking needs no confirmation');
  // This engine rests: the next rest is told at once.
  client.attention(false);
  assert.deepEqual(events.at(-1), { awake: false, by: 'game' });
  client.close();
});

test('against an engine before 0.11 nothing rests: no event, no error, no more attempts', () => {
  const { client, socket } = attach();
  const events = [], errors = [];
  client.on('attention', change => events.push(change));
  client.on('error', error => errors.push(error));
  client.attention(false);
  const [rest] = sent(socket, 'attention');
  socket.receive({ type: 'error', request_id: rest.request_id, error: { code: 'invalid_request', message: 'Ongeldig websocketbericht.' } });
  assert.equal(client.awake, true);
  client.attention(true);
  client.attention(false);
  assert.equal(sent(socket, 'attention').length, 1, 'it does not ask again');
  assert.deepEqual(events, []);
  assert.deepEqual(errors, []);
  client.close();
});

test('waking sends waiting values first and keeps values set before the new rt.values arrive', async () => {
  const { client, socket } = attach('player', { realtime: { setInterval: 10000 } });
  const seen = [];
  client.realtime.onValue('*', (value, from, ts, key) => seen.push([key, from.player_id, value]));
  client.attention(false);
  client.realtime.set('cursor', 1);
  client.realtime.set('cursor', 2); // waits for the interval
  client.attention(true);
  const order = socket.sent.filter(frame => frame.type === 'rt.set' || frame.type === 'attention').map(frame => frame.type === 'rt.set' ? `set ${frame.value}` : `attention ${frame.awake}`);
  assert.deepEqual(order, ['attention false', 'set 1', 'set 2', 'attention true']);
  // Set after asking, before the values come: the server's copy cannot know it yet.
  client.realtime.set('hand', 'open');
  seen.length = 0;
  socket.receive({ type: 'rt.values', values: [
    { key: 'kart', value: { x: 9 }, from: { role: 'player', player_id: 'p2' }, ts: 5 },
    { key: 'cursor', value: 2, from: { role: 'player', player_id: 'p1' }, ts: 5 },
  ] });
  assert.deepEqual(client.realtime.value('p2', 'kart'), { x: 9 });
  assert.equal(client.realtime.value('p1', 'hand'), 'open');
  // Every value that changed is told again; the kept one did not change.
  assert.deepEqual(seen.map(([key]) => key).sort(), ['cursor', 'kart']);
  client.close();
});

test('values sent again to a connection that fell behind keep what this client has not sent yet', () => {
  const { client, socket } = attach('player', { realtime: { setInterval: 10000 } });
  client.realtime.set('cursor', 1);
  client.realtime.set('cursor', 2); // waits for the interval
  const seen = [];
  client.realtime.onValue('*', (value, from, ts, key) => seen.push([key, value]));
  socket.receive({ type: 'rt.values', values: [
    { key: 'cursor', value: 1, from: { role: 'player', player_id: 'p1' }, ts: 5 },
    { key: 'kart', value: 7, from: { role: 'player', player_id: 'p2' }, ts: 5 },
  ] });
  assert.equal(client.realtime.value('p1', 'cursor'), 2, 'not the older value the engine had');
  assert.equal(client.realtime.value('p2', 'kart'), 7);
  assert.deepEqual(seen, [['kart', 7]]);
  client.close();
});

test('a wake-up without values (a host, an older engine) still ends with the values in sync', () => {
  const { client, socket } = attach('host');
  client.attention(false);
  client.attention(true);
  const wake = sent(socket, 'attention').at(-1);
  // A host never rests: the engine answers with an ack only.
  socket.receive({ type: 'ack', request_id: wake.request_id });
  client.realtime.set('k', 1);
  // The next rt.values of this connection is the truth; a key set after the wake-up is not kept over it.
  socket.receive({ type: 'rt.values', values: [] });
  assert.equal(client.realtime.value('host', 'k'), undefined);
  client.close();
});

test('a resting screen tells every new connection again; an awake one sends nothing', async () => {
  const { client, socket } = attach('player', { reconnectDelay: 1 });
  const reconnect = async previous => {
    previous.close();
    await new Promise(resolve => setTimeout(resolve, 20));
    const next = Socket.sockets.at(-1);
    assert.notEqual(next, previous);
    next.open();
    return next;
  };
  client.attention(false);
  const next = await reconnect(socket);
  assert.deepEqual(sent(next, 'attention'), [], 'nothing before the first snapshot');
  next.receive({ type: 'snapshot', room: room() });
  assert.deepEqual(sent(next, 'attention').map(frame => frame.awake), [false]);
  next.receive({ type: 'snapshot', room: room() });
  assert.equal(sent(next, 'attention').length, 1, 'once per connection');
  client.attention(true);
  const third = await reconnect(next);
  third.receive({ type: 'snapshot', room: room() });
  assert.deepEqual(sent(third, 'attention'), []);
  client.close();
});

test('a game that changes its mind in the first snapshot sends only what it ends up wanting', () => {
  const client = new MiniEngine({ code: 'ABCDEF', token: 'secret', WebSocket: Socket, baseUrl: 'https://party.test' });
  client.attention(false);
  client.on('snapshot', () => client.attention(true));
  client.connect();
  const socket = Socket.sockets.at(-1);
  socket.open();
  socket.receive({ type: 'snapshot', room: room() });
  assert.deepEqual(sent(socket, 'attention'), []);
  client.close();
});

test('the room page hears what the game wants and the player can look along on a resting screen', () => {
  const page = framed();
  try {
    const { client, socket } = attach();
    const events = [];
    client.on('attention', change => events.push(change));
    client.attention(false);
    assert.deepEqual(page.posted, [{ message: { type: 'mini-engine:attention', awake: false }, origin: 'https://party.test' }], 'the room page dims at once');
    socket.receive({ type: 'ack', request_id: sent(socket, 'attention')[0].request_id });
    // Only the room page itself, on this origin, and only as the player.
    page.fromShell({ type: 'mini-engine:attention', awake: true, by: 'player' }, { source: {} });
    page.fromShell({ type: 'mini-engine:attention', awake: true, by: 'player' }, { origin: 'https://evil.test' });
    page.fromShell({ type: 'mini-engine:attention', awake: true, by: 'game' });
    page.fromShell({ type: 'mini-engine:attention', awake: 'yes', by: 'player' });
    assert.equal(client.awake, false);
    page.fromShell({ type: 'mini-engine:attention', awake: true, by: 'player' });
    assert.equal(client.awake, true);
    assert.deepEqual(events, [{ awake: false, by: 'game' }, { awake: true, by: 'player' }]);
    assert.deepEqual(sent(socket, 'attention').map(frame => frame.awake), [false, true], 'looking along brings realtime back');
    // The look ends when the page goes out of view.
    page.fromShell({ type: 'mini-engine:attention', awake: false, by: 'player' });
    assert.equal(client.awake, false);
    assert.deepEqual(events.at(-1), { awake: false, by: 'player' });
    page.fromShell({ type: 'mini-engine:attention', awake: true, by: 'player' });
    // The game wakes the screen for real: the look is over, the room page takes over.
    client.attention(true);
    assert.equal(events.length, 4, 'already awake: no event');
    assert.deepEqual(page.posted.at(-1).message, { type: 'mini-engine:attention', awake: true });
    // A screen the game wants awake ignores the player's messages.
    page.fromShell({ type: 'mini-engine:attention', awake: false, by: 'player' });
    assert.equal(client.awake, true);
    // Closing leaves no dimmed page behind.
    client.attention(false);
    client.close();
    assert.deepEqual(page.posted.at(-1).message, { type: 'mini-engine:attention', awake: true });
    assert.equal(client.awake, true);
    assert.equal(page.listeners.has('message'), false);
  } finally {
    page.restore();
  }
});


/** A framed game page that goes out of view and comes back, with the events a browser sends. */
function framedPage() {
  const doc = new EventTarget(), win = new EventTarget();
  doc.visibilityState = 'visible';
  const posted = [];
  const saved = Object.getOwnPropertyDescriptors(globalThis);
  Object.defineProperty(globalThis, 'document', { configurable: true, value: doc });
  Object.assign(globalThis, {
    parent: { postMessage: (message, origin) => posted.push({ message, origin }) },
    location: { origin: 'https://party.test' },
    addEventListener: win.addEventListener.bind(win),
    removeEventListener: win.removeEventListener.bind(win),
  });
  return {
    posted,
    hide() { doc.visibilityState = 'hidden'; doc.dispatchEvent(new Event('visibilitychange')); },
    show() { doc.visibilityState = 'visible'; doc.dispatchEvent(new Event('visibilitychange')); win.dispatchEvent(new Event('pageshow')); },
    restore() {
      for (const name of ['document', 'parent', 'location', 'addEventListener', 'removeEventListener']) {
        if (saved[name]) Object.defineProperty(globalThis, name, saved[name]); else delete globalThis[name];
      }
    },
  };
}

test('back in view on a dead socket while resting: one new connection, one auth and one rest, whatever the game does meanwhile', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  const page = framedPage();
  try {
    const { client, socket } = attach('player', { requestTimeout: 60_000 });
    client.attention(false);
    socket.receive({ type: 'ack', request_id: sent(socket, 'attention')[0].request_id });
    const count = Socket.sockets.length;
    // Unlocked: visibilitychange and pageshow ask the connection once whether it lives.
    page.hide();
    page.show();
    assert.equal(sent(socket, 'ping').length, 1);
    // The game wakes and rests again on the dead socket; the probe gives up after 4 s.
    client.attention(true);
    client.attention(false);
    assert.deepEqual(sent(socket, 'attention').map(frame => frame.awake), [false, true, false]);
    t.mock.timers.tick(4000);
    assert.equal(Socket.sockets.length, count + 1, 'one new socket');
    // Coming into view again while it connects, and the game asking for rest again: nothing new.
    page.show();
    client.attention(false);
    assert.equal(Socket.sockets.length, count + 1);
    const next = Socket.sockets.at(-1);
    next.open();
    assert.equal(sent(next, 'auth').length, 1, 'one auth');
    assert.deepEqual(sent(next, 'attention'), [], 'nothing before the snapshot');
    next.receive({ type: 'snapshot', room: room() });
    next.receive({ type: 'rt.values', values: [] });
    assert.deepEqual(sent(next, 'attention').map(frame => frame.awake), [false], 'the rest once, on the new connection');
    // The old socket's late answers count for nothing.
    socket.receive({ type: 'ack', request_id: sent(socket, 'attention')[1].request_id });
    // Back in view once more: a ping, no new socket and no second rest.
    page.hide();
    page.show();
    assert.equal(sent(next, 'ping').length, 1);
    next.receive({ type: 'ack', request_id: sent(next, 'ping')[0].request_id });
    t.mock.timers.tick(20_000);
    assert.equal(Socket.sockets.length, count + 1);
    assert.equal(sent(next, 'attention').length, 1);
    assert.equal(sent(next, 'auth').length, 1);
    client.close();
  } finally {
    page.restore();
  }
});

test('waking while reconnecting sends nothing on the new connection: it starts awake', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  const page = framedPage();
  try {
    const { client, socket } = attach('player', { reconnectDelay: 500 });
    client.attention(false);
    socket.receive({ type: 'ack', request_id: sent(socket, 'attention')[0].request_id });
    socket.close();
    client.attention(true);
    page.hide();
    page.show();
    const next = Socket.sockets.at(-1);
    assert.notEqual(next, socket);
    t.mock.timers.tick(60_000);
    assert.equal(Socket.sockets.at(-1), next, 'back in view replaced the backoff, it did not add to it');
    next.open();
    next.receive({ type: 'snapshot', room: room() });
    assert.deepEqual(sent(next, 'attention'), []);
    assert.equal(sent(next, 'auth').length, 1);
    assert.deepEqual(page.posted.map(item => item.message.awake), [false, true]);
    client.close();
  } finally {
    page.restore();
  }
});
