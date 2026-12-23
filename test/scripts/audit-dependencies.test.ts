/** @jest-environment node */
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";

type Advisory = {
  name: string;
  dependency: string;
  severity: string;
  url: string;
};

type Finding = {
  name: string;
  severity: string;
  isDirect: boolean;
  via: (string | Advisory)[];
  effects: string[];
  nodes: string[];
  fixAvailable: boolean | { name?: string; version?: string; isSemVerMajor: boolean };
};

type LockedPackage = {
  version?: string;
  dev?: boolean;
  devOptional?: boolean;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
};

const parse5Advisory: Advisory = {
  name: "parse5",
  dependency: "parse5",
  severity: "high",
  url: "https://github.com/advisories/GHSA-wp8c-jm64-5g84",
};

const livePolicy = JSON.parse(
  readFileSync(resolve("scripts/audit-exceptions.json"), "utf8"),
);

function makeReport(vulnerabilities: Record<string, Finding> = {}) {
  const counts: Record<string, number> = {
    info: 0,
    low: 0,
    moderate: 0,
    high: 0,
    critical: 0,
    total: 0,
  };
  for (const finding of Object.values(vulnerabilities)) {
    counts[finding.severity] += 1;
    counts.total += 1;
  }
  return {
    auditReportVersion: 2,
    vulnerabilities,
    metadata: { vulnerabilities: counts },
  };
}

function makeFixture() {
  const fullVulnerabilities: Record<string, Finding> = {
    parse5: {
      name: "parse5",
      severity: "high",
      isDirect: false,
      via: [{ ...parse5Advisory }],
      effects: ["@types/jsdom", "jsdom"],
      nodes: ["node_modules/parse5"],
      fixAvailable: {
        name: "jest-environment-jsdom",
        version: "28.1.3",
        isSemVerMajor: true,
      },
    },
    jsdom: {
      name: "jsdom",
      severity: "high",
      isDirect: false,
      via: ["parse5"],
      effects: ["jest-environment-jsdom"],
      nodes: ["node_modules/jsdom"],
      fixAvailable: {
        name: "jest-environment-jsdom",
        version: "28.1.3",
        isSemVerMajor: true,
      },
    },
    "@types/jsdom": {
      name: "@types/jsdom",
      severity: "high",
      isDirect: false,
      via: ["parse5"],
      effects: ["jest-environment-jsdom"],
      nodes: ["node_modules/@types/jsdom"],
      fixAvailable: {
        name: "jest-environment-jsdom",
        version: "28.1.3",
        isSemVerMajor: true,
      },
    },
    "jest-environment-jsdom": {
      name: "jest-environment-jsdom",
      severity: "high",
      isDirect: true,
      via: ["@types/jsdom", "jsdom"],
      effects: [],
      nodes: ["node_modules/jest-environment-jsdom"],
      fixAvailable: {
        name: "jest-environment-jsdom",
        version: "28.1.3",
        isSemVerMajor: true,
      },
    },
  };

  const packages: Record<string, LockedPackage> = {
    "": {
      dependencies: { next: "16.4.6" },
      devDependencies: { "jest-environment-jsdom": "30.5.2" },
    },
    "node_modules/parse5": { version: "7.3.0", dev: true },
    "node_modules/jsdom": {
      version: "26.1.0",
      dev: true,
      dependencies: { parse5: "^7.2.1" },
    },
    "node_modules/@types/jsdom": {
      version: "21.1.7",
      dev: true,
      dependencies: { parse5: "^7.0.0" },
    },
    "node_modules/jest-environment-jsdom": {
      version: "30.5.2",
      dev: true,
      dependencies: { "@types/jsdom": "^21.1.7", jsdom: "^26.1.0" },
    },
  };

  return {
    fullReport: makeReport(fullVulnerabilities),
    productionReport: makeReport({}),
    lockfile: { lockfileVersion: 3, packages },
    policy: structuredClone(livePolicy),
    now: "2026-12-23T12:00:00.000Z",
  };
}

type FixtureInput = ReturnType<typeof makeFixture>;

function recountReport(report: FixtureInput["fullReport"]) {
  const rebuilt = makeReport(report.vulnerabilities);
  report.metadata = rebuilt.metadata;
}

