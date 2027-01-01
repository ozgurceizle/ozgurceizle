# Solid TV

Run `npm run dev` and open http://127.0.0.1:1420/?tv. Run `npm run tv:smoke`
against that server. TV_URL and BENCH_CHROME override the URL and Chromium path.
Set localStorage key `ozgurceizle.tvClassic.v2` to `1` and reload for the React
version. Remove the key and reload to return to Solid.

## Compilation and shared stores

Start every TV TSX file with `/** @jsxImportSource solid-js */`. Root tsc uses
react-jsx with this file-level override. Vite routes this directory through
vite-plugin-solid and excludes it from plugin-react. Keep TV CSS local.

The entry reads the same tvLayout flag as settings.ts without initializing
profiles twice. boot.tsx owns the profile gate. Keep profile-dependent stores
behind the lazy App import, including data/settings.ts (quality is scoped).

The Vite tv-store-snapshots plugin tags relative shared TS imports with
?tvstore so the TV graph can read synchronous selectors from modules that
also export React hooks. data/snapshot.ts reads a snapshot and evaluates
memo selectors immediately. It does not subscribe. Invalidate selectors
with Solid signals after mutations. Do not call hooks requiring state, refs
or effects. Use `core/resource.ts` for async data, not
Solid's createResource: that one triggers the root Suspense and blanks the screen. Desktop keeps its original
module graph. The production build checks static imports from entry, boot
and App. Inspect dist/.vite/manifest.json for chunk names and dynamic imports.

## Screens

Mount one focus frame per screen and pop it on cleanup. Use distinct row
IDs, including for overlays. Return true after handling Back. Size callbacks
read the current model. Rail and Grid use the same indices as the frame.
Lengths share the supplied unit. Keep CSS card dimensions in sync with
the virtualized row and column sizes.

Provider visibility uses settings.ts. Quality uses quality.ts and subtitle
size merges into the existing profile subtitle style. The device key
`ozgurceizle.tvPreferences.v1` holds autoNext, subtitle language and reduced
motion because the shared Settings schema has no fields for them.
The storage action clears catalog, avatar and metadata caches only.
Native playback uses the existing bridge, which has no subtitle size field.
With auto-next disabled only the current episode is sent to the bridge.

## Bridge page and TV packages

`kopruModu()` is the page the home bridge serves to browsers, VITE_TV_PAKET is the
Samsung/LG build, `kopruyleCalisir()` is either (see docs/ev-koprusu.md). Never import
`evKoprusu` values outside `paket/Kopru.tsx` and boot's package branch: read the running
client with `kopru()` from `paket/istemci.ts`. Wrap anything that reloads the page in
`sayfaVarken`, or the browser is left on its error page when the bridge is off.

`paket/sayfa.ts` is loaded only on the bridge page. It turns browser Back (history),
Xbox gamepad key codes, the Gamepad API and the wheel into the remote keys that
`core/focus.ts` knows, and drops the second copy when one press arrives by two routes.
Screens need no bridge-specific input code.
