#!/usr/bin/env node
/**
 * Checks that frontend constants mirror their counterparts in the contract
 * source (Iris-IV/ProofOfHeart-stellar).
 *
 * Run locally:
 *   node scripts/check-contract-constants.mjs
 *
 * In CI a GH_TOKEN env var is used to avoid rate limits on the GitHub API.
 * The script clones nothing — it fetches the two relevant source files via
 * the contents API and exits 1 when any value drifts or a mapped contract
 * constant is missing.
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Evaluate a simple integer expression (handles `1 << N` and `10_000`). */
function evalInt(raw) {
  const s = raw.trim().replace(/_/g, "");
  const shift = s.match(/^(\d+)\s*<<\s*(\d+)$/);
  if (shift) return Number(shift[1]) << Number(shift[2]);
  if (/^\d+$/.test(s)) return Number(s);
  return null;
}

/** Pull `const NAME = VALUE` from TypeScript source. */
function extractTsConst(src, name) {
  const m = src.match(new RegExp(`export\\s+const\\s+${name}\\s*=\\s*([^;]+)`));
  if (!m) return null;
  return evalInt(m[1]);
}

/** Pull `const NAME: TYPE = VALUE` from Rust source. */
function extractRsConst(src, name) {
  const m = src.match(
    new RegExp(`const\\s+${name}\\s*:\\s*\\w+\\s*=\\s*([^;]+)`)
  );
  if (!m) return null;
  // Strip expressions like `BPS_DENOMINATOR as i128 - 1` that reference other consts
  const raw = m[1].trim();
  return evalInt(raw);
}

// ---------------------------------------------------------------------------
// Fetch contract source files
// ---------------------------------------------------------------------------

const REPO = "Iris-IV/ProofOfHeart-stellar";
const BRANCH = "main";
const headers = { Accept: "application/vnd.github+json" };
if (process.env.GH_TOKEN) headers.Authorization = `Bearer ${process.env.GH_TOKEN}`;

async function fetchContractFile(path) {
  const url = `https://api.github.com/repos/${REPO}/contents/${path}?ref=${BRANCH}`;
  const res = await fetch(url, { headers });
  if (!res.ok) {
    throw new Error(`GitHub API ${res.status} for ${path}: ${await res.text()}`);
  }
  const json = await res.json();
  return Buffer.from(json.content, "base64").toString("utf8");
}

// ---------------------------------------------------------------------------
// Frontend source files (read locally)
// ---------------------------------------------------------------------------

const feeTs = readFileSync(resolve(ROOT, "src/utils/feeConstants.ts"), "utf8");
const flagsTs = readFileSync(
  resolve(ROOT, "src/lib/campaignStatusFlags.ts"),
  "utf8"
);

// ---------------------------------------------------------------------------
// Constant manifest: { name, frontendFile, frontendSrc, contractFile, contractName? }
// ---------------------------------------------------------------------------
// contractName defaults to name when omitted.

const MANIFEST = [
  {
    name: "BPS_DENOMINATOR",
    frontendSrc: feeTs,
    contractFile: "src/constants.rs",
  },
  {
    name: "MAX_FEE_BPS",
    frontendSrc: feeTs,
    contractFile: "src/constants.rs",
  },
  {
    name: "CAMPAIGN_ACTIVE",
    frontendSrc: flagsTs,
    contractFile: "src/types.rs",
  },
  {
    name: "CAMPAIGN_PAUSED",
    frontendSrc: flagsTs,
    contractFile: "src/types.rs",
  },
  {
    name: "CAMPAIGN_VALIDATED",
    frontendSrc: flagsTs,
    contractFile: "src/types.rs",
  },
  {
    name: "CAMPAIGN_SUCCEEDED",
    frontendSrc: flagsTs,
    contractFile: "src/types.rs",
  },
];

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

(async () => {
  // Fetch only the unique contract files we need
  const contractFiles = {};
  const uniqueFiles = [...new Set(MANIFEST.map((m) => m.contractFile))];
  for (const f of uniqueFiles) {
    try {
      contractFiles[f] = await fetchContractFile(f);
    } catch (err) {
      console.error(`ERROR: could not fetch ${REPO}/${f}: ${err.message}`);
      process.exit(2);
    }
  }

  let failed = false;
  const rows = [];

  for (const { name, frontendSrc, contractFile, contractName } of MANIFEST) {
    const cName = contractName ?? name;
    const frontendVal = extractTsConst(frontendSrc, name);
    const contractVal = extractRsConst(contractFiles[contractFile], cName);

    if (frontendVal === null) {
      rows.push({ name, status: "MISSING_FRONTEND", frontendVal, contractVal });
      failed = true;
      continue;
    }
    if (contractVal === null) {
      rows.push({ name, status: "MISSING_CONTRACT", frontendVal, contractVal });
      failed = true;
      continue;
    }
    if (frontendVal !== contractVal) {
      rows.push({ name, status: "DRIFT", frontendVal, contractVal });
      failed = true;
    } else {
      rows.push({ name, status: "OK", frontendVal, contractVal });
    }
  }

  // Print table
  const W = 28;
  console.log(
    `${"Constant".padEnd(W)}  ${"Frontend".padStart(10)}  ${"Contract".padStart(10)}  Status`
  );
  console.log("-".repeat(W + 32));
  for (const { name, status, frontendVal, contractVal } of rows) {
    const fv = frontendVal === null ? "(absent)" : String(frontendVal);
    const cv = contractVal === null ? "(absent)" : String(contractVal);
    const icon = status === "OK" ? "✓" : "✗";
    console.log(`${name.padEnd(W)}  ${fv.padStart(10)}  ${cv.padStart(10)}  ${icon} ${status}`);
  }

  if (failed) {
    console.error(
      "\nConstant drift detected. Update the frontend constants to match the contract source."
    );
    process.exit(1);
  } else {
    console.log("\nAll constants match.");
  }
})();
