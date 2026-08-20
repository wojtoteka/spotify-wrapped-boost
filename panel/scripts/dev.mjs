/**
 * Uruchamia Next w trybie deweloperskim na porcie i adresie z GLOWNEGO .env.
 * Dzieki temu PANEL_PORT/PANEL_HOST sa jedynym miejscem, w ktorym ustawia sie
 * adres panelu — nie trzeba pamietac o drugim komplecie ustawien w panel/.
 */
import { spawn } from 'node:child_process';
import { resolvePanelAddress } from './address.mjs';

const { host, port } = resolvePanelAddress();

spawn('npx', ['next', 'dev', '--port', String(port), '--hostname', host], {
  stdio: 'inherit',
  shell: true,
}).on('exit', (code) => process.exit(code ?? 0));
