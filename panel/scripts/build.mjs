/**
 * Buduje panel produkcyjnie, z poprawka na exFAT (patrz run-next.mjs).
 *
 * `--webpack`, bo od wersji 16 Next domyslnie bierze Turbopacka. Jest napisany
 * w Rust, wiec poprawka na `readlink` go nie obejmuje, a do tego tworzy
 * dowiazania symboliczne, ktorych exFAT nie zna.
 */
import { runNext } from './run-next.mjs';

runNext(['build', '--webpack']);
