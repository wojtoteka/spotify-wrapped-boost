/**
 * Logowanie do panelu — Auth.js (next-auth v5).
 *
 * Konta trzymamy w tabeli `panel_users`, hasla jako skroty bcrypt. Sesja jest
 * w JWT, wiec nie potrzeba adaptera bazy ani osobnych tabel sesji — panel ma
 * jednego, moze dwoch uzytkownikow, a nie tysiace.
 *
 * Prosta zapora: piec nieudanych prob z jednego adresu e-mail blokuje
 * logowanie na 15 minut. Licznik siedzi w pamieci procesu, co przy jednym
 * dlugo dzialajacym serwerze w zupelnosci wystarcza.
 */
import 'server-only';
import NextAuth, { type NextAuthConfig } from 'next-auth';
import Credentials from 'next-auth/providers/credentials';
import bcrypt from 'bcryptjs';
import type { RowDataPacket } from 'mysql2';
import { panelEnv, requireAuthSecret } from './env';
import { execute, queryOne } from './db';

const MAX_ATTEMPTS = 5;
const LOCKOUT_MS = 15 * 60 * 1000;

interface Attempt {
  count: number;
  firstAt: number;
}

const attempts = new Map<string, Attempt>();

function locked(key: string): boolean {
  const entry = attempts.get(key);
  if (!entry) return false;

  if (Date.now() - entry.firstAt > LOCKOUT_MS) {
    attempts.delete(key);
    return false;
  }
  return entry.count >= MAX_ATTEMPTS;
}

function noteFailure(key: string): void {
  const entry = attempts.get(key);
  if (!entry || Date.now() - entry.firstAt > LOCKOUT_MS) {
    attempts.set(key, { count: 1, firstAt: Date.now() });
    return;
  }
  entry.count += 1;
}

interface PanelUserRow extends RowDataPacket {
  id: number;
  email: string;
  password_hash: string;
}

export const authConfig: NextAuthConfig = {
  secret: requireAuthSecret(),
  session: { strategy: 'jwt', maxAge: 30 * 24 * 60 * 60 },
  pages: { signIn: '/signin' },
  trustHost: true,

  providers: [
    Credentials({
      name: 'Panel',
      credentials: {
        email: { label: 'Adres e-mail', type: 'email' },
        password: { label: 'Haslo', type: 'password' },
      },
      async authorize(raw) {
        const email = String(raw?.email ?? '').trim().toLowerCase();
        const password = String(raw?.password ?? '');
        if (!email || !password) return null;

        if (locked(email)) return null;

        const user = await queryOne<PanelUserRow>(
          'SELECT id, email, password_hash FROM panel_users WHERE email = ? LIMIT 1',
          [email],
        );

        if (!user) {
          // porownanie z atrapa skrotu wyrownuje czas odpowiedzi, zeby
          // nie dalo sie odgadnac po opoznieniu, czy konto istnieje
          await bcrypt.compare(password, '$2a$12$invalidinvalidinvalidinvalidinvalidinvalidinvalidinv');
          noteFailure(email);
          return null;
        }

        if (!(await bcrypt.compare(password, user.password_hash))) {
          noteFailure(email);
          return null;
        }

        attempts.delete(email);
        await execute('UPDATE panel_users SET last_login_at = NOW() WHERE id = ?', [user.id]);

        return { id: String(user.id), email: user.email, name: user.email };
      },
    }),
  ],

  callbacks: {
    jwt({ token, user }) {
      if (user) token.sub = user.id;
      return token;
    },
    session({ session, token }) {
      if (token.sub) session.user.id = token.sub;
      return session;
    },
  },
};

export const { handlers, auth, signIn, signOut } = NextAuth(authConfig);

/** Adres, pod ktorym panel jest wystawiony — do komunikatow w interfejsie. */
export const panelAddress = `http://${panelEnv.host}:${panelEnv.port}`;
