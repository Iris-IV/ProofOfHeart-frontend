# ProofOfHeart

**A decentralized launchpad where the community — not a corporation — validates a cause.**

ProofOfHeart is a Next.js frontend for community-driven fundraising on the Stellar
network. Campaigns, contributions, refunds, revenue sharing and comment moderation
are anchored in a Soroban smart contract; the frontend is a wallet-connected UI over
that contract. All on-chain interactions are signed by the user's Freighter wallet —
the frontend never holds private keys.

The smart contract lives in a separate repository;
[**Iris-IV/ProofOfHeart-stellar**](https://github.com/Iris-IV/ProofOfHeart-stellar).

---

## Prerequisites

| Tool                                          | Version    | Notes                                                  |
| --------------------------------------------- | ---------- | ------------------------------------------------------ |
| [Node.js](https://nodejs.org/)                | `>= 22`    | Enforced via `engines` in `package.json`               |
| npm                                           | `>= 10`    | Ships with Node 22                                     |
| [Freighter](https://www.freighter.app/)       | latest     | Browser wallet used to sign transactions               |
| Git                                           | any recent |                                                        |
| [Docker](https://docs.docker.com/get-docker/) | any recent | Optional. Only for the `docker compose` workflow below |

No Freighter wallet is needed to run the app in mock mode — it is only required for
real testnet/mainnet transactions.

> **Package manager:** use **npm**. CI installs with `npm ci`, the Docker image is
> built from `package-lock.json`, and `package-lock.json` is the only lockfile —
> `packageManager` in `package.json` pins npm, and CI fails if any other lockfile
> (pnpm, yarn, bun) is committed.
>
> **Rust and the Soroban CLI are not needed here.** This repo is the TypeScript frontend.
> Contract development (Rust, `cargo`, `stellar` CLI) happens in
> [Iris-IV/ProofOfHeart-stellar](https://github.com/Iris-IV/ProofOfHeart-stellar).

---

## Quick start (mock mode)

Mock mode runs the whole UI against deterministic in-repo data. It needs no contract
address, no RPC access and no wallet.

```bash
# 1. Install dependencies from the lockfile
npm ci

# 2. Create your local environment file
cp .env.example .env.local

# 3. Make sure mock mode is on in .env.local
#    NEXT_PUBLIC_USE_MOCKS=true

# 4. Start the dev server
npm run dev
```

Open <http://localhost:3000>. The app boots with mock campaigns, contributions and
comments.

`NEXT_PUBLIC_USE_MOCKS=true` (already the default in `.env.example`) is the only
variable required for this path.

### Running with Docker Compose

`docker-compose.yml` runs the dev server in a container, mounting the working tree so
edits hot-reload. It does not load `.env.local` through `env_file`; the mounted
directory is what makes `.env.local` visible to Next.js.

```bash
# Build and start the dev server on http://localhost:3000
docker compose up --build

# Stop and remove the containers
docker compose down
```

The compose file runs `npm run dev`, not a production build. For a production image,
see the `Dockerfile` header and [`docs/DEPLOYMENT_PLAYBOOK.md`](docs/DEPLOYMENT_PLAYBOOK.md).
`NEXT_PUBLIC_*` values are baked into the client bundle at build time, so changing them
requires a rebuild.

---

## Troubleshooting setup

| Symptom                                      | Cause and fix                                                                                                      |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Install or build errors after cloning        | Check the Node version. `package.json` requires Node `>=22` (`node -v`).                                           |
| `npm run build` fails with a mock-mode error | `NEXT_PUBLIC_USE_MOCKS=true` is set. Set it to `false` and configure the contract variables, or use `npm run dev`. |
| Off-chain features disabled or failing       | `NEXT_PUBLIC_API_URL` is unset. See [`docs/ENVIRONMENT_VARIABLES.md`](docs/ENVIRONMENT_VARIABLES.md).              |
| Env changes are ignored                      | Restart `npm run dev`. Next.js reads `.env.local` at startup.                                                      |

---

## Running against Stellar testnet

To talk to a deployed contract instead of mocks, set `NEXT_PUBLIC_USE_MOCKS=false`
and fill in the contract coordinates in `.env.local`:

```env
NEXT_PUBLIC_USE_MOCKS=false
NEXT_PUBLIC_CONTRACT_ADDRESS=CXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX
NEXT_PUBLIC_SOROBAN_RPC_URL=https://soroban-testnet.stellar.org
NEXT_PUBLIC_STELLAR_NETWORK=testnet
NEXT_PUBLIC_NETWORK_PASSPHRASE=Test SDF Network ; September 2015
```

- `NEXT_PUBLIC_CONTRACT_ADDRESS` — the deployed ProofOfHeart contract (`C…`).
- `NEXT_PUBLIC_SOROBAN_RPC_URL` — Soroban RPC endpoint (public testnet by default).
- `NEXT_PUBLIC_NETWORK_PASSPHRASE` — must match the network of the RPC endpoint.
  Testnet uses `Test SDF Network ; September 2015`; mainnet uses
  `Public Global Stellar Network ; September 2015`.

Some features (mainnet RPC with an API key, analytics, IPFS uploads, social login,
fiat on-ramp) need extra variables. Every variable is documented in
[`docs/ENVIRONMENT_VARIABLES.md`](docs/ENVIRONMENT_VARIABLES.md) and declared in
[`src/lib/envContract.ts`](src/lib/envContract.ts).

---

## Scripts

| Command              | What it does                                                 |
| -------------------- | ------------------------------------------------------------ |
| `npm run dev`        | Start the Next.js dev server at <http://localhost:3000>      |
| `npm run build`      | Production build (runs the production-build validator first) |
| `npm run start`      | Serve a production build                                     |
| `npm run lint`       | Run ESLint across the repo                                   |
| `npm run typecheck`  | Type-check with `tsc --noEmit`                               |
| `npm test`           | Run the Jest unit/integration suite                          |
| `npm run test:watch` | Run Jest in watch mode                                       |
| `npm run test:e2e`   | Run the Playwright end-to-end suite (mock mode)              |
| `npm run storybook`  | Start Storybook on <http://localhost:6006>                   |
| `npm run format`     | Format the repo with Prettier                                |

See `package.json` for the full list (coverage, bundle-size, audit, changesets, …).

---

## Project structure

```
src/
├── app/          Next.js App Router pages, layouts and route handlers (api/)
├── components/   Reusable React UI components
├── hooks/        Data-fetching and lifecycle hooks (useCampaign, …)
├── lib/          Framework-agnostic logic: contract client, stores, env, SEO,
│                 feature flags, persistence adapters
├── context/      React context providers (wallet, donations, …)
├── i18n/         Locale routing and helpers
├── types/        Shared TypeScript types
└── __tests__/    Jest test suites, mirroring the source tree
messages/         next-intl translation catalogs (en.json, es.json)
docs/             Developer and operations documentation
```

---

## Testing

Unit and integration tests use Jest + React Testing Library:

```bash
npm test
```

End-to-end tests use Playwright. They boot the dev server with
`NEXT_PUBLIC_USE_MOCKS=true` so they run against deterministic mock campaign data:

```bash
npm run test:e2e
```

Playwright defaults are intentionally conservative: headless in CI with a reduced
browser matrix, no screenshot noise from animations, and no artifact retention in
local runs.

---

## Documentation

- [`docs/architecture.md`](docs/architecture.md) — frontend architecture, Soroban transaction lifecycle and IPFS data flows.
- [`docs/`](docs/) — architecture, API reference, environment variables, deployment,
  security, design system and operations guides.
- [`docs/CONTRACT_INTEGRATION.md`](docs/CONTRACT_INTEGRATION.md) — frontend ↔ contract
  architecture and function mapping.
- [`docs/api.md`](docs/api.md) — API route reference.
- [`docs/I18N.md`](docs/I18N.md) — translations, locale routing and adding a language.
- [`docs/state.md`](docs/state.md) — state management architecture and hook dependency standards.
- [`docs/GAMIFICATION.md`](docs/GAMIFICATION.md) — donor level and badge rules.
- [`docs/RECURRING_DONATIONS.md`](docs/RECURRING_DONATIONS.md) — recurring donation schedules.
- [`CHANGELOG.md`](CHANGELOG.md) — versioning, changesets and the release process.
- [`CONTRIBUTING.md`](CONTRIBUTING.md) — local setup, workflow and pre-PR checks.
- [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md) — community expectations.

---

## Campaign display currencies

Campaign cards and detail pages offer an XLM/USD/EUR selector for the funding
target. Fiat values are approximate display values from CoinGecko, refreshed
every minute while selected; donations and contract amounts remain in XLM.
The server caches quotes for 60 seconds and rejects invalid quotes or prices
older than ten minutes. If the provider is unavailable or rate limited, the XLM
target stays visible and supporters can retry. No provider key is required and
wallet addresses are never sent to the quote provider.

## Campaign hook split

Campaign data fetching is separated into focused hooks so each query is easier to
reason about and test:

- `useCampaign` owns the base fetch lifecycle and shared loading/error state.
- `useCampaignMetadata` exposes title, description, tags and creator metadata.
- `useCampaignFunding` exposes funding totals, milestones and percentage calculations.
- `useCampaignRules` exposes lifecycle and contribution gating behavior.

This keeps one source of truth for data loading while avoiding a single monolithic
hook with unrelated responsibilities.

Campaign detail pages also show the latest 20 contributions received while the
page is open. The scrollable feed shares the funding subscription, deduplicates
replayed events, and pauses network activity when the tab is hidden. Pausing the
feed freezes its visible entries while funding totals continue to update;
resuming shows the latest entries. Mock mode displays an explicit notice instead
of simulated donations. Connection failures retain existing entries while the
subscription retries.

## Local-only data

Several features persist state exclusively in the browser's `localStorage`.
This data is **never sent to any server or written to the blockchain**; it
lives on the device where it was written and is lost if the user clears their
browser storage or switches devices.

| Data | localStorage key | Source file |
| ---- | ---------------- | ----------- |
| Followed creators | `poh_followed_creators_<walletAddress>` | `src/hooks/useFollowedCreators.ts` |
| Recurring donation schedules | `poh_recurring_donations` | `src/lib/recurringDonations.ts` |
| Creator profile metadata (bio, links) | `poh:creator-profile:v1:<walletAddress>` | `src/lib/creatorProfile.ts` |
| Wallet transaction log | `proof_of_heart_wallet_tx_log_v1` | `src/lib/transactionLog.ts` |
| Admin audit log | `proof_of_heart_admin_audit_log_v1` | `src/lib/adminLog.ts` |
| Onboarding tour dismissed state | `onboarding_tour_dismissed` | `src/hooks/useOnboardingTour.ts` |
| Notification preferences | `notif_prefs_<walletAddress>` | `src/lib/preferences.ts` |
| Pending token-update proposal (admin) | `proof-of-heart.pending-token-update` | `src/components/admin/ContractOperationsSection.tsx` |
| Wallet connection preference | `stellar_wallet_preference` | `src/lib/stellar.ts` |
| Theme / high-contrast setting | `theme`, `highContrast` | `src/lib/preferences.ts` |
| Explore layout density | `explore-density` | `src/lib/explorePreferences.ts` |
| Soroban event cursor | `soroban_cursor_<contractAddress>` | `src/lib/eventSubscriber.ts` |

> **Implications for contributors**
>
> - Tests that exercise these features must mock `localStorage` or use a
>   `jsdom` environment — there is no server-side storage to seed.
> - Clearing `localStorage` in the browser resets all of the above.
> - In a multi-device or incognito session, this data is not available.

## Logging utilities

Shared local-storage log helpers centralize read/write, timestamping and
address-based filtering for wallet/admin log features. This reduces duplication and
keeps persistence behavior consistent across entries.
