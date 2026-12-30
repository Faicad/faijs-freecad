/**
 * Subprocess runner for the P2-3 conversion-only acceptance test.
 *
 * The conversion of large real FreeCAD documents (Doors_windows: 1008 objects)
 * blocks the worker event loop for several minutes; running it inside the
 * vitest worker trips birpc's 60s `onTaskUpdate` timeout. Run it here and print
 * a single machine-readable summary line instead.
 *
 * Usage: node --import tsx scripts/p2-3-convert-runner.ts <input.FCStd>
 */
import '@faicad/faijs';
import { convertFcstdFile } from '../src/convert.js';

async function main(): Promise<void> {
  const input = process.argv[2];
  if (!input) throw new Error('usage: p2-3-convert-runner.ts <input.FCStd>');
  const summary = await convertFcstdFile(input);
  console.log('P2_3_SUMMARY ' + JSON.stringify({
    ok: summary.ok,
    counts: summary.counts,
    gaps: summary.gaps,
  }));
}

main().catch((err) => {
  console.error(err instanceof Error ? (err.stack ?? err.message) : String(err));
  process.exit(1);
});