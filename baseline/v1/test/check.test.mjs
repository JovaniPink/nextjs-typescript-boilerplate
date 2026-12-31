import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  BaselineInputError,
  checkRepository,
  fetchLatestDocument,
  validateLatestDocument,
} from "../check.mjs";
import {
  linesWithoutComments,
  mappingEntries,
  field,
  unconditionalNeeds,
} from "../workflow-coverage.mjs";

const fixtureRoot = new URL("./fixtures/", import.meta.url);
const actionReference =
  "JovaniPink/nextjs-typescript-boilerplate/baseline/v1@0123456789abcdef0123456789abcdef01234567";
const packageManager =
  "npm@12.0.2+sha224.0123456789abcdef0123456789abcdef0123456789abcdef01234567";

async function writeJson(path, value) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(value, null, 2) + "\n");
}

function basePackage() {
  return {
    name: "fixture",
    private: true,
    packageManager,
    engines: { node: "^22.22.2 || ^24.15.0" },
    allowScripts: { "reviewed-native-package": false },
    scripts: {
      "format:check": "prettier --check .",
      lint: "eslint .",
      "toolchain:check": "node scripts/toolchain.mjs",
      typecheck: "next typegen && tsgo --noEmit",
      "typecheck:compat": "next typegen && tsc --noEmit",
      test: "node --test",
      build: "next build",
      "artifact:check": "node scripts/artifact.mjs",
      "test-all":
        "npm run format:check && npm run lint && npm run toolchain:check && npm run typecheck && npm run typecheck:compat && npm test && npm run build",
      "audit:production": "npm audit --omit=dev --audit-level=high",
      "audit:dependencies": "npm audit --audit-level=high",
    },
    dependencies: {
      next: "16.4.6",
      react: "19.3.0",
      "react-dom": "19.3.0",
    },
    devDependencies: {
      "@typescript/native": "npm:typescript@7.0.2",
      eslint: "9.39.5",
      "eslint-config-next": "16.4.6",
      typescript: "6.0.3",
    },
  };
}

function manifest(profile, nextApps = ["."]) {
  return {
    schemaVersion: "nextjs-baseline.manifest.v1",
    baselineVersion: "1.1.2",
    profile,
    projectRoot: ".",
    nextApps,
    exceptions: [],
  };
}

function workflow() {
  return [
    "name: baseline fixture",
    "on:",
    "  pull_request:",
    "  push:",
    "  schedule:",
    '    - cron: "0 1 * * 1"',
    "permissions:",
    "  contents: read",
    "jobs:",
    "  complete:",
    "    strategy:",
    "      matrix:",
    "        node-version: [22, 24]",
    "    steps:",
    "      - uses: actions/checkout@0123456789abcdef0123456789abcdef01234567",
    "        with:",
    "          persist-credentials: false",
    "      - uses: actions/setup-node@0123456789abcdef0123456789abcdef01234567",
    "        with:",
    "          node-version: $" + "{{ matrix.node-version }}",
    "      - run: corepack npm install-scripts ls",
    "      - run: corepack npm run test-all",
    "      - run: corepack npm run audit:production",
    "      - run: corepack npm run audit:dependencies",
    "      - uses: " + actionReference,
    "        with:",
    "          check-latest: $" + "{{ github.event_name == 'schedule' }}",
    "",
  ].join("\n");
}

async function addApp(root, relativePath, packageJson, options = {}) {
  const appRoot = join(root, relativePath);
  await mkdir(join(appRoot, "src", "app"), { recursive: true });
  await writeJson(join(appRoot, "package.json"), packageJson);
  await writeJson(join(appRoot, "tsconfig.json"), {
    compilerOptions: { strict: true },
  });
  await writeFile(
    join(appRoot, "src", "app", "layout.tsx"),
    "export default function Layout() {}\n",
  );
  await writeFile(
    join(appRoot, "src", "app", "page.tsx"),
    "export default function Page() {}\n",
  );
  await writeFile(join(appRoot, "src", "app", "favicon.ico"), "fixture\n");
  await writeFile(
    join(appRoot, "src", "app", "manifest.ts"),
    "export default function manifest() {}\n",
  );
  await writeFile(
    join(appRoot, "src", "app", "icon0.tsx"),
    "export default function Icon() {}\n",
  );
  const config = options.output
    ? 'export default { output: "' + options.output + '" };\n'
    : "export default {};\n";
  await writeFile(join(appRoot, "next.config.ts"), config);
}

async function makeRepository(profile) {
  const root = await mkdtemp(join(tmpdir(), "nextjs-baseline-test-"));
  const pkg = basePackage();
  let apps = ["."];

  if (profile === "stock-static") {
    pkg.scripts.build = "next build && npm run artifact:check";
    pkg.scripts["test-all"] += " && npm run artifact:check";
    await addApp(root, ".", pkg, { output: "export" });
  } else if (profile === "stock-server") {
    await addApp(root, ".", pkg);
  } else if (profile === "monorepo-hybrid") {
    apps = ["apps/web"];
    pkg.devDependencies.eslint = "9.39.5";
    pkg.workspaces = ["apps/*"];
    pkg.scripts.check = pkg.scripts["test-all"];
    pkg.scripts["test-all"] = "npm run check";
    const appPackage = {
      name: "@fixture/web",
      private: true,
      dependencies: pkg.dependencies,
      scripts: { build: "next build" },
    };
    await writeJson(join(root, "package.json"), pkg);
    await addApp(root, "apps/web", appPackage);
  } else if (profile === "vinext") {
    const vinext = basePackage();
    vinext.dependencies.next = "16.4.6";
    vinext.dependencies.vinext = "1.0.0-beta.6";
    vinext.devDependencies.typescript = "6.0.3";
    vinext.devDependencies.eslint = "9.39.5";
    vinext.devDependencies["eslint-config-next"] = "16.4.6";
    delete vinext.scripts["toolchain:check"];
    delete vinext.scripts["typecheck:compat"];
    vinext.scripts.dev = "vite";
    vinext.scripts.build = "vite build && npm run validate:artifact";
    vinext.scripts["test:artifact"] = "node --test test/artifact.test.mjs";
    vinext.scripts["test-all"] =
      "npm run format:check && npm run lint && npm run typecheck && npm test && npm run build";
    await addApp(root, ".", vinext);
    await writeFile(join(root, "netlify.toml"), '[build]\npublish = "dist"\n');
  }

  await writeJson(join(root, "package-lock.json"), {
    lockfileVersion: 3,
    packages: {
      "node_modules/reviewed-native-package": {
        version: "1.2.3",
        hasInstallScript: true,
      },
    },
  });
  await writeJson(
    join(root, ".github", "nextjs-baseline.json"),
    manifest(profile, apps),
  );
  await mkdir(join(root, ".github", "workflows"), { recursive: true });
  await writeFile(join(root, ".github", "workflows", "ci.yml"), workflow());
  return root;
}

async function verify(root, options = {}) {
  return checkRepository({
    repositoryRoot: root,
    manifestPath: ".github/nextjs-baseline.json",
    now: new Date("2026-09-02T12:00:00.000Z"),
    ...options,
  });
}

for (const profile of ["stock-static", "stock-server", "monorepo-hybrid", "vinext"]) {
  test(profile + " accepts a valid profile fixture", async () => {
    const report = await verify(await makeRepository(profile));
    assert.equal(report.passed, true, JSON.stringify(report.failures));
  });
}

test("rejects malformed and traversal manifests before repository inspection", async () => {
  const root = await makeRepository("stock-server");
  await writeFile(
    join(root, ".github", "nextjs-baseline.json"),
    await readFile(new URL("malformed-manifest.txt", fixtureRoot)),
  );
  await assert.rejects(() => verify(root), BaselineInputError);
  await writeFile(
    join(root, ".github", "nextjs-baseline.json"),
    await readFile(new URL("traversal-manifest.json", fixtureRoot)),
  );
  await assert.rejects(() => verify(root), /bounded repository-relative path/u);
});

test("rejects a manifest pinned to a different baseline version", async () => {
  const root = await makeRepository("stock-server");
  const value = manifest("stock-server");
  value.baselineVersion = "1.0.0";
  await writeJson(join(root, ".github", "nextjs-baseline.json"), value);
  await assert.rejects(
    () => verify(root),
    /pins 1\.0\.0 but this action implements 1\.1\.2/u,
  );
});

test("rejects missing and oversized manifests", async () => {
  const root = await makeRepository("stock-server");
  const path = join(root, ".github", "nextjs-baseline.json");
  await unlink(path);
  await assert.rejects(() => verify(root), /does not exist/u);
  await writeFile(path, JSON.stringify({ padding: "x".repeat(17_000) }));
  await assert.rejects(() => verify(root), /exceeds/u);
});

test("rejects a projectRoot symlink that escapes the checkout", async () => {
  const root = await makeRepository("stock-server");
  const outside = await mkdtemp(join(tmpdir(), "nextjs-baseline-outside-"));
  await symlink(outside, join(root, "escaped"));
  const value = manifest("stock-server");
  value.projectRoot = "escaped";
  await writeJson(join(root, ".github", "nextjs-baseline.json"), value);
  await assert.rejects(() => verify(root), /outside the repository/u);
});

test("rejects unknown, expired, shell-like, and unused exceptions", async () => {
  const root = await makeRepository("stock-server");
  const path = join(root, ".github", "nextjs-baseline.json");
  const value = manifest("stock-server");
  value.exceptions = [
    {
      ruleId: "not-a-rule",
      reason: "Tracked compatibility boundary",
      issueUrl: "https://github.com/JovaniPink/fixture/issues/1",
      reviewAfter: "2026-12-01",
    },
  ];
  await writeJson(path, value);
  await assert.rejects(() => verify(root), /unknown rule/u);
  value.exceptions[0].ruleId = "node-support";
  value.exceptions[0].reviewAfter = "2026-09-01";
  await writeJson(path, value);
  await assert.rejects(() => verify(root), /expired/u);
  value.exceptions[0].reviewAfter = "2026-12-01";
  value.exceptions[0].reason = "Run $" + "(dangerous command) later";
  await writeJson(path, value);
  await assert.rejects(() => verify(root), /unsafe/u);
  value.exceptions[0].reason =
    "Temporary compatibility boundary tracked by the linked issue";
  await writeJson(path, value);
  const report = await verify(root);
  assert.equal(report.passed, false);
  assert.match(report.failures[0].message, /unused/u);
});

test("reports package-manager, Node, toolchain, audit, and build drift", async () => {
  const root = await makeRepository("stock-server");
  const path = join(root, "package.json");
  const pkg = JSON.parse(await readFile(path, "utf8"));
  pkg.packageManager = "npm@12.0.2";
  pkg.engines.node = ">=24";
  pkg.devDependencies.typescript = "^6.0.3";
  delete pkg.scripts["audit:production"];
  delete pkg.scripts.build;
  await writeJson(path, pkg);
  const report = await verify(root);
  assert.equal(report.passed, false);
  assert.deepEqual(
    new Set(report.failures.map((finding) => finding.ruleId)),
    new Set([
      "node-support",
      "package-manager-integrity",
      "typescript-toolchain",
      "quality-scripts",
      "profile-server",
    ]),
  );
});

test("detects App Router and static/server profile mismatches", async () => {
  const staticRoot = await makeRepository("stock-static");
  await writeFile(join(staticRoot, "next.config.ts"), "export default {};\n");
  const staticReport = await verify(staticRoot);
  assert.ok(
    staticReport.failures.some((finding) => finding.ruleId === "profile-static"),
  );

  const serverRoot = await makeRepository("stock-server");
  await writeFile(
    join(serverRoot, "next.config.ts"),
    'export default { output: "export" };\n',
  );
  await unlink(join(serverRoot, "src", "app", "page.tsx"));
  const serverReport = await verify(serverRoot);
  assert.ok(serverReport.failures.some((finding) => finding.ruleId === "app-router"));
  assert.ok(
    serverReport.failures.some((finding) => finding.ruleId === "profile-server"),
  );
});

test("accepts a page nested below an App Router route group", async () => {
  const root = await makeRepository("stock-server");
  await mkdir(join(root, "src", "app", "(marketing)"), { recursive: true });
  await writeFile(
    join(root, "src", "app", "(marketing)", "page.tsx"),
    "export default function Page() {}\n",
  );
  await unlink(join(root, "src", "app", "page.tsx"));
  assert.equal((await verify(root)).passed, true);
});

test("detects Vinext replacement and monorepo application-root violations", async () => {
  const vinextRoot = await makeRepository("vinext");
  const vinextPath = join(vinextRoot, "package.json");
  const vinextPackage = JSON.parse(await readFile(vinextPath, "utf8"));
  vinextPackage.dependencies.vinext = "latest";
  await writeJson(vinextPath, vinextPackage);
  assert.ok(
    (await verify(vinextRoot)).failures.some(
      (finding) => finding.ruleId === "profile-vinext",
    ),
  );

  const hybridRoot = await makeRepository("monorepo-hybrid");
  await writeJson(
    join(hybridRoot, ".github", "nextjs-baseline.json"),
    manifest("monorepo-hybrid", ["."]),
  );
  const report = await verify(hybridRoot);
  assert.ok(report.failures.some((finding) => finding.ruleId === "profile-hybrid"));
});

test("accepts a Python-first hybrid repository with one app-scoped package", async () => {
  const root = await makeRepository("monorepo-hybrid");
  const packagePath = join(root, "package.json");
  const pkg = JSON.parse(await readFile(packagePath, "utf8"));
  delete pkg.workspaces;
  await writeJson(join(root, "apps", "web", "package.json"), pkg);
  await writeJson(join(root, "apps", "web", "package-lock.json"), {
    lockfileVersion: 3,
    packages: {},
  });
  await unlink(packagePath);
  await unlink(join(root, "package-lock.json"));
  assert.equal((await verify(root)).passed, true);
});

test("an ESLint exception cannot hide framework-version drift", async () => {
  const root = await makeRepository("stock-server");
  const packagePath = join(root, "package.json");
  const pkg = JSON.parse(await readFile(packagePath, "utf8"));
  pkg.devDependencies.eslint = "10.11.0";
  await writeJson(packagePath, pkg);
  const manifestPath = join(root, ".github", "nextjs-baseline.json");
  const value = manifest("stock-server");
  value.exceptions = [
    {
      ruleId: "eslint-toolchain",
      reason: "Compatibility migration is tracked by the linked repository issue",
      issueUrl: "https://github.com/JovaniPink/fixture/issues/2",
      reviewAfter: "2026-12-01",
    },
  ];
  await writeJson(manifestPath, value);
  assert.equal((await verify(root)).passed, true);

  pkg.dependencies.next = "latest";
  await writeJson(packagePath, pkg);
  const report = await verify(root);
  assert.equal(report.passed, false);
  assert.ok(report.failures.some((finding) => finding.ruleId === "framework-versions"));
});

test("allows stronger product-specific gates", async () => {
  const root = await makeRepository("stock-server");
  const path = join(root, "package.json");
  const pkg = JSON.parse(await readFile(path, "utf8"));
  pkg.scripts["product:evidence"] = "node scripts/product-evidence.mjs";
  pkg.scripts["test-all"] += " && npm run product:evidence";
  await writeJson(path, pkg);
  assert.equal((await verify(root)).passed, true);
});

