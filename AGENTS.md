# AGENTS.md

This file provides guidance to coding agents (Codex, Claude Code) when working with code in this repository.

## What this is

A **single Chrome MV3 extension** ("TRINITX Extensions perso") made of several **toggleable modules**, all driven by one `manifest.json` at the repo root. Plain **vanilla JavaScript, no build step, no bundler, no framework**. This is NOT a React Native / Expo / npm project — ignore any such assumption from global instructions here.

## Commands

- **No build, no install, no tests, no lint/format tooling** — there is no `package.json`.
- One exception: `native-host/install.ps1` compiles (Windows' own C# compiler) and registers (HKCU) two native messaging hosts: `pip-window.exe`, the PiP pin button's way past Chrome's 25 % scripted cap (fallback `chrome.windows`), and `arkadia-chat.exe`, which opens the Arkadia chat of `x-open-in-claude` and `cockpit-send-to-claude` (`arkadia.exe --chat-add`).
- Two scripts besides `install.ps1`: `node generate-icons.js` regenerates `icons/icon{16,48,128}.png` (dependency-free, uses only `fs`/`zlib`); run it only when the icon needs to change. `tools/transcribe-video.py` transcribes a tweet's videos for the chat that `x-open-in-claude` opens; the prompt in `background.js` calls it, so keep its path and arguments in sync with that prompt. It runs in its own venv (GPU libraries included); the commands to rebuild it are at its top.
- **Load / reload the extension**: `chrome://extensions` → enable Developer mode → "Load unpacked" → select the repo root. After editing `background.js`, `manifest.json` or a content script under `modules/`, click the reload icon on the extension card; for a content script, also reload the matching tab. An edit to `popup.*` alone needs no reload.
- **Debug**: open the Service Worker console from the extension card; logs are prefixed `[TRINITX]` (background) or `[ModuleName]` (content scripts).

## Module architecture (the key non-obvious part)

Content-script modules are **registered dynamically at runtime**, NOT declared in `manifest.json`. There is intentionally no `content_scripts` key in the manifest.

- `background.js` holds `CONTENT_MODULES` (per-module `{ id, js, matches, world, runAt, allFrames }`, or an array of them when a module needs two worlds, e.g. `pip`) and `DEFAULT_MODULES` (initial on/off state).
- Enabled state lives in `chrome.storage.local`: `modules` (one flag per module) and `masterEnabled` (the popup's master switch, which overrides every flag; code in `background.js` checks both).
- The popup writes them; `background.js`'s `storage.onChanged` listener then calls `syncRegistrations()` (which `registerContentScripts` / `unregisterContentScripts`) and `injectIntoOpenTabs()` for newly-enabled modules.
- Registrations use `persistAcrossSessions: true`, so **changing a module's `matches`/`js`/`world` in `CONTENT_MODULES` does not take effect until that module is re-registered** — toggle it off then on, or reload the extension.
- Toggling a module OFF unregisters it but **already-injected tabs keep running until reloaded**.
- `DEFAULT_MODULES` is duplicated in both `background.js` and `popup.js` — keep the two copies in sync.

Several modules do work outside content scripts. `twitchSoloAudio` lives entirely in `background.js`, with no `CONTENT_MODULES` entry. `xMuteSelection`, `xLockZoom`, `xLayoutRefresh`, `xOpenInClaude`, `cockpitSendToClaude` and `twitchYieldAudio` pair a content script with a section of `background.js`.

Two more cases: **PiP hotkey + mute** (`background.js`, via `chrome.commands` + `chrome.debugger`; its `pip` entry in `CONTENT_MODULES` also loads the PiP window code on twitch.tv) and **Reload tabs** (popup button → `reload-tabs` runtime message handled in `background.js`).

**Area screenshot** (`areaScreenshot`) is not in `CONTENT_MODULES` either: its context-menu click injects `modules/area-screenshot/content.js` on demand with `executeScript`.

## Adding a module

Use the **`/add-module` skill** (`.agents/skills/add-module/`, mirrored in `.claude/skills/`) — it scaffolds the file and wires every touch-point in the right order.

The touch-points it covers: new `modules/<name>/content.js`, `CONTENT_MODULES` + `DEFAULT_MODULES` in `background.js`, `DEFAULT_MODULES` in `popup.js`, a `<section class="module">` in `popup.html`, and the README table. Update `manifest.json` only if a new permission / `host_permissions` / `web_accessible_resources` entry is required.

## Conventions

- **Double-load guard** at the top of every ISOLATED content script, **inside an IIFE** `(() => { if (window.__xxxLoaded) return; window.__xxxLoaded = true; … })();` — content scripts run at file scope, so a bare top-level `return` throws `Illegal return statement` and top-level `const`s clash on re-injection; the IIFE fixes both.
  - Modules can be re-injected into an open tab. Exception: a script that must take over from the orphaned copy left by an extension reload checks that the old copy is alive instead of a plain flag (`{ alive, stop }` in `modules/twitch-yield-audio/content.js`, `isAlive` and `VERSION` in `modules/pip/`).
- **World scoping**: default to `ISOLATED`. Use `MAIN` only for what the isolated world can't reach: page globals to intercept (`fetch`/`XMLHttpRequest`/`window.Worker`, e.g. `x-auto-sort`, `twitch-nosub/app.js`) or the page's own player API (e.g. `youtube-best-quality`, `pip/player.js`).
- **Storage**: `chrome.storage.local` for persistent state (`modules`, `lastSeenTweetHref`, `reloadSkipPatterns`); `chrome.storage.session` for ephemeral state (`twitchSoloTabId`, `xMuteJob_*`).
- **Language**: user-facing UI strings are in French. Match the existing file's comment language (this repo's comments are in French) when editing.

## Gotchas

- **PiP** opens via `chrome.debugger` with a fake user gesture → a ~1 s yellow "debugging" banner appears. Suppress by launching Chrome with `--silent-debugger-extension-api`.
- **PiP window** (`modules/pip/`, Document Picture-in-Picture): read `docs/pip.md` before changing the window, its chat, or how it is opened, moved or resized (PiP section of `background.js` included).
- **`modules/twitch-nosub/`** is vendored from `besuper/TwitchNoSub` (Apache-2.0) — keep its `LICENSE`. Its `app.js` loads a patch from a CDN at runtime (remote code, upstream-controlled). The module runs at `document_start`, so a tab reload is required after enabling.
- **`x-quick-block`** calls X's internal block API with a hardcoded public bearer token + the `ct0` CSRF cookie. The same bearer is hardcoded in `modules/x-quick-block/content.js`, `modules/x-hide-by-country/content.js` and `modules/x-open-in-claude/content.js`: if X rotates it, update all three.
- **Context menus**: `syncContextMenus()` in `background.js` calls `contextMenus.removeAll()` and recreates EVERY menu of the extension. A new menu goes there, never in its own sync function, or the two will erase each other.
- **`cockpit-send-to-claude`**: its page events are a contract with the Cockpit repo (`app/lib/cockpit/arkadia-bridge.ts`): change both together.
- **`area-screenshot`**: read `docs/area-screenshot.md` before changing the zone capture (`modules/area-screenshot/`, its injection or its delivery).
- **`x-hide-by-country`**: read `docs/x-hide-by-country.md` before changing the module, its country list or its popup settings.
