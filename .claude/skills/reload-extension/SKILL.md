---
name: reload-extension
description: Build a new version of Quill Subtitles into dist/extension and get it running in the owner's Chrome without chrome://extensions. Use after a code change, before live testing, or when asked to reload the extension.
---

# Reload the extension

Development builds (`npm run build`, never the store package) carry `dev-reload.js`: the installed
extension reloads itself within about 30 s when `dist/extension/dev-build.json` names another version than the
one running. `dev-build.json` is written last, so a half-written build is never loaded.

1. Bump the version (every build gets a new one): `npm run bump -- x.y.z`.
2. Run the tests that cover the change, then `npm run build`.
3. Wait for the reload: in a tab on a supported site (open one with Claude in Chrome if needed), read the overlay's
   version every 2 s for up to 45 s. The page filter hides dotted versions, so split it:
   `document.getElementById('smart-subtitles')?.dataset.version?.split('').join(' ')`.
   The old page's scripts stop at a reload (the overlay goes away), so refresh the test tab once the 30 s are up,
   or when the overlay is missing, then read again.
4. If the version is still old after 45 s and a refresh, the running build predates self-reload, or Chrome
   refused the new build (an error on chrome://extensions). Ask the owner to click reload on Quill Subtitles
   there once; automation cannot open chrome://extensions.

Only your own test tab is refreshed. The owner's other tabs keep playing; their subtitles return when they
refresh the page. Never reload or navigate the owner's tabs.