test("accepts only the lockfile versions npm 12 writes", async () => {
  const root = await makeRepository("stock-server");
  const lockPath = join(root, "package-lock.json");
  const lockfile = JSON.parse(await readFile(lockPath, "utf8"));

  for (const lockfileVersion of [3, 4]) {
    await writeJson(lockPath, { ...lockfile, lockfileVersion });
    assert.equal((await verify(root)).passed, true);
  }
  for (const lockfileVersion of [2, 5, "4", null]) {
    await writeJson(lockPath, { ...lockfile, lockfileVersion });
    const report = await verify(root);
    assert.ok(
      report.failures.some((finding) => finding.ruleId === "package-manager-integrity"),
    );
  }

  // Version 4 must not weaken the install-script policy.
  await writeJson(lockPath, {
    lockfileVersion: 4,
    packages: {
      "node_modules/unreviewed-native-package": {
        version: "1.0.0",
        hasInstallScript: true,
      },
    },
  });
  const report = await verify(root);
  assert.deepEqual(
    report.failures.map((finding) => finding.ruleId),
    ["install-script-policy"],
  );
});

test("requires a decision for every locked install-script package", async () => {
  const root = await makeRepository("stock-server");
  const packagePath = join(root, "package.json");
  const pkg = JSON.parse(await readFile(packagePath, "utf8"));
  await writeJson(join(root, "package-lock.json"), {
    lockfileVersion: 3,
    packages: {
      "": { hasInstallScript: true },
      "node_modules/reviewed-native-package": {
        version: "1.2.3",
        hasInstallScript: true,
      },
      "node_modules/parent/node_modules/@scope/native": {
        version: "2.0.0",
        hasInstallScript: true,
        optional: true,
        os: ["linux"],
      },
    },
  });
  assert.ok(
    (await verify(root)).failures.some(
      (finding) => finding.ruleId === "install-script-policy",
    ),
  );
  pkg.allowScripts["@scope/native@2.0.0"] = true;
  await writeJson(packagePath, pkg);
  assert.equal((await verify(root)).passed, true);
  delete pkg.allowScripts["@scope/native@2.0.0"];
  pkg.allowScripts["@scope/native@1.0.0"] = true;
  await writeJson(packagePath, pkg);
  assert.ok(
    (await verify(root)).failures.some(
      (finding) => finding.ruleId === "install-script-policy",
    ),
  );
  pkg.allowScripts = { dummy: false };
  await writeJson(packagePath, pkg);
  assert.ok(
    (await verify(root)).failures.some(
      (finding) => finding.ruleId === "install-script-policy",
    ),
  );
});

test("requires the complete gate on an actual Node 22 and 24 job matrix", async () => {
  const valid = workflow();
  for (const changed of [
    valid.replace("[22, 24]", "[22]") + "\n# Node 24 is planned\n",
    valid.replace("[22, 24]", "[22]") +
      "\n  unrelated:\n    steps:\n      - run: echo Node 24\n",
    valid.replace("$" + "{{ matrix.node-version }}", "22"),
    valid.replace("  complete:\n", "  complete:\n    continue-on-error: true\n"),
    valid.replace("  complete:\n", "  complete:\n    <<: *conditional-job\n"),
    valid
      .replace("    steps:\n", "    steps:\n      - run: corepack npm run test-all\n")
      .replace(
        "      - run: corepack npm run test-all\n      - run: corepack npm run audit:production",
        "      - run: corepack npm run audit:production",
      ),
    valid.replace(
      "      - run: corepack npm run test-all",
      "      - if: false\n        run: corepack npm run test-all",
    ),
    valid.replace(
      "      - run: corepack npm run test-all",
      "      - run: echo 'corepack npm run test-all'",
    ),
    valid.replace(
      "        node-version: [22, 24]",
      "        node-version: [22, 24]\n        exclude:\n          - node-version: 24",
    ),
  ]) {
    const root = await makeRepository("stock-server");
    await writeFile(join(root, ".github", "workflows", "ci.yml"), changed);
    assert.ok(
      (await verify(root)).failures.some((finding) => finding.ruleId === "ci-coverage"),
      changed,
    );
  }
  const root = await makeRepository("stock-server");
  await writeFile(
    join(root, ".github", "workflows", "ci.yml"),
    valid.replace(
      "        node-version: [22, 24]",
      '        include:\n          - node-version: "22.22.2"\n          - node-version: "24"',
    ),
  );
  assert.equal((await verify(root)).passed, true);
});

test("requires each hybrid application to be a declared workspace", async () => {
  const root = await makeRepository("monorepo-hybrid");
  const path = join(root, "package.json");
  const pkg = JSON.parse(await readFile(path, "utf8"));
  for (const workspaces of [[], ["packages/*"], ["apps/*", "!apps/web"]]) {
    pkg.workspaces = workspaces;
    await writeJson(path, pkg);
    assert.ok(
      (await verify(root)).failures.some(
        (finding) => finding.ruleId === "profile-hybrid",
      ),
    );
  }
  for (const workspaces of [["apps/web"], ["apps/*"], ["apps/**"]]) {
    pkg.workspaces = workspaces;
    await writeJson(path, pkg);
    assert.equal((await verify(root)).passed, true);
  }
});

test("rejects impossible exception dates instead of normalizing them", async () => {
  const root = await makeRepository("stock-server");
  const value = manifest("stock-server");
  value.exceptions = [
    {
      ruleId: "node-support",
      reason: "Temporary compatibility boundary tracked by the linked issue",
      issueUrl: "https://github.com/JovaniPink/fixture/issues/1",
      reviewAfter: "2027-02-31",
    },
  ];
  await writeJson(join(root, ".github", "nextjs-baseline.json"), value);
  await assert.rejects(() => verify(root), /invalid or expired/u);
});

test("validates current, outdated, malformed, oversized, and failed currency fetches", async () => {
  const current = JSON.parse(
    await readFile(new URL("latest-valid.json", fixtureRoot), "utf8"),
  );
  const newer = JSON.parse(
    await readFile(new URL("latest-outdated.json", fixtureRoot), "utf8"),
  );
  assert.equal(validateLatestDocument(current, "1.1.0").latestVersion, "1.1.0");
  assert.throws(() => validateLatestDocument(current, "1.0.0"), /behind/u);
  assert.throws(() => validateLatestDocument(newer, "1.1.0"), /behind/u);
  assert.throws(
    () =>
      validateLatestDocument(
        { schemaVersion: "wrong", latestVersion: "1.1.0" },
        "1.1.0",
      ),
    /malformed/u,
  );

  const successfulFetch = async () =>
    new Response(JSON.stringify(current), { status: 200 });
  assert.deepEqual(
    await fetchLatestDocument("https://example.test/latest.json", {
      fetchImpl: successfulFetch,
    }),
    current,
  );
  const oversizedFetch = async () => new Response("x".repeat(4097), { status: 200 });
  await assert.rejects(
    () =>
      fetchLatestDocument("https://example.test/latest.json", {
        fetchImpl: oversizedFetch,
      }),
    /exceeds/u,
  );
  const malformedFetch = async () => new Response("{", { status: 200 });
  await assert.rejects(
    () =>
      fetchLatestDocument("https://example.test/latest.json", {
        fetchImpl: malformedFetch,
      }),
    /not valid JSON/u,
  );
  const failedFetch = async () => {
    throw new Error("offline");
  };
  await assert.rejects(
    () =>
      fetchLatestDocument("https://example.test/latest.json", {
        fetchImpl: failedFetch,
      }),
    /failed closed/u,
  );
});

async function failingRules(root) {
  return new Set((await verify(root)).failures.map((finding) => finding.ruleId));
}

async function withPackage(root, change) {
  const path = join(root, "package.json");
  const pkg = JSON.parse(await readFile(path, "utf8"));
  change(pkg);
  await writeJson(path, pkg);
}

