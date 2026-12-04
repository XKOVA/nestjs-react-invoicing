import pg from 'pg';
import { cleanupExpiredRecords } from './lib/cleanup-records.mjs';
if (!process.env.DATABASE_URL)
  throw new Error('Set DATABASE_URL for your local starter database');
const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  max: 1,
});
try {
  console.log(JSON.stringify(await cleanupExpiredRecords(pool)));
} finally {
  await pool.end();
}
