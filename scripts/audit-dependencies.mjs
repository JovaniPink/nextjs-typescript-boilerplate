#!/usr/bin/env node

// Fail-closed audit of the complete dependency graph.
// Every critical finding fails unconditionally. Every high finding fails unless
// covered by a strictly scoped, unexpired, dev-only exception in
// scripts/audit-exceptions.json that still matches the live audit graph and
// lockfile. Production dependencies never accept exceptions.

import { spawnSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
export const MAX_WINDOW_DAYS = 60;

const severities = ["info", "low", "moderate", "high", "critical"];
const ghsaPattern = /^GHSA(-[23456789cfghjmpqrvwx]{4}){3}$/u;
const isoDatePattern = /^\d{4}-\d{2}-\d{2}$/u;
const issueUrlPattern = /^https:\/\/github\.com\/[^/]+\/[^/]+\/issues\/[1-9][0-9]*$/u;
const policyKeys = new Set(["schemaVersion", "exceptions"]);
const exceptionKeys = new Set([
  "advisory",
  "package",
  "severity",
  "devOnly",
  "directDependency",
  "allowedPackages",
  "reviewedOn",
  "reviewAfter",
  "reason",
  "issueUrl",
]);

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function requireCondition(condition, message) {
  if (!condition) throw new Error(message);
}

function isCalendarDate(value) {
  if (typeof value !== "string" || !isoDatePattern.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

function daysBetween(from, to) {
  return (Date.parse(to) - Date.parse(from)) / 86_400_000;
}

function assertExactKeys(value, allowed, label) {
  const unknown = Object.keys(value).filter((key) => !allowed.has(key));
  requireCondition(
    unknown.length === 0,
    `${label} contains unknown fields: ${unknown.join(", ")}`,
  );
}

function validateReport(report, label) {
  requireCondition(
    isPlainObject(report) &&
      report.auditReportVersion === 2 &&
      !report.error &&
      isPlainObject(report.vulnerabilities) &&
      isPlainObject(report.metadata?.vulnerabilities),
    `Missing or invalid npm audit v2 ${label}`,
  );
  const findings = report.vulnerabilities;
  const counts = Object.fromEntries(severities.map((level) => [level, 0]));
  for (const [name, finding] of Object.entries(findings)) {
    requireCondition(
      isPlainObject(finding) &&
        finding.name === name &&
        severities.includes(finding.severity) &&
        typeof finding.isDirect === "boolean" &&
        Array.isArray(finding.via) &&
        finding.via.length > 0 &&
        Array.isArray(finding.nodes) &&
        finding.nodes.length > 0 &&
        finding.nodes.every((node) => typeof node === "string" && node.length > 0),
      `Malformed finding in ${label}: ${name}`,
    );
    for (const via of finding.via) {
      requireCondition(
        typeof via === "string"
          ? Object.hasOwn(findings, via)
          : isPlainObject(via) &&
              typeof via.url === "string" &&
              severities.includes(via.severity),
        `Malformed advisory or dependency edge in ${label}: ${name}`,
      );
    }
    counts[finding.severity] += 1;
  }
  requireCondition(
    severities.every(
      (level) => counts[level] === report.metadata.vulnerabilities[level],
    ) && report.metadata.vulnerabilities.total === Object.keys(findings).length,
    `Audit counts do not match findings in ${label}`,
  );
  return counts;
}

function collectAdvisoryIds(findings, name, seen = new Set()) {
  const ids = new Set();
  if (seen.has(name)) return ids;
  seen.add(name);
  for (const via of findings[name]?.via ?? []) {
    if (typeof via === "string") {
      for (const id of collectAdvisoryIds(findings, via, seen)) ids.add(id);
    } else {
      const id = String(via.url ?? "")
        .split("/")
        .pop();
      ids.add(
        ghsaPattern.test(id) ? id : `unidentified:${via.source ?? via.title ?? name}`,
      );
    }
  }
  return ids;
}

function verifyExceptionGraph(exception, findings) {
  const allowedSet = new Set(exception.allowedPackages);
  const forwardReachable = new Set([exception.directDependency]);
  const queue = [exception.directDependency];
  while (queue.length > 0) {
    const current = queue.shift();
    for (const via of findings[current].via) {
      if (typeof via === "string" && !forwardReachable.has(via)) {
        forwardReachable.add(via);
        queue.push(via);
      }
    }
  }
  for (const name of exception.allowedPackages) {
    requireCondition(
      forwardReachable.has(name),
      `Exception package ${name} is not reachable from ${exception.directDependency}`,
    );
  }

  const reverseEdges = new Map(exception.allowedPackages.map((name) => [name, []]));
  for (const name of exception.allowedPackages) {
    for (const via of findings[name].via) {
      if (typeof via === "string" && reverseEdges.has(via)) {
        reverseEdges.get(via).push(name);
      }
    }
  }
  const reachesLeaf = new Set([exception.package]);
  const reverseQueue = [exception.package];
  while (reverseQueue.length > 0) {
    const current = reverseQueue.shift();
    for (const parent of reverseEdges.get(current) ?? []) {
      if (!reachesLeaf.has(parent)) {
        reachesLeaf.add(parent);
        reverseQueue.push(parent);
      }
    }
  }
  for (const name of exception.allowedPackages) {
    requireCondition(
      reachesLeaf.has(name),
      `Exception package ${name} does not depend on ${exception.package}`,
    );
  }
  return allowedSet;
}

export function evaluateAudit({
  fullReport,
  productionReport,
  lockfile,
  policy,
  now = new Date(),
}) {
  requireCondition(
    now instanceof Date && Number.isFinite(now.valueOf()),
    "Invalid evaluation timestamp",
  );
  const counts = validateReport(fullReport, "full audit report");
  validateReport(productionReport, "production audit report");
  requireCondition(
    isPlainObject(lockfile) &&
      [3, 4].includes(lockfile.lockfileVersion) &&
      isPlainObject(lockfile.packages) &&
      isPlainObject(lockfile.packages[""]),
    "Missing or invalid npm lockfile v3/v4",
  );
  requireCondition(
    isPlainObject(policy) &&
      policy.schemaVersion === 1 &&
      Array.isArray(policy.exceptions),
    "Missing or invalid audit exception policy",
  );
  assertExactKeys(policy, policyKeys, "audit exception policy");

  const productionFindings = productionReport.vulnerabilities;
  const blockingProduction = Object.values(productionFindings)
    .filter((finding) => finding.severity === "high" || finding.severity === "critical")
    .map((finding) => `${finding.name} (${finding.severity})`);
  requireCondition(
    blockingProduction.length === 0,
    `Production audit has high/critical vulnerabilities (exceptions are never permitted): ${blockingProduction.join(", ")}`,
  );

  const findings = fullReport.vulnerabilities;
  const rootPackage = lockfile.packages[""];
  const today = now.toISOString().slice(0, 10);
  const accepted = new Set();
  const seenKeys = new Set();
  const exceptions = [];

  for (const [index, exception] of policy.exceptions.entries()) {
    const label = `exceptions[${index}]`;
    requireCondition(isPlainObject(exception), `${label} must be an object`);
    assertExactKeys(exception, exceptionKeys, label);
    requireCondition(
      typeof exception.advisory === "string" && ghsaPattern.test(exception.advisory),
      `${label}: advisory must be a valid GHSA identifier`,
    );
    requireCondition(
      typeof exception.package === "string" && exception.package.length > 0,
      `${label}: package must be a non-empty string`,
    );
    requireCondition(
      exception.severity === "high",
      `${label}: only high-severity exceptions are permitted`,
    );
    requireCondition(
      exception.devOnly === true,
      `${label}: only dev-only exceptions are permitted`,
    );
    requireCondition(
      typeof exception.directDependency === "string" &&
        exception.directDependency.length > 0,
      `${label}: directDependency must be a non-empty string`,
    );
    requireCondition(
      Array.isArray(exception.allowedPackages) &&
        exception.allowedPackages.length > 0 &&
        exception.allowedPackages.every(
          (name) => typeof name === "string" && name.length > 0,
        ) &&
        new Set(exception.allowedPackages).size === exception.allowedPackages.length &&
        exception.allowedPackages.includes(exception.package) &&
        exception.allowedPackages.includes(exception.directDependency),
      `${label}: allowedPackages must contain unique package names including package and directDependency`,
    );
    requireCondition(
      isCalendarDate(exception.reviewedOn) && isCalendarDate(exception.reviewAfter),
      `${label}: reviewedOn and reviewAfter must be real YYYY-MM-DD dates`,
    );
    const windowDays = daysBetween(exception.reviewedOn, exception.reviewAfter);
    requireCondition(
      windowDays > 0 && windowDays <= MAX_WINDOW_DAYS,
      `${label}: exception window must be between 1 and ${MAX_WINDOW_DAYS} days`,
    );
    requireCondition(
      today >= exception.reviewedOn,
      `${label}: exception for ${exception.advisory} does not start until ${exception.reviewedOn}`,
    );
    requireCondition(
      today < exception.reviewAfter,
      `${label}: exception for ${exception.advisory} expired on ${exception.reviewAfter}`,
    );
    requireCondition(
      typeof exception.reason === "string" && exception.reason.trim().length >= 12,
      `${label}: reason must be at least 12 characters`,
    );
    if (exception.issueUrl !== undefined) {
      requireCondition(
        typeof exception.issueUrl === "string" &&
          issueUrlPattern.test(exception.issueUrl),
        `${label}: issueUrl must be a valid GitHub issue URL`,
      );
    }

    const dedupeKey = `${exception.advisory}:${exception.package}`;
    requireCondition(
      !seenKeys.has(dedupeKey),
      `${label}: duplicate exception for ${dedupeKey}`,
    );
    seenKeys.add(dedupeKey);

    requireCondition(
      typeof rootPackage.devDependencies?.[exception.directDependency] === "string" &&
        rootPackage.devDependencies[exception.directDependency].length > 0 &&
        !Object.hasOwn(rootPackage.dependencies ?? {}, exception.directDependency) &&
        !Object.hasOwn(
          rootPackage.optionalDependencies ?? {},
          exception.directDependency,
        ) &&
        !Object.hasOwn(rootPackage.dependencies ?? {}, exception.package) &&
        !Object.hasOwn(rootPackage.optionalDependencies ?? {}, exception.package),
      `${label}: ${exception.directDependency} must be a direct devDependency and ${exception.package} must not be a production dependency`,
    );

    const allowedSet = new Set(exception.allowedPackages);
    for (const pkgName of exception.allowedPackages) {
      const finding = findings[pkgName];
      requireCondition(
        Boolean(finding),
        `Stale exception (${exception.advisory}): ${pkgName} is no longer reported by npm audit; remove the exception`,
      );
      requireCondition(
        !accepted.has(pkgName),
        `Overlapping exception for package ${pkgName}`,
      );
      requireCondition(
        finding.severity === exception.severity,
        `Exception scope changed for ${pkgName}: expected severity ${exception.severity}, found ${finding.severity}`,
      );
      requireCondition(
        finding.isDirect === (pkgName === exception.directDependency),
        `Exception scope changed for ${pkgName}: unexpected directness (${String(finding.isDirect)})`,
      );
      requireCondition(
        !Object.hasOwn(productionFindings, pkgName),
        `Dev-only exception violated: ${pkgName} appears in production audit`,
      );
      for (const node of finding.nodes) {
        const installed = lockfile.packages[node];
        requireCondition(
          isPlainObject(installed) &&
            installed.dev === true &&
            installed.devOptional !== true,
          `Dev-only exception violated: ${node} is not exclusively a dev dependency in package-lock.json`,
        );
      }
      if (Array.isArray(finding.effects)) {
        for (const effect of finding.effects) {
          requireCondition(
            typeof effect === "string" && allowedSet.has(effect),
            `Exception scope widened: unlisted dependent ${String(effect)} is affected by ${pkgName}`,
          );
        }
      }
      if (pkgName === exception.package) {
        requireCondition(
          finding.via.every(
            (via) =>
              isPlainObject(via) &&
              via.name === exception.package &&
              via.dependency === exception.package &&
              via.severity === exception.severity &&
              via.url === `https://github.com/advisories/${exception.advisory}`,
          ),
          `Unaccepted advisory on ${pkgName}: expected only ${exception.advisory}`,
        );
      } else {
        requireCondition(
          finding.via.every((via) => typeof via === "string" && allowedSet.has(via)),
          `Exception scope changed for ${pkgName}: unexpected advisory or unlisted dependency edge`,
        );
      }
      const fix = finding.fixAvailable;
      requireCondition(
        fix === false || (isPlainObject(fix) && fix.isSemVerMajor === true),
        `A compatible fix may be available for ${pkgName}; remove or review exception ${exception.advisory}`,
      );
    }

    verifyExceptionGraph(exception, findings);
    for (const pkgName of exception.allowedPackages) accepted.add(pkgName);
    exceptions.push(
      `${exception.advisory}: ${exception.directDependency} -> ${exception.package} [${exception.allowedPackages.join(", ")}] (dev-only; reviewAfter ${exception.reviewAfter})`,
    );
  }

  const blocked = Object.values(findings)
    .filter(
      (finding) =>
        finding.severity === "critical" ||
        (finding.severity === "high" && !accepted.has(finding.name)),
    )
    .map((finding) => {
      const ids = [...collectAdvisoryIds(findings, finding.name)].join(", ");
      return `${finding.name} (${finding.severity}: ${ids || "unidentified"})`;
    });

  return { counts, exceptions, blocked };
}

function executeNpmAudit(args, cwd) {
  const result = spawnSync("corepack", ["npm", "audit", ...args], {
    cwd,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    timeout: 60_000,
  });
  if (result.stderr) process.stderr.write(result.stderr);
  requireCondition(
    !result.error && [0, 1].includes(result.status),
    `npm audit ${args.join(" ")} failed: ${result.error?.message ?? `exit ${String(result.status)}`}`,
  );
  try {
    return JSON.parse(result.stdout);
  } catch (error) {
    throw new Error(
      `npm audit ${args.join(" ")} did not return valid JSON: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
}

export function runAudit({ cwd = root, now = new Date() } = {}) {
  const fullReport = executeNpmAudit(["--json", "--audit-level=high"], cwd);
  const productionReport = executeNpmAudit(
    ["--omit=dev", "--json", "--audit-level=high"],
    cwd,
  );
  console.log(
    `npm audit findings: ${JSON.stringify(fullReport.metadata?.vulnerabilities)}`,
  );
  for (const finding of Object.values(fullReport.vulnerabilities ?? {})) {
    console.log(
      `${finding.severity}: ${finding.name} via ${finding.via.map((via) => (typeof via === "string" ? via : via.url)).join(", ")}`,
    );
  }
  const readJson = (relativePath) =>
    JSON.parse(readFileSync(resolve(cwd, relativePath), "utf8"));
  const verdict = evaluateAudit({
    fullReport,
    productionReport,
    lockfile: readJson("package-lock.json"),
    policy: readJson("scripts/audit-exceptions.json"),
    now,
  });
  for (const entry of verdict.exceptions) {
    console.log(`TEMPORARY EXCEPTION: ${entry}`);
  }
  requireCondition(
    verdict.blocked.length === 0,
    `unaccepted high/critical findings: ${verdict.blocked.join("; ")}`,
  );
  console.log(
    verdict.exceptions.length > 0
      ? `Dependency audit passed policy with ${verdict.exceptions.length} time-bounded dev-only exception(s). Production audit has zero exceptions.`
      : "Dependency audit passed: no high or critical findings.",
  );
  return verdict;
}

function invokedDirectly() {
  if (!process.argv[1]) return false;
  try {
    return (
      realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
    );
  } catch {
    return import.meta.url === pathToFileURL(process.argv[1]).href;
  }
}

if (invokedDirectly()) {
  try {
    runAudit();
  } catch (error) {
    console.error(
      `Dependency audit failed: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exitCode = 1;
  }
}
