# FoodRescue

### Smart Food Donation and Redistribution Platform

FoodRescue connects food donors (restaurants, bakeries, hotels, caterers) with verified NGOs and shelters to redistribute surplus food before it expires.

- **Live Application:** https://food-rescue-client.vercel.app
- **Backend API:** https://food-rescue-ecru.vercel.app
- **Health Check:** https://food-rescue-ecru.vercel.app/api/health
- **Repository:** https://github.com/arpitaghetiya/FoodRescue

---

## Features

- **Role-based portals:** Public browsing, **Food Donor**, **Verified NGO**, and **Admin** dashboards.
- **Public browsing without PII:** `GET /api/donations/available` and `GET /api/donations/:id` strip donor email, phone, and pickup address.
- **Verified NGO gating:** Public registration creates NGOs as `PENDING`. Unverified NGOs can browse listings, while claiming is blocked in both the UI and the API (`403`) until an admin verifies the account.
- **Full donation lifecycle:** `AVAILABLE` → `REQUESTED` → `APPROVED` → `PICKUP_SCHEDULED` → `COLLECTED` → `COMPLETED`, plus `REJECTED`, `CANCELLED`, and `EXPIRED` with role checks and state-machine validation.
- **Automatic expiry:** A `CRON_SECRET`-protected Vercel Hobby daily cron job (`0 0 * * *`, `GET /api/cron/expire-donations`) plus lazy expiry on listing reads and `createRequest` marks past-deadline `AVAILABLE` and `REQUESTED` donations as `EXPIRED` and marks their `PENDING` requests `REJECTED` with `"Donation collection deadline passed before approval."`. Approved and scheduled pickups are never auto-expired.
- **Concurrency protection:** Row-level PostgreSQL locking prevents double claims and races (see [How Double Claims Are Prevented](#how-double-claims-are-prevented)).
- **Optional AI Smart Fill (free tier):** On the Create Donation form, donors can type one sentence in English or Hinglish. The backend calls Google Gemini (`gemini-3.5-flash-lite`) to pre-fill title, category, quantity, preparation time, and deadline in `Asia/Kolkata` (IST) for review. Unclear, past, or pre-preparation deadlines are left empty. The form **never auto-submits**, and the manual form always works if AI is unavailable or unconfigured.
- **Rate limiting:** `express-rate-limit` protects `POST /api/auth/login` (10 failed/15 min), `POST /api/auth/register` (5/15 min), and `POST /api/donations/ai-draft` (10/15 min per donor). *(Uses in-memory counters; on serverless platforms limits are per warm instance.)*
- **Admin management:** Dashboard stats, user listing/deletion, NGO verification (`VERIFIED` / `REJECTED`), donation oversight, and safe donation removal.
- **Hardened admin bootstrap:** `ADMIN_PASSWORD` is required in every environment (minimum 12 characters, never the old default); otherwise startup logs a warning and skips admin creation.
- **Activity logging:** Records key actions (`USER_REGISTERED`, `DONATION_CREATED`, `REQUEST_SUBMITTED`, `REQUEST_APPROVED`, `REQUEST_REJECTED`, `PICKUP_SCHEDULED`, `FOOD_COLLECTED`, `DONATION_COMPLETED`, `REQUEST_CANCELLED`, `DONATION_CANCELLED`, `DONATION_REMOVED_BY_ADMIN`, `NGO_VERIFIED`, `NGO_REJECTED`, `USER_DELETED`).

---

## Tech Stack

| Layer | Technology |
|---|---|
| Frontend | React 18, TypeScript, Vite 6, React Router v6, Tailwind CSS 3, Framer Motion, Lucide React |
| Backend | Node.js (ESM), Express 4, TypeScript 5 |
| Validation & Security | Zod, `jsonwebtoken` (JWT), `bcryptjs`, `express-rate-limit` 8 |
| Database & ORM | PostgreSQL (Neon), Prisma 5 (`schema.prisma` for PostgreSQL, `schema.sqlite.prisma` for local SQLite option) |
| AI (Optional, Free Tier) | Google Gemini REST API (`gemini-3.5-flash-lite` via `GEMINI_MODEL`, native `fetch`, no paid SDK) |
| Hosting & Cron | Vercel (separate client and server projects), Vercel Hobby daily cron (`0 0 * * *`) |
| Automated Testing | Local PostgreSQL concurrency/expiry script, offline unit checks, Playwright E2E, 30-sentence AI eval script |

---

## Architecture

```mermaid
flowchart LR
    U["Browser (Donor / NGO / Admin / Guest)"]
    C["React + Vite Client\n(Vercel: food-rescue-client)"]
    A["Express REST API\n(Vercel: food-rescue)"]
    RL["Rate Limiter\n(login / register / ai-draft)"]
    DB["Neon PostgreSQL\n(via Prisma ORM)"]
    CRON["Vercel Hobby Cron\n(0 0 * * *, CRON_SECRET)"]
    AI["Google Gemini API\n(gemini-3.5-flash-lite, Free Tier)"]

    U --> C
    C -->|"HTTPS / JSON + Bearer JWT"| A
    A --> RL
    RL --> DB
    A -->|"Optional Smart Fill\n(x-goog-api-key header)"| AI
    CRON -->|"GET /api/cron/expire-donations"| A
```

---

## Database Schema

Five Prisma models in `server/prisma/schema.prisma`:

| Table | Purpose |
|---|---|
| `User` | Accounts and roles (`DONOR`, `NGO`, `ADMIN`) |
| `NgoProfile` | NGO registration number, mission, operational areas, and `verificationStatus` (`PENDING`, `VERIFIED`, `REJECTED`) |
| `Donation` | Surplus food listings, preparation time, collection deadline, location, and lifecycle status |
| `DonationRequest` | NGO requests, notes, donor response note, pickup/collection/completion timestamps, and status |
| `ActivityLog` | Audit trail of platform actions |

---

## How Double Claims Are Prevented

All lifecycle mutations (`createRequest`, `updateRequestStatus`, `updateDonation`, `cancelDonation`, `adminRemoveDonation`, and `expireOutdatedListings`) share the same locking protocol inside `prisma.$transaction`:

1. **Bounded lock timeout first:** `setLockTimeout(tx)` executes parameterized `SELECT set_config('lock_timeout', '<ms>ms', true)` (transaction-local) and **re-throws** errors so transactions never proceed silently without timeout protection.
2. **Donation row locked first:** `acquireDonationLock(tx, donationId)` executes `SELECT id FROM "Donation" WHERE id = $1 FOR NO KEY UPDATE` before reading or modifying status, ensuring every flow acquires locks in the same order.
3. **Post-lock re-read and clock:** Status, ownership, and `collectionDeadline` are re-read **after** acquiring the lock using a fresh post-lock timestamp.
4. **Guarded updates:** Status transitions use `updateMany` with the expected prior status (and deadline check where relevant) in the `WHERE` clause and verify `count > 0`, throwing `ConflictError` (`409`) if anything changed concurrently.
5. **Deterministic multi-row order:** Bulk request updates (auto-rejecting competing requests on `APPROVE`, cancelling active requests on donation cancel/admin removal, or rejecting `PENDING` requests on expiry) query matching request IDs sorted `orderBy: { id: 'asc' }` before updating.
6. **Commit-safe expiry:** When `createRequest` encounters a past-deadline `AVAILABLE` or `REQUESTED` donation under lock, it calls `expireLockedDonation` and **returns** (instead of throwing) so `EXPIRED` and the `REJECTED` pending requests commit atomically; the HTTP `400` response is sent after the transaction finishes.
7. **Sanitized conflict mapping:** `mapConcurrencyError` maps `ConflictError` / `40P01` / `40001` / `P2034` to `409` and `55P03` / `P2024` / `P2028` to `503`.

These paths were verified against a disposable Neon PostgreSQL test branch (including concurrent duplicate `createRequest`, concurrent `APPROVE` vs `APPROVE`, `APPROVE` vs `cancelDonation`, `APPROVE` vs `adminRemoveDonation`, lock contention `55P03` → `503`, `updateDonation` waiting under lock, and expiry commits).

---

## Screenshots (Test Database with Dummy Data)

All screenshots below were captured locally against the disposable Neon test database using dummy `example.invalid` accounts. No real user data or secrets appear.

| Landing Page | Unverified NGO Blocked |
|---|---|
| ![Landing Page](docs/screenshots/01-landing.png) | ![Unverified NGO Blocked](docs/screenshots/02-ngo-unverified-blocked.png) |

| AI Smart Fill (Hinglish, Review-Only) | Past Deadline Cleared Automatically |
|---|---|
| ![AI Smart Fill](docs/screenshots/03-ai-smart-fill.png) | ![Past Deadline Cleared](docs/screenshots/04-ai-past-deadline-cleared.png) |

| Verified NGO Request (Pending) | Donor View (Completed Lifecycle) |
|---|---|
| ![Verified NGO Request Pending](docs/screenshots/05-ngo-request-pending.png) | ![Donor Completed Donation](docs/screenshots/06-donor-completed.png) |

---

## AI Smart Listing Evaluation Results

Measured against `gemini-3.5-flash-lite` using the 30 dummy test sentences saved in [`server/scripts/smart-listing-eval-cases.json`](server/scripts/smart-listing-eval-cases.json) (22 English, 8 Hinglish), written **before** running Gemini and never modified afterwards.

- **Exact field accuracy (all 30 cases, 150 fields):** **77.3% (116/150)**
- **Flexible match (all 30 cases, 150 fields):** **81.3% (122/150)**
- **Upstream errors:** **4 calls failed with temporary `5xx` errors** (counted as misses above). This eval was **run before the single `5xx` retry was added**. No daily free-tier `429` limit was hit.

| Field | Exact (All 30) | Flexible (All 30) | Exact on 26 HTTP-200 Replies |
|---|---:|---:|---:|
| `title` | 22/30 (73.3%) | 23/30 (76.7%) | 22/26 (23/26 flex) |
| `category` | 21/30 (70.0%) | — | 21/26 |
| `quantity` | 21/30 (70.0%) | 26/30 (86.7%) | 21/26 (26/26 flex) |
| `preparationTime` | 26/30 (86.7%) | — | 26/26 |
| `deadline` | 26/30 (86.7%) | — | 26/26 |
| **Overall** | **116/150 (77.3%)** | **122/150 (81.3%)** | — |

Reproduce (requires your own free-tier `GEMINI_API_KEY` and `GEMINI_MODEL`):

```bash
cd server
GEMINI_MODEL=gemini-3.5-flash-lite npx tsx scripts/eval-smart-listing.ts
```

> **Privacy note:** Google's Gemini free tier may use submitted text to improve Google models. The UI reminds donors not to enter phone numbers, emails, or street addresses into the Smart Fill box.

---

## Local Setup

### Prerequisites
- Node.js v18+
- `npm` (on Windows PowerShell, use `npm.cmd` and `npx.cmd`)
- Git
- A PostgreSQL database (such as a free Neon branch)

### 1. Clone and install
```bash
git clone https://github.com/arpitaghetiya/FoodRescue.git
cd FoodRescue
npm run install:all
```

### 2. Configure environment variables
Copy `server/.env.example` to `server/.env` and `client/.env.example` to `client/.env`, then fill in your own values (never commit `.env` files).

**Server variables (`server/.env` — names only):**
- `PORT` — default `5000`
- `NODE_ENV` — `development` or `production`
- `DATABASE_URL` — PostgreSQL connection string
- `JWT_SECRET` — strong random string (min 32 characters required in production)
- `JWT_EXPIRES_IN` — default `7d`
- `ADMIN_PASSWORD` — required in every environment (min 12 characters, must not be the old default) to bootstrap an admin account if none exists
- `CLIENT_URL` — allowed frontend origin (e.g. `http://localhost:5173`)
- `CRON_SECRET` — secret token required by `GET /api/cron/expire-donations`
- `GEMINI_API_KEY` — *(optional)* Google AI Studio free-tier API key
- `GEMINI_MODEL` — *(optional)* e.g. `gemini-3.5-flash-lite`

**Client variables (`client/.env` — names only):**
- `VITE_API_URL` — backend URL (e.g. `http://localhost:5000/api`)
- `VITE_ENABLE_DEMO_LOGINS` — `false` in production builds

### 3. Apply database schema and run
```bash
cd server
npm run db:migrate:prod   # applies Prisma migrations to PostgreSQL
npm run dev               # starts API on http://localhost:5000
```

In a second terminal:
```bash
cd client
npm run dev               # starts app on http://localhost:5173
```

### 4. Production build commands
```bash
cd server && npm run build
cd client && npm run build
```

---

## Deployment

- **Frontend:** Vercel (`food-rescue-client`, `client/vercel.json` SPA rewrite to `/index.html`).
- **Backend:** Vercel (`food-rescue`, `server/vercel.json` rewrite to `/api` and daily Hobby cron `0 0 * * *` calling `/api/cron/expire-donations`).
- **Database:** Neon PostgreSQL (`neondb`), no automatic migrations run on deploy.

---

## Known Limitations

- Rate limiting uses `express-rate-limit`'s default in-memory store, so counters on Vercel serverless are per warm instance and reset on cold starts.
- No email/SMS/push notifications are built; donors and NGOs check status inside the app.
- No automated backup script is stored in the repo; configure backups separately (e.g. Neon plan backups or external scheduled `pg_dump`).
- Vercel Hobby cron runs once per day (`0 0 * * *`); lazy expiration on listing reads and `createRequest` handles sub-day expiry.

---

**Theme:** Zero Hunger — UN Sustainable Development Goal 2