test("test-all proof requires exact &&-separated script segments", async () => {
  const complete = basePackage().scripts["test-all"];
  for (const [label, change] of [
    [
      "echoed reference",
      (s) => (s["test-all"] = complete.replace("npm run lint", "echo npm run lint")),
    ],
    ["tolerated failure", (s) => (s["test-all"] = complete + " || true")],
    ["sequenced command", (s) => (s["test-all"] = complete + "; true")],
    ["pipeline", (s) => (s["test-all"] = complete + " | cat")],
    ["backticks", (s) => (s["test-all"] = complete + " && echo `date`")],
    [
      "command substitution",
      (s) => (s["test-all"] = complete + " && echo $" + "(date)"),
    ],
    ["early exit", (s) => (s["test-all"] = "exit 0 && " + complete)],
    [
      "newline before an early exit",
      (s) => (s["test-all"] = "echo begin\nexit 0 && " + complete),
    ],
    [
      "carriage return before an early exit",
      (s) => (s["test-all"] = "echo begin\rexit 0 && " + complete),
    ],
    [
      "background operator before an early exit",
      (s) => (s["test-all"] = "echo begin & exit 0 && " + complete),
    ],
    ["exec replaces the shell", (s) => (s["test-all"] = "exec true && " + complete)],
    [
      "command-wrapped exec",
      (s) => (s["test-all"] = "command exec true && " + complete),
    ],
    ["builtin-wrapped exit", (s) => (s["test-all"] = "builtin exit 0 && " + complete)],
    ["eval'd exit", (s) => (s["test-all"] = "eval exit && " + complete)],
    ["sourced script", (s) => (s["test-all"] = ". ./stop.sh && " + complete)],
    [
      "return from a sourced context",
      (s) => (s["test-all"] = "return 0 && " + complete),
    ],
    ["assignment-prefixed exit", (s) => (s["test-all"] = "CI=1 exit 0 && " + complete)],
    [
      "directory change to another project",
      (s) => (s["test-all"] = "cd ../other && " + complete),
    ],
    ["subshell group", (s) => (s["test-all"] = "(exit 0) && " + complete)],
    ["negated command", (s) => (s["test-all"] = "! false && " + complete)],
    [
      "arguments after a reference",
      (s) =>
        (s["test-all"] = complete.replace("npm run lint", "npm run lint -- --quiet")),
    ],
    [
      "tolerated transitive failure",
      (s) => {
        s["lint:wrapper"] = "npm run lint || true";
        s["test-all"] = complete.replace("npm run lint", "npm run lint:wrapper");
      },
    ],
  ]) {
    const root = await makeRepository("stock-server");
    await withPackage(root, (pkg) => change(pkg.scripts));
    assert.ok((await failingRules(root)).has("quality-scripts"), label);
  }

  const root = await makeRepository("stock-server");
  await withPackage(root, (pkg) => {
    pkg.scripts["lint:all"] = "corepack npm run lint && node scripts/extra.mjs";
    pkg.scripts["test-all"] = complete
      .replace("npm run lint", "corepack npm run lint:all")
      .replace("npm test", "corepack npm test");
  });
  assert.equal((await verify(root)).passed, true);
});

test("baseline-workflow proof must come from one workflow's parsed structure", async () => {
  const valid = workflow();
  const reference = "      - uses: " + actionReference;
  const checkLatest =
    "          check-latest: $" + "{{ github.event_name == 'schedule' }}";
  const actionStep = reference + "\n        with:\n" + checkLatest + "\n";
  for (const [label, changed] of [
    [
      "comment only",
      valid.replace(
        actionStep,
        "      # " + actionReference + "\n      # " + checkLatest.trim() + "\n",
      ),
    ],
    [
      "tolerant expression",
      valid.replace(
        "github.event_name == 'schedule' }}",
        "github.event_name == 'schedule' || true }}",
      ),
    ],
    [
      "conditional action",
      valid.replace(reference, "      - if: false\n        uses: " + actionReference),
    ],
    [
      "unpinned action",
      valid.replace(actionReference, actionReference.slice(0, -40) + "main"),
    ],
    [
      "no schedule",
      valid.replace('  schedule:\n    - cron: "0 1 * * 1"\n', "  # schedule:\n"),
    ],
    [
      "write permission",
      valid.replace("  contents: read", "  contents: write # contents: read"),
    ],
    [
      "persisted credentials",
      valid.replace(
        "persist-credentials: false",
        "persist-credentials: true # persist-credentials: false",
      ),
    ],
    ["conditional job", valid.replace("  complete:\n", "  complete:\n    if: false\n")],
  ]) {
    const root = await makeRepository("stock-server");
    await writeFile(join(root, ".github", "workflows", "ci.yml"), changed);
    assert.ok((await failingRules(root)).has("baseline-workflow"), label);
  }

  const split = await makeRepository("stock-server");
  await writeFile(
    join(split, ".github", "workflows", "ci.yml"),
    valid.replace(actionStep, "").replace('  schedule:\n    - cron: "0 1 * * 1"\n', ""),
  );
  await writeFile(
    join(split, ".github", "workflows", "scheduled.yml"),
    'on:\n  schedule:\n    - cron: "0 1 * * 1"\njobs:\n  noop:\n    steps:\n      - run: echo ' +
      actionReference +
      "\n",
  );
  await writeFile(
    join(split, ".github", "workflows", "unscheduled.yml"),
    "on:\n  pull_request:\npermissions:\n  contents: read\njobs:\n  verify:\n    steps:\n" +
      "      - uses: actions/checkout@0123456789abcdef0123456789abcdef01234567\n        with:\n          persist-credentials: false\n" +
      actionStep,
  );
  assert.ok((await failingRules(split)).has("baseline-workflow"), "split workflows");

  const separate = await makeRepository("stock-server");
  await writeFile(
    join(separate, ".github", "workflows", "ci.yml"),
    valid.replace(actionStep, "").replace('  schedule:\n    - cron: "0 1 * * 1"\n', ""),
  );
  await writeFile(
    join(separate, ".github", "workflows", "nextjs-baseline.yml"),
    [
      "name: Next.js baseline",
      "on:",
      "  pull_request:",
      "  push:",
      "    branches: [main]",
      "  schedule:",
      '    - cron: "1 12 * * 5"',
      "permissions:",
      "  contents: read",
      "jobs:",
      "  verify:",
      "    runs-on: ubuntu-latest",
      "    steps:",
      "      - name: Check out caller repository",
      "        uses: actions/checkout@0123456789abcdef0123456789abcdef01234567 # v7",
      "        with:",
      "          persist-credentials: false",
      "      - name: Verify pinned baseline",
      "        uses: " + actionReference,
      "        with:",
      '          check-latest: "$' + "{{ github.event_name == 'schedule' }}\"",
      "",
    ].join("\n"),
  );
  assert.equal((await verify(separate)).passed, true);
});

