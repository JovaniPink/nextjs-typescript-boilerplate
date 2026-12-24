# Next.js TypeScript Boilerplate

A production-minded starting point for small and medium Next.js applications. It
captures the shared baseline used across Jovani Pink's maintained Next.js projects
without pulling in product-specific choices such as authentication, a database, or a
deployment provider.

## What is included

- Next.js 16 App Router and React 19
- Strict TypeScript with a TypeScript 7 native CLI check and a TypeScript 6
  compatibility check
- Tailwind CSS 4 with CSS-first theme tokens
- ESLint 9 flat config and Prettier 3
- Jest 30, Testing Library, semantic component tests, and a route-handler contract test
- One complete `test-all` quality gate for local work and CI
- GitHub Actions on Node 22 and Node 24
- Node 22 type definitions so the oldest supported runtime remains the compile-time API
  ceiling
- Husky and lint-staged for fast, scoped local feedback
- Production and full dependency audit commands
- Integrity-pinned npm 12 with fail-closed dependency install scripts
- Renovate with grouped non-major updates, explicit approval for majors, and role-aware
  TypeScript update lanes
- Version-matched Next.js documentation guidance for coding agents
- A deterministic favicon, browser/device icon family, and web manifest baseline
- A checksummed knowledge-contract adapter and accessible, themeable evidence
  presentation primitives

## Requirements

