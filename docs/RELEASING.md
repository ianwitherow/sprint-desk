# Releasing Sprint Desk

```sh
npm run release -- patch      # or minor, major, or a version like 1.4.0
```

`scripts/release.mjs` checks that you're on `main` with nothing uncommitted and level with `origin/main`, sets the version in `package.json`, commits `Release v<version>`, tags it and pushes. The tag starts [the Release workflow](../.github/workflows/release.yml):

1. **build** (Ubuntu): checks the tag matches `package.json`, runs `npm ci` (with npm 11.6.2, the version the lock file is made with: update the workflow when you change npm), `npm run build` and `node scripts/release-build.mjs`. That stages the app in `release/stage/app` (with `release.json`, naming the Node.js version it runs on: the newest 24.x, or `NODE_VERSION`) and makes `sprint-desk.tar.gz` and `install.sh`.
2. **setup** (Windows): builds `Sprint-Desk-Setup.exe` from `installer/windows`, which carries the staged app inside it.
3. **publish** (Ubuntu): writes `SHA256SUMS` and publishes the release with the commits since the last one as its notes.

Running the workflow by hand (Actions > Release > Run workflow) builds everything without publishing; the files are in the run's artifacts.

Installed copies find the release within a few hours (Settings > Updates). The file names never change, so `releases/latest/download/<name>` always points at the newest.

## Building locally

```sh
npm run build
node scripts/release-build.mjs                                   # release/out: sprint-desk.tar.gz, install.sh
dotnet build installer/windows/SprintDeskSetup.csproj -c Release  # release/out/Sprint-Desk-Setup.exe (on Windows)
```

`Sprint-Desk-Setup.exe /render <folder>` saves every Setup screen as a PNG. `installer/windows/make-icon.py` redraws its icon from the favicon.

To try an install without touching a real one: `Sprint-Desk-Setup.exe /quiet /mode=console /port=5196 /root=<folder> /data=<folder> /no-mcp /no-start`, then `/quiet /uninstall /delete-data /root=<folder>`. On macOS or Linux, `SPRINT_DESK_ROOT=<folder> SPRINT_DESK_FROM=<folder with the release files> sh install.sh`.

## Signing

Setup isn't signed, so SmartScreen asks first-time downloaders to choose **More info**, then **Run anyway**. Updates started from Settings download Setup in the app, with no mark of the web, so they aren't asked.
