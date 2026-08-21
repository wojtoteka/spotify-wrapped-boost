/** Uruchomienie, zatrzymanie i restart procesu workera, odpowiednik `npm start`. */
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { currentUser } from '@/lib/guard';
import { readWorkerProcess, restartWorker, startWorker, stopWorker } from '@/lib/worker';

export const dynamic = 'force-dynamic';

const BodySchema = z.object({
  action: z.enum(['start', 'stop', 'restart']),
});

const ACTIONS = {
  start: startWorker,
  stop: stopWorker,
  restart: restartWorker,
} as const;

export async function POST(request: Request) {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: 'Brak dostepu' }, { status: 401 });

  let parsed;
  try {
    parsed = BodySchema.safeParse(await request.json());
  } catch {
    return NextResponse.json({ error: 'Nieprawidlowe zadanie' }, { status: 400 });
  }

  if (!parsed.success) {
    return NextResponse.json({ error: 'Nieznane polecenie' }, { status: 400 });
  }

  try {
    const process = await ACTIONS[parsed.data.action](user.email);
    return NextResponse.json({ process });
  } catch (err) {
    // 409, bo to zwykle konflikt ze stanem faktycznym ("juz dziala",
    // "nie dziala"), a nie blad w tresci zadania
    return NextResponse.json(
      { error: (err as Error).message, process: readWorkerProcess() },
      { status: 409 },
    );
  }
}
