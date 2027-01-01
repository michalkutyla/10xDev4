<p align="center">
  <img src="docs/assets/doodlefam-banner.svg" alt="DoodleFam: diary-comic scenes with characters that stay themselves" width="100%">
</p>

# ✏️ DoodleFam

**Diary-comic scenes with characters that stay themselves.**

DoodleFam turns a short scene description into a hand-drawn, black-and-white diary-comic doodle starring _your_ recurring characters. You upload a reference drawing of each character once; after that you just write something like _"Tom and Grandma bake a lopsided cake"_, and DoodleFam draws the scene with Tom and Grandma looking the way they always do.

Consumer image chats can do this too, but characters drift from one image to the next: the hair changes, the glasses vanish, the kid becomes as tall as the adults. DoodleFam splits **generation** from **judgement**. One model draws the scene, a second model from a different vendor checks every character against its reference, and you only get images that passed that check.

---

## How it works

```
  scene prompt + 1–5 characters
               │
               ▼
  ┌─────────────────────────┐      references are looked up by name,
  │  Generator              │◄──── from your private storage
  │  (OpenRouter image API) │
  └────────────┬────────────┘
               │ candidate image
               ▼
  ┌─────────────────────────┐      per character, per feature:
  │  Judge                  │      hair · face · eyes · skin ·
  │  (different vendor)     │      outfit · accessories · proportions
  └────────────┬────────────┘
               │ match / mismatch / not_visible + evidence
               ▼
  ┌─────────────────────────┐
  │  computeVerdict (code)  │  ── rejected ──► retry (max 3 attempts)
  └────────────┬────────────┘
               │ accepted for every character
               ▼
        image saved to your gallery
```

- **The verdict is computed by code, not by the model.** The judge only fills in a checklist with evidence. Any mismatch on a critical feature (hair, face, outfit, accessories; plus proportions in multi-character scenes), or two minor ones, rejects the attempt.
- **Cost guards.** Each scene gets at most 3 generate+judge attempts, and each account at most 60 attempts in a rolling 24-hour window. Every attempt is recorded with its cost.
- **No silent failures.** If no attempt passes, you are told so. You never get a drifted image.
- **Models** (`src/lib/services/ai/`): the generator defaults to `openai/gpt-image-2.5-flare`, picked in a spike because it is about 3× cheaper than Gemini with the same consistency. The judge is `anthropic/claude-haiku-4.5`.

## Features

|                           |                                                                                                                                  |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| 🧑‍🎨 **Characters**         | Create, edit and delete characters, each with a reference image.                                                                 |
| 🎬 **Scenes**             | Describe a scene and pick 1–5 characters; each one is verified separately.                                                       |
| 🖼️ **Gallery**            | Your accepted scenes, newest first.                                                                                              |
| 🔒 **Per-user isolation** | Every table and file is scoped to its owner through Postgres RLS and storage policies, and a cross-account test suite guards it. |
| 🤖 **AI code review**     | Every PR to `main` gets a structured review from a Claude Agent SDK reviewer (`packages/code-reviewer/`).                        |
| 🚀 **Safe deploys**       | Push to `main` → CI → migrations → deploy → health check → automatic rollback on failure.                                        |

## Tech stack