function evaluate(input: FixtureInput) {
  recountReport(input.fullReport);
  recountReport(input.productionReport);
  return JSON.parse(
    execFileSync(
      process.execPath,
      [
        "--input-type=module",
        "--eval",
        `import { readFileSync } from "node:fs";
import { evaluateAudit } from "./scripts/audit-dependencies.mjs";
const input = JSON.parse(readFileSync(0, "utf8"));
try {
  const verdict = evaluateAudit({
    fullReport: input.fullReport,
    productionReport: input.productionReport,
    lockfile: input.lockfile,
    policy: input.policy,
    now: new Date(input.now),
  });
  console.log(JSON.stringify(verdict));
} catch (error) {
  console.log(JSON.stringify({ error: error.message }));
}`,
      ],
      { cwd: process.cwd(), input: JSON.stringify(input), encoding: "utf8" },
    ),
  ) as {
    counts?: Record<string, number>;
    exceptions?: string[];
    blocked?: string[];
    error?: string;
  };
}

describe("scripts/audit-dependencies.mjs policy evaluation", () => {
  it("accepts the valid scoped dev-only parse5 exception before reviewAfter", () => {
    const result = evaluate(makeFixture());
    expect(result.error).toBeUndefined();
    expect(result.blocked).toEqual([]);
    expect(result.exceptions).toEqual([expect.stringContaining("GHSA-wp8c-jm64-5g84")]);
  });

  it("accepts nested dev-only parse5 nodes when production uses a clean hoisted copy", () => {
    const input = makeFixture();
    input.lockfile.lockfileVersion = 4;
    input.lockfile.packages["node_modules/parse5"] = { version: "8.1.1" };
    input.lockfile.packages["node_modules/jsdom/node_modules/parse5"] = {
      version: "7.3.0",
      dev: true,
    };
    input.fullReport.vulnerabilities.parse5.nodes = [
      "node_modules/jsdom/node_modules/parse5",
    ];
    const result = evaluate(input);
    expect(result.error).toBeUndefined();
    expect(result.blocked).toEqual([]);
  });

  it("passes cleanly with an empty policy when there are no high/critical findings", () => {
    const input = makeFixture();
    input.fullReport.vulnerabilities = {};
    input.policy.exceptions = [];
    const result = evaluate(input);
    expect(result.error).toBeUndefined();
    expect(result.blocked).toEqual([]);
    expect(result.exceptions).toEqual([]);
  });

  it("fails closed on and after the reviewAfter expiration date", () => {
    for (const timestamp of ["2027-02-21T00:00:00.000Z", "2027-03-01T12:00:00.000Z"]) {
      const input = makeFixture();
      input.now = timestamp;
      const result = evaluate(input);
      expect(result.error).toMatch(/expired on 2027-02-21/u);
    }
  });

  it.each(["high", "critical"] as const)(
    "blocks any unexpected %s advisory outside the exception",
    (severity) => {
      const input = makeFixture();
      input.fullReport.vulnerabilities.other = {
        name: "other",
        severity,
        isDirect: true,
        via: [
          {
            name: "other",
            dependency: "other",
            severity,
            url: "https://github.com/advisories/GHSA-2222-3333-4444",
          },
        ],
        effects: [],
        nodes: ["node_modules/other"],
        fixAvailable: false,
      };
      const result = evaluate(input);
      expect(result.error).toBeUndefined();
      expect(result.blocked).toEqual([
        expect.stringContaining(`other (${severity}: GHSA-2222-3333-4444)`),
      ]);
    },
  );

  it("fails closed when any production high/critical advisory exists", () => {
    const input = makeFixture();
    input.productionReport.vulnerabilities.next = {
      name: "next",
      severity: "high",
      isDirect: true,
      via: [
        {
          name: "next",
          dependency: "next",
          severity: "high",
          url: "https://github.com/advisories/GHSA-5555-6666-7777",
        },
      ],
      effects: [],
      nodes: ["node_modules/next"],
      fixAvailable: true,
    };
    const result = evaluate(input);
    expect(result.error).toMatch(
      /Production audit has high\/critical vulnerabilities/u,
    );
  });

  it("fails closed when an excepted package reaches production", () => {
    const prodAuditInput = makeFixture();
    prodAuditInput.productionReport.vulnerabilities.parse5 = {
      ...prodAuditInput.fullReport.vulnerabilities.parse5,
      severity: "moderate",
    };
    expect(evaluate(prodAuditInput).error).toMatch(/appears in production audit/u);

    const lockInput = makeFixture();
    delete lockInput.lockfile.packages["node_modules/parse5"].dev;
    expect(evaluate(lockInput).error).toMatch(/not exclusively a dev dependency/u);
  });

  it("fails closed when the exception becomes stale or no longer matches", () => {
    const input = makeFixture();
    input.fullReport.vulnerabilities = {};
    const result = evaluate(input);
    expect(result.error).toMatch(/Stale exception/u);
  });

  it.each<[string, (input: FixtureInput) => void]>([
    [
      "additional advisory on parse5",
      (i) => {
        i.fullReport.vulnerabilities.parse5.via.push({
          ...parse5Advisory,
          url: "https://github.com/advisories/GHSA-9999-8888-7777",
        });
      },
    ],
    [
      "critical severity escalation",
      (i) => {
        i.fullReport.vulnerabilities.parse5.severity = "critical";
      },
    ],
    [
      "non-major compatible fix available",
      (i) => {
        i.fullReport.vulnerabilities.parse5.fixAvailable = {
          name: "jsdom",
          version: "26.2.0",
          isSemVerMajor: false,
        };
      },
    ],
    [
      "parse5 becoming a direct dependency",
      (i) => {
        i.fullReport.vulnerabilities.parse5.isDirect = true;
      },
    ],
    [
      "unlisted dependent added to effects",
      (i) => {
        i.fullReport.vulnerabilities.parse5.effects.push("unexpected-consumer");
      },
    ],
    [
      "exception window exceeding 60 days",
      (i) => {
        i.policy.exceptions[0].reviewAfter = "2027-02-22";
      },
    ],
    [
      "impossible calendar date",
      (i) => {
        i.policy.exceptions[0].reviewAfter = "2027-02-30";
      },
    ],
    [
      "future reviewedOn date",
      (i) => {
        i.now = "2026-12-22T23:59:59.000Z";
      },
    ],
  ])("fails closed on %s", (_label, mutate) => {
    const input = makeFixture();
    mutate(input);
    const result = evaluate(input);
    expect(result.error).toBeDefined();
  });
});

