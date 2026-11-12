import type { Knex } from 'knex';

// Wave 8 — audit log streaming (ADR 0045). An AFTER INSERT trigger on
// `audit_log` queues one outbox row per enabled sink inside the writer's
// transaction, so a committed audit row always has its rows and a rolled-back
// one has none. Every replica drains the outbox under a per-sink advisory lock.
//
// The trigger writes only to `log_sink_outbox`, which has no trigger, so it
// cannot recurse; the sink service's own `log_sink.*` rows are queued like any
// other audit row. With no enabled sink the INSERT … SELECT reads an empty (at
// most 10-row) table and inserts nothing. The only way it fails an audit write
// is a sink deleted between its SELECT and the FK check (F24, accepted).
//
// Dead letters stay in the outbox (`dead_at` set), so a per-sink count(*) on
// the PK counts them toward the 1M cap (F8). `audit_log` is append-only and
// never pruned, so the plain FK to it never blocks anything.
export async function up(knex: Knex): Promise<void> {
    await knex.raw(`
        CREATE TABLE log_sinks (
            id text PRIMARY KEY,
            name text NOT NULL,
            kind text NOT NULL CONSTRAINT log_sinks_kind_check CHECK (kind IN ('webhook', 'syslog')),
            url text,
            host text,
            port integer,
            ca_pem text,
            secret_enc text,
            enabled boolean NOT NULL DEFAULT true,
            last_delivered_at timestamptz,
            last_error text,
            last_error_at timestamptz,
            created_by text REFERENCES users(id) ON DELETE SET NULL,
            created_at timestamptz NOT NULL DEFAULT now(),
            updated_at timestamptz NOT NULL DEFAULT now(),
            CONSTRAINT log_sinks_target_check CHECK (
                (kind = 'webhook' AND url IS NOT NULL AND secret_enc IS NOT NULL AND host IS NULL)
             OR (kind = 'syslog' AND host IS NOT NULL AND port IS NOT NULL AND url IS NULL AND secret_enc IS NULL))
        );
        CREATE TABLE log_sink_outbox (
            sink_id text NOT NULL REFERENCES log_sinks(id) ON DELETE CASCADE,
            audit_id bigint NOT NULL REFERENCES audit_log(id),
            attempts integer NOT NULL DEFAULT 0,
            rejections integer NOT NULL DEFAULT 0,
            next_attempt_at timestamptz NOT NULL DEFAULT now(),
            last_error text,
            dead_at timestamptz,
            PRIMARY KEY (sink_id, audit_id)
        );
        CREATE INDEX idx_log_sink_outbox_dead ON log_sink_outbox (sink_id) WHERE dead_at IS NOT NULL;
        -- The drain's head and batch reads (sink_id = $1 AND dead_at IS NULL
        -- ORDER BY audit_id LIMIT n): without it the PK scan walks every dead
        -- letter below the head on each 5 s tick. next_attempt_at is checked on
        -- the head row only, so it needs no index.
        CREATE INDEX idx_log_sink_outbox_live ON log_sink_outbox (sink_id, audit_id) WHERE dead_at IS NULL;
        -- Every FK has a leading index (hot-path-indexes.test.ts). audit_log is
        -- never deleted from, so this one only keeps that gate honest.
        CREATE INDEX idx_log_sink_outbox_audit_id ON log_sink_outbox (audit_id);
        CREATE INDEX idx_log_sinks_created_by ON log_sinks (created_by) WHERE created_by IS NOT NULL;
        CREATE FUNCTION log_sink_enqueue() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
            INSERT INTO log_sink_outbox (sink_id, audit_id) SELECT id, NEW.id FROM log_sinks WHERE enabled;
            RETURN NULL;
        END $$;
        CREATE TRIGGER audit_log_to_sinks AFTER INSERT ON audit_log FOR EACH ROW EXECUTE FUNCTION log_sink_enqueue();
    `);
}

export async function down(knex: Knex): Promise<void> {
    await knex.raw(`
        DROP TRIGGER audit_log_to_sinks ON audit_log;
        DROP FUNCTION log_sink_enqueue();
        DROP TABLE log_sink_outbox;
        DROP TABLE log_sinks;
    `);
}
