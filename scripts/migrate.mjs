import console from 'node:console';
import { readdir, readFile } from 'node:fs/promises';
import process from 'node:process';
import { URL } from 'node:url';
import { Client } from 'pg';

const directory = new URL('../migrations/', import.meta.url);

async function migrate() {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error('DATABASE_URL is not configured');

  const files = (await readdir(directory)).filter((file) => /^\d+_[\w-]+\.sql$/.test(file)).sort();
  if (!files.length) throw new Error('No SQL migrations found');

  const client = new Client({ connectionString, connectionTimeoutMillis: 10_000 });
  try {
    await client.connect();
    await client.query('BEGIN');
    await client.query("SET LOCAL lock_timeout = '30s'");
    await client.query("SELECT pg_advisory_xact_lock(hashtext('shopping-list:migrations'))");
    await client.query('CREATE TABLE IF NOT EXISTS app_schema_migrations (filename text PRIMARY KEY)');
    const { rows } = await client.query('SELECT filename FROM app_schema_migrations');
    const applied = new Set(rows.map(({ filename }) => filename));

    for (const file of files) {
      if (applied.has(file)) continue;
      console.log(`Applying ${file}`);
      const sql = await readFile(new URL(file, directory), 'utf8');
      const transaction = /^\s*BEGIN;([\s\S]+)COMMIT;\s*$/i.exec(sql);
      await client.query(transaction ? transaction[1] : sql);
      await client.query('INSERT INTO app_schema_migrations (filename) VALUES ($1)', [file]);
    }
    await client.query('COMMIT');
    console.log('Database migrations complete');
  } finally {
    await client.end();
  }
}

try {
  await migrate();
} catch (error) {
  console.error('Database migration failed:', error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