- Node.js `^22.22.2 || ^24.15.0`
- [Corepack](https://github.com/nodejs/corepack#readme), bundled with both supported
  Node LTS lines

The repository includes an `.nvmrc` pinned to the Node 24 LTS line, while local and CI
validation cover both Node 22 and Node 24. `package.json` pins npm 12.0.2 with an
integrity digest and uses npm's
[`devEngines`](https://docs.npmjs.com/cli/v12/configuring-npm/package-json/#devengines)
contract to reject unsupported Node versions. A package-manager mismatch warns during
bootstrap because some managed build hosts must use their bundled npm once to install
the pinned release. Every repository command and CI job still uses Corepack, and the
toolchain contract verifies the exact installed npm release before validation.

npm 12 blocks unreviewed dependency install scripts. This starter explicitly denies the
dependency scripts listed in `allowScripts` because the complete type, test, and
production-build gates pass without them. `.npmrc` turns any newly introduced,
unreviewed install script into a clean-install failure.

CI explicitly disables `actions/setup-node`'s automatic package-manager cache. That
cache queries the runner's bundled npm before Corepack selects the declared npm 12
release. The workflow instead treats the integrity pin, exact toolchain check, and clean
install from the committed lockfile as the reproducibility boundary. Managed hosts that
select npm through an environment setting must select `12.0.2`; the warning exists only
to let the host complete that one-time package-manager bootstrap.

The TypeScript environment intentionally uses the latest Node 22 type definitions. That
keeps code from compiling against a Node 24-only API while the starter still claims Node
22 support. Renovate disables `@types/node` major updates so automation cannot move the
compile-time API ceiling ahead of the oldest supported runtime.

### TypeScript compatibility boundary

The two TypeScript packages have different jobs. `@typescript/native` provides the
TypeScript 7 native CLI used by the primary type check. The unaliased `typescript`
package stays on TypeScript 6 because Next.js and TypeScript-aware tooling still consume
its JavaScript API. Renovate matches those dependency names separately so an automated
major update cannot collapse the two roles. `corepack npm run toolchain:check` verifies
the installed compiler majors, commands, and automation policy together.

### ESLint compatibility boundary

`package.json` and `baseline/v1/spec.json` currently pin ESLint `9.39.5` so the baseline
matches the peer ranges declared by the plugins bundled with `eslint-config-next`.
`eslint.config.mjs` retains ESLint's official `@eslint/compat` (`fixupConfigRules`)
wrapper around the Next.js flat configuration; it preserves the complete React, hooks,
import, accessibility, Next.js, and TypeScript rule set without suppressing diagnostics
or rewriting peer metadata. Track removal of this compatibility layer and future ESLint
10 adoption in
[issue #211](https://github.com/JovaniPink/nextjs-typescript-boilerplate/issues/211).

Git hooks follow the same contract: pre-commit runs the already-installed `lint-staged`
binary without a registry fallback, and pre-push runs the generated-route type gate
through the declared npm release.

## Start here

```bash
corepack npm ci
corepack npm run dev
```

Open [http://localhost:3000](http://localhost:3000). The health contract is available at
[http://localhost:3000/api/health](http://localhost:3000/api/health).

For a new product, replace the package metadata, page content, and site metadata first.
Keep the quality gate intact while adding only the domain dependencies the product
actually needs.

### Product identity contract

Replace the starter `N/` mark with a reviewed, product-specific mark before launch while
preserving the route contract: `/favicon.ico`, `/icon0` (48x48 PNG), `/icon1` (192x192
PNG), `/apple-icon` (180x180 PNG), and `/manifest.webmanifest`. Keep the icon bytes
deterministic and independent of live application data. Public marketing properties
should also provide branded 1200x630 Open Graph imagery and large-card Twitter metadata.
After changing the reviewed SVG and matching generator geometry, regenerate the
committed starter fallback with `corepack npm run generate:favicon`; the canonical gate
fails if its bytes drift from the generator.

## Application patterns

The [application pattern guide](docs/README.md) distills reusable conventions for
application architecture, forms, XState workflows, coding agents, and safe public
publication. These are opt-in product patterns. The knowledge adapter is the one
included runtime pattern and uses pinned Zod validation; the other guides do not install
product dependencies.

The optional [knowledge-system guide](docs/knowledge-system.md) documents how to vendor
the shared public-safe schema, validate knowledge objects with Zod, build semantic
metadata, and present sources, limitations, forecasts, corrections, and retrospectives
without selecting a shared database, CMS, analytics product, or deployment provider.

## Canonical commands

| Command                               | Purpose                                                   |
| ------------------------------------- | --------------------------------------------------------- |
| `corepack npm run dev`                | Start the local development server                        |
| `corepack npm run build`              | Create the production build                               |
| `corepack npm start`                  | Serve the production build                                |
| `corepack npm run lint`               | Run ESLint                                                |
| `corepack npm run format:check`       | Verify formatting without changing files                  |
| `corepack npm run starter:check`      | Verify install and generated-route contracts              |
| `corepack npm run knowledge:check`    | Verify the vendored knowledge schema and SHA-256 manifest |
| `corepack npm run knowledge:sync`     | Adopt an explicitly selected reviewed schema artifact     |
| `corepack npm run toolchain:check`    | Verify the dual TypeScript compiler contract              |
| `corepack npm run typecheck`          | Generate route types and check with TypeScript 7          |
| `corepack npm run typecheck:compat`   | Generate route types and check with TypeScript 6          |
| `corepack npm test`                   | Run the Jest suite                                        |
| `corepack npm run test:ci`            | Run deterministic tests with coverage                     |
| `corepack npm run test-all`           | Run formatting, lint, types, tests, and production build  |
| `corepack npm run audit:production`   | Audit runtime dependencies at high severity               |
| `corepack npm run audit:dependencies` | Audit the complete dependency graph at high severity      |

## Project shape

```text
src/
  app/                 App Router layouts, pages, styles, and route handlers
  components/          Reusable UI with explicit client boundaries
  features/knowledge/  Optional knowledge types, metadata, and presentation
public/contracts/      Checksummed public-safe contract snapshots
docs/                  Optional application patterns and publication guidance
test/
  api/                 Route-handler contracts
  app/                 Page-level behavior
  components/          Focused interaction tests
scripts/               Repository and toolchain checks
```

The starter uses a Node.js server deployment by default so every Next.js feature remains
available. Add a provider adapter, static export, database, authentication, analytics,
or state management only when the product requirements justify it.

## Quality contract

Before opening a pull request, run:

```bash
corepack npm ci
corepack npm install-scripts ls
corepack npm run test-all
corepack npm run audit:production
corepack npm run audit:dependencies
```

CI uses the lockfile through the integrity-pinned npm release and executes the same
repository gate. The install-script inventory must have no unreviewed entries. Major
dependency updates remain approval-gated because framework, compiler, and lint majors
need compatibility review rather than automatic merging. `audit:production` always runs
strict `npm audit --omit=dev` with zero exceptions; `audit:dependencies` runs the
fail-closed, time-bounded dev-only policy in `scripts/audit-dependencies.mjs` and
`scripts/audit-exceptions.json` and fails closed on expiry, scope drift, staleness,
compatible upstream fixes, or any production/unlisted high or critical advisory.

For a multi-stage production image, build the application with development dependencies
available, then install or copy only the runtime graph into the final stage. Running
`corepack npm ci --omit=dev` still executes npm lifecycle hooks; this starter's prepare
contract deliberately skips Husky in that path instead of requiring a development-only
binary. `starter:check` also prevents `.next/types` and `.next/dev/types` from being
silently excluded after `next typegen`, so invalid App Router signatures remain part of
both TypeScript gates.

The versioned fleet-governance action and its trust boundary are documented in
[`baseline/v1/README.md`](baseline/v1/README.md). The verifier reads caller repositories
as inert data; it never installs dependencies or executes caller-defined commands.

The baseline spec pins exact npm, Next.js, React, ESLint, and TypeScript releases, so
Renovate holds those packages in two approval-gated groups, `npm package manager` and
`Next.js baseline framework`, instead of mixing them into the grouped non-major update.
A spec-only change fails this repository's own `baseline:check` (and a package-manager
change also fails `toolchain:check`) until `package.json` matches, so land the spec,
dependency, and lockfile bump together in one pull request: approve the matching group
on the dependency dashboard, then add the `baseline/v1/spec.json`,
`baseline/v1/latest.json`, and any hard-coded pin changes to that branch, or submit one
coordinated manual pull request.

## License

[MIT](LICENSE.md)
