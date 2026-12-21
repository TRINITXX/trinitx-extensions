---
name: add-module
description: Scaffold a new toggleable content-script module for the TRINITX Chrome extension, wiring every touch-point (background.js, popup.js, popup.html, README) in the right order. Use when adding a new module to this extension, or when the user types /add-module.
---

# Add a module to the TRINITX extension

Scaffolds a new **content-script** module following the established pattern. For keyboard/`chrome.debugger` or popup-action modules, do NOT use this — their logic lives in `background.js`/`popup.js` (the PiP module only adds content scripts to `CONTENT_MODULES` on top of that).

Read `AGENTS.md` first for the architecture (dynamic runtime registration, no `content_scripts` in the manifest).

## Step 1 — Collect the module spec

Work out the spec below from the request (`$ARGUMENTS` included). Ask the user only when what the module should do, or on which site, is unclear:

- **key** — camelCase, used as the storage flag and `data-module` value (e.g. `xMyFeature`).
- **id** — kebab-case, the registration id and folder name (e.g. `x-my-feature`).
- **matches** — host match patterns (e.g. `["*://x.com/*"]`).
- **world** — `ISOLATED` (default) or `MAIN` (only if it must reach what the isolated world can't: page globals to intercept, like `fetch`/`XMLHttpRequest`/`window.Worker`, or the page's own player API).
- **runAt** — `document_idle` (default, DOM-ready work) or `document_start` (early interception, MAIN-world overrides).
- **allFrames** — `true` only if it must run in iframes.
- **title** / **description** — short French strings for the popup card.

Decide the entry file name: `content.js` for ISOLATED DOM modules, `main.js` for MAIN-world interceptors (matches the existing `x-auto-sort/main.js` convention).

## Step 2 — Create the module file

`modules/<id>/<content.js|main.js>`. ISOLATED template:

```js
// <Title> — <one-line purpose>
(() => {
  // Guard: éviter une double exécution si le module est ré-injecté (toggle).
  if (window.__<key>Loaded) return;
  window.__<key>Loaded = true;

  const TAG = "[<Title>]";
  // ... module logic. Log with: console.log(TAG, "...")
})();
```

Keep the IIFE and the guard as its first two statements (why: see the double-load guard convention in `AGENTS.md`). MAIN-world modules follow the same pattern; see `modules/youtube-best-quality/main.js`.

## Step 3 — Register in `background.js`

Add an entry to `CONTENT_MODULES`:

```js
<key>: {
  id: "<id>",
  js: ["modules/<id>/<file>"],
  matches: [/* matches */],
  world: "ISOLATED",        // or "MAIN"
  runAt: "document_idle",   // or "document_start"
  // allFrames: true,       // only if needed
},
```

A module that needs scripts in two worlds (e.g. ISOLATED + MAIN) uses an array of such entries under the same key, each with its own `id` (see `pip`).

And add `<key>: true,` to `DEFAULT_MODULES` in the same file.

## Step 4 — Register in `popup.js`

Add the same `<key>: true,` to the `DEFAULT_MODULES` object in `popup.js` (it is intentionally duplicated — both copies must agree).

## Step 5 — Add the toggle in `popup.html`

Insert a `<section>` inside `<main id="modules">`, matching the existing cards:

```html
<!-- <Title> -->
<section class="module" data-module="<key>">
  <div class="module-row">
    <div class="module-info">
      <h2><Title></h2>
      <p><French description></p>
    </div>
    <label class="switch">
      <input type="checkbox" data-module="<key>" />
      <span class="slider"></span>
    </label>
  </div>
</section>
```

No `popup.css` change needed — `.module` styling is generic. Add an optional `<div class="module-extra">…</div>` only if the module needs an action link.

## Step 6 — Document in `README.md`

Add a row to the modules table and, if the README has a file tree, add the new `modules/<id>/` path. Match the table's existing column layout.

## Step 7 — Manifest (only if required)

Edit `manifest.json` only when the module needs something new: a `permission`, a `host_permissions` entry, or a `web_accessible_resources` entry (the latter for any file the page itself loads: a MAIN-world script injected from a file, like twitch-nosub, or a font, like flag-emoji). Do NOT add a `content_scripts` entry — registration is dynamic.

## Step 8 — Load and verify it

Registrations use `persistAcrossSessions: true`, so a fresh `CONTENT_MODULES` entry registers on the next sync. Ask the user for one thing: reload the extension at `chrome://extensions` (reload icon on the card). Then verify the module yourself in the user's Chrome (claude-in-chrome, see `CLAUDE.md`; the tab must stay visible): reload a matching tab and check that the module does its job on the page. If it isn't active, have it toggled off then on in the popup: that fires `storage.onChanged` → `syncRegistrations()`, guaranteeing registration.

## Final check

Confirm `<key>` appears consistently in all five places: `modules/<id>/`, `CONTENT_MODULES`, both `DEFAULT_MODULES`, and `popup.html`'s `data-module`. A mismatch is the most common bug — the toggle renders but nothing registers.
