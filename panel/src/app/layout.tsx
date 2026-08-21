import type { Metadata, Viewport } from 'next';
import { auth, signOut } from '@/lib/auth';
import { ThemeToggle } from '@/components/ThemeToggle';
import { NavLink } from '@/components/NavLink';
import './globals.css';

export const metadata: Metadata = {
  title: 'spotify-wrapped-boost',
  description: 'Panel sterowania i statystyk',
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
};

/**
 * Skrypt ustawiajacy motyw jeszcze przed pierwszym malowaniem strony.
 * Bez tego przy wybranym motywie ciemnym mignelaby biala strona.
 */
const THEME_BOOTSTRAP = `
try {
  var t = localStorage.getItem('theme');
  if (t === 'dark' || t === 'light') document.documentElement.dataset.theme = t;
} catch (e) {}
`;

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const session = await auth();

  return (
    <html lang="pl">
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOTSTRAP }} />
      </head>
      <body>
        {session?.user ? (
          <>
            <header className="topbar">
              <div className="topbar-inner">
                <div className="brand">
                  spotify-wrapped-boost
                  <span>panel sterowania</span>
                </div>

                <nav className="nav">
                  <NavLink href="/">Pulpit</NavLink>
                  <NavLink href="/statystyki">Statystyki</NavLink>
                  <NavLink href="/playlisty">Playlisty</NavLink>
                  <NavLink href="/logi">Logi</NavLink>
                </nav>

                <div className="topbar-right">
                  <ThemeToggle />
                  <span className="faint">{session.user.email}</span>
                  <form
                    action={async () => {
                      'use server';
                      await signOut({ redirectTo: '/signin' });
                    }}
                  >
                    <button type="submit">Wyloguj</button>
                  </form>
                </div>
              </div>
            </header>

            <main className="shell">
              {children}

              <footer className="foot">
                <span>Projekt edukacyjny, automatyzacja odtwarzania lamie regulamin Spotify.</span>
                <span>Panel nie jest przeznaczony do wystawiania w internecie bez ochrony.</span>
              </footer>
            </main>
          </>
        ) : (
          children
        )}
      </body>
    </html>
  );
}
