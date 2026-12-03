"use strict";
/*
 * Builds and runs native/test/icmp_test.c once per IPv4 datagram layout:
 *   - Linux layout: replies on SOCK_DGRAM start at the ICMP header
 *   - macOS layout: replies on SOCK_DGRAM start with the IP header
 * Both run on every OS, so the macOS parsing path is exercised by the Linux CI as well.
 *
 * Uses whichever of $CC, cc, gcc or clang is available. Without a compiler (e.g. a plain
 * Windows machine that builds the addon with MSVC) the test is skipped, not failed.
 */
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const root = path.join(__dirname, "..");
const sources = [path.join(root, "native", "test", "icmp_test.c"), path.join(root, "native", "src", "icmp.c")];

function findCompiler() {
  const candidates = [process.env.CC, "cc", "gcc", "clang"].filter(Boolean);
  for (const cc of candidates) {
    const probe = spawnSync(cc, ["--version"], { stdio: "ignore" });
    if (!probe.error && probe.status === 0) return cc;
  }
  return null;
}

const cc = findCompiler();
if (!cc) {
  console.log("native tests skipped: no C compiler (cc, gcc, clang) found on PATH");
  process.exit(0);
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pingflux-native-"));
let failed = false;

try {
  for (const hasHeader of [0, 1]) {
    const exe = path.join(tmp, `icmp_test_${hasHeader}${process.platform === "win32" ? ".exe" : ""}`);
    const build = spawnSync(
      cc,
      ["-std=c99", "-Wall", "-Wextra", "-Werror", `-DICMP_V4_DGRAM_HAS_IP_HEADER=${hasHeader}`, "-o", exe, ...sources],
      { stdio: "inherit" }
    );
    if (build.status !== 0) {
      console.error(`native tests: failed to compile (layout ${hasHeader})`);
      failed = true;
      continue;
    }
    const run = spawnSync(exe, [], { stdio: "inherit" });
    if (run.status !== 0) failed = true;
  }
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

process.exit(failed ? 1 : 0);
