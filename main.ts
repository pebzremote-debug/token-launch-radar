// Token Launch Radar — entry point (Node 22, standard library only, no build step).
//
//   node main.ts [--input <snapshot.json|dir>] [--output <dir>]
//
// Reads the sealed snapshot (default /input/snapshot.json), scores every board protocol
// with the model in lib/model.ts, then writes into the output directory (default /output,
// or $MAKEFUN_OUTPUT_DIR outside the grader's container):
//
//   board.json    the ranked board: { rows: [...] }
//   data.js       the same board plus the calibration table, as window.RADAR
//   dashboard/    this repository's static dashboard, copied
//   screenshots/  this repository's screenshots, copied (3 required)
//   dossier.json  written last, with the vendored make.fun library, from the copied
//                 dashboard and screenshots — the scorer rebuilds it and compares bytes
//
// Local run:  mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input ../token-radar-01-kit/input/snapshot.json

import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { boardIssue, buildRadar, dataScript, parseSnapshot } from './lib/model.ts';
import { buildDossier } from './vendor/makefun-board.ts';

const repoDir = fileURLToPath(new URL('.', import.meta.url));

/** The dossier caps the scorer grades with: text shapes the bytes, the rest only refuse. */
const DOSSIER_CAPS = {
  text_max_bytes: 65_536,
  screenshots: { max: 4, max_bytes: 524_288 },
  dashboard: { max_files: 400, max_bytes: 4_194_304 },
};
const SHOT_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;

function fail(message: string): never {
  process.stderr.write(`token launch radar: ${message}\n`);
  process.exit(1);
}

/** `--name value` or `--name=value` from argv, else the fallback. */
function argValue(name: string, fallback: string): string {
  const args = process.argv.slice(2);
  const at = args.indexOf(`--${name}`);
  if (at >= 0) {
    const v = args[at + 1];
    if (v === undefined) fail(`--${name} needs a value`);
    return v;
  }
  const eq = args.find((a) => a.startsWith(`--${name}=`));
  return eq === undefined ? fallback : eq.slice(name.length + 3);
}

const inputArg = argValue('input', '/input');
const snapshotPath = inputArg.endsWith('.json') ? inputArg : join(inputArg, 'snapshot.json');
if (!existsSync(snapshotPath)) fail(`no snapshot at ${snapshotPath} — pass --input <snapshot.json|directory> or mount the sealed /input`);
const outDir = argValue('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');

let snapshot;
try {
  snapshot = parseSnapshot(readFileSync(snapshotPath, 'utf8'));
} catch (err) {
  fail(err instanceof Error ? err.message : String(err));
}
const radar = buildRadar(snapshot!);
const issue = boardIssue(radar.rows, snapshot!);
if (issue !== null) fail(`the model wrote a board the gate refuses: ${issue}`);

/** Copy a directory's regular files (no dotfiles, no nesting) into the output tree. */
function copyFlat(from: string, to: string): string[] {
  if (!existsSync(from)) return [];
  mkdirSync(to, { recursive: true });
  // The grader reads the output as another user: copied files keep the repo's
  // read-only modes and a strict umask can close the new directories, so set
  // the modes the output tree must carry (dirs 0755, files 0644) explicitly.
  chmodSync(to, 0o755);
  const names: string[] = [];
  for (const name of readdirSync(from).sort()) {
    if (name.startsWith('.')) continue;
    const src = join(from, name);
    if (!statSync(src).isFile()) continue;
    const dest = join(to, name);
    copyFileSync(src, dest);
    chmodSync(dest, 0o644);
    names.push(name);
  }
  return names;
}

mkdirSync(outDir, { recursive: true });

/** Write an output file, then pin its mode: the grader reads the output as
 *  another user, and a strict umask would otherwise leave it private (0600). */
function writeOut(name: string, content: string): void {
  const path = join(outDir, name);
  writeFileSync(path, content);
  chmodSync(path, 0o644);
}

writeOut('board.json', `${JSON.stringify({ rows: radar.rows })}\n`);
writeOut('data.js', dataScript(radar));

const dashFiles = copyFlat(join(repoDir, 'dashboard'), join(outDir, 'dashboard'));
if (dashFiles.length === 0) fail('dashboard/ is empty: the page is half the entry');

const shots = copyFlat(join(repoDir, 'screenshots'), join(outDir, 'screenshots'));
if (shots.length < 3) fail(`screenshots/ holds ${shots.length} image(s): hand in 3 — the board, a detail view, a filtered view`);
for (const name of shots) {
  if (!SHOT_NAME.test(name)) fail(`screenshots/${name}: a name is letters, digits and . _ -, 1 to 128 characters`);
}

// Last, from the copies: the dossier the judge reads.
writeOut('dossier.json', buildDossier(outDir, DOSSIER_CAPS));

process.stdout.write(
  `token launch radar: ${radar.counts.protocols} protocols (${radar.counts.tokenised} trading, ${radar.counts.pre_token} pre-token), ` +
    `board of ${radar.counts.board} rows (${radar.counts.watchlist} watchlist + ${radar.counts.below_floor} below the floor), model ${radar.model_version}\n` +
    `token launch radar: wrote board.json, data.js, dashboard/ (${dashFiles.length} files), screenshots/ (${shots.length} images), dossier.json into ${outDir}\n`,
);