| Layer     | Choice                                                                                                          |
| --------- | --------------------------------------------------------------------------------------------------------------- |
| Framework | [Astro](https://astro.build/) 7 (server output), [React](https://react.dev/) 19 for the interactive parts       |
| Language  | [TypeScript](https://www.typescriptlang.org/) 6, [zod](https://zod.dev/) 4 for validation                       |
| UI        | [Tailwind CSS](https://tailwindcss.com/) 4, [shadcn/ui](https://ui.shadcn.com/) ("new-york"), Patrick Hand font |
| Backend   | [Supabase](https://supabase.com/): Auth, Postgres with RLS, a private storage bucket                            |
| AI        | [OpenRouter](https://openrouter.ai/) for the generator and the judge                                            |
| Runtime   | [Cloudflare Workers](https://workers.cloudflare.com/)                                                           |
| Tests     | [Vitest](https://vitest.dev/) 5, [Playwright](https://playwright.dev/) with a local OpenRouter mock             |

## Getting started

### Prerequisites

- Node.js **22.14.0** (see `.nvmrc`)
- [Docker](https://www.docker.com/) with about 7 GB of RAM, for local Supabase
- An [OpenRouter](https://openrouter.ai/) API key, if you want to generate real images

### 1. Install

```bash
git clone git@github.com:michalkutyla/10xDev4.git doodlefam
cd doodlefam
npm install
```

### 2. Start Supabase locally

```bash
npx supabase start      # first run downloads the Docker images
npx supabase db reset   # applies supabase/migrations/ (wipes local data)
```

Studio runs at <http://localhost:54323>. To let new accounts sign in without confirming their email, turn off **Authentication → Email → Confirm email**.

### 3. Configure the environment

```bash
cp .env.example .env
cp .env.example .dev.vars   # the Cloudflare runtime reads this one
```

| Variable                                     | Required       | Description                                                                             |
| -------------------------------------------- | -------------- | --------------------------------------------------------------------------------------- |
| `SUPABASE_URL`                               | ✅             | `http://127.0.0.1:54321` locally, or your project URL                                   |
| `SUPABASE_KEY`                               | ✅             | The **anon** key. Never use `service_role`: the user's session is what makes RLS apply. |
| `OPENROUTER_API_KEY`                         | for generation | Key for the generator and the judge                                                     |
| `SPIKE_ENABLED`                              | –              | Turns on the experimental `/api/spike` endpoint. Keep it `false`.                       |
| `E2E_USERNAME` / `E2E_PASSWORD` / `E2E_PORT` | for E2E        | Test account and port for Playwright                                                    |

All variables are server-only secrets, declared in the `env.schema` in `astro.config.mjs`.

### 4. Run it

```bash
npm run dev   # http://localhost:4321
```

## Scripts

| Command                             | What it does                                                              |
| ----------------------------------- | ------------------------------------------------------------------------- |
| `npm run dev`                       | Dev server on the Cloudflare workerd runtime                              |
| `npm run build` / `npm run preview` | Production build and a local preview of it                                |
| `npm run lint` / `npm run lint:fix` | ESLint with type-checked rules                                            |
| `npm run format`                    | Prettier                                                                  |
| `npx astro sync && npx astro check` | Type check (also runs in CI)                                              |
| `npm test`                          | Vitest, including the cross-account isolation test (needs local Supabase) |
| `npx playwright test`               | E2E suite against a production build, with OpenRouter mocked              |
| `npm run smoke`                     | HTTP smoke test of the auth flow against a running server (`BASE_URL`)    |
| `npm run health-check`              | Read-only production health check (`BASE_URL`)                            |

Husky and lint-staged autofix staged files on commit.

## Project structure

```
src/
├── pages/                # Astro pages + API routes (api/characters, api/scenes, api/auth)
├── components/           # Astro layout + React islands (characters/, scenes/, ui/)
├── lib/
│   ├── services/         # characters, scenes, scene attempts
│   │   └── ai/           # OpenRouter client, generator, judge
│   └── supabase.ts       # SSR client with cookie sessions
├── middleware.ts         # resolves the user, protects routes
└── types.ts              # shared entities and DTOs
supabase/migrations/      # schema, RLS policies, storage bucket
tests/                    # vitest suites + e2e/ (Playwright)
packages/code-reviewer/   # standalone AI PR reviewer (Claude Agent SDK)
scripts/                  # smoke, health check, model bake-off scripts
context/                  # product docs: PRD, roadmap, change plans, lessons
```

## Data isolation

Every user-owned table has `owner_id uuid not null default auth.uid()` and one RLS policy per operation, keyed on `auth.uid() = owner_id`. Every file goes to the private `images` bucket under `<user_id>/<kind>/<file>`, and the storage policies check the first path segment. `tests/isolation.test.ts` signs in as two accounts and proves that neither can read, change or delete the other's rows or files. The names this depends on are listed in [`docs/reference/contract-surfaces.md`](docs/reference/contract-surfaces.md).

## CI/CD

- **CI** (`.github/workflows/ci.yml`), on pushes and PRs to `main`: lint, type check, code-reviewer tests, `astro check`, build; then local Supabase → isolation test → production preview → smoke test.
- **AI Code Review** (`.github/workflows/ai-review.yml`), on PRs: posts one sticky review comment and the label `ai-cr:passed` or `ai-cr:failed`. It is informational and does not block merging. Add the label `ai-cr:review` to re-run it.
- **Deploy** (`.github/workflows/deploy.yml`), after green CI on `main`: build → `supabase db push` (a dry run is logged first) → `wrangler deploy` → health check → `wrangler rollback` if the health check fails.

> Migrations must stay backward-compatible with the previous release, because a rollback reverts code, not the database.

The required secrets and the rollback drill are described in `CLAUDE.md` under **Deploy**.

## How this project is built

DoodleFam was built during the [10xDevs](https://10xdevs.pl/) course in an AI-assisted workflow. Each feature goes through `context/changes/<id>/` (plan → implement → review) and is then archived in `context/archive/`. The PRD and the roadmap are in `context/foundation/`. Agent guidance is in [`CLAUDE.md`](CLAUDE.md) and [`AGENTS.md`](AGENTS.md).

## License

MIT