test("CI coverage rejects shells, working directories, and narrowed triggers", async () => {
  const valid = workflow();
  const gate = "      - run: corepack npm run test-all\n";
  for (const [label, changed] of [
    [
      "custom shell",
      valid.replace(
        gate,
        "      - shell: bash {0}\n        run: |\n          corepack npm run test-all\n          corepack npm install-scripts ls\n",
      ),
    ],
    [
      "step working directory",
      valid.replace(
        gate,
        "      - working-directory: docs\n        run: corepack npm run test-all\n",
      ),
    ],
    [
      "job default working directory",
      valid.replace(
        "    steps:\n",
        "    defaults:\n      run:\n        working-directory: docs\n    steps:\n",
      ),
    ],
    [
      "workflow default shell",
      valid.replace("jobs:\n", "defaults:\n  run:\n    shell: bash {0}\njobs:\n"),
    ],
    [
      "push to another branch",
      valid.replace("  push:\n", "  push:\n    branches: [release]\n"),
    ],
    [
      "push branch excluded by a later negative pattern",
      valid.replace("  push:\n", '  push:\n    branches: [main, "!main"]\n'),
    ],
    [
      "push branch excluded by a later negative glob",
      valid.replace(
        "  push:\n",
        "  push:\n    branches:\n      - main\n      - '!ma*'\n",
      ),
    ],
    [
      "pull request branch excluded by a later negative pattern",
      valid.replace(
        "  pull_request:\n",
        '  pull_request:\n    branches: [main, "!main"]\n',
      ),
    ],
    [
      "push paths filter",
      valid.replace("  push:\n", "  push:\n    paths: [docs/**]\n"),
    ],
    [
      "closed pull requests only",
      valid.replace("  pull_request:\n", "  pull_request:\n    types: [closed]\n"),
    ],
    [
      "pull requests without synchronize",
      valid.replace("  pull_request:\n", "  pull_request:\n    types: [opened]\n"),
    ],
    [
      "folded run scalar",
      valid.replace(
        gate,
        "      - run: >\n          corepack npm run test-all\n          corepack npm run lint\n",
      ),
    ],
    [
      "job-level if",
      valid.replace(
        "  complete:\n",
        "  complete:\n    if: github.event_name == 'push'\n",
      ),
    ],
  ]) {
    const root = await makeRepository("stock-server");
    await writeFile(join(root, ".github", "workflows", "ci.yml"), changed);
    assert.ok((await failingRules(root)).has("ci-coverage"), label);
  }

  for (const [label, changed] of [
    [
      "literal block scalar",
      valid.replace(
        gate,
        "      - run: |\n          corepack npm install-scripts ls\n          corepack npm run test-all\n",
      ),
    ],
    [
      "main re-included after an earlier exclusion",
      valid.replace(
        "  push:\n",
        '  push:\n    branches: ["!main", main, "!release/**"]\n',
      ),
    ],
    [
      "main push and complete PR types",
      valid
        .replace("  push:\n", "  push:\n    branches:\n      - main\n")
        .replace(
          "  pull_request:\n",
          "  pull_request:\n    types: [opened, synchronize, reopened]\n",
        ),
    ],
  ]) {
    const root = await makeRepository("stock-server");
    await writeFile(join(root, ".github", "workflows", "ci.yml"), changed);
    assert.equal((await verify(root)).passed, true, label);
  }

  const listed = await makeRepository("stock-server");
  await writeFile(
    join(listed, ".github", "workflows", "ci.yml"),
    valid
      .replace(
        'on:\n  pull_request:\n  push:\n  schedule:\n    - cron: "0 1 * * 1"\n',
        "on: [pull_request, push]\n",
      )
      .replace(/      - uses: JovaniPink[\s\S]*$/u, ""),
  );
  await writeFile(
    join(listed, ".github", "workflows", "baseline.yml"),
    valid.replace(
      /      - uses: actions\/setup-node[\s\S]*?(?=      - uses: JovaniPink)/u,
      "",
    ),
  );
  assert.equal((await verify(listed)).passed, true, "on list form");
});

test("a failed currency fetch still reports every rule failure", async () => {
  const root = await makeRepository("stock-server");
  await withPackage(root, (pkg) => {
    pkg.engines.node = ">=24";
  });
  const report = await verify(root, {
    latestUrl: "https://example.test/latest.json",
    fetchImpl: async () => {
      throw new Error("offline");
    },
  });
  assert.equal(report.passed, false);
  assert.ok(report.failures.some((finding) => finding.ruleId === "node-support"));
  assert.ok(
    report.failures.some(
      (finding) =>
        finding.ruleId === "baseline-currency" &&
        /failed closed/u.test(finding.message),
    ),
  );
});

test("a response body that fails mid-stream is a currency finding", async () => {
  const failingBody = async () =>
    new Response(
      new ReadableStream({
        pull(controller) {
          controller.error(new TypeError("terminated"));
        },
      }),
      { status: 200 },
    );
  await assert.rejects(
    () =>
      fetchLatestDocument("https://example.test/latest.json", {
        fetchImpl: failingBody,
      }),
    (error) =>
      error instanceof BaselineInputError && /failed closed/u.test(error.message),
  );
  const root = await makeRepository("stock-server");
  await withPackage(root, (pkg) => {
    pkg.engines.node = ">=24";
  });
  const report = await verify(root, {
    latestUrl: "https://example.test/latest.json",
    fetchImpl: failingBody,
  });
  assert.ok(report.failures.some((finding) => finding.ruleId === "node-support"));
  assert.ok(
    report.failures.some(
      (finding) =>
        finding.ruleId === "baseline-currency" &&
        /failed closed/u.test(finding.message),
    ),
  );
});

test("check-latest without a latest URL is an input error", async () => {
  const root = await makeRepository("stock-server");
  const checker = fileURLToPath(new URL("../check.mjs", import.meta.url));
  for (const url of ["", undefined]) {
    const env = {
      ...process.env,
      GITHUB_WORKSPACE: root,
      NEXTJS_BASELINE_CHECK_LATEST: "true",
    };
    delete env.NEXTJS_BASELINE_LATEST_URL;
    if (url !== undefined) env.NEXTJS_BASELINE_LATEST_URL = url;
    const result = spawnSync(process.execPath, [checker, "--from-action-env"], {
      env,
      encoding: "utf8",
    });
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stderr, /latest URL/u);
  }
  const cli = spawnSync(
    process.execPath,
    [checker, "--repository-root", root, "--latest-url", ""],
    { encoding: "utf8" },
  );
  assert.equal(cli.status, 1, cli.stdout + cli.stderr);
});

test("runs the checker when invoked through a symlinked path", async () => {
  // A symlinked action path must not skip main() and exit 0 without checking.
  const directory = await mkdtemp(join(tmpdir(), "baseline-link-"));
  const link = join(directory, "v1");
  await symlink(fileURLToPath(new URL("..", import.meta.url)), link, "dir");
  const missing = join(directory, "no-such-repository");
  const result = spawnSync(
    process.execPath,
    [join(link, "check.mjs"), "--repository-root", missing],
    { encoding: "utf8" },
  );
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Next\.js baseline input rejected/u);
});

test("accepts strict npm audit and committed audit-dependencies policy scripts", async () => {
  const strictRoot = await makeRepository("stock-server");
  await withPackage(strictRoot, (pkg) => {
    pkg.scripts["audit:production"] =
      "corepack npm audit --omit=dev --audit-level=high";
    pkg.scripts["audit:dependencies"] = "corepack npm audit --audit-level=high";
  });
  assert.equal((await verify(strictRoot)).passed, true);

  const policyRoot = await makeRepository("stock-server");
  await withPackage(policyRoot, (pkg) => {
    pkg.scripts["audit:dependencies"] = "node scripts/audit-dependencies.mjs";
  });
  assert.ok(
    (await failingRules(policyRoot)).has("quality-scripts"),
    "missing scripts/audit-dependencies.mjs must fail",
  );
  await mkdir(join(policyRoot, "scripts"), { recursive: true });
  await writeFile(
    join(policyRoot, "scripts", "audit-dependencies.mjs"),
    "// policy gate fixture\n",
  );
  assert.equal((await verify(policyRoot)).passed, true);

  for (const [label, change] of [
    [
      "production audit bypass",
      (s) => (s["audit:production"] = "corepack npm audit --omit=dev || true"),
    ],
    [
      "production audit exception wrapper",
      (s) => (s["audit:production"] = "node scripts/audit-dependencies.mjs"),
    ],
    [
      "production audit missing --omit=dev",
      (s) => (s["audit:production"] = "corepack npm audit --audit-level=high"),
    ],
    [
      "production audit weakened to critical",
      (s) =>
        (s["audit:production"] =
          "corepack npm audit --omit=dev --audit-level=critical"),
    ],
    [
      "dependency audit bypass",
      (s) =>
        (s["audit:dependencies"] = "corepack npm audit --audit-level=high || true"),
    ],
    [
      "dependency audit weakened to none",
      (s) => (s["audit:dependencies"] = "corepack npm audit --audit-level=none"),
    ],
    [
      "dependency audit omitting dev dependencies",
      (s) =>
        (s["audit:dependencies"] = "corepack npm audit --omit=dev --audit-level=high"),
    ],
    ["dependency audit noop", (s) => (s["audit:dependencies"] = "echo skipped")],
  ]) {
    const root = await makeRepository("stock-server");
    await mkdir(join(root, "scripts"), { recursive: true });
    await writeFile(
      join(root, "scripts", "audit-dependencies.mjs"),
      "// policy gate fixture\n",
    );
    await withPackage(root, (pkg) => change(pkg.scripts));
    assert.ok((await failingRules(root)).has("quality-scripts"), label);
  }
});

