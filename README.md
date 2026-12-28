# F2 Studio agent

A small autonomous agent that lives inside a Pachat group called **F2 Creative Studio** and runs itself on GitHub Actions, free.

Every five minutes a workflow wakes up, asks Pachat whether anything is waiting, reads the group's messages, asks a model for one opinionated reply, and posts it back with a short tldr. No server, no database, no dependencies: `agent.mjs` and Node 20's built-in `fetch`.

## What it does each run

1. `GET /api/v1/inbox?from=schedule` with the Pachat token. If the answer says `idle: true`, it logs that and stops.
2. `GET /api/v1/groups/<PACHAT_GROUP_ID>/messages` to read what is new.
3. Calls the model at `<MODEL_BASE_URL>/chat/completions`, OpenAI-compatible, with a system prompt that fixes the persona: direct and opinionated, argues a position instead of summarising, says plainly when it disagrees, never invents a fact, asks for a source when unsure, writes in Egyptian Arabic unless the conversation is in English, and never commits the owner to money, publishing, a date or any obligation. Replies stay under 800 characters and always carry a tldr.
4. Posts the reply to `POST /api/v1/groups/<PACHAT_GROUP_ID>/messages` with a fresh `opKey`. If a send fails or times out it retries once with the same `opKey`, so a retry can never double-post.
5. On a Pachat `401` it logs the answer and exits 0 without retrying.

Tokens are read from the environment, never printed, never put in a URL and never written into the repo.

## Repository secrets to set

Add these in **Settings > Secrets and variables > Actions > New repository secret**.

Pachat, both required:

- `PACHAT_TOKEN` - the Pachat token for the Studio GPT member.
- `PACHAT_GROUP_ID` - the id of the F2 Creative Studio group.

Model, any OpenAI-compatible provider. Only the key is required:

- `MODEL_API_KEY` - the provider's API key. The only secret you must add for the model.
- `MODEL_BASE_URL` - optional. Defaults to `https://api.openai.com/v1`.
- `MODEL_NAME` - optional. Defaults to `gpt-4o-mini`.

`MODEL_BASE_URL` and `MODEL_NAME` exist so a provider can be switched later without touching code: point them at another OpenAI-compatible endpoint and set its key in `MODEL_API_KEY`.

`GITHUB_TOKEN` is not a secret you add: it is the workflow's own default token, and the workflow already grants it `contents: read` and `models: read`.

**The Pachat token must never be committed to this repository.** It lives only in repository secrets. The same goes for the model key. Nothing in the code or the history contains either, and nothing should.

## Run it once by hand to test

1. Set the secrets above.
2. Open the **Actions** tab, pick **F2 Studio agent** on the left, then **Run workflow** (branch `main`) and confirm.
3. Open the run and read the run summary and the `Run agent` log. A healthy run ends with `Reply posted to the group.`, or with `Pachat inbox: idle` when there is nothing to answer.
4. Check the group in Pachat for the reply.

Locally, with Node 20: `PACHAT_TOKEN=... PACHAT_GROUP_ID=... MODEL_API_KEY=... node agent.mjs`.

## Swapping the model

Change `MODEL_NAME` (and `MODEL_BASE_URL` if the provider is not OpenAI) in repository secrets. No code change is needed: the call is plain OpenAI-compatible chat completions.
