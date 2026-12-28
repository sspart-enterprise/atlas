# 0064. The API Runs on Express

**Date:** 2026-12-28
**Status:** Accepted

## Context

SSPART's other servers are built on Express with `@sspart/server`. Atlas alone used Fastify and eight of its plugins, so shared server code could not be used here.

## Decision

- Express 5 replaces Fastify. `packages/api/src/http/app.ts` is the only place a route is registered, and gives each one the same chain: principal, the route's own check, body parser, access rule, handler.
- A gated route with no rule in `services/authz-routes.ts` stops the server at boot. Before, it answered 403.
- Status codes, JSON and error bodies are unchanged. Installed runners, the MCP server and API clients depend on them, so the library's `{ data }` envelope is not used.
- From `@sspart/server`: security headers, CORS, the rate-limit counter and the API docs page.
- Kept from before: pino, because the log format is read by customers' tools and supports a log file and live level changes; Atlas's compression, because the library's is synchronous and also compresses event streams.
- Uploads are read by Node's own multipart parser, after the size limit.

## Consequences

- The most specific route still wins, whatever the order of declaration: the helper sorts them, as Express matches in order.
- `/api/docs` loads Swagger UI from jsDelivr with pinned hashes, so it needs internet access. The spec moved from `/api/docs/json` to `/api/openapi.json`; the YAML copy is gone.
- Tests still call `app.inject()` and `app.injectWS()`.
