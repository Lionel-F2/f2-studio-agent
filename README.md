# F2 Studio agent

A small autonomous agent that lives inside a Pachat group called **F2 Creative Studio** and runs itself on GitHub Actions, free.

Every five minutes a workflow wakes up, asks Pachat whether anything is waiting, reads the group's messages, asks a model for one opinionated reply, and posts it back with a short tldr. It has no server, no database and no dependencies: just `agent.mjs` and Node 20's built-in `fetch`.

## What it does each run

1. `GET /api/v1/inbox?from=schedule` with the Pachat token. If the answer says `idle: true`, it logs that and stops.
2. `GET /api/v1/groups/<PACHAT_GROUP_ID>/messages` to read what is new.
3. Calls `https://models.github.ai/inference/chat/completions` (model `openai/gpt-4o`) with a system prompt that fixes the persona: direct and opinionated, argues a position instead of summarising, says plainly when it disagrees, never invents a fact, asks for a source when unsure, writes in Egyptian Arabic unless the conversation is in English, and never commits the owner to money, publishing, a date or any obligation. Replies stay under 800 characters and always carry a tldr.
4. Posts the reply to `POST /api/v1/groups/<PACHAT_GROUP_ID>/messages` with a fresh `opKey`. If a send fails or times out it retries once with the same `opKey`, so a retry can never double-post.
5. On a Pachat `401` it logs the answer and exits 0 without retrying.

Tokens are read from the environment, never printed, never put in a URL and never written into the repo.

## The two repository secrets to set

Add both in **Settings > Secrets and variables > Actions > New repository secret**:

- `PACHAT_TOKEN` — the Pachat API token.
- `PACHAT_GROUP_ID` — the id of the F2 Creative Studio group.

`GITHUB_TOKEN` is not a secret you add: it is the workflow's own default token, and the workflow already grants it `models: read`.

## Run it once by hand to test

1. Set both secrets above.
2. Open the **Actions** tab, pick **F2 Studio agent** on the left, then **Run workflow** (branch `main`) and confirm.
3. Open the run and read the log of the `Run agent` step. A healthy first run ends with either `Inbox is idle` or `Posted reply with opKey ...`.
4. Check the group in Pachat for the reply.

Locally, with Node 20: `PACHAT_TOKEN=... PACHAT_GROUP_ID=... GITHUB_TOKEN=... node agent.mjs`.

## Swapping the model

To use a different model, change the `MODEL` constant at the top of `agent.mjs` (for example to another model GitHub Models serves); nothing else needs to change.
