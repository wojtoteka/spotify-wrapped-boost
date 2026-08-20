/** Odczyt i zapis music.json z panelu. */
import { NextResponse } from 'next/server';
import { currentUser } from '@/lib/guard';
import {
  MusicInputSchema,
  readMusicFile,
  withEffectiveChances,
  writeMusicFile,
} from '@/lib/music';

export const dynamic = 'force-dynamic';

export async function GET() {
  if (!(await currentUser())) {
    return NextResponse.json({ error: 'Brak dostepu' }, { status: 401 });
  }

  try {
    return NextResponse.json({ playlists: await readMusicFile() });
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 500 });
  }
}

export async function PUT(request: Request) {
  if (!(await currentUser())) {
    return NextResponse.json({ error: 'Brak dostepu' }, { status: 401 });
  }

  let parsed;
  try {
    parsed = MusicInputSchema.safeParse(await request.json());
  } catch {
    return NextResponse.json({ error: 'Nieprawidlowe zadanie' }, { status: 400 });
  }

  if (!parsed.success) {
    return NextResponse.json(
      {
        error: parsed.error.issues
          .map((issue) => `Wiersz ${Number(issue.path[1] ?? 0) + 1}: ${issue.message}`)
          .join('\n'),
      },
      { status: 400 },
    );
  }

  try {
    const playlists = parsed.data.playlists.map((playlist) => ({
      ...playlist,
      minMinutes: playlist.minMinutes ?? null,
      maxMinutes: playlist.maxMinutes ?? null,
    }));

    await writeMusicFile(playlists);
    return NextResponse.json({ playlists: withEffectiveChances(playlists) });
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 400 });
  }
}
