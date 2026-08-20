/**
 * Rozszerzenie typow Auth.js o identyfikator uzytkownika w sesji.
 * Bez tego session.user.id nie istnieje w typach, mimo ze wypelniamy je
 * w callbacku `session`.
 */
import 'next-auth';

declare module 'next-auth' {
  interface Session {
    user: {
      id: string;
      email: string;
      name?: string | null;
      image?: string | null;
    };
  }
}
