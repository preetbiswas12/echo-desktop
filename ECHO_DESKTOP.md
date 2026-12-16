# Echo Desktop

Fork of [element-desktop](https://github.com/element-hq/element-desktop) (develop,
1.12.13, pristine upstream source — audit-verified) rebranded and adapted to the
**echo-server** homeserver, per `ECHO_PLATFORM_SPEC.md` (§5 is the contract).

## Variant

Everything Echo-specific lives in `element.io/echo/` (upstream `release/` and
`nightly/` variants are untouched for diffing):

| File                          | Contents                                                                                                                                                                                                                                                 |
| :---------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `element.io/echo/build.json`  | `appId: com.echo.desktop`, `name: echo-desktop`, `productName: Echo`, protocols `io.echo.desktop` + `echo`                                                                                                                                               |
| `element.io/echo/config.json` | homeserver `https://echo-server-jfgi.onrender.com`, `brand: Echo`, no telemetry, calls kept, room directory + presence scoped to echo-server, `setting_defaults` with `audioNotificationsEnabled`/`notificationSound` = `false` (no notification sounds) |

`electron-builder.ts` loads `element.io/echo/build.json` as the default variant
(upstream used `element.io/release`).

## Deviations from upstream source

| Change                                                      | Why                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| :---------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/build-config.ts`                                       | reads the full `electron_protocols` list (not just the primary scheme); Echo dev defaults `["io.echo.desktop", "echo"]` / appId `com.echo.desktop`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `src/protocol.ts`                                           | registers/accepts **all** variant schemes; the legacy `element://` scheme is only registered when the primary protocol is `io.element.desktop` — Echo must not hijack Element's deep links                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `src/electron-main.ts`                                      | passes extra schemes to `ProtocolHandler`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `electron-builder.ts`                                       | default variant → echo; `extraMetadata` now also carries `electron_protocols`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `package.json`                                              | `name: echo-desktop`, `productName: Echo`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `scripts/fetch-package.ts`                                  | injects `public/bg.jpg` + `public/echo_app_logo.png` into the webapp bundle as `img/echo-bg.jpg` / `img/echo-logo.png` so config-relative branding URLs work inside `webapp.asar`, then runs the Echo rebrand patch (below) **and the LiveKit patch** before packing                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `scripts/echo-brand-patch.ts`                               | pack-time rebrand of the webapp: user-visible Matrix strings in all 42 locale files, `index.html` (title/meta/noscript/og:image), `manifest.json` (name/theme_color Echo Navy `#071A6E`), `vector-icons/*` and theme logos (fed from the `%TEMP%\echo-icons\` cache). Idempotent; JSON keys, `matrix.to`/`matrix.org` URLs, `_matrix` API paths and `%(matrixId)s` placeholders are preserved                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `scripts/echo-livekit-patch.ts`                             | pack-time LiveKit rewiring of the webapp to the Echo backend (see the LiveKit section below). Idempotent; throws on pattern drift so a broken call integration can never ship silently                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `scripts/make-echo-icons.ps1` / `scripts/make-echo-ico.mjs` | icon generation from `public/echo_blue_gradient.png` (Windows helper; also produces the per-size cache for the rebrand patch and the 1200×630 opengraph image; macOS uses the committed `build/icon.icon` source dir — no `.icns` needed)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `src/echo-shortcuts.ts` (+ hook in `electron-main.ts`)      | Echo app-wide shortcuts: **Ctrl+Shift+B** hide/show window (OS-wide, so it restores while hidden; tray keeps it alive), **Ctrl+T / Ctrl+U** whole-window opacity −/+10% per press (floor 0% — fully invisible, though the invisible window still catches clicks until you raise it; session-only), **Ctrl+Alt+M** click-through ghost mode (OS-wide; mouse passes through, keyboard focus dropped and all other Echo shortcuts inert until pressed again), the window floats **always-on-top permanently** (independent of ghost mode), and **Ctrl+Arrows** window movement (holding auto-repeats like a held key and stops where released), and **Ctrl+Q** quit (bypasses the tray, standard confirm dialog). Ctrl+Shift+B restore always returns the window as a **standard windowed app — never maximized** (even if it was hidden while maximized). A transient HUD pill confirms each state |

## Webapp adaptation facts (verified against the bundled element-web)

- **Registration code**: the webapp natively renders the `m.login.registration_token`
  UIAA stage as a text field (`AuthType.RegistrationToken` + MSC3231 unstable variant,
  `InteractiveAuthEntryComponents` registration-token form). No patching needed.
- **Device display name**: config key `default_device_display_name` is read before the
  platform fallback — set to `"Echo Desktop"` (spec §2.2/§5.1) via config, not code.
