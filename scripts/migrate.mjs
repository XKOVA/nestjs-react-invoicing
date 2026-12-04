import pg from 'pg';
import { readFile } from 'node:fs/promises';

if (!process.env.DATABASE_URL)
  throw new Error('Set DATABASE_URL for your local starter database');
const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  max: 2,
  connectionTimeoutMillis: 5000,
});
const client = await pool.connect();
try {
  await client.query('BEGIN');
  await client.query(
    "SELECT pg_advisory_xact_lock(hashtextextended('invoicing:migrations', 0))",
  );
  await client.query(
    'CREATE TABLE IF NOT EXISTS schema_migrations(version text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())',
  );
  for (const [version, file] of [
    ['001', '001-foundation.sql'],
    ['002', '002-sandbox-invoices.sql'],
    ['003', '003-webhook-receipts.sql'],
  ]) {
    if (
      !(
        await client.query('SELECT 1 FROM schema_migrations WHERE version=$1', [
          version,
        ])
      ).rowCount
    ) {
      await client.query(
        await readFile(
          new URL(`../migrations/${file}`, import.meta.url),
          'utf8',
        ),
      );
      await client.query('INSERT INTO schema_migrations(version) VALUES($1)', [
        version,
      ]);
    }
  }
  await client.query('COMMIT');
  console.log('Migrations applied.');
} catch (error) {
  await client.query('ROLLBACK');
  throw error;
} finally {
  client.release();
  await pool.end();
}
