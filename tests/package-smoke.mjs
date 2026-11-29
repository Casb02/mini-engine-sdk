import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = fileURLToPath(new URL('../', import.meta.url));
const directory = await mkdtemp(join(tmpdir(), 'mini-sdk-package-'));
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const run = (command, args, cwd = directory) => {
  const result = spawnSync(command, args, { cwd, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} failed:\n${result.stdout}\n${result.stderr}`);
  return result.stdout;
};
try {
  run(npm, ['pack', '--pack-destination', directory], root);
  const { version } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  const tarball = join(directory, `casb02-mini-engine-sdk-${version}.tgz`);
  await writeFile(join(directory, 'package.json'), '{"private":true,"type":"module"}\n');
  run(npm, ['install', '--ignore-scripts', '--no-audit', '--no-fund', tarball]);
  run(process.execPath, ['--input-type=module', '-e', "import { MiniEngine, ApiClient, sessionKey } from '@casb02/mini-engine-sdk'; if (typeof MiniEngine !== 'function' || typeof ApiClient !== 'function' || sessionKey('abcdef','host') !== 'mini-engine:ABCDEF:host' || new MiniEngine({code:'ABCDEF',token:'secret'}).realtime.emit('ping') !== false || typeof new MiniEngine({code:'ABCDEF',token:'secret'}).award !== 'function' || typeof new ApiClient().achievements !== 'function' || typeof new ApiClient().listSets !== 'function' || typeof new ApiClient().createSet !== 'function') throw Error('bad exports');"]);
  run(npm, ['exec', '--offline', '--', 'create-mini-game', 'packed-vote']);
  const manifest = JSON.parse(await readFile(join(directory, 'packed-vote/manifest.json'), 'utf8'));
  if (manifest.id !== 'packed-vote') throw new Error('Packed CLI did not generate the game');
  run(npm, ['exec', '--offline', '--', 'create-mini-game', 'packed-quiz', '--template', 'quiz', '--look', 'mini-engine-ui', '--lang', 'nl']);
  const quiz = JSON.parse(await readFile(join(directory, 'packed-quiz/manifest.json'), 'utf8'));
  if (quiz.set_kinds?.[0]?.id !== 'questions') throw new Error('Packed CLI did not generate the quiz template');
  await readFile(join(directory, 'packed-quiz/assets/ui/fonts/dm-sans.woff2'));
  // The defineGame template carries a copy of the SDK for its tests, and they pass from the installed package.
  run(npm, ['exec', '--offline', '--', 'create-mini-game', 'packed-rules', '--template', 'quiz-regels']);
  run(process.execPath, ['--test', 'tests/logic.test.mjs'], join(directory, 'packed-rules'));
  run(process.execPath, ['--input-type=module', '-e', "import { defineGame, runGame, testGame, GameRejection } from '@casb02/mini-engine-sdk'; if (![defineGame, runGame, testGame, GameRejection].every(item => typeof item === 'function')) throw Error('bad game exports');"]);
  // testGame is in the test entry (and, in Node, the package root), never in the bundle the engine serves.
  run(process.execPath, ['--input-type=module', '-e', "import { testGame, GameRejection } from '@casb02/mini-engine-sdk/test'; import * as root from '@casb02/mini-engine-sdk'; if (typeof testGame !== 'function' || root.testGame !== testGame || root.GameRejection !== GameRejection) throw Error('bad test entry');"]);
  const served = await readFile(join(directory, 'node_modules/@casb02/mini-engine-sdk/dist/mini-engine.js'), 'utf8');
  if (/function testGame/.test(served)) throw new Error('dist/mini-engine.js still holds testGame');
  await writeFile(join(directory, 'bundled.ts'), "import { runGame } from '@casb02/mini-engine-sdk'; import { testGame } from '@casb02/mini-engine-sdk/test'; void runGame; void testGame;\n");
  run(process.execPath, [join(root, 'node_modules/typescript/bin/tsc'), '--strict', '--noEmit', '--target', 'es2022', '--module', 'esnext', '--moduleResolution', 'bundler', 'bundled.ts']);
  await writeFile(join(directory, 'consumer.ts'), "import { MiniEngine, type Snapshot } from '@casb02/mini-engine-sdk'; const engine = new MiniEngine<{votes:number}, {prompt:string}>({code:'ABCDEF',token:'secret'}); engine.on('snapshot', room => { const prompt: string = room.settings.prompt; void prompt; }); void engine; let snapshot: Snapshot | null = null; void snapshot;\n");
  run(process.execPath, [join(root, 'node_modules/typescript/bin/tsc'), '--strict', '--noEmit', '--target', 'es2022', '--module', 'nodenext', '--moduleResolution', 'nodenext', 'consumer.ts']);
  console.log('Packed artifact installed without scripts; ESM exports, declarations and installed CLI work.');
} finally {
  await rm(directory, { recursive: true, force: true });
}
