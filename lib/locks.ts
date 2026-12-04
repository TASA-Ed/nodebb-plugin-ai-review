import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { Lease, SlotResult } from "./types.js";
import { db, nconf } from "./host.js";

const PREFIX = "ai-review:lease:";
const DEFAULT_LEASE_MS = 30_000;
const MONGO_COLLECTION = "ai_review_leases";

interface LockBackend {
  acquire(key: string, owner: string, leaseMs: number): Promise<boolean>;
  renew(key: string, owner: string, leaseMs: number): Promise<boolean>;
  release(key: string, owner: string): Promise<void>;
}

let pgTableReady: Promise<unknown> | undefined;

async function ensurePgTable(): Promise<void> {
  pgTableReady ??= db.client
    .query(
      "CREATE TABLE IF NOT EXISTS ai_review_leases (key TEXT PRIMARY KEY, owner TEXT NOT NULL, expires TIMESTAMPTZ NOT NULL)"
    )
    .catch((error) => {
      pgTableReady = undefined;
      throw error;
    });
  await pgTableReady;
}

const BACKENDS: Record<string, LockBackend> = {
  redis: {
    async acquire(key, owner, leaseMs) {
      return (await db.client.set(key, owner, { NX: true, PX: leaseMs })) === "OK";
    },
    async renew(key, owner, leaseMs) {
      const res = await db.client.eval(
        'if redis.call("GET", KEYS[1]) == ARGV[1] then return redis.call("PEXPIRE", KEYS[1], ARGV[2]) else return 0 end',
        { keys: [key], arguments: [owner, String(leaseMs)] }
      );
      return Number(res) === 1;
    },
    async release(key, owner) {
      await db.client.eval(
        'if redis.call("GET", KEYS[1]) == ARGV[1] then return redis.call("DEL", KEYS[1]) else return 0 end',
        { keys: [key], arguments: [owner] }
      );
    }
  },
  mongo: {
    async acquire(key, owner, leaseMs) {
      try {
        // _id is always unique, unlike NodeBB's non-unique objects._key index.
        const res = await db.client
          .collection(MONGO_COLLECTION)
          .updateOne(
            { _id: key, expires: { $lte: new Date() } },
            { $set: { owner, expires: new Date(Date.now() + leaseMs) } },
            { upsert: true }
          );
        return Boolean(res.modifiedCount || res.upsertedCount);
      } catch (error) {
        if (typeof error === "object" && error !== null && "code" in error && error.code === 11000)
          return false;
        throw error;
      }
    },
    async renew(key, owner, leaseMs) {
      const res = await db.client
        .collection(MONGO_COLLECTION)
        .updateOne(
          { _id: key, owner, expires: { $gt: new Date() } },
          { $set: { expires: new Date(Date.now() + leaseMs) } }
        );
      return res.matchedCount === 1;
    },
    async release(key, owner) {
      await db.client.collection(MONGO_COLLECTION).deleteOne({ _id: key, owner });
    }
  },
  postgres: {
    async acquire(key, owner, leaseMs) {
      await ensurePgTable();
      const res = await db.client.query(
        `INSERT INTO ai_review_leases (key, owner, expires)
         VALUES ($1, $2, clock_timestamp() + $3 * interval '1 millisecond')
         ON CONFLICT (key) DO UPDATE SET owner = EXCLUDED.owner, expires = EXCLUDED.expires
         WHERE ai_review_leases.expires <= clock_timestamp() RETURNING owner`,
        [key, owner, leaseMs]
      );
      return res.rowCount === 1;
    },
    async renew(key, owner, leaseMs) {
      const res = await db.client.query(
        `UPDATE ai_review_leases SET expires = clock_timestamp() + $3 * interval '1 millisecond'
         WHERE key = $1 AND owner = $2 AND expires > clock_timestamp() RETURNING owner`,
        [key, owner, leaseMs]
      );
      return res.rowCount === 1;
    },
    async release(key, owner) {
      await db.client.query("DELETE FROM ai_review_leases WHERE key = $1 AND owner = $2", [
        key,
        owner
      ]);
    }
  }
};

function backend(): LockBackend {
  const impl = BACKENDS[String(nconf.get("database"))];
  if (!impl) throw new Error("Unsupported AI review lock database");
  return impl;
}

async function runWithLease<T>(
  impl: LockBackend,
  key: string,
  owner: string,
  leaseMs: number,
  fn: (lease: Lease) => Promise<T>
): Promise<T> {
  let lost = false;
  let renewing: Promise<void> | undefined;

  async function assertOwned(): Promise<void> {
    if (!lost) {
      renewing ||= impl
        .renew(key, owner, leaseMs)
        .then((owned) => {
          lost ||= !owned;
        })
        .catch(() => {
          lost = true;
        })
        .finally(() => {
          renewing = undefined;
        });
      await renewing;
    }
    if (lost) throw new Error("AI review lease ownership lost");
  }

  const heartbeat = setInterval(
    () => {
      assertOwned().catch(() => {});
    },
    Math.max(250, Math.floor(leaseMs / 3))
  );
  heartbeat.unref();

  try {
    const value = await fn({ assertOwned });
    await assertOwned();
    return value;
  } finally {
    clearInterval(heartbeat);
    await renewing;
    await impl.release(key, owner);
  }
}

export async function withLock<T>(
  name: string,
  fn: (lease: Lease) => Promise<T>,
  { leaseMs = DEFAULT_LEASE_MS } = {}
): Promise<T> {
  const impl = backend();
  const key = PREFIX + name;
  const ttl = Math.max(1000, leaseMs);
  const owner = randomUUID();
  while (!(await impl.acquire(key, owner, ttl))) {
    await delay(20 + Math.floor(Math.random() * 30));
  }
  return await runWithLease(impl, key, owner, ttl, fn);
}

export async function withSlot<T>(
  max: number,
  fn: (lease: Lease) => Promise<T>,
  { leaseMs = DEFAULT_LEASE_MS } = {}
): Promise<SlotResult<T>> {
  const limit = Math.floor(Number(max));
  if (!(limit > 0)) return { acquired: false };
  const impl = backend();
  const ttl = Math.max(1000, leaseMs);
  const owner = randomUUID();
  for (let slot = 0; slot < limit; slot += 1) {
    const key = `${PREFIX}provider:${slot}`;
    if (await impl.acquire(key, owner, ttl)) {
      return { acquired: true, value: await runWithLease(impl, key, owner, ttl, fn) };
    }
  }
  return { acquired: false };
}