test("install-script-policy rejects empty keys, blank lockfile names, and missing versions", async () => {
  const blankName = await makeRepository("stock-server");
  await withPackage(blankName, (pkg) => {
    pkg.allowScripts = { "reviewed-native-package": false, "": false };
  });
  await writeJson(join(blankName, "package-lock.json"), {
    lockfileVersion: 3,
    packages: {
      "node_modules/unreviewed-native": {
        name: "",
        version: "1.0.0",
        hasInstallScript: true,
      },
    },
  });
  assert.ok(
    (await failingRules(blankName)).has("install-script-policy"),
    "blank entry.name must not match empty allowScripts key",
  );

  const missingVersion = await makeRepository("stock-server");
  await withPackage(missingVersion, (pkg) => {
    pkg.allowScripts = { "unreviewed-native@undefined": false };
  });
  await writeJson(join(missingVersion, "package-lock.json"), {
    lockfileVersion: 3,
    packages: {
      "node_modules/unreviewed-native": {
        hasInstallScript: true,
      },
    },
  });
  assert.ok(
    (await failingRules(missingVersion)).has("install-script-policy"),
    "missing version must not match @undefined allowScripts key",
  );

  const whitespaceKey = await makeRepository("stock-server");
  await withPackage(whitespaceKey, (pkg) => {
    pkg.allowScripts["   "] = false;
  });
  assert.ok(
    (await failingRules(whitespaceKey)).has("install-script-policy"),
    "whitespace-only allowScripts key must fail",
  );

  const aliased = await makeRepository("stock-server");
  await withPackage(aliased, (pkg) => {
    pkg.allowScripts = { "real-native@2.3.4": false };
  });
  await writeJson(join(aliased, "package-lock.json"), {
    lockfileVersion: 3,
    packages: {
      "node_modules/alias-pkg": {
        name: "real-native",
        version: "2.3.4",
        hasInstallScript: true,
      },
    },
  });
  assert.equal((await verify(aliased)).passed, true);
});

test("CI coverage rejects duplicate keys, spaced keys, merge keys, quoted flow-list exclusions, dynamic/mixed matrices, and skipped needs", async () => {
  const valid = workflow();
  const gate = "      - run: corepack npm run test-all\n";
  for (const [label, changed] of [
    [
      "duplicate job if",
      valid.replace("  complete:\n", "  complete:\n    if: false\n    if: false\n"),
    ],
    [
      "duplicate step if",
      valid.replace(
        gate,
        "      - if: false\n        if: false\n        run: corepack npm run test-all\n",
      ),
    ],
    [
      "duplicate step continue-on-error",
      valid.replace(
        gate,
        "      - continue-on-error: true\n        continue-on-error: true\n        run: corepack npm run test-all\n",
      ),
    ],
    [
      "duplicate step shell",
      valid.replace(
        gate,
        "      - shell: bash {0}\n        shell: bash {0}\n        run: corepack npm run test-all\n",
      ),
    ],
    [
      "duplicate step working-directory",
      valid.replace(
        gate,
        "      - working-directory: docs\n        working-directory: docs\n        run: corepack npm run test-all\n",
      ),
    ],
    [
      "duplicate matrix exclude",
      valid.replace(
        "        node-version: [22, 24]",
        "        node-version: [22, 24]\n        exclude:\n          - node-version: 24\n        exclude:\n          - node-version: 24",
      ),
    ],
    [
      "duplicate push branches",
      valid.replace(
        "  push:\n",
        "  push:\n    branches: [release]\n    branches: [release]\n",
      ),
    ],
    [
      "duplicate pull_request types",
      valid.replace(
        "  pull_request:\n",
        "  pull_request:\n    types: [closed]\n    types: [closed]\n",
      ),
    ],
    [
      "space before colon in job if",
      valid.replace("  complete:\n", "  complete:\n    if : false\n"),
    ],
    [
      "space before colon in step continue-on-error",
      valid.replace(
        gate,
        "      - continue-on-error : true\n        run: corepack npm run test-all\n",
      ),
    ],
    [
      "flow list quoted negative brace glob with comma",
      valid.replace("  push:\n", '  push:\n    branches: [main, "!{main,release}"]\n'),
    ],
    [
      "empty sibling matrix axis",
      valid.replace(
        "        node-version: [22, 24]",
        "        node-version: [22, 24]\n        os: []",
      ),
    ],
    [
      "dynamic sibling matrix axis",
      valid.replace(
        "        node-version: [22, 24]",
        "        node-version: [22, 24]\n        os: $" + "{{ fromJSON('[]') }}",
      ),
    ],
    [
      "mixed matrix with unreferenced axis and include",
      valid.replace(
        "        node-version: [22, 24]",
        "        os: $" +
          "{{ fromJSON('[]') }}\n        include:\n          - node-version: 22\n          - node-version: 24",
      ),
    ],
    [
      "job needs conditional job",
      valid.replace(
        "jobs:\n  complete:\n",
        "jobs:\n  gated:\n    if: false\n    steps:\n      - run: echo skip\n  complete:\n    needs: gated\n",
      ),
    ],
    [
      "job needs missing job",
      valid.replace("  complete:\n", "  complete:\n    needs: [missing]\n"),
    ],
    [
      "reusable workflow job with bogus steps",
      valid.replace(
        "  complete:\n",
        "  complete:\n    uses: org/repo/.github/workflows/other.yml@0123456789abcdef0123456789abcdef01234567\n",
      ),
    ],
    [
      "second setup-node hidden inside malformed step",
      valid.replace(
        gate,
        "      - uses: actions/setup-node@0123456789abcdef0123456789abcdef01234567\n        if: false\n        if: false\n" +
          gate,
      ),
    ],
    [
      "tab-indented conditional key on step",
      valid.replace(
        gate,
        "      - \tif: false\n        run: corepack npm run test-all\n",
      ),
    ],
    [
      "multiline plain-scalar continuation on run",
      valid.replace(
        gate,
        "      - run: corepack npm run test-all\n          || true\n",
      ),
    ],
    [
      "multiline plain-scalar continuation on step continue-on-error",
      valid.replace(
        gate,
        "      - continue-on-error: false\n          || true\n        run: corepack npm run test-all\n",
      ),
    ],
    [
      "multiline plain-scalar continuation on job continue-on-error",
      valid.replace(
        "  complete:\n",
        "  complete:\n    continue-on-error: false\n      || true\n",
      ),
    ],
    [
      "multiline plain-scalar continuation on push branches flow list",
      valid.replace("  push:\n", "  push:\n    branches: [main]\n      extra\n"),
    ],
    [
      "over-indented job if before strategy",
      valid.replace("  complete:\n", "  complete:\n      if: false\n"),
    ],
    [
      "extra spaces on step item before lower-indented run",
      valid.replace(
        gate,
        "      -   if: false\n        run: corepack npm run test-all\n",
      ),
    ],
    [
      "leading over-indented step item in steps sequence",
      valid.replace(
        "    steps:\n",
        "    steps:\n        - if: false\n          run: echo skip\n",
      ),
    ],
  ]) {
    const root = await makeRepository("stock-server");
    await writeFile(join(root, ".github", "workflows", "ci.yml"), changed);
    assert.ok((await failingRules(root)).has("ci-coverage"), label);
  }

  // Positive controls: static multi-axis matrix and unconditional needs chain stay valid.
  const multiAxis = await makeRepository("stock-server");
  await writeFile(
    join(multiAxis, ".github", "workflows", "ci.yml"),
    valid
      .replace(
        "        node-version: [22, 24]",
        "        node-version: [22, 24]\n        os: [ubuntu-latest]",
      )
      .replace(
        "jobs:\n  complete:\n",
        "jobs:\n  prep:\n    steps:\n      - run: echo ok\n  complete:\n    needs: prep\n",
      ),
  );
  assert.equal((await verify(multiAxis)).passed, true);
});

