/**
 * An in-memory Postgres with the real migrations applied, for testing
 * triggers and row-level security. Supabase's own pieces (auth, storage,
 * roles) are stubbed just enough for the migrations to run.
 */
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'

const DIR = join(__dirname, '../supabase/migrations')

const SUPABASE_STUB = `
  create role anon; create role authenticated; create role service_role;
  create schema auth; create schema storage;
  grant usage on schema public, auth, storage to anon, authenticated;
  create table auth.users (id uuid primary key, email text);
  create function auth.uid() returns uuid language sql stable as
    $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  create table storage.buckets (id text primary key, name text, public boolean);
  create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text);
  alter table storage.objects enable row level security;
  create function storage.foldername(name text) returns text[] language sql immutable as
    $$ select (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1] $$;
  grant all on storage.objects to authenticated;
  alter default privileges in schema public grant all on tables to anon, authenticated;
  alter default privileges in schema public grant execute on functions to anon, authenticated;
`

/** Migrations up to (not including) `before`, or all of them. */
export async function testDb(before?: string) {
  const pg = new PGlite()
  await pg.exec(SUPABASE_STUB)
  const files = readdirSync(DIR).filter((f) => f.endsWith('.sql')).sort()
  for (const f of files.filter((f) => !before || f < before)) await pg.exec(readFileSync(join(DIR, f), 'utf8'))
  return {
    pg,
    migrateFrom: async (from: string) => {
      for (const f of files.filter((f) => f >= from)) await pg.exec(readFileSync(join(DIR, f), 'utf8'))
    },
    addUser: async (id: string, email: string) => {
      await pg.query('insert into auth.users (id, email) values ($1, $2)', [id, email])
    },
    /** Run one statement as a signed-in user, under row-level security. */
    as: async <T = Record<string, unknown>>(user: string, sql: string, params: unknown[] = []): Promise<T[]> =>
      pg.transaction(async (tx) => {
        await tx.query(`select set_config('request.jwt.claim.sub', $1, true)`, [user])
        await tx.exec('set local role authenticated')
        return (await tx.query<T>(sql, params)).rows
      }),
  }
}
