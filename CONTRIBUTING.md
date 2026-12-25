# Contributing to ScrollForge

Thanks for wanting to help. Bug reports, ideas and pull requests are welcome,
in English or Indonesian.

## Before you start

- **Small fix?** Send the pull request straight away.
- **New feature, or a change to how ScrollForge looks or behaves?** Open an issue first and wait until we agree on it, so your work isn't wasted.
- **Security problem?** Don't open a public issue. Follow [SECURITY.md](SECURITY.md).

ScrollForge is a Windows app that keeps captures on your computer. These are out
of scope for now: accounts, cloud sync and share links, cloud OCR, video or GIF
recording, advanced photo editing, plugins, and macOS or Linux versions. The full
list is in [docs/PRD.md](docs/PRD.md), in Indonesian.

## Reporting a bug

Use the bug form. The steps to make it happen again, your ScrollForge version and
your Windows version help the most. For a stitching problem, say what you
captured and whether you used manual or auto-scroll. Cover anything private in
your screenshots.

## Getting set up

The [README](README.md#getting-started) lists what you need and how to build. To
run ScrollForge while you work on it:

```powershell
npm install
npm run tauri dev
```

Quit an installed ScrollForge first: only one copy runs at a time. It opens in
the system tray.

## Branches

ScrollForge uses a small version of Gitflow.

| Branch | What it holds | Starts from | Merges into |
| :-- | :-- | :-- | :-- |
| `main` | Released code. Every release is a tag on it. | | |
| `develop` | Finished work for the next release. | | |
| `feat/<name>` | A new feature | `develop` | `develop` |
| `fix/<name>` | A bug fix | `develop` | `develop` |
| `docs/<name>`, `chore/<name>`, … | Anything else, named after its commit type | `develop` | `develop` |
| `release/<version>` | Version number, changelog and last fixes | `develop` | `main`, then `develop` |
| `hotfix/<name>` | An urgent fix for the released version | `main` | `main`, then `develop` |

Use short, lowercase names with hyphens, such as `fix/repeated-table-rows`.
Nobody pushes straight to `main` or `develop`, and nobody force-pushes them.

## Commits

ScrollForge follows [Conventional Commits](https://www.conventionalcommits.org):

```text
fix(stitcher): keep table rows that look alike

Rows with the same height and layout matched at the wrong offset, so the
stitcher dropped one without a warning. It now checks the other offsets first.
```

- **Types:** `feat`, `fix`, `docs`, `test`, `refactor`, `perf`, `build`, `ci`, `chore`.
- **Scope:** optional, the part you changed, such as `stitcher`, `capture`, `studio`, `ocr` or `updater`.
- **Subject:** in English, says what the commit does, no full stop, about 72 characters at most.
- **Body:** why the change is needed, when the subject does not make it obvious.
- One commit holds one logical change.

## Pull requests

1. Fork the repository and branch from `develop`.
2. Keep the change focused. Unrelated clean-up goes in its own pull request.
3. Add a test that fails without your change, where one is possible.
4. Run the checks below.
5. Open the pull request against `develop` and fill in the template: what problem it solves, and what you did to test it. Add before and after screenshots for visible changes.

You own every line you send. AI tools are fine, but read the result, run it, and
be ready to explain it. Never report a check you didn't run as passed.

Both GitHub checks, `frontend` and `rust`, must pass. A maintainer may have to
start them for your first pull request. Features and fixes are squash-merged, so
the pull request title becomes the commit subject: write it in the format above.

## Credit

- **Your commits stay yours.** A squash merge keeps you as the author, and the maintainer shows as the one who merged it.
- **From your first merged pull request**, the changelog names you. It appears in **What's New** in the app and in the GitHub release notes. You don't need to edit `src/data/changelog.json`: the maintainer writes these entries together, once per release.
- **For an idea or a bug report** that leads to a change, its changelog entry thanks you. If you told us somewhere else, such as on social media or in a chat, we ask you before we write your name.

Tell us in the pull request or issue if you would rather not be named.

## Checks

With Node.js 22 or later and the stable Rust toolchain, from the repository root:

```powershell
npx tsc --noEmit
npm run lint
npm test
npm run build
cargo test --manifest-path src-tauri/Cargo.toml
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
```

Run `npm run build` before the two Rust commands: they need the `dist` folder it
makes.

Don't run `cargo fmt` on whole files. The code isn't formatted with it yet, so it
would hide your real change.

## Code conventions

- **Colours** in the interface come from the CSS variables in `src/index.css`, so dark and light both keep working. [DESIGN.md](DESIGN.md) explains them.
- **Icons** are drawn in `src/lib/icons.tsx`. Don't add a second icon set.
- **Everything works with the keyboard**, and icon-only buttons have an accessible name.
- **Rust code that ships** returns errors with `Result` and `?`. Keep `unwrap()` and `expect()` for tests.
- **Check every input** in a Tauri command, and return an error message the user can act on.
- **Prefer what is there.** A new dependency needs a reason in the pull request.

Easy to miss:

- **A new Tauri command** has to be registered in `src-tauri/src/lib.rs` and gets a typed wrapper in `src/lib/tauriApi.ts`.
- **A new window** has to be listed in `src-tauri/capabilities/default.json`.
- **A change to the stitcher** needs a test in `src-tauri/src/stitcher.rs` with frames drawn in code, not real screenshots.
- **Never include** private screenshots, passwords or keys in tests, pictures or logs.

## Releases (maintainers)

Collect several changes in one release, unless a fix is urgent.

1. Branch `release/<version>` from `develop`. For an urgent fix, branch `hotfix/<name>` from `main` instead.
2. Set the version in `package.json`, `package-lock.json`, `src-tauri/Cargo.toml`, `src-tauri/Cargo.lock`, `src-tauri/tauri.conf.json` and `README.md`. Search for the old number too: a few fallbacks in `src/` and the tests repeat it.
3. Add the release at the top of `src/data/changelog.json`, and credit everyone whose pull request, idea or report is in it. The app and the GitHub release notes both use this file.
4. Open a pull request to `main` and merge it with a merge commit once the checks pass.
5. Tag that commit `v<version>` and push the tag. The release workflow builds the installers, signs the update files and publishes the release.
6. Merge `main` back into `develop`.

## License

By contributing, you agree that your contributions are licensed under the MIT License (see [LICENSE](LICENSE)).
