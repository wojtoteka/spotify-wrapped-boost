/**
 * Chowanie okna Chrome na Windowsie.
 *
 * Odtwarzanie wymaga Widevine, a ten dziala wylacznie w trybie okienkowym
 * (HEADLESS=true zabija DRM). Na VPS okno laduje na wirtualnym ekranie Xvfb
 * i nikt go nie oglada, ale na zwyklym komputerze Chrome wyskakuje uzytkownikowi
 * przed oczami i zabiera focus.
 *
 * Rozwiazanie: okno zostaje realne i renderowane, tylko ladujemy je poza
 * obszarem monitorow i zdejmujemy z paska zadan (WS_EX_TOOLWINDOW). Wazne, ze
 * NIE uzywamy ShowWindow(SW_HIDE) ani minimalizacji - Chrome przestaje wtedy
 * produkowac klatki, co potrafi zamrozic interfejs web playera.
 *
 * Robota idzie przez maly skrypt PowerShella (user32.dll), bo Node bez
 * natywnych dodatkow nie siegnie do WinAPI. Skrypt pilnuje okien w petli:
 * Chrome potrafi otworzyc kolejne okno albo przywrocic pozycje z profilu.
 */
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { basename, resolve as resolvePath } from 'node:path';
import type { Env } from '../config/env.js';
import type { Logger } from '../util/logger.js';

/** Uchwyt pozwalajacy zatrzymac pilnowanie okna razem z przegladarka. */
export interface WindowHider {
  stop(): void;
}

/** Wspolrzedne, na ktore ladzie okno. Ponizej -32000 WinAPI juz nie siega. */
const OFFSCREEN_X = -32000;
const OFFSCREEN_Y = -32000;

/** Argument Chrome ustawiajacy pozycje okna juz przy starcie. */
export const OFFSCREEN_WINDOW_ARG = `--window-position=${OFFSCREEN_X},${OFFSCREEN_Y}`;

/** Czy w tym uruchomieniu chowamy okno przegladarki. */
export function shouldHideWindow(env: Env, requested: boolean): boolean {
  return requested && env.HIDE_BROWSER_WINDOW && !env.HEADLESS && process.platform === 'win32';
}

/**
 * Nazwa procesu przegladarki, po niej skrypt szuka okien.
 * Filtr po nazwie zawezamy pozniej katalogiem profilu, wiec prywatny Chrome
 * uzytkownika nigdy nie wpada w te siec.
 */
function browserProcessName(env: Env): string {
  const exe = env.CHROME_EXECUTABLE_PATH
    ? basename(env.CHROME_EXECUTABLE_PATH)
    : env.BROWSER_CHANNEL.startsWith('msedge')
      ? 'msedge.exe'
      : 'chrome.exe';

  // nazwa trafia do zapytania WQL, wiec dopuszczamy tylko nieszkodliwe znaki
  return /^[\w.-]+\.exe$/i.test(exe) ? exe : 'chrome.exe';
}

/**
 * Skrypt pilnujacy okien.
 *
 * Parametry ida przez zmienne srodowiskowe, dzieki czemu sciezki ze spacjami
 * i apostrofami nie wymagaja zadnego cytowania.
 */
