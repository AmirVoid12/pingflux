<p align="center">
  <img src="https://raw.githubusercontent.com/AmirVoid12/pingflux/main/assets/logo.svg" width="72" height="72" alt="pingflux logo" />
</p>

# Contributing to pingflux

## Setup

```bash
git clone https://github.com/AmirVoid12/pingflux.git
cd pingflux
npm install --include=dev   # --include=dev matters if NODE_ENV=production is set in your shell
npm test                    # builds the TypeScript, then runs the node:test suite
```

`npm install` also compiles the native ICMP addon (`node-gyp`), so you need a C toolchain:
`gcc` + `make` + `python3` on Linux, Visual Studio Build Tools (C++ workload) + `python3` on Windows.

| script | what it does |
|---|---|
| `npm run build` | compile `src/` to `dist/` |
| `npm test` | build, then run everything in `test/` |
| `npm run smoke` | manual ICMP check of the native addon against the real network |
| `npm run prebuilds` | build prebuilt binaries for the current OS/arch |

## Branching model

This project uses trunk-based development: `main` is the only long-lived branch. Work happens on short-lived
topic branches that are merged back into `main`.

```
main      ●──●──●──────●───●──●──────────●──●──●──────  always builds, tags vX.Y.Z
           \  /  \    /   /    \        /
topic       ●●    ●──●   ●      \      /                feature/*, fix/*, refactor/*, ...
                                 \    /
release                           ●──●                   release/x.y.z  (version bump, changelog)
```

| branch | created from | merged into | purpose |
|---|---|---|---|
| `main` | | | always builds and passes tests. Released versions are tagged `vX.Y.Z`. Never commit here directly. |
| `feature/<name>` | `main` | `main` | new functionality |
| `fix/<name>` | `main` | `main` | bug fix, including urgent fixes (followed by a patch release) |
| `refactor/<name>`, `chore/<name>`, `docs/<name>`, `test/<name>`, `ci/<name>`, `build/<name>` | `main` | `main` | everything else, named after the commit type |
| `release/<x.y.z>` | `main` | `main` | freeze, bump version, update the changelog, final checks |

Rules:

- Merge with `git merge --no-ff` so the branch stays visible in `git log --graph`.
- Delete topic branches after merging.
- Keep each commit buildable. Prefer several small commits over one large one.
- Tags are annotated (`git tag -a`) and only created on `main`.

## Commit messages

[Conventional Commits](https://www.conventionalcommits.org/): `type(scope): summary`.

Types: `feat`, `fix`, `refactor`, `perf`, `docs`, `test`, `build`, `ci`, `chore`, `style`.
Typical scopes: `native`, `ping`, `monitor`, `api`.

```
feat(native): add Windows ICMP backend
fix(monitor): discard in-flight probes after stop()
```

## Cutting a release

```bash
git checkout -b release/2.2.0 main
# bump "version" in package.json, move the [Unreleased] entries in CHANGELOG.md under the new version
npm test
git commit -am "chore: release 2.2.0"

git checkout main
git merge --no-ff release/2.2.0 -m "Merge branch 'release/2.2.0'"
git tag -a v2.2.0 -m "v2.2.0"
git branch -d release/2.2.0

git push origin main --follow-tags
```

Pushing the tag starts the **Release** workflow (`.github/workflows/release.yml`). Nothing else is needed:

1. **verify** fails the run unless the tag matches `package.json`, the tagged commit is on `main`, and
   `CHANGELOG.md` has a section for the version.
2. **ci** runs the whole Linux + Windows test matrix, **prebuilds** builds the native addon for
   linux-x64, linux-arm64 and win32-x64.
3. **publish** packs the npm tarball with those prebuilds, publishes it to npm with provenance, and
   creates the GitHub Release. The release notes are the version's section of `CHANGELOG.md`
   (preview them with `npm run release-notes -- 2.2.0`). Attached: the `.tgz`, one
   `pingflux-<version>-prebuild-<platform>.tar.gz` per platform, and `SHA256SUMS.txt`.

A tag with a suffix (`v2.2.0-rc.1`) is published to npm under the `next` dist-tag and marked as a
pre-release on GitHub. Re-running a failed release is safe: versions already on npm are skipped and an
existing GitHub Release is updated.

One-time setup: npm publishing uses [Trusted Publishing](https://docs.npmjs.com/trusted-publishers), so
there is no token or secret to keep. On npmjs.com open the package (Packages > `pingflux` > Settings),
find **Trusted Publisher**, choose **GitHub Actions** and enter owner `AmirVoid12`, repository `pingflux`,
workflow filename `release.yml`, no environment, and allow `npm publish`. npm does not validate the entry
when it is saved; a wrong value only shows up as a failed publish, and an entry that has not been used for
a first publish within 2 days expires. The job runs on a GitHub-hosted runner with npm 11 and
`id-token: write`, and provenance is attached automatically. `repository.url` in `package.json` must match
the GitHub repository.

To check that every platform still compiles without releasing, push a `release/*` branch (Prebuilds and CI
run on it) or run the **Prebuilds** workflow by hand from the Actions tab.

## Native code layout

```
native/src/
  addon.c        N-API glue, result objects, statistics     (all platforms)
  platform.h     the platform_ping() contract               (all platforms)
  ping_posix.c   Linux backend  ─┐ uses socket.c + icmp.c   (SOCK_DGRAM / SOCK_RAW)
  ping_win.c     Windows backend   uses iphlpapi            (IcmpSendEcho / Icmp6SendEcho2)
```

To support another OS, add one `ping_<os>.c` that implements `platform_ping()` from `platform.h`,
list it under the matching `OS==` condition in `binding.gyp`, and allow the platform in
`src/utils/probes/ping.ts` and the `os` field of `package.json`. `addon.c` should not need changes.

Error strings (`ERR_TIMEOUT`, `ERR_HOST_UNREACHABLE`, `ERR6_*`, ...) must be identical across backends,
the JavaScript side treats them as a stable contract.
