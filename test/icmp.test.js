"use strict";
// Compiles test/native/icmp_test.c for both IPv4 datagram layouts (Linux and macOS / iOS).
const test = require("node:test");
const assert = require("node:assert");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const root = path.join(__dirname, "..");
const cc = [process.env.CC, "cc", "gcc", "clang"].filter(Boolean).find((c) => spawnSync(c, ["--version"]).status === 0);

for (const hasHeader of [0, 1]) {
  test(`C packet parser (IP header: ${hasHeader})`, { skip: !cc && "no C compiler" }, () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pingflux-"));
    try {
      const exe = path.join(tmp, process.platform === "win32" ? "t.exe" : "t");
      const build = spawnSync(cc, ["-std=c99", "-Wall", "-Wextra", "-Werror", `-DICMP_V4_DGRAM_HAS_IP_HEADER=${hasHeader}`,
        "-I", path.join(root, "native", "include"), "-o", exe,
        path.join(__dirname, "native", "icmp_test.c"), path.join(root, "native", "src", "core", "icmp.c")], { encoding: "utf8" });
      assert.strictEqual(build.status, 0, build.stderr);
      const run = spawnSync(exe, [], { encoding: "utf8" });
      assert.strictEqual(run.status, 0, run.stdout + run.stderr);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
}
