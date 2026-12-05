// SPDX-License-Identifier: AGPL-3.0-only
import { readdirSync } from 'node:fs';
import { join } from 'node:path';

import { DataSource } from 'typeorm';
import { inject } from 'vitest';

import { buildDataSourceOptions } from '../../src/db/data-source';

/** Anything TypeORM accepts in `entities` or `migrations`. */
type Class = abstract new (...args: never[]) => unknown;

const SRC_DIR = join(__dirname, '..', '..', 'src');
const MAX_DEADLOCK_RETRIES = 3;

function isPostgresDeadlock(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const value = error as { code?: unknown; driverError?: unknown };
  if (value.code === '40P01') return true;
  if (typeof value.driverError !== 'object' || value.driverError === null) return false;
  return (value.driverError as { code?: unknown }).code === '40P01';
}

/**
 * A worker can finish a transaction while a test starts a TRUNCATE. PostgreSQL aborts the
 * deadlocked statement atomically; retrying the reset lets the worker release its locks first.
 */
export async function truncateWithRetry(ds: DataSource, statement: string): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await ds.query(statement);
      return;
    } catch (error) {
      if (!isPostgresDeadlock(error) || attempt >= MAX_DEADLOCK_RETRIES) throw error;
      await new Promise<void>((resolve) => setTimeout(resolve, 25 * (attempt + 1)));
    }
  }
}

/**
 * Loads the classes exported by files under `dir` whose name matches `pattern`.
 *
 * Files are imported through Vitest's own module graph on purpose. TypeORM's file-pattern
 * loader uses plain `require`, which would compile decorators wrongly (or not at all) and
 * create a second copy of every entity class, so `getRepository(Bot)` would not find the
 * metadata registered for the `Bot` a test imported.
 */
export async function loadClasses(dir: string, pattern: RegExp): Promise<Class[]> {
  const files = readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter((file) => pattern.test(file))
    .sort();
  const classes: Class[] = [];
  for (const file of files) {
    const exported: unknown = await import(/* @vite-ignore */ join(dir, file));
    for (const value of Object.values(exported as Record<string, unknown>)) {
      if (typeof value === 'function') classes.push(value as Class);
    }
  }
  return classes;
}

/** Every migration in `src/db/migrations`, in file-name order. */
export function loadMigrations(): Promise<Class[]> {
  return loadClasses(join(SRC_DIR, 'db', 'migrations'), /\.ts$/);
}

/** Every `*.entity.ts` under `src`. */
export function loadEntities(): Promise<Class[]> {
  return loadClasses(SRC_DIR, /\.entity\.ts$/);
}

/** Data source options for the test database at `url`: the app's options, minus file-pattern loading. */
export function testDataSourceOptions(
  url: string,
  classes: { entities: Class[]; migrations: Class[] },
) {
  return {
    ...buildDataSourceOptions({ url, listenUrl: url, ssl: false, sslCa: null }),
    ...classes,
  };
}

let pending: Promise<DataSource> | undefined;

async function open(): Promise<DataSource> {
  // The global setup already ran the migrations. They are loaded (never run) here so the
  // readiness check can tell whether any is pending.
  const options = testDataSourceOptions(inject('databaseUrl'), {
    entities: await loadEntities(),
    migrations: await loadMigrations(),
  });
  return new DataSource(options).initialize();
}

/**
 * The migrated test database. One connection pool per Vitest worker, shared by every test
 * the worker runs. If a test file destroyed it, the next call opens a fresh one.
 */
export async function getTestDataSource(): Promise<DataSource> {
  if (pending !== undefined) {
    const ds = await pending.catch(() => undefined);
    if (ds?.isInitialized === true) return ds;
  }
  pending = open();
  return pending;
}

/**
 * Empties every table in `public` except the bookkeeping tables (`migrations`, and
 * `typeorm_metadata`, which records generated column expressions), plus `pgboss.job` when
 * pg-boss has created it, and restarts identities. Call it from `beforeEach` for tests that
 * write.
 */
export async function resetDatabase(ds: DataSource): Promise<void> {
  // Raw SQL: TypeORM has no "truncate everything" and the table list comes from the catalog.
  const tables = await ds.query<{ schema: string; name: string }[]>(
    `SELECT schemaname AS schema, tablename AS name
       FROM pg_tables
      WHERE (schemaname = 'public' AND tablename NOT IN ('migrations', 'typeorm_metadata'))
         OR (schemaname = 'pgboss' AND tablename = 'job')`,
  );
  if (tables.length === 0) return;
  const list = tables
    .map((t) => `${ds.driver.escape(t.schema)}.${ds.driver.escape(t.name)}`)
    .join(', ');
  await truncateWithRetry(ds, `TRUNCATE TABLE ${list} RESTART IDENTITY CASCADE`);
}
