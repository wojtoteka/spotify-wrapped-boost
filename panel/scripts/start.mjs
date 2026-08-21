/** Uruchamia zbudowany panel na porcie i adresie z glownego .env. */
import { resolvePanelAddress } from './address.mjs';
import { runNext } from './run-next.mjs';

const { host, port } = resolvePanelAddress();

runNext(['start', '--port', String(port), '--hostname', host]);