test("baseline-workflow rejects duplicate permissions/if, merge keys, non-read permissions, skipped needs, and later credentialed checkout", async () => {
  const valid = workflow();
  const reference = "      - uses: " + actionReference;
  for (const [label, changed] of [
    [
      "duplicate job permissions",
      valid.replace(
        "  complete:\n",
        "  complete:\n    permissions: write-all\n    permissions: write-all\n",
      ),
    ],
    [
      "duplicate job if",
      valid.replace("  complete:\n", "  complete:\n    if: false\n    if: false\n"),
    ],
    [
      "permissions YAML merge key",
      valid.replace(
        "  contents: read\n",
        "  contents: read\n  <<: *write-permissions\n",
      ),
    ],
    [
      "non-read permission value",
      valid.replace("  contents: read\n", "  contents: read\n  packages: write-all\n"),
    ],
    [
      "space before colon in write permission",
      valid.replace("  contents: read\n", "  contents: read\n  packages : write\n"),
    ],
    [
      "job needs conditional job",
      valid.replace(
        "jobs:\n  complete:\n",
        "jobs:\n  gated:\n    if: false\n    steps:\n      - run: echo skip\n  complete:\n    needs: gated\n",
      ),
    ],
    [
      "later checkout persisting credentials before baseline action",
      valid.replace(
        reference,
        "      - uses: actions/checkout@0123456789abcdef0123456789abcdef01234567\n" +
          reference,
      ),
    ],
    [
      "multiline plain-scalar continuation on persist-credentials",
      valid.replace(
        "persist-credentials: false",
        "persist-credentials: false\n            extra",
      ),
    ],
    [
      "multiline plain-scalar continuation on check-latest",
      valid.replace(
        "github.event_name == 'schedule' }}",
        "github.event_name == 'schedule' }}\n            || true",
      ),
    ],
    [
      "multiline plain-scalar continuation on permissions contents",
      valid.replace("  contents: read\n", "  contents: read\n    extra\n"),
    ],
    [
      "over-indented job if before strategy in baseline workflow",
      valid.replace("  complete:\n", "  complete:\n      if: false\n"),
    ],
  ]) {
    const root = await makeRepository("stock-server");
    await writeFile(join(root, ".github", "workflows", "ci.yml"), changed);
    assert.ok((await failingRules(root)).has("baseline-workflow"), label);
  }

  const readAndNone = await makeRepository("stock-server");
  await writeFile(
    join(readAndNone, ".github", "workflows", "ci.yml"),
    valid.replace("  contents: read\n", "  contents: read\n  packages: none\n"),
  );
  assert.equal((await verify(readAndNone)).passed, true);
});

test("test-all rejects shell comments, quoted && spans, escaped/quoted builtins, redirections, and variable commands", async () => {
  const complete = basePackage().scripts["test-all"];
  for (const [label, change] of [
    [
      "shell comment swallowing gates",
      (s) => (s["test-all"] = "true # && " + complete),
    ],
    [
      "single-quoted && span",
      (s) => (s["test-all"] = "echo ' && " + complete + " && echo '"),
    ],
    [
      "double-quoted && span",
      (s) => (s["test-all"] = 'echo " && ' + complete + ' && echo "'),
    ],
    ["backslash-escaped exit", (s) => (s["test-all"] = "\\exit 0 && " + complete)],
    ["single-quoted exit", (s) => (s["test-all"] = "'exit' 0 && " + complete)],
    ["double-quoted exec", (s) => (s["test-all"] = '"exec" true && ' + complete)],
    ["partially quoted exit", (s) => (s["test-all"] = "e'x'it 0 && " + complete)],
    [
      "quoted-whitespace env assignment before exit",
      (s) => (s["test-all"] = "A='foo bar' exit 0 && " + complete),
    ],
    [
      "redirection before exit",
      (s) => (s["test-all"] = ">/dev/null exit 0 && " + complete),
    ],
    [
      "fd redirection before exit",
      (s) => (s["test-all"] = "2>/dev/null exit 0 && " + complete),
    ],
    ["variable expansion command", (s) => (s["test-all"] = "$CMD && " + complete)],
  ]) {
    const root = await makeRepository("stock-server");
    await withPackage(root, (pkg) => change(pkg.scripts));
    assert.ok((await failingRules(root)).has("quality-scripts"), label);
  }

  const withQuotedArg = await makeRepository("stock-server");
  await withPackage(withQuotedArg, (pkg) => {
    pkg.scripts["test-all"] =
      complete + ' && node scripts/extra.mjs --label "product check"';
  });
  assert.equal((await verify(withQuotedArg)).passed, true);
});

test("audit scripts reject unapproved flags and subcommands", async () => {
  for (const [label, change] of [
    [
      "production audit --version",
      (s) => (s["audit:production"] = "corepack npm audit --omit=dev --version"),
    ],
    [
      "production audit --help",
      (s) => (s["audit:production"] = "corepack npm audit --omit=dev --help"),
    ],
    [
      "production audit -h",
      (s) => (s["audit:production"] = "corepack npm audit --omit=dev -h"),
    ],
    [
      "production audit --omit=prod",
      (s) =>
        (s["audit:production"] =
          "corepack npm audit --omit=dev --omit=prod --audit-level=high"),
    ],
    [
      "production audit --no-audit",
      (s) =>
        (s["audit:production"] =
          "corepack npm audit --omit=dev --audit-level=high --no-audit"),
    ],
    [
      "production audit uppercase CRITICAL",
      (s) =>
        (s["audit:production"] =
          "corepack npm audit --omit=dev --audit-level=CRITICAL"),
    ],
    [
      "production audit fix subcommand",
      (s) => (s["audit:production"] = "corepack npm audit fix --omit=dev"),
    ],
    [
      "dependency audit --version",
      (s) => (s["audit:dependencies"] = "corepack npm audit --version"),
    ],
    [
      "dependency audit --omit=prod",
      (s) => (s["audit:dependencies"] = "corepack npm audit --omit=prod"),
    ],
    [
      "dependency audit --omit=optional",
      (s) => (s["audit:dependencies"] = "corepack npm audit --omit=optional"),
    ],
    [
      "dependency audit --offline",
      (s) => (s["audit:dependencies"] = "corepack npm audit --offline"),
    ],
    [
      "dependency audit uppercase CRITICAL",
      (s) => (s["audit:dependencies"] = "corepack npm audit --audit-level=CRITICAL"),
    ],
  ]) {
    const root = await makeRepository("stock-server");
    await withPackage(root, (pkg) => change(pkg.scripts));
    assert.ok((await failingRules(root)).has("quality-scripts"), label);
  }

  const validFlags = await makeRepository("stock-server");
  await withPackage(validFlags, (pkg) => {
    pkg.scripts["audit:production"] =
      "corepack npm audit --omit dev --audit-level moderate";
    pkg.scripts["audit:dependencies"] =
      "corepack npm audit --audit-level=high --package-lock-only";
  });
  assert.equal((await verify(validFlags)).passed, true);
});

