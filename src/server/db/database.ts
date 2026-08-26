import Database from "better-sqlite3";
import { drizzle, type BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import * as schema from "./schema.js";

export type AppDatabase = BetterSQLite3Database<typeof schema> & {
  $client: Database.Database;
};

export const DEFAULT_DATABASE_PATH = resolve(process.cwd(), "data/feature-flags.sqlite");

export function databasePath(): string {
  return process.env.FEATURE_FLAG_DB_PATH ?? process.env.DATABASE_PATH ?? DEFAULT_DATABASE_PATH;
}

export function createDatabase(path = databasePath()): AppDatabase {
  if (path !== ":memory:") mkdirSync(dirname(resolve(path)), { recursive: true });
  const client = new Database(path);
  client.pragma("foreign_keys = ON");
  client.pragma("journal_mode = WAL");
  client.pragma("busy_timeout = 5000");
  return drizzle(client, { schema }) as AppDatabase;
}

let singleton: AppDatabase | undefined;

export function getDatabase(): AppDatabase {
  singleton ??= createDatabase();
  return singleton;
}

export function closeDatabase(database = singleton): void {
  if (database?.$client.open) database.$client.close();
  if (database === singleton) singleton = undefined;
}
