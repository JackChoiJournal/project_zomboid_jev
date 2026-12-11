# CLAUDE.md

## Git / GitHub account

This repo uses a **different GitHub account** from the machine's default.

- **GitHub account:** `JackChoiJournal` (`gh` is also logged in as `JackChoiJournal`; the old `chinglamclaw` account must NOT be used for this repo)
- **Commit identity (repo-local config):** email `choitzeyu@gmail.com`; name comes from global config
- **Remote:** `origin` = `git@github-choitzeyu:JackChoiJournal/project_zomboid_jev.git`
  - `github-choitzeyu` is an SSH host alias in `~/.ssh/config` that uses the key `~/.ssh/id_ed25519_choitzeyu`
  - Always use this SSH alias for the remote, never the `https://github.com/...` URL (keeps git auth on the dedicated SSH key)
- **`gh` CLI:** the active `gh` account on this machine is already `JackChoiJournal`, so `gh` commands (e.g. `gh pr create`) can be used against this repo directly. No account switching needed.
- **Check the setup:** `ssh -T git@github-choitzeyu` should reply "Hi JackChoiJournal!"
