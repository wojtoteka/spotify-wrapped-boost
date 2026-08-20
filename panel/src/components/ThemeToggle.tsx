'use client';

import { useEffect, useState } from 'react';

type Theme = 'light' | 'dark' | 'system';

/**
 * Przelacznik motywu. Trzy stany, bo "jak system" to osobny wybor,
 * a nie brak wyboru — inaczej nie da sie wrocic do ustawienia systemowego.
 */
export function ThemeToggle() {
  const [theme, setTheme] = useState<Theme>('system');

  useEffect(() => {
    const stored = localStorage.getItem('theme');
    if (stored === 'dark' || stored === 'light') setTheme(stored);
  }, []);

  function apply(next: Theme) {
    setTheme(next);
    if (next === 'system') {
      localStorage.removeItem('theme');
      delete document.documentElement.dataset.theme;
    } else {
      localStorage.setItem('theme', next);
      document.documentElement.dataset.theme = next;
    }
  }

  return (
    <select
      aria-label="Motyw"
      value={theme}
      onChange={(event) => apply(event.target.value as Theme)}
      style={{ width: 'auto', fontSize: 13, padding: '4px 6px' }}
    >
      <option value="system">Motyw: system</option>
      <option value="light">Motyw: jasny</option>
      <option value="dark">Motyw: ciemny</option>
    </select>
  );
}
