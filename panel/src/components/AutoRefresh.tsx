'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';

/**
 * Odswieza dane renderowane po stronie serwera.
 *
 * Karta stanu odpytuje /api/status co 5 sekund sama z siebie, ale kafelki
 * z podsumowaniem i tabela sesji powstaja w komponencie serwerowym, wiec bez
 * tego stalyby w miejscu do czasu recznego przeladowania strony. Odswiezanie
 * jest rzadsze niz stan na zywo, bo za kazdym razem oznacza zapytania do bazy,
 * a minuty i tak przyrastaja powoli.
 *
 * router.refresh() nie gubi stanu komponentow klienckich ani pozycji
 * przewijania, wiec da sie z tego korzystac w tle.
 */
export function AutoRefresh({ seconds = 30 }: { seconds?: number }) {
  const router = useRouter();

  useEffect(() => {
    const timer = setInterval(() => router.refresh(), Math.max(5, seconds) * 1000);
    return () => clearInterval(timer);
  }, [router, seconds]);

  return null;
}
