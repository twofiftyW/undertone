# Undertone accounts

Undertone uses a Cloudflare Worker and D1. Anyone can register with GitHub or choose a username and password. These identities are separate. Existing numeric GitHub IDs keep their libraries. Migration 0002 adds credentials without deleting old data. The legacy invite column receives an internal unique identifier for new accounts. Invite codes and the issuance endpoint are retired.

The client derives a credential with PBKDF2-SHA256 and the normalized username. It travels over HTTPS and must be treated like a password. The Worker adds a random account salt and a second PBKDF2 pass before storage. Only hashes of the random session tokens are stored in D1. Sessions expire after 90 days. The sign-in limit covers both methods and registration.

## Set up the service

1. Register a dedicated [GitHub OAuth app](https://github.com/settings/developers)
   and enable **Device Flow** in its settings. Enter the Worker URL for the
   homepage and required callback fields. Undertone uses the device code flow.
2. From this folder, install dependencies with Node.js 22.18+ and pnpm, sign in
   to Cloudflare, and create the database.

```sh
pnpm install --frozen-lockfile
pnpm exec cf auth login
pnpm exec cf d1 create --name undertone-accounts
```

Set `UNDERTONE_D1_ID` to the database UUID from that command,
`UNDERTONE_GITHUB_CLIENT_ID` to the GitHub OAuth app's client ID, and
`UNDERTONE_OWNER_GITHUB_ID` to the numeric GitHub ID of the owner. The owner
can look up their ID with `gh api user --jq .id`.

```sh
pnpm exec cf d1 migrations apply "$UNDERTONE_D1_ID"
pnpm exec cf deploy
```

Set `accountOrigin` in [web/account-config.js](../../web/account-config.js)
to the resulting HTTPS `workers.dev` origin before packaging the apps. Use
the same origin for Linux, Windows, and Android. The packaged app
opens GitHub in the system browser to authorize sign-in.

## Library sync

The first account signed in on a device starts with its existing library.
Later changes sync after edits, when the app reconnects or comes to the
foreground, and every 30 seconds while visible. Playlist order, repeated tracks,
likes, followed artists, recent listening, and portable settings are included. Imported tracks can appear on other
devices as metadata. Downloaded or imported audio files, local paths, credentials, and volume are device-specific.

The client saves incoming revisions before uploading local changes. Starting with 0.2.2, clients negotiate `blocks-v1` and exchange only missing, account-scoped pieces of the version-1 JSON (up to 96 KiB each). The first edit after upgrading may upload all pieces once. A D1 batch publishes the manifest only if the previous revision matches and every piece is present within the 24 MiB limit. Interrupted uploads resume on retry; the scheduled cleanup removes abandoned pieces after a day. Older clients can still read and write whole snapshots, including gzip uploads.

Apply migration 0003 before deploying the Worker, and deploy before distributing the clients. Once block manifests exist, do not roll back to a Worker without support for reading them.

## Optional Android home server

To enable the private server for the configured GitHub owner, set `UNDERTONE_NAVIDROME_SERVICE_ID` to a Workers VPC HTTP service for the restricted music gateway and supply `NAVIDROME_GATEWAY_KEY` as a Worker secret. Keep both out of the web bundle. The gateway must accept Subsonic form POSTs with its own API key. The Android engine's `ACCOUNT_API` must point to the deployed account origin followed by `/v1/navidrome/`.

Each request requires a live Undertone session for `OWNER_GITHUB_ID`. Other accounts cannot discover or access the server. The Worker forwards only search, playback, download, artwork and ping requests. The gateway receives no Undertone session token.

## Genius matching

Store `GENIUS_ACCESS_TOKEN` as a Worker secret when deploying. Authenticated requests to `POST /v1/genius` send only the artist and song title in the body. The endpoint returns song metadata and rate-limits searches by account. Keep the token out of app packages and source control.

Signing out returns to the login screen. Pending local edits are restored when the same account signs back in.

Run `node --test accounts.test.mjs` to exercise local D1 and a simulated GitHub identity provider, free registration, session isolation, concurrent writes, and merging library edits.
