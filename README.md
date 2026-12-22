# verify-web-app

A skill that makes an AI coding agent prove its work. It launches your full app, uses it
in a real browser like a user would, and saves screenshots as evidence.

I built the original for Hive Terminal, an AI trading workspace. Unit tests can pass
while the screen is broken, so the agent has to check what a user would see. This is a
public version with the product-specific parts removed.

## What it does

- Starts every service your app needs and waits until each one is healthy.
- Refuses to touch an app it didn't start, so it won't disturb your own dev server.
- Clicks, types and reads the page through short commands an agent can run one at a time.
- Saves screenshots and accessibility snapshots from before and after a change.
- Makes the agent report what it could not check, instead of claiming it passed.

## Try the demo

Needs Node 20+ and Microsoft Edge or Google Chrome.

```bash
git clone https://github.com/shuhang-f/verify-web-app
cd verify-web-app/example
npm install
node ../scripts/verify.mjs up
node ../scripts/verify.mjs browser start
node ../scripts/verify.mjs browser goto
node ../scripts/verify.mjs browser fill --label "New task" --value "Buy milk"
node ../scripts/verify.mjs browser click --role button --name "Add"
node ../scripts/verify.mjs browser wait --text "Buy milk"
node ../scripts/verify.mjs browser screenshot --path add-task/after.png
node ../scripts/verify.mjs down
```

The screenshot is saved in `example/.verify/evidence/add-task/after.png`.

## Use it in your project

1. Clone this repo into `.claude/skills/verify-web-app` in your project.
2. Run `npm install --save-dev playwright-core`.
3. Copy `example/verify.config.json` to your project root and list your services.
4. Add `.verify/` to `.gitignore`.
5. Ask your agent to verify a change.

[SKILL.md](SKILL.md) holds the agent's instructions, and
[features/](features/README.md) shows how to write a recipe for each feature.

See also [leaderboard-card](https://github.com/shuhang-f/leaderboard-card), a skill that turns a ranked list into a branded card for social posts.
