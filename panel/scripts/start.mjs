/** Uruchamia zbudowany panel na porcie i adresie z glownego .env. */
import { spawn } from 'node:child_process';
import { resolvePanelAddress } from './address.mjs';

const { host, port } = resolvePanelAddress();

spawn('npx', ['next', 'start', '--port', String(port), '--hostname', host], {
  stdio: 'inherit',
  shell: true,
}).on('exit', (code) => process.exit(code ?? 0));
