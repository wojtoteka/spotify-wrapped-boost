/** Zywy stan workera dla pulpitu, odpytywany co kilka sekund. */
import { NextResponse } from 'next/server';
import { currentUser } from '@/lib/guard';
import { getControl } from '@/lib/control';
import { getWorkerStatus } from '@/lib/stats';
import { readWorkerProcess } from '@/lib/worker';

export const dynamic = 'force-dynamic';

export async function GET() {
  if (!(await currentUser())) {
    return NextResponse.json({ error: 'Brak dostepu' }, { status: 401 });
  }

  try {
    const [status, control] = await Promise.all([getWorkerStatus(), getControl()]);
    // stan procesu czytany jest z pliku blokady, wiec nie dotyka bazy
    return NextResponse.json({ status, control, process: readWorkerProcess() });
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 500 });
  }
}
