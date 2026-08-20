/** Wstrzymanie i wznowienie workera. */
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { currentUser } from '@/lib/guard';
import { getControl, pauseWorker, resumeWorker } from '@/lib/control';

export const dynamic = 'force-dynamic';

const BodySchema = z.object({
  action: z.enum(['pause', 'resume']),
  // null = pauza bezterminowa, do recznego wznowienia
  minutes: z.number().int().min(1).max(10080).nullable().optional(),
  reason: z.string().max(190).optional(),
});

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
    return NextResponse.json(
      { error: parsed.error.issues.map((issue) => issue.message).join('; ') },
      { status: 400 },
    );
  }

  const { action, minutes, reason } = parsed.data;

  try {
    if (action === 'resume') {
      await resumeWorker(user.email);
    } else {
      await pauseWorker(minutes ?? null, reason ?? '', user.email);
    }
    return NextResponse.json({ control: await getControl() });
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 400 });
  }
}
