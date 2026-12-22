---
name: verify-web-app
description: Launch a local web app and drive it in a real Edge or Chrome browser to prove a change works the way a user sees it, with screenshots and accessibility snapshots as evidence. Use after changing anything user-visible, or an API route the UI calls, and whenever a change needs proof beyond unit tests.
---

# Verify a web app

One script drives everything. Run it from the project root:

```bash
v=.claude/skills/verify-web-app/scripts/verify.mjs
```

It needs Node 20+, `playwright-core` as a dev dependency, an installed Edge or Chrome,
and a `verify.config.json` in the project root (see `example/verify.config.json`).

## Launch

```bash
node $v up        # run setup, start every service, wait for each health URL
node $v doctor    # check that this run owns its processes and ports, and is healthy
```

`up` refuses to start when a port is already in use. That is usually the user's own dev
server: never drive it, and never stop it without asking. Run `doctor` whenever anything
looks off and before trusting a result. If it reports a problem, do not continue.

## Drive

```bash
node $v browser start             # headless, with its own profile; --headed to watch
node $v browser goto
node $v browser snapshot          # accessibility tree; find element names here first
node $v browser fill --label "New task" --value "Buy milk"
node $v browser click --role button --name "Add"
node $v browser wait --text "Buy milk"
```

`goto` with no path opens the home page. Write other paths without the leading slash
(`goto settings`), because Git Bash on Windows rewrites `/settings` into a folder path.

Each action reconnects to the same browser, so page state carries over. Find elements
with `--role` plus `--name` (add `--exact` when one name is a prefix of another),
`--label`, `--placeholder`, `--testid`, `--text`, or `--css` as a last resort. Other
actions: `press --key`, `url`, `text`, `attr --attr`, `wait --url`,
`wait <locator> --state hidden`, `stop`. Any of them takes `--timeout <ms>`.

If the project keeps a feature map (see `features/README.md`), read the matching recipe
first. A proof that covers one entry point is incomplete when the map lists others.

## Evidence

```bash
node $v browser screenshot --path add-task/after.png        # --full for the whole page
node $v browser snapshot --path add-task/after.aria.txt     # first line is the page URL
```

Files land in `.verify/evidence/`. Add `.verify/` to `.gitignore`.

- Use the real user path: click, type and press keys. Never call internal setters, edit
  storage or use test-only endpoints to reach a state.
- Capture before and after, not only the final screen.
- When a change writes data, read it back through a second view, a reload or the API.
- Report anything you could not reach as not verified, with the command you tried and
  the reason. Never count it as proven through a different path.
- Never use real accounts, wallets or payment details.

## Clean up

```bash
node $v down
```

`down` stops only what this run started, runs any teardown steps and keeps the evidence.
After a failed `up`, read the log it names, then run `down` before trying again.