test("rejects non-canonical dot path aliases and in-repo symlink workspace bypasses", async () => {
  // 1. Non-canonical dot segments in manifest paths
  const dotAlias = await makeRepository("monorepo-hybrid");
  await writeJson(
    join(dotAlias, ".github", "nextjs-baseline.json"),
    manifest("monorepo-hybrid", ["./apps/web"]),
  );
  await assert.rejects(() => verify(dotAlias), /bounded repository-relative path/u);

  const rootDotAlias = await makeRepository("monorepo-hybrid");
  await writeJson(
    join(rootDotAlias, ".github", "nextjs-baseline.json"),
    manifest("monorepo-hybrid", ["./."]),
  );
  await assert.rejects(() => verify(rootDotAlias), /bounded repository-relative path/u);

  // 2. Symlink in hybrid repo resolving to projectRoot
  const rootSymlink = await makeRepository("monorepo-hybrid");
  const rootPkg = JSON.parse(await readFile(join(rootSymlink, "package.json"), "utf8"));
  await addApp(rootSymlink, ".", rootPkg);
  await symlink("..", join(rootSymlink, "apps", "root-alias"));
  await writeJson(
    join(rootSymlink, ".github", "nextjs-baseline.json"),
    manifest("monorepo-hybrid", ["apps/root-alias"]),
  );
  assert.ok(
    (await failingRules(rootSymlink)).has("profile-hybrid"),
    "symlink resolving to projectRoot must fail profile-hybrid",
  );

  // 3. Symlink in hybrid repo resolving to a directory outside declared workspaces
  const outsideWorkspace = await makeRepository("monorepo-hybrid");
  const webPkg = JSON.parse(
    await readFile(join(outsideWorkspace, "apps", "web", "package.json"), "utf8"),
  );
  await addApp(outsideWorkspace, "unlisted/web", webPkg);
  await symlink("../unlisted/web", join(outsideWorkspace, "apps", "sneaky"));
  await writeJson(
    join(outsideWorkspace, ".github", "nextjs-baseline.json"),
    manifest("monorepo-hybrid", ["apps/sneaky"]),
  );
  assert.ok(
    (await failingRules(outsideWorkspace)).has("profile-hybrid"),
    "symlink resolving outside declared workspaces must fail profile-hybrid",
  );

  // 4. Duplicate apps via symlink
  const dupSymlink = await makeRepository("monorepo-hybrid");
  await symlink("web", join(dupSymlink, "apps", "web-alias"));
  await writeJson(
    join(dupSymlink, ".github", "nextjs-baseline.json"),
    manifest("monorepo-hybrid", ["apps/web", "apps/web-alias"]),
  );
  await assert.rejects(() => verify(dupSymlink), /duplicate/u);
});

test("profile checks ignore commented next.config export, reject bypassed build/dev scripts, and reject whitespace-only exception reasons", async () => {
  const commentedExport = await makeRepository("stock-static");
  await writeFile(
    join(commentedExport, "next.config.ts"),
    '// output: "export"\n/* output: "export" */\nexport default {};\n',
  );
  assert.ok(
    (await failingRules(commentedExport)).has("profile-static"),
    "commented output: export must fail profile-static",
  );

  const serverCommented = await makeRepository("stock-server");
  await writeFile(
    join(serverCommented, "next.config.ts"),
    '// Do not set output: "export" here.\nexport default {};\n',
  );
  assert.equal((await verify(serverCommented)).passed, true);

  for (const [label, buildScript] of [
    ["echo next build", "echo next build"],
    ["next build || true", "next build || true"],
    ["commented next build", "true # next build"],
    ["early exit before next build", "exit 0 && next build"],
  ]) {
    const root = await makeRepository("stock-server");
    await withPackage(root, (pkg) => {
      pkg.scripts.build = buildScript;
    });
    assert.ok((await failingRules(root)).has("profile-server"), label);
  }

  for (const [label, change] of [
    ["echo vite build", (s) => (s.build = "echo vite build")],
    ["vite build || true", (s) => (s.build = "vite build || true")],
    ["commented vite dev", (s) => (s.dev = "true # vite")],
    ["blank test:artifact", (s) => (s["test:artifact"] = "   ")],
  ]) {
    const root = await makeRepository("vinext");
    await withPackage(root, (pkg) => change(pkg.scripts));
    assert.ok((await failingRules(root)).has("profile-vinext"), label);
  }

  const blankReason = await makeRepository("stock-server");
  const value = manifest("stock-server");
  value.exceptions = [
    {
      ruleId: "node-support",
      reason: "            ",
      issueUrl: "https://github.com/JovaniPink/fixture/issues/1",
      reviewAfter: "2026-12-01",
    },
  ];
  await writeJson(join(blankReason, ".github", "nextjs-baseline.json"), value);
  await assert.rejects(() => verify(blankReason), /reason/u);
});

test("memoizes shared needs subgraphs in linear time while still rejecting cycles", async () => {
  const jobCount = 35;
  const lines = [
    "name: diamond workflow",
    "on:",
    "  pull_request:",
    "  push:",
    "  schedule:",
    '    - cron: "0 1 * * 1"',
    "permissions:",
    "  contents: read",
    "jobs:",
  ];
  for (let index = 0; index < jobCount; index += 1) {
    lines.push(`  step_${index}:`);
    if (index === 1) {
      lines.push("    needs: step_0");
    } else if (index >= 2) {
      lines.push(`    needs: [step_${index - 1}, step_${index - 2}]`);
    }
    if (index === jobCount - 1) {
      lines.push(
        "    strategy:",
        "      matrix:",
        "        node-version: [22, 24]",
        "    steps:",
        "      - uses: actions/checkout@0123456789abcdef0123456789abcdef01234567",
        "        with:",
        "          persist-credentials: false",
        "      - uses: actions/setup-node@0123456789abcdef0123456789abcdef01234567",
        "        with:",
        "          node-version: $" + "{{ matrix.node-version }}",
        "      - run: corepack npm install-scripts ls",
        "      - run: corepack npm run test-all",
        "      - run: corepack npm run audit:production",
        "      - run: corepack npm run audit:dependencies",
        "      - uses: " + actionReference,
        "        with:",
        "          check-latest: $" + "{{ github.event_name == 'schedule' }}",
      );
    } else {
      lines.push("    steps:", "      - run: corepack npm run lint");
    }
  }
  const diamondYaml = lines.join("\n") + "\n";

  // Direct lookup-count verification: 35-job Fibonacci DAG without memoization
  // would execute > 24 million lookups; with memoization it is bounded by O(V + E).
  const parsed = { value: "", body: linesWithoutComments(diamondYaml) };
  const jobEntries = mappingEntries(field(parsed, "jobs"));
  assert.ok(jobEntries);
  let lookupCount = 0;
  const rawMap = new Map(jobEntries.map((entry) => [entry.key, entry]));
  const countedMap = {
    has: (key) => rawMap.has(key),
    get: (key) => {
      lookupCount += 1;
      return rawMap.get(key);
    },
  };
  const sharedMemo = new Map();
  for (const job of jobEntries) {
    assert.equal(unconditionalNeeds(job, countedMap, new Set(), sharedMemo), true);
  }
  assert.ok(
    lookupCount <= jobCount * 2,
    `expected linear lookup count <= ${jobCount * 2}, got ${lookupCount}`,
  );

  // Full end-to-end checkRepository exercises both hasCompleteCiCoverage and hasBaselineWorkflow.
  const root = await makeRepository("stock-server");
  await writeFile(join(root, ".github", "workflows", "ci.yml"), diamondYaml);
  const report = await verify(root);
  assert.equal(report.passed, true, JSON.stringify(report.failures));

  // Cycles in needs must still fail closed even when memoization is active.
  const cycleYaml = [
    "name: cyclic workflow",
    "on:",
    "  pull_request:",
    "  push:",
    "  schedule:",
    '    - cron: "0 1 * * 1"',
    "permissions:",
    "  contents: read",
    "jobs:",
    "  a:",
    "    needs: b",
    "    steps:",
    "      - run: corepack npm run lint",
    "  b:",
    "    needs: a",
    "    strategy:",
    "      matrix:",
    "        node-version: [22, 24]",
    "    steps:",
    "      - uses: actions/checkout@0123456789abcdef0123456789abcdef01234567",
    "        with:",
    "          persist-credentials: false",
    "      - uses: actions/setup-node@0123456789abcdef0123456789abcdef01234567",
    "        with:",
    "          node-version: $" + "{{ matrix.node-version }}",
    "      - run: corepack npm install-scripts ls",
    "      - run: corepack npm run test-all",
    "      - run: corepack npm run audit:production",
    "      - run: corepack npm run audit:dependencies",
    "      - uses: " + actionReference,
    "        with:",
    "          check-latest: $" + "{{ github.event_name == 'schedule' }}",
    "",
  ].join("\n");
  const cycleRoot = await makeRepository("stock-server");
  await writeFile(join(cycleRoot, ".github", "workflows", "ci.yml"), cycleYaml);
  const cycleFailures = await failingRules(cycleRoot);
  assert.ok(cycleFailures.has("ci-coverage"), "cyclic needs must fail ci-coverage");
  assert.ok(
    cycleFailures.has("baseline-workflow"),
    "cyclic needs must fail baseline-workflow",
  );
});
