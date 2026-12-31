/**
 * Uruchamia Next w trybie deweloperskim na porcie i adresie z GLOWNEGO .env.
 * Dzieki temu PANEL_PORT/PANEL_HOST sa jedynym miejscem, w ktorym ustawia sie
 * adres panelu, nie trzeba pamietac o drugim komplecie ustawien w panel/.
 */
import { resolvePanelAddress } from './address.mjs';
import { runNext } from './run-next.mjs';

const { host, port } = resolvePanelAddress();

// --webpack z tego samego powodu, co w build.mjs
runNext(['dev', '--webpack', '--port', String(port), '--hostname', host]);
