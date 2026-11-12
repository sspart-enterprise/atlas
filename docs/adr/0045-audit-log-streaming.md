# 0045. Audit Log Streaming

**Date:** 2026-11-12
**Status:** Accepted. Relates to [ADR 0041](0041-more-than-one-api-replica.md) (replicas, advisory locks) and [ADR 0044](0044-scim-provisioning.md). Test status: built and typechecked, not yet exercised at runtime (test phase pending).

## Context

Security teams want Atlas's audit trail in their SIEM, not only in Admin -> Audit. The spec asks for an audit export (CSV and NDJSON) and continuous streaming to a webhook or an RFC 5424 syslog receiver, with no loss across API restarts and replicas. Splunk HEC, Datadog, S3 connectors, a bulk transcript export, mTLS client certificates and a registered PEN are out of scope.

## Decision

1. **A trigger, not an insert in `writeAudit`.** An `AFTER INSERT` trigger on `audit_log` copies each row into a per-sink outbox (`INSERT ... SELECT` over enabled sinks). It also covers any future writer and a hand-run `INSERT` during an incident. At most **10 sinks** (409 beyond) bounds the fan-out.
2. **One event shape.** Streams and the NDJSON download are `IAuditEvent` = `IAuditEntry` + `user_email`. The receiver's dedupe key is the event `id` (`audit_log.id`). `X-Atlas-Delivery` is a fresh UUID per HTTP attempt, for the receiver's logs only.
3. **At-least-once, in `audit_log.id` order, one in-flight batch per sink across the cluster.** Four documented exceptions: (a) a retry resends events the receiver may already have; (b) an audit row whose transaction commits after a higher id was delivered arrives late; (c) a retried dead letter arrives out of order; (d) **if the lock connection drops** (`cluster-lock.ts`), two replicas can drain one sink for a while, giving duplicates and reordering (F9). `drainSink` re-reads the head each batch and deletes only the exact pairs it sent. Receivers dedupe on `id`.
4. **Head-of-line backoff.** On failure every row of the batch gets `attempts + 1` and `next_attempt_at = now() + min(1 h, 5 s x 2^(attempts-1))`. Batches are at most 100, drained every 5 s on every replica under a per-sink `tryWithAdvisoryLock`; a replica drains one sink at a time and gives each at most 10 s per tick.
5. **Poison messages.** Webhook `400`, `413`, `422` are rejections; everything else (network, TLS, timeout, 3xx, 401, 403, 404, 408, 429, 5xx) is a failure of the sink. While the head row has rejections, the sink sends one event at a time; an event rejected 5 times is dead-lettered (`dead_at`) and leaves the queue. Syslog has no per-message answer and never dead-letters. Dead letters are listed per sink with Retry and Discard.
6. **Outbound (SSRF) policy**, for webhook and syslog alike. RFC 1918 and `fc00::/7` are **allowed**: an on-prem SIEM lives there and only org admins configure sinks. **Refused:** loopback, link-local (`169.254.0.0/16`, `fe80::/10`, so cloud metadata), `0.0.0.0/8` and `::`, multicast, broadcast, and IPv4-mapped forms of any of these (dotted and hex). The check runs on every resolved address in a `lookup` hook **and** on literal IPs before connecting (Node skips `lookup` for a literal), so it holds at resolve and at connect, with no TOCTOU. Hosts are normalised first: decimal, octal and hex IPv4 (`2130706433`, `0177.0.0.1`, `0x7f.1`) and bracketed or zone-ID IPv6 resolve to their real address before the check (F2, F3). Loopback is allowed only on a test run (the `git-providers/host-env.ts` rule), never with `NODE_ENV=production`. Redirects are never followed; a 3xx is a failure. Each attempt has one deadline and reads at most 1 KiB of the response.
7. **TLS verification is never disabled** (F27): no `rejectUnauthorized: false`, no `checkServerIdentity` override, minimum TLS 1.2. An optional **CA PEM** applies to both kinds and *replaces* the default roots. Every PEM block is validated with `X509Certificate` on save. It is a public certificate, not a secret.
8. **Syslog** is RFC 5424 over TLS with RFC 5425 octet counting (UTF-8 byte length), SD-ID `atlas@32473`, the event JSON as the message. Acceptance = every frame written and the connection closed cleanly; RFC 5425 has no application acknowledgement, so a receiver that crashes after the TCP ack loses those events.
9. **Webhook**: `POST`, JSON array, `X-Atlas-Signature: t=<unix>,v1=<hex HMAC-SHA256(secret, t + "." + body)>`, HTTPS only. The secret is stored with `encrypt()` (`secret_enc`), never returned, logged or audited. **The URL carries no credentials (F4):** the schema refuses userinfo, and audit detail and logs record `origin + pathname` only, never the query. Atlas sends no custom auth header, so **Splunk HEC and Datadog cannot be targeted directly; they need a small relay** that adds their `Authorization` or API key. We make no direct claim for them.
10. **Backfill.** Create and update take an optional `backfill_from`; absent means from now. Present queues every audit row at or after it (`ON CONFLICT DO NOTHING`) in the same transaction, refused with 400 over the outbox cap. A disabled sink queues nothing; the same field fills the gap. `audit_log` is never pruned; delivered outbox rows are deleted.
11. **Outbox cap and dead letters (F8).** At 1,000,000 rows a sink is disabled, audited and org admins are notified (`log_sink.disabled`). The check runs after a failed delivery, so at maximum backoff it can overshoot by up to an hour of people-scale volume; accepted, no sweeper. Dead letters count toward the cap and stay until Retry or Discard. A disabled sink's rows wait until it is re-enabled or deleted.
12. **Health**: `off` (disabled), `failing` (`last_error_at` newer than `last_delivered_at`), `ok`, `new` (nothing delivered), plus `pending` and `dead`. **Test send** posts one synthetic `log_sink.test` event straight to the sink (not through the outbox), audited, without changing health.
13. **Delete race (F24).** A sink deleted between the trigger's `SELECT` and the FK check can fail one concurrent audit write. A microsecond window on an admin action; accepted.
14. **Egress (F26).** Sinks connect directly. Atlas has no server-side `HTTPS_PROXY` support, so the API host needs direct egress to the SIEM.
15. **PII (F28).** Exports and streams carry user emails and IP addresses (the CSV already did). Both exports are audited (`audit.export`, `transcript.export`); an org admin's run token cannot export. NDJSON is JSON-escaped; the CSV's existing formula neutralisation stays.
16. **Schemas.** `UpdateLogSinkSchema` is a union of a webhook-fields object and a syslog-fields object, so a body mixing kinds fails validation (F19); the service still refuses fields that do not match the stored sink's kind (400), and the DB CHECK is the backstop.

## Consequences and known limits

- Every audit write costs one extra indexed insert per enabled sink (at most 10).
- A dead receiver fills at most about 1M rows per sink (decision 11).
- Syslog delivery is only as durable as the receiver's TCP handling.
- Streaming is at-least-once; receivers must dedupe on `id` and tolerate the four ordering exceptions.
- Throughput is about 1,000 events/s per sink with a 100 ms receiver, far above audit volume.
- A sink on a private address is allowed by design; a compromised org admin can point Atlas at internal HTTPS and syslog hosts (not loopback, metadata or link-local).

## Rejected

- **Polling `audit_log` with a per-sink cursor.** A late commit is skipped for good: a cursor past id 11 never sees id 10 commit.
- **`LISTEN/NOTIFY` delivery.** Lost while no replica listens.
- **A library syslog client.** A dependency for about 60 lines.
- **Credentials or tokens in the webhook URL, and direct Splunk HEC / Datadog connectors.** Plain-text secrets in the API, audit and streams (F4); out of scope.
- **Disabling TLS verification for self-signed receivers.** The CA PEM covers that case.
