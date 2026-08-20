import { redirect } from 'next/navigation';
import { auth, signIn } from '@/lib/auth';

export const dynamic = 'force-dynamic';

/**
 * Logowanie do panelu.
 *
 * Formularz wysyla dane akcja serwerowa, wiec dziala takze przy wylaczonym
 * JavaScripcie. Komunikat o bledzie jest celowo jeden i ogolny — rozroznianie
 * "nie ma takiego konta" od "zle haslo" podpowiadaloby, ktore adresy istnieja.
 */
export default async function SignInPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const session = await auth();
  if (session?.user) redirect('/');

  const { error } = await searchParams;

  async function login(formData: FormData) {
    'use server';
    try {
      await signIn('credentials', {
        email: String(formData.get('email') ?? ''),
        password: String(formData.get('password') ?? ''),
        redirectTo: '/',
      });
    } catch (err) {
      // Auth.js sygnalizuje udane przekierowanie wyjatkiem — ten musi przejsc dalej
      if (err instanceof Error && err.message === 'NEXT_REDIRECT') throw err;
      if ((err as { digest?: string }).digest?.startsWith('NEXT_REDIRECT')) throw err;
      redirect('/signin?error=1');
    }
  }

  return (
    <div className="signin-page">
      <div className="signin-box">
        <h1>spotify-wrapped-auto</h1>
        <p>Panel sterowania. Zaloguj sie kontem zalozonym poleceniem npm run panel:user.</p>

        {error && <div className="note note-bad">Nieprawidlowy adres e-mail lub haslo.</div>}

        <form action={login}>
          <label htmlFor="email">Adres e-mail</label>
          <input id="email" name="email" type="email" autoComplete="username" required autoFocus />

          <label htmlFor="password">Haslo</label>
          <input
            id="password"
            name="password"
            type="password"
            autoComplete="current-password"
            required
          />

          <button type="submit" className="primary">
            Zaloguj
          </button>
        </form>
      </div>
    </div>
  );
}
