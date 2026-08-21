/**
 * Wspolne uruchamianie Next z poprawka na exFAT.
 *
 * Kazde wywolanie Next (dev, build, start) idzie przez ten helper, dzieki
 * czemu `scripts/exfat-readlink-fix.cjs` jest doladowany w procesie Next
 * i we wszystkich jego procesach potomnych. Szczegoly problemu opisane sa
 * w naglowku tamtego pliku.
 */
import { spawn } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptsDir = dirname(fileURLToPath(import.meta.url));
// ukosniki w przod, bo NODE_OPTIONS traktuje `\` jako znak ucieczki i zjada go
const fixPath = resolve(scriptsDir, 'exfat-readlink-fix.cjs').replace(/\\/g, '/');

/** NODE_OPTIONS przyjmuje sciezki w cudzyslowach, wiec spacje sa bezpieczne. */
function withFix(nodeOptions) {
  const preload = `--require "${fixPath}"`;
  return nodeOptions ? `${nodeOptions} ${preload}` : preload;
}

export function runNext(args) {
  const child = spawn('npx', ['next', ...args], {
    stdio: 'inherit',
    shell: true,
    env: { ...process.env, NODE_OPTIONS: withFix(process.env.NODE_OPTIONS) },
  });

  child.on('exit', (code) => process.exit(code ?? 0));
  return child;
}
