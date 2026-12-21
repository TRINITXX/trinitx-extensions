# X: hide by country

Bearer and `ct0` cookie: see the `x-quick-block` gotcha in `AGENTS.md`.

- **`x-hide-by-country`** resolves each author's country via X's internal `AboutAccountQuery` GraphQL endpoint (same public bearer + `ct0`), because `account_based_in` is NOT in the timeline payload. Both the `BEARER` and the `QUERY_ID` are hardcoded in `modules/x-hide-by-country/content.js` — if X rotates either, re-capture from a live request. `countries.js` (canonical list + default blacklist) is the single source of truth, loaded before `content.js` AND by `popup.html`; the blacklist lives in `chrome.storage.local.hiddenCountries` with the per-account country cache in an IndexedDB DB named `xHideByCountry` (TTL 180 days). An in-page dot (top right, left of the `x-focus-timeline` one) pauses the filter via `chrome.storage.local.hideByCountryPaused`.