- **Branding keys** (snake_case under `branding`, per this build's `init.js` defaults):
  `auth_header_logo_url` → `img/echo-logo.png`, `welcome_background_url` →
  `img/echo-bg.jpg`, `logo_link_url` → `""`. (`authBackground` does not exist in this build.)
- **Guests disabled** (`disable_guests: true` in the Echo config): guest accounts
  cannot exist on echo-server, so guest fallbacks (which could otherwise hit
  matrix.org) are off.
- **Rebrand sweep** (via `scripts/echo-brand-patch.ts`, applied at every pack):
  the only user-visible "Matrix" left anywhere in the bundled UI is the
  `%(matrixId)s` placeholder in `timeline/disambiguated_profile`, which is a
  code placeholder, not display text.

## LiveKit / Echo Call integration

The bundled element-web already ships element-call + livekit-client 2.23.0, but
its stock build mints SFU tokens from Element's MSC4195 endpoint and discovers
no transport on echo-server. `scripts/echo-livekit-patch.ts` (run by
`fetch-package.ts` before `webapp.asar` is packed; also runnable standalone
against a deploy dir) rewires it to the Echo server per the
[Echo-server LiveKit client integration doc](https://github.com/preetbiswas12/Echo-server/blob/main/docs/livekit-client-integration.md):

- **Token endpoint** — every copy of `MatrixClient._unstable_getLivekitToken`
  (5: bundles `3299`/`4885`/`8546` + the two widget crypto workers) now POSTs
  `/_matrix/client/unstable/org.echoserver.livekit/token` with the Echo body
  `{ room_id, call_id? }` (`call_id` passes through if a caller supplies one;
  otherwise the server maps `room_id` → one LiveKit room per Matrix room, so
  both sides get the same room by omitting it) and normalises the response to
  `{ ...res, jwt: res.access_token ?? res.jwt }` — every downstream consumer
  that expects `{ jwt }` keeps working while `url`/`room`/`identity`/
  `expires_at` flow through. A fresh token is minted at each call start, which
  covers the 10-minute expiry on reconnects. The neighbouring MSC4195
  `delegate_delayed_leave` call is untouched.
- **Transport URL** — echo-server does not advertise `org.matrix.msc4143`
  (checked in `/versions`), so `getRTCTransports()` always fails and the
  element-call session options' `fallbackTransport` (host + widget copies) is
  pinned to `{ type: "livekit", url: "wss://echo-6n67ludd.livekit.cloud" }`.
  The transport kind selector routes an object with `url` and without
  `livekit_service_url` into the csApi (token) flow — the openID flow would
  need a LiveKit OpenID exchange echo-server does not have.
- **Media E2EE** — `useRoomEncryptionSystem` (host + widget copies) is forced
  to `NONE` for every Echo call (doc §4): echo-server mints 32-hex LiveKit
  identities while Element Call binds per-participant keys to the MSC4195
  base64 identity, so encrypted media could never decrypt (`MissingKey`) and
  the call showed no audio/video. With the gate at `NONE`, `encryptMedia` is
  false, no keys are exchanged, and media flows unencrypted at the app layer
  (LiveKit still protects transport with DTLS-SRTP). The shared-password
  (SHARED_KEY) branch is untouched — it keys off a fixed `shared` slot with
  no identity binding, so it would work if ever used.
- **Key size** — `RTCEncryptionManager.generateRandomKey()` raised 16 → 32
  bytes to match the doc's 32-byte room key (both peers run this build, so
  the sizes always agree).
- **Identity acceptance** — the remote-participant filter
  (`backendIdentities.includes(identity)`) and the data-packet sender filter
  additionally accept 32-lowercase-hex identities, Echo's minted format.
  Without this, every Echo participant is reported as "LiveKit participant
  missing" (blank call screen, no tiles) and every data packet (reactions,
  hand raise, media state) is dropped as "not a member".

The widget used for calls is the **bundled** one (`widgets/element-call/`):
the config's `element_call.url` (`https://call.element.io`) is never read by
this build — only the `Developer.elementCallUrl` lab setting can override the
widget origin, and it is unset by default.

`GET /_matrix/client/unstable/org.echoserver.livekit/call_history?limit=50`
exists on the server (history is written from LiveKit webhooks only) but the
client has no consumer for it yet.

If a future element-web update renames a target chunk or moves any patched
code, the patch throws during `pnpm run fetch` instead of packing a bundle
with silently broken calls.

## Config removals vs the upstream release variant

No Echo update server, analytics, or Element-hosted services exist, so these
upstream keys are dropped (auto-update is cleanly disabled when
`update_base_url` is absent — see `src/updater.ts`):

- `update_base_url` → auto-update off
- `posthog`, `bug_report_endpoint_url`, `uisi_autorageshake_app` → telemetry/rageshake to Element servers, off
- `map_style_url` (external MapTiler), `integrations_*` (scalar.vector.im), identity server, T&C/privacy links
- `default_server_name` / `matrix.org` defaults → fully pinned to echo-server

The registration code is **not** baked into the config (spec §5.11 — operator's
secret); users type it at signup in the registration-token UIAA field.

## Build

```sh
pnpm run fetch develop -d element.io/echo   # downloads element-web develop build + packs webapp.asar
pnpm run build:64                           # tsc + copy-res + electron-builder --x64
# dev run: pnpm start
```

> Note: `pnpm fetch …` (without `run`) is a **built-in pnpm command** and silently
> does the wrong thing — always `pnpm run fetch`.

### Run without installing

`dist/win-unpacked/Echo.exe` is the full portable build. `dist/Echo.vbs`
(a copy sits on the Desktop) launches it with no console window. It shares the
profile with the installed app (`%APPDATA%\Echo`), so the login session carries
over — but only one of them can run at a time (single-instance lock).

### Packaged installers

`pnpm run build:64` also produces `dist/Echo 1.12.13.msi` and
`dist/squirrel-windows/Echo Setup 1.12.13.exe`. These are **not** committed —
`dist/` is gitignored along with all other build artifacts (`deploys/`,
`packages/`, `webapp.asar`, `lib/`, `node_modules/`).

## Known limitations

- **Full-text search (seshat) not built**: `pnpm run hak` requires `perl` (OpenSSL
  configure) and a full Rust/MSVC toolchain. The app runs fine without it
  (`src/seshat.ts` degrades gracefully); build it later with Perl installed, or via
  `docker:build:native`.
- **Help links removed**: Echo has no help site, so every `help_url` /
  `help_encryption_url` / `help_key_storage_url` anchor is inert — config blanks
  the three keys, the brand patch nulls the href props to inert anchors, and the
  native Help menu was dropped from `src/vectormenu.ts`.
- **Auto-update disabled** by design (no Echo update server).