describe("scripts/audit-dependencies.mjs CLI error handling", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  function runCli(
    fullStdout: string,
    fullStatus: number,
    prodStdout: string,
    prodStatus: number,
  ) {
    const binDir = mkdtempSync(join(tmpdir(), "audit-deps-cli-"));
    tempDirs.push(binDir);
    writeFileSync(
      join(binDir, "corepack"),
      `#!/usr/bin/env node
const args = process.argv.slice(2);
const isProd = args.includes("--omit=dev");
process.stdout.write(isProd ? process.env.TEST_PROD_OUT : process.env.TEST_FULL_OUT);
process.exit(Number(isProd ? process.env.TEST_PROD_EXIT : process.env.TEST_FULL_EXIT));
`,
      { mode: 0o755 },
    );
    return spawnSync(process.execPath, [resolve("scripts/audit-dependencies.mjs")], {
      cwd: process.cwd(),
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${binDir}${delimiter}${process.env.PATH ?? ""}`,
        TEST_FULL_OUT: fullStdout,
        TEST_FULL_EXIT: String(fullStatus),
        TEST_PROD_OUT: prodStdout,
        TEST_PROD_EXIT: String(prodStatus),
      },
    });
  }

  it("fails closed on registry errors, invalid JSON, and unexpected exit codes", () => {
    const clean = JSON.stringify(makeReport({}));
    for (const [fullOut, fullExit] of [
      ['{"error":{"code":"ENOTFOUND"}}', 1],
      ["not-json", 1],
      [clean, 2],
    ] as const) {
      const result = runCli(fullOut, fullExit, clean, 0);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("Dependency audit failed:");
    }
  });
});
