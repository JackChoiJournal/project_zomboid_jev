# CLAUDE.md

## Git / GitHub account

This repo uses a **different GitHub account** from the machine's default.

- **GitHub account:** `JackChoiJournal` (the global `gh` login is `chinglamclaw`, which must NOT be used for this repo)
- **Commit identity (repo-local config):** email `choitzeyu@gmail.com`; name comes from global config
- **Remote:** `origin` = `git@github-choitzeyu:JackChoiJournal/project_zomboid_jev.git`
  - `github-choitzeyu` is an SSH host alias in `~/.ssh/config` that uses the key `~/.ssh/id_ed25519_choitzeyu`
  - Always use this SSH alias for the remote, never the `https://github.com/...` URL (HTTPS would authenticate as `chinglamclaw` via `gh`)
- **`gh` CLI caveat:** `gh` commands (e.g. `gh pr create`) run as the active `gh` account, which is `chinglamclaw`. Before using `gh` against this repo, confirm the active account with `gh auth status` or ask the user; plain `git push`/`pull` is unaffected.
- **Check the setup:** `ssh -T git@github-choitzeyu` should reply "Hi JackChoiJournal!"
