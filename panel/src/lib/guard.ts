/**
 * Ochrona stron i tras API.
 *
 * Panel nie korzysta z middleware Auth.js, bo to biegloby na runtime Edge,
 * gdzie sterownik MySQL nie dziala. Kazda strona i trasa sprawdza sesje sama —
 * jeden dodatkowy wiersz kodu w zamian za brak calej warstwy komplikacji.
 */
import 'server-only';
import { redirect } from 'next/navigation';
import { auth } from './auth';

export interface PanelUser {
  id: string;
  email: string;
}

/** Dla stron: brak sesji przenosi na logowanie. */
export async function requireUser(): Promise<PanelUser> {
  const session = await auth();
  if (!session?.user?.email) redirect('/signin');

  return { id: session.user.id ?? '', email: session.user.email };
}

/** Dla tras API: brak sesji zwraca null, a wywolujacy odpowiada 401. */
export async function currentUser(): Promise<PanelUser | null> {
  const session = await auth();
  if (!session?.user?.email) return null;

  return { id: session.user.id ?? '', email: session.user.email };
}
