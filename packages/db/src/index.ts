import { neon } from '@neondatabase/serverless';
import { drizzle } from 'drizzle-orm/neon-http';
import * as schema from './schema';

// Safely defaults to a passwordless local socket/host URI so builds/tests pass without embedded credentials
const connectionString = process.env.DATABASE_URL || 'postgresql://localhost:5432/neondb';

export const sql = neon(connectionString);
export const db = drizzle(sql as any, { schema });

export * from './schema';
