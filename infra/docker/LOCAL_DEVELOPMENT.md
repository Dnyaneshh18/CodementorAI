# Local Redis + interactive execution (VS Code, Windows/Docker Desktop)

This is a **development setup**, not a production deployment. It assumes the project dependencies are installed on Windows and PostgreSQL is already available as in your current local setup. Docker Compose runs Redis; the API and queue worker run in separate VS Code terminals; Docker Desktop runs each submitted program in a short-lived container. The browser still talks only to the API.

## 1. Prerequisites

- VS Code and the repository opened at its root.
- Node.js version compatible with the project (20 recommended) and npm.
- Docker Desktop using the WSL 2 Linux engine, started and healthy.
- A working PostgreSQL database and its existing `DATABASE_URL`.

Do not run `npm run db:push` against a database containing data without first reviewing the generated changes and taking a backup. This guide does not migrate or reset your database.

## 2. Start Redis

In a VS Code PowerShell terminal at the repository root:

```powershell
docker compose -f infra/docker/docker-compose.dev.yml up -d

docker compose -f infra/docker/docker-compose.dev.yml ps
docker compose -f infra/docker/docker-compose.dev.yml exec redis redis-cli ping
```

The last command should print `PONG`. Redis is bound to `127.0.0.1` only. Keep this service running while developing. To stop it without deleting queued data:

```powershell
docker compose -f infra/docker/docker-compose.dev.yml down
```

To intentionally delete the Redis development volume and its data, use `down -v` (destructive; do not use unless you mean to reset Redis).

## 3. Configure the application environment

Create or update the root `.env` (do not commit it). Preserve your existing valid `DATABASE_URL` and `SESSION_SECRET`, and configure these values:

```dotenv
NODE_ENV=development
PORT=5000
REDIS_URL=redis://127.0.0.1:6379
EXECUTION_BACKEND=redis
EXECUTION_WORKER_BACKEND=docker
```

Use a unique, random session secret locally. Do not put secrets in frontend variables or commit `.env`. Keep the app and worker on the same `.env` so their Redis and backend settings match.

## 4. Install and check project dependencies

From a VS Code terminal:

```powershell
npm ci
npm run check -- --pretty false
```

If this is an existing working checkout, do not reset the local database. If this is a genuinely new empty development database, review the project schema/migrations and initialize it using the project's documented process before starting the app.

## 5. Run API and worker in parallel

Open two terminals in VS Code, both at the repository root.

Terminal 1 — API and web app:

```powershell
npm run dev
```

Terminal 2 — Redis-backed execution worker:

```powershell
npm run worker
```

The worker should log that it is listening on the execution queue with the `docker` backend. Keep Docker Desktop running. The worker invokes Docker Desktop's CLI to start disposable containers; it does not run submitted programs directly in the browser.

Open the local URL printed by the API (normally `http://localhost:5000`). Sign in, choose a language, and run a test program. For interactive input, test a program that prints a prompt, reads one line, and echoes it. Type input into the terminal while it is running. Check the API and worker terminals for errors.

## 6. Verify/diagnose

- Redis unavailable: check `docker compose ... ps`, `docker compose ... logs redis`, and `REDIS_URL`.
- Worker says Docker command is missing: verify `docker version` in the same Windows terminal and restart VS Code after installing Docker Desktop.
- Image pull/build or language tool missing: inspect worker/API logs and verify Docker Desktop has internet access; the execution backend pulls language images such as `gcc:13`, `python:3.12-alpine`, `node:20-alpine`, and `eclipse-temurin:17-jdk-alpine` on demand.
- Run stuck in queue: ensure both API and worker have the same `REDIS_URL`, and that the worker log says it is listening.
- Database/auth errors: verify your existing `DATABASE_URL`; this Redis setup does not provision or change PostgreSQL.

## Security and production boundary

This local arrangement is for development with trusted source only. Docker containers have resource/network restrictions in the execution code, but ordinary Docker shares the host kernel and is not a hardened public-code sandbox. Do not expose this worker or its Docker daemon to the internet. Production needs a provider-specific Linux worker host configured with and tested against gVisor (or an equivalent isolation runtime), private Redis/PostgreSQL, TLS/WebSocket proxying, secrets management, backups, monitoring, and load testing. The current production Compose example is not made production-safe by this local guide. Provider-specific deployment remains pending until a host is selected.