const HIDER_SCRIPT = `# Generowany automatycznie przez src/core/window.ts, nie edytuj recznie.
$ErrorActionPreference = 'SilentlyContinue'
$ProgressPreference = 'SilentlyContinue'

$needle = ($env:SWB_PROFILE_DIR).ToLower()
$parent = [int]$env:SWB_PARENT_PID
$procName = $env:SWB_PROC_NAME
$offX = ${OFFSCREEN_X}
$offY = ${OFFSCREEN_Y}

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class SwbWindows
{
    private delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    [DllImport("user32.dll")] private static extern bool EnumWindows(EnumWindowsProc cb, IntPtr lParam);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetClassName(IntPtr hWnd, StringBuilder buf, int max);
    [DllImport("user32.dll")] private static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
    [DllImport("user32.dll")] private static extern bool SetWindowPos(IntPtr hWnd, IntPtr after, int x, int y, int cx, int cy, uint flags);
    [DllImport("user32.dll")] private static extern bool ShowWindow(IntPtr hWnd, int cmd);
    [DllImport("user32.dll")] private static extern int GetWindowLong(IntPtr hWnd, int index);
    [DllImport("user32.dll")] private static extern int SetWindowLong(IntPtr hWnd, int index, int value);

    [StructLayout(LayoutKind.Sequential)]
    private struct RECT { public int Left; public int Top; public int Right; public int Bottom; }

    private const int GWL_EXSTYLE = -20;
    private const int WS_EX_TOOLWINDOW = 0x00000080;
    private const int WS_EX_APPWINDOW = 0x00040000;
    private const int SW_HIDE = 0;
    private const int SW_SHOWNOACTIVATE = 4;
    private const uint SWP_NOSIZE = 0x0001;
    private const uint SWP_NOZORDER = 0x0004;
    private const uint SWP_NOACTIVATE = 0x0010;

    // Przesuwa poza ekran wszystkie okna podanych procesow i zdejmuje je
    // z paska zadan. Zwraca liczbe okien ruszonych w tym przebiegu.
    public static int Hide(uint[] pids, int x, int y)
    {
        int moved = 0;

        EnumWindows(delegate(IntPtr hWnd, IntPtr lParam)
        {
            if (!IsWindowVisible(hWnd)) return true;

            uint owner;
            GetWindowThreadProcessId(hWnd, out owner);
            if (Array.IndexOf(pids, owner) < 0) return true;

            StringBuilder cls = new StringBuilder(160);
            GetClassName(hWnd, cls, cls.Capacity);
            if (!cls.ToString().StartsWith("Chrome_WidgetWin_")) return true;

            RECT r;
            if (!GetWindowRect(hWnd, out r)) return true;

            // pomijamy drobiazgi w rodzaju podpowiedzi i okien pomocniczych
            if (r.Right - r.Left < 80 || r.Bottom - r.Top < 80) return true;

            // Dwie sprawy do zalatwienia, kazda osobno: pozycja poza ekranem
            // i brak przycisku na pasku zadan. Chrome dostaje --window-position
            // juz przy starcie, wiec czesto zostaje tu samo zdjecie z paska.
            int exStyle = GetWindowLong(hWnd, GWL_EXSTYLE);
            bool offscreen = r.Left <= x && r.Top <= y;
            bool offTaskbar = (exStyle & WS_EX_TOOLWINDOW) != 0;
            if (offscreen && offTaskbar) return true;

            // kolejnosc ma znaczenie: pasek zadan zdejmuje przycisk dopiero
            // wtedy, gdy styl zmienia sie przy niewidocznym oknie
            ShowWindow(hWnd, SW_HIDE);

            if (!offTaskbar)
            {
                SetWindowLong(hWnd, GWL_EXSTYLE, (exStyle | WS_EX_TOOLWINDOW) & ~WS_EX_APPWINDOW);
            }

            if (!offscreen)
            {
                SetWindowPos(hWnd, IntPtr.Zero, x, y, 0, 0, SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE);
            }

            // SW_SHOWNOACTIVATE, a nie SW_SHOW: okno wraca do zycia, ale nie
            // zabiera focusu temu, przy czym akurat siedzi uzytkownik
            ShowWindow(hWnd, SW_SHOWNOACTIVATE);
            moved++;
            return true;
        }, IntPtr.Zero);

        return moved;
    }
}
'@

$pids = @()
$sinceRefresh = 0

while ($true) {
    # bez zywego rodzica skrypt nie ma czego pilnowac
    if (-not (Get-Process -Id $parent -ErrorAction SilentlyContinue)) { break }

    # lista procesow przegladarki jest droga (WMI), wiec odswiezamy ja rzadko:
    # gdy jest pusta albo raz na ~30 sekund
    if ($pids.Count -eq 0 -or $sinceRefresh -ge 15) {
        $pids = @(
            Get-CimInstance Win32_Process -Filter "Name = '$procName'" |
                Where-Object {
                    $_.CommandLine -and
                    $_.CommandLine.ToLower().Contains($needle) -and
                    $_.CommandLine -notmatch '--type='
                } |
                ForEach-Object { [uint32]$_.ProcessId }
        )
        $sinceRefresh = 0
    } else {
        $sinceRefresh++
    }

    if ($pids.Count -gt 0) {
        $moved = [SwbWindows]::Hide([uint32[]]$pids, $offX, $offY)
        if ($moved -gt 0) { Write-Output "schowano okien: $moved" }
    }

    Start-Sleep -Milliseconds 2000
}
`;

/**
 * Startuje pilnowanie okna.
 *
 * Awaria skryptu nigdy nie przerywa pracy programu: widoczne okno jest
 * uciazliwe, ale odtwarzanie idzie dalej.
 */
export function startWindowHider(env: Env, log: Logger, profileDir: string): WindowHider | null {
  const scriptPath = resolvePath(env.DATA_DIR, 'ukryj-okno.ps1');

  try {
    mkdirSync(resolvePath(env.DATA_DIR), { recursive: true });
    writeFileSync(scriptPath, HIDER_SCRIPT, 'utf8');
  } catch (err) {
    log.warn('Nie udalo sie przygotowac skryptu chowajacego okno, okno zostanie widoczne', err);
    return null;
  }

  let child;
  try {
    child = spawn(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-WindowStyle',
        'Hidden',
        '-File',
        scriptPath,
      ],
      {
        // bez tego mignelaby konsola PowerShella, czyli dokladnie to,
        // czego probujemy sie pozbyc
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          ...process.env,
          SWB_PROFILE_DIR: profileDir,
          SWB_PARENT_PID: String(process.pid),
          SWB_PROC_NAME: browserProcessName(env),
        },
      },
    );
  } catch (err) {
    log.warn('Nie udalo sie uruchomic PowerShella, okno Chrome zostanie widoczne', err);
    return null;
  }

  let stopped = false;

  child.stdout?.on('data', (chunk: Buffer) => {
    const text = chunk.toString().trim();
    if (text) log.debug(`[okno] ${text}`);
  });

  child.stderr?.on('data', (chunk: Buffer) => {
    const text = chunk.toString().trim();
    if (text) log.debug(`[okno] blad: ${text}`);
  });

  child.on('error', (err) => {
    log.warn('Skrypt chowajacy okno nie wystartowal, okno Chrome zostanie widoczne', err);
  });

  child.on('exit', (code) => {
    if (stopped || code === 0 || code === null) return;
    log.warn(`Skrypt chowajacy okno zakonczyl sie kodem ${code}, okno moze byc widoczne`);
  });

  log.info('Chowam okno Chrome poza ekran i zdejmuje je z paska zadan (HIDE_BROWSER_WINDOW=true)');

  return {
    stop(): void {
      if (stopped) return;
      stopped = true;
      try {
        child.kill();
      } catch {
        // proces i tak konczy sie sam, gdy znika rodzic
      }
    },
  };
}
