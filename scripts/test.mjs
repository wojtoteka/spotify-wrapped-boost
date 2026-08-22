/**
 * Uruchamianie testow jednostkowych.
 *
 * Po co osobny skrypt zamiast samego `node --test`: wbudowany runner Node-a
 * potrafi sam znalezc pliki testowe, ale rozpoznawanie rozszerzenia .ts
 * zalezy od wersji, a rozwijanie wzorca `tests/*.test.ts` musialby zrobic
 * shell - czego PowerShell na Windowsie nie robi. Skrypt zbiera wiec liste
 * plikow sam i podaje ja Node-owi jawnie, dzieki czemu `npm test` dziala
 * tak samo na Windowsie, na VPS-ie i w CI.
 *
 * Argumenty po `--` ida prosto do Node-a, np.:
 *   npm test -- --test-name-pattern "okno ciszy"
 *   npm test -- --watch
 */
import { spawn } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const testsDir = join(root, 'tests');

/** Wszystkie pliki *.test.ts, rekurencyjnie, w stabilnej kolejnosci. */
function collectTests(dir) {
  const found = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) found.push(...collectTests(full));
    else if (entry.name.endsWith('.test.ts')) found.push(full);
  }
  return found.sort();
}

if (!existsSync(testsDir)) {
  console.error(`Brak katalogu z testami: ${testsDir}`);
  process.exit(1);
}

const files = collectTests(testsDir);
if (files.length === 0) {
  console.error(`Nie znaleziono ani jednego pliku *.test.ts w ${testsDir}`);
  process.exit(1);
}

const passthrough = process.argv.slice(2);
// czytelny raport zamiast surowego TAP-a; uzytkownik moze narzucic swoj
const reporter = passthrough.some((arg) => arg.startsWith('--test-reporter'))
  ? []
  : ['--test-reporter=spec'];

const args = [
  // tsx tlumaczy TypeScript w locie, testy nie wymagaja wiec budowania dist/
  '--import',
  'tsx',
  '--test',
  ...reporter,
  ...passthrough,
  ...files.map((file) => relative(root, file)),
];

const child = spawn(process.execPath, args, { cwd: root, stdio: 'inherit' });

child.on('error', (err) => {
  console.error('Nie udalo sie uruchomic testow', err);
  process.exit(1);
});

child.on('exit', (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  else process.exit(code ?? 1);
});
