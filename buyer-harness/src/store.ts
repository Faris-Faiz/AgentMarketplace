import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { job, type Job } from "./contracts.js";
import { stableId } from "./transport.js";

export class Store {
  constructor(private db: Pool) {}

  async initialize() {
    await this.db.query(`
      CREATE TABLE IF NOT EXISTS buyer_harness_jobs (
        id text PRIMARY KEY,
        source text NOT NULL,
        payload jsonb NOT NULL,
        state text NOT NULL DEFAULT 'submitted',
        attempts integer NOT NULL DEFAULT 0,
        ready_at timestamptz NOT NULL DEFAULT now(),
        lease_until timestamptz,
        lease_token uuid,
        result jsonb
      );
      CREATE INDEX IF NOT EXISTS buyer_harness_ready_jobs
        ON buyer_harness_jobs (ready_at) WHERE state IN ('submitted', 'working');
      CREATE TABLE IF NOT EXISTS buyer_harness_steps (
        job_id text REFERENCES buyer_harness_jobs(id),
        name text,
        value jsonb NOT NULL,
        PRIMARY KEY (job_id, name)
      );
      CREATE TABLE IF NOT EXISTS buyer_harness_contexts (
        seller_agent_id text,
        negotiation_id text,
        context_id text NOT NULL,
        PRIMARY KEY (seller_agent_id, negotiation_id)
      );
    `);
  }

  async enqueue(source: string, dedupeKey: string, payload: Job) {
    const id = stableId(source, dedupeKey);
    const result = await this.db.query(
      `INSERT INTO buyer_harness_jobs (id, source, payload) VALUES ($1, $2, $3)
       ON CONFLICT (id) DO UPDATE SET id = EXCLUDED.id
       WHERE buyer_harness_jobs.payload = EXCLUDED.payload RETURNING id`,
      [id, source, JSON.stringify(payload)],
    );
    return result.rowCount ? id : null;
  }

  async claim() {
    const token = randomUUID();
    const result = await this.db.query(
      `UPDATE buyer_harness_jobs SET state = 'working', lease_token = $1,
         lease_until = now() + interval '90 seconds', attempts = attempts + 1
       WHERE id = (SELECT id FROM buyer_harness_jobs
         WHERE state IN ('submitted', 'working') AND ready_at <= now()
           AND (lease_until IS NULL OR lease_until < now())
         ORDER BY ready_at LIMIT 1 FOR UPDATE SKIP LOCKED)
       RETURNING id, payload, attempts`, [token],
    );
    const row = result.rows[0];
    return row ? { id: String(row.id), payload: job.parse(row.payload), attempts: Number(row.attempts), token } : undefined;
  }

  async task(id: string, source: string) {
    const result = await this.db.query(
      "SELECT state, result FROM buyer_harness_jobs WHERE id = $1 AND source = $2", [id, source],
    );
    return result.rows[0] as { state: string; result: unknown } | undefined;
  }

  async cancel(id: string, source: string) {
    const result = await this.db.query(
      `UPDATE buyer_harness_jobs SET state = 'canceled'
       WHERE id = $1 AND source = $2 AND state = 'submitted' AND attempts = 0`, [id, source],
    );
    return result.rowCount === 1;
  }

  async settle(id: string, token: string, state: string, result: unknown, delay = 0) {
    await this.db.query(
      `UPDATE buyer_harness_jobs SET state = $3, result = $4, lease_token = NULL, lease_until = NULL,
         ready_at = now() + make_interval(secs => $5)
       WHERE id = $1 AND lease_token = $2 AND lease_until > now()`,
      [id, token, state, JSON.stringify(result), delay],
    );
  }

  async renew(id: string, token: string) {
    const result = await this.db.query(
      `UPDATE buyer_harness_jobs SET lease_until = now() + interval '90 seconds'
       WHERE id = $1 AND lease_token = $2 AND lease_until > now()`, [id, token],
    );
    if (!result.rowCount) throw new Error("Buyer job lease lost");
  }

  async read<T>(id: string, name: string): Promise<T | undefined> {
    const result = await this.db.query(
      "SELECT value FROM buyer_harness_steps WHERE job_id = $1 AND name = $2", [id, name],
    );
    return result.rows[0]?.value;
  }

  async save(id: string, token: string, name: string, value: unknown) {
    const result = await this.db.query(
      `INSERT INTO buyer_harness_steps (job_id, name, value)
       SELECT id, $3, $4 FROM buyer_harness_jobs
       WHERE id = $1 AND lease_token = $2 AND lease_until > now()
       ON CONFLICT (job_id, name) DO NOTHING`,
      [id, token, name, JSON.stringify(value)],
    );
    if (!result.rowCount) throw new Error("Buyer job checkpoint rejected");
  }

  async context(seller: string, negotiation: string): Promise<string | undefined> {
    const result = await this.db.query(
      "SELECT context_id FROM buyer_harness_contexts WHERE seller_agent_id = $1 AND negotiation_id = $2",
      [seller, negotiation],
    );
    return result.rows[0]?.context_id;
  }

  async saveContext(seller: string, negotiation: string, context: string) {
    const result = await this.db.query(
      `INSERT INTO buyer_harness_contexts VALUES ($1, $2, $3)
       ON CONFLICT (seller_agent_id, negotiation_id) DO UPDATE SET context_id = EXCLUDED.context_id
       WHERE buyer_harness_contexts.context_id = EXCLUDED.context_id`, [seller, negotiation, context],
    );
    if (!result.rowCount) throw new Error("Seller changed negotiation context");
  }
}

export class Steps {
  constructor(private store: Store, private id: string, private token: string) {}

  key(name: string) { return stableId(this.id, name); }

  read<T>(name: string) { return this.store.read<T>(this.id, name); }

  save(name: string, value: unknown) { return this.store.save(this.id, this.token, name, value); }

  async run<T>(name: string, work: (key: string) => Promise<T>): Promise<T> {
    await this.store.renew(this.id, this.token);
    const saved = await this.read<T>(name);
    if (saved !== undefined) return saved;
    const value = await work(this.key(name));
    await this.save(name, value);
    return value;
  }
}
