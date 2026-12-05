import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { TEMPLATES, gameFiles, resolveOptions, templateList } from '../bin/templates.mjs';

const tsc = fileURLToPath(new URL('../node_modules/typescript/bin/tsc', import.meta.url));
// Without NODE_TEST_CONTEXT: a `node --test` started inside this test run would otherwise report to it and exit 0 on failures.
const { NODE_TEST_CONTEXT, ...env } = process.env;
const run = (args, cwd) => new Promise(resolve => {
  const child = spawn(process.execPath, args, { cwd, env });
  let out = '';
  child.stdout.on('data', chunk => (out += chunk));
  child.stderr.on('data', chunk => (out += chunk));
  child.on('close', code => resolve({ code, out }));
});
// The ten kinds of `contents` (Mini Engine 0.13.2), as the engine and the CLI check them.
const CONTENT_KINDS = ['phones', 'controllers', 'cards', 'dice', 'board', 'pawns', 'tiles', 'money', 'drawing_sheet', 'timer'];
function assertContents(contents, slug) {
  assert.ok(Array.isArray(contents) && contents.length >= 1 && contents.length <= 6, `${slug} says what is in the box, 1–6 items`);
  const kinds = contents.map(item => (typeof item === 'string' ? item : item.kind));
  for (const kind of kinds) assert.ok(CONTENT_KINDS.includes(kind), `${slug}: ${kind} is one of the ten kinds`);
  assert.equal(new Set(kinds).size, kinds.length, `${slug}: each kind once`);
  for (const item of contents.filter(item => typeof item !== 'string')) {
    assert.deepEqual(Object.keys(item).filter(key => !['kind', 'count', 'label'].includes(key)), [], `${slug}: only kind, count and label`);
    if ('count' in item) assert.ok(Number.isInteger(item.count) && item.count >= 1 && item.count <= 999, `${slug}: count 1–999`);
    if ('label' in item) assert.ok([...item.label].length >= 1 && [...item.label].length <= 24 && !/\p{Cc}/u.test(item.label), `${slug}: label 1–24 characters`);
  }
}
const idsIn = html => new Set([...html.matchAll(/ id="([^"]+)"/g)].map(match => match[1]));
const idsUsed = source => new Set([...source.matchAll(/(?:\$|button)\('([^']+)'\)/g)].map(match => match[1]));

async function write(root, slug, options) {
  const dir = join(root, slug);
  for (const [name, content] of Object.entries(gameFiles(slug, options))) {
    await mkdir(dirname(join(dir, name)), { recursive: true });
    await writeFile(join(dir, name), content);
  }
  return dir;
}

for (const name of Object.keys(TEMPLATES)) {
  test(`${name}: both looks and languages scaffold a game that type-checks and passes its own tests`, async () => {
    const root = await mkdtemp(join(tmpdir(), `mini-template-${name}-`));
    try {
      const variants = [{ look: 'mini-engine-ui', language: 'nl' }, { look: 'plain', language: 'en' }];
      await Promise.all(variants.map(async (variant, index) => {
        const slug = `${name}-${index}`;
        const options = { template: name, ...variant };
        const files = gameFiles(slug, options);
        const manifest = JSON.parse(files['manifest.json']);
        assert.equal(manifest.runtime, 'host');
        assert.deepEqual(manifest.host_modes, ['playing', 'tv']);
        assert.equal(manifest.default_host_mode, 'playing');
        assert.equal(manifest.icon, 'assets/icon.svg');
        assertContents(manifest.contents, slug);
        const icon = String(files['assets/icon.svg']);
        assert.match(icon, /^<svg[^>]+viewBox="0 0 48 48"/);
        assert.doesNotMatch(icon, /<script|<foreignobject|javascript:|\son[a-z]+\s*=|<text/i);
        for (const file of ['.meignore', 'jsconfig.json', 'README.md', 'tests/logic.test.mjs', 'assets/logic.js', 'assets/texts.js', 'types/mini-engine.d.ts']) assert.ok(files[file], `${slug} has ${file}`);
        assert.equal(Boolean(files['assets/ui/mini-engine-ui.css']), variant.look === 'mini-engine-ui');
        const scripts = `${files['assets/app.js']}\n${files['assets/room.js']}`;
        const pages = ['host.html', 'player.html', ...(manifest.has_display ? ['display.html'] : [])];
        for (const page of pages) {
          assert.match(files[page], new RegExp(`<html lang="${variant.language}">`));
          const present = idsIn(files[page]);
          for (const id of idsUsed(scripts)) if (!(page === 'display.html' && id === 'show-qr')) assert.ok(present.has(id), `${slug} ${page} has #${id}`);
        }
        for (const key of new Set([...scripts.matchAll(/\bt\.(\w+)/g)].map(match => match[1]))) {
          assert.match(String(files['assets/texts.js']), new RegExp(`^  ${key}:`, 'm'), `${slug} texts.js has ${key}`);
        }
        const dir = await write(root, slug, options);
        const checked = await run([tsc, '-p', join(dir, 'jsconfig.json')]);
        assert.equal(checked.code, 0, checked.out);
        const tested = await run(['--test', 'tests/logic.test.mjs'], dir);
        assert.equal(tested.code, 0, tested.out);
      }));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
}

test('every template has the same words in Dutch and English', () => {
  for (const template of Object.values(TEMPLATES)) assert.deepEqual(Object.keys(template.texts.nl).sort(), Object.keys(template.texts.en).sort(), template.name);
  assert.deepEqual(templateList('nl').map(template => template.name), ['stemmen', 'quiz', 'buzzer', 'beurten', 'leeg', 'quiz-regels']);
});

test('options: defaults, players, host modes and refusals', () => {
  const plain = resolveOptions('mijn-spel');
  assert.deepEqual([plain.template, plain.language, plain.look, plain.title], ['stemmen', 'en', 'plain', 'Mijn Spel']);
  const chosen = resolveOptions('kwis', { template: 'quiz', title: ' Pubquiz ', minPlayers: 2, maxPlayers: 6, hostModes: ['tv', 'playing'] });
  assert.deepEqual([chosen.title, chosen.minPlayers, chosen.maxPlayers, chosen.theme], ['Pubquiz', 2, 6, 'studio']);
  const manifest = JSON.parse(gameFiles('kwis', { template: 'quiz', minPlayers: 2, maxPlayers: 6, hostModes: ['tv'] })['manifest.json']);
  assert.deepEqual([manifest.min_players, manifest.max_players, manifest.host_modes, manifest.default_host_mode], [2, 6, ['tv'], 'tv']);
  assert.match(gameFiles('kwis', { template: 'quiz', minPlayers: 3 })['assets/logic.js'], /^export const MIN_PLAYERS = 3;$/m);
  assert.throws(() => resolveOptions('kwis', { template: 'nope' }), /Unknown template/);
  assert.throws(() => resolveOptions('kwis', { hostModes: ['moderator'] }), /Host modes/);
  assert.throws(() => resolveOptions('kwis', { minPlayers: 5, maxPlayers: 2 }), /Players/);
  assert.throws(() => resolveOptions('2kwis'), /Slug/);
  assert.throws(() => resolveOptions('kwis', { title: 'a\nb' }), /Title/);
  assert.match(String(gameFiles('kwis', { title: '<b>Kwis & co</b>' })['host.html']), /<title>&lt;b&gt;Kwis &amp; co&lt;\/b&gt;<\/title>/);
});

test('the README offers a private first upload before going live for everyone', () => {
  const nl = String(gameFiles('kwis', { language: 'nl' })['README.md']);
  assert.match(nl, /De eerste upload van een nieuwe game staat meteen live, voor iedereen op die server\./);
  assert.match(nl, /`me game upload --private` en nodig ze uit met `me game invite kwis <gebruikersnaam>` \(vanaf Mini Engine 0\.9\)/);
  const en = String(gameFiles('kwis', { language: 'en' })['README.md']);
  assert.match(en, /The first upload of a new game is live at once, for everyone on that server\./);
  assert.match(en, /`me game upload --private` and invite them with `me game invite kwis <username>` \(Mini Engine 0\.9\+\)/);
});

test('quiz: own question lists may carry a picture per question, shown on every page', () => {
  for (const language of ['nl', 'en']) {
    const files = gameFiles('kwis', { template: 'quiz', language });
    const [kind] = JSON.parse(files['manifest.json']).set_kinds;
    assert.equal(kind.title, language === 'nl' ? 'Vragenlijst' : 'Question list');
    const item = kind.schema.properties.questions.items;
    assert.deepEqual(item.required, ['question']);
    assert.equal(item.properties.image.type, 'string');
    assert.equal(item.properties.image.format, 'image');
    assert.equal(item.properties.image.maxLength, undefined, 'an image field takes no length bounds');
    const data = JSON.parse(files['data.json']);
    assert.ok(data.questions.length >= 3 && data.questions.every(question => typeof question.question === 'string' && Object.keys(question).every(key => key in item.properties)));
    for (const page of ['host.html', 'player.html']) assert.match(files[page], /<img id="picture" class="quiz-picture" alt="" hidden>/);
  }
});

test('every scaffold lets go of its own wake lock while the game lets the screen rest (engine 0.11)', () => {
  for (const name of Object.keys(TEMPLATES)) {
    const room = gameFiles(`lock-${name}`, { template: name })['assets/room.js'];
    assert.match(room, /keepScreenOn\(room\.status === 'running' && client\.awake !== false\)/, name);
    assert.match(room, /client\.on\('attention', draw\)/, `${name}: asks again when the screen wakes`);
  }
  assert.match(gameFiles('lock-beurten', { template: 'beurten' })['assets/app.js'], /if \(me\) client\.attention\(/);
});

test('quiz-regels: the tests get testGame from a copy of the test entry, next to the bundle the pages get', () => {
  const files = gameFiles('kwis', { template: 'quiz-regels' });
  assert.doesNotMatch(String(files['types/mini-engine.js']), /function testGame/, 'the copy of the served bundle has no testGame');
  assert.match(String(files['types/mini-engine-test.js']), /function testGame/);
  assert.match(String(files['types/mini-engine-test.js']), /from "\.\/mini-engine\.js"/, 'and imports the bundle next to it');
  assert.match(String(files['types/mini-engine-test.d.ts']), /export declare function testGame/);
  assert.match(String(files['tests/logic.test.mjs']), /from '\.\.\/types\/mini-engine-test\.js'/);
  assert.equal(gameFiles('kwis', { template: 'quiz' })['types/mini-engine-test.js'], undefined, 'other templates carry no SDK copy');
});
