# Try Atlas in five minutes

One command starts a real Atlas server on your machine with one demo project, one workflow
("Quick change") and three Tasks. The first Task starts as soon as you have created your account,
so you can watch it run from queued to finished. Agent output is **simulated**: no AI model is
called, and nothing leaves your machine.

## What you need

- Docker with Compose v2.
- About 4 GB of free memory.
- Port 8080 free (or see [Troubleshooting](#troubleshooting)).

No runner, no AI key, no GitHub account and no licence.

## Start it

From a checkout of this repository:

```bash
docker compose -f deploy/docker-compose.trial.yml up --build
```

The first build takes a few minutes, mostly downloading Node and the dependencies. Later starts
take seconds. When the server is ready, the log prints a line like this:

```
[trial] Open http://localhost:8080/setup#token=… to create your account. Agent output in this stack is simulated.
```

Open that link. The setup token is already filled in. Create your account with any email and a
password of 12 or more characters, and skip the License and Single sign-on steps.

## What you will see

- The top bar reads **Trial** on every page.
- `TRY-1` ("Add a subtract function") runs through Coder → Code Reviewer → Tests and ends **Done**,
  usually within a minute. The demo workflow has no pull request step, so the Task does not stop
  in In review the way a real run does before its pull request merges.
- Open its workflow run, then one of its agent runs, to see what each step did. The agent runs are
  marked Simulated. The Tests step is real: it ran `node --test` in the sample repository, with no AI.
- `TRY-2` and `TRY-3` are Ready. Queue one yourself from its page: pick the **Quick change**
  workflow on the right.

## What the trial is not

- Simulated agents write no code and open no pull request.
- One user: without a licence only the account you create can sign in.
- This machine only: the port is published on 127.0.0.1, and the server refuses to start in trial
  mode with any public URL other than localhost.
- Not for real repositories or secrets. The master key is generated on first start and kept in the
  trial's own Docker volume.

## Moving to a real install

Nothing carries over automatically. If you built a workflow you want to keep, open it and use
**Export**. Then delete the trial:

```bash
docker compose -f deploy/docker-compose.trial.yml down -v
```

Follow [`install.md`](install.md), then import the workflow from **Workflows → Import**.
`ATLAS_TRIAL` cannot be combined with real agents, runner execution or a public URL: the server
refuses to start.

## Troubleshooting

- **Port 8080 is in use.** Pick another port. The link in the log follows it.

  ```bash
  ATLAS_TRIAL_PORT=9090 docker compose -f deploy/docker-compose.trial.yml up --build
  ```

- **Lost the link.**

  ```bash
  docker compose -f deploy/docker-compose.trial.yml logs atlas | grep "\[trial\]"
  ```

  After setup is complete the link opens a page saying so. Sign in instead.

- **Start over.** `docker compose -f deploy/docker-compose.trial.yml down -v` deletes everything,
  including your account and the master key. The next `up` starts fresh.
