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

This project uses a git-flow style workflow.

```
main      ●─────────────────────●──────────────●───────  stable, every commit is a release
           \                   / \             /
release     \          ●──●───   \       ●────             release/x.y.z  (version bump, changelog)
             \        /           \     /
develop       ●──●──●──────●───●───●───●───●──────────●──  integration branch
               \  /  \    /   /
feature         ●●    ●──●   ●                             feature/*, fix/*, refactor/*, ...
```

| branch | created from | merged into | purpose |
|---|---|---|---|
| `main` | | | released code only. Tagged `vX.Y.Z`. Never commit here directly. |
| `develop` | `main` | `release/*` | integration branch, always builds and passes tests |
| `feature/<name>` | `develop` | `develop` | new functionality |
| `fix/<name>` | `develop` | `develop` | bug fix for unreleased code |
| `refactor/<name>`, `chore/<name>`, `docs/<name>`, `test/<name>`, `ci/<name>`, `build/<name>` | `develop` | `develop` | everything else, named after the commit type |
| `release/<x.y.z>` | `develop` | `main` **and** `develop` | freeze, bump version, update the changelog, final checks |
| `hotfix/<x.y.z>` | `main` | `main` **and** `develop` | urgent fix for a released version |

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
git checkout -b release/2.2.0 develop
# bump "version" in package.json, move the [Unreleased] entries in CHANGELOG.md under the new version
npm test
git commit -am "chore: release 2.2.0"

git checkout main
git merge --no-ff release/2.2.0 -m "Merge branch 'release/2.2.0'"
git tag -a v2.2.0 -m "v2.2.0"

git checkout develop
git merge --no-ff main -m "Merge branch 'main' into develop"
git branch -d release/2.2.0

git push origin main develop --follow-tags
```

Pushing the tag starts the **Prebuilds** workflow. Download its combined `prebuilds` artifact into
`./prebuilds` and run `npm publish`.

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
