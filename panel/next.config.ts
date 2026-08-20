import type { NextConfig } from 'next';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';

const panelRoot = dirname(fileURLToPath(import.meta.url));

/**
 * Panel jest narzedziem wewnetrznym, nie strona publiczna — stad wylaczone
 * naglowki reklamujace Next i zaostrzone naglowki bezpieczenstwa.
 *
 * `serverExternalPackages` trzyma sterownik MySQL i bcrypt poza bundlem
 * webpacka; oba maja czesci natywne, ktorych pakowanie konczy sie bledami.
 */
const nextConfig: NextConfig = {
  poweredByHeader: false,
  reactStrictMode: true,
  serverExternalPackages: ['mysql2', 'bcryptjs'],
  // panel ma wlasny package-lock, wiec Next musi wiedziec, ze korzeniem jest
  // katalog panel/, a nie katalog nadrzedny projektu z drugim lockfile'em
  outputFileTracingRoot: panelRoot,

  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'no-referrer' },
          { key: 'X-Robots-Tag', value: 'noindex, nofollow' },
        ],
      },
    ];
  },
};

export default nextConfig;
