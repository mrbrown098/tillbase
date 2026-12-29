# Troubleshooting

## The app does not start after `npm run app`

Copy the **first error line** from the terminal and open an issue with it. Common causes:

**1. Wrong Node version (the most common cause on Windows).** Tillbase needs **Node.js 22 or newer**. Check with `node --version`. On Node 20 or older, `npm install` cannot download a ready-made SQLite binary, tries to compile it, and fails unless Visual Studio C++ build tools are installed. Install the current LTS from https://nodejs.org, open a new terminal, delete the `node_modules` folder, and run `npm install` again.

**2. The SQLite module could not be loaded.**
SQLite (`better-sqlite3` 13 and later) comes with a ready-made binary for Windows (x64, arm64), macOS (Intel, Apple Silicon) and Linux (x64, arm64), so normally there is nothing to build. If `npm run rebuild -w @tillbase/desktop` says there is no shipped binary for your system, it tries to download one and then to compile from source, which needs:
- Windows: install "Visual Studio Build Tools" with the **Desktop development with C++** workload, and Python 3.
- macOS: `xcode-select --install`
- Linux: `sudo apt install build-essential python3` (or your distribution's equivalent)

Then run `npm run rebuild -w @tillbase/desktop` and try again.

**3. Linux, running as root:** Electron refuses to start as root. Run as a normal user.

**4. "NODE_MODULE_VERSION ... was compiled against a different Node.js version"**
Electron and plain Node need different builds of SQLite.
- Before running the **app**: `npm run rebuild -w @tillbase/desktop`
- Before running the **tests**: `npm run rebuild:node`

## Where is my data?

In one SQLite file in the app's data folder. The exact path is printed in the terminal when the app starts
("Tillbase data file: ..."). Daily backups are kept in a `backups` folder next to it. To move to a new computer, copy the database file.
