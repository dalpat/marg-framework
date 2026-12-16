---
"marg": patch
---

- **Install `marg` with one line**, like Laravel:
  `curl -fsSL https://github.com/dalpat/marg-framework/releases/latest/download/install.sh | sh`
  (Windows: `irm …/install.ps1 | iex`). It installs one small `marg` file in `~/.marg/bin`, with no
  sudo. `marg new my-app` creates an app; inside an app, `marg` runs the app's own Marg version;
  `marg self-update` updates it.
- **Until `marg` is on npm**, `marg new` takes the Marg package from the GitHub release. The app's
  `package.json` points at that file, and a one-line `.npmrc` (`allow-remote=root`) lets npm 12
  install it.
