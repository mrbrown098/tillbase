import Database from "better-sqlite3";
import type { Database as Db } from "better-sqlite3";
import { migrate } from "./migrations.js";

/**
 * Open (and migrate) a Tillbase database. Pass a file path for a real shop,
 * or ":memory:" (the default) for tests.
 */
export function openDatabase(path = ":memory:"): Db {
  const db = new Database(path);
  db.pragma("foreign_keys = ON");
  if (path !== ":memory:") {
    // WAL keeps a half-written sale from ever being visible after a crash. synchronous=FULL makes SQLite
    // wait for the disk to confirm each commit, so a sale the cashier saw finish survives a power cut.
    db.pragma("journal_mode = WAL");
    db.pragma("synchronous = FULL");
  }
  migrate(db);
  return db;
}

export type { Db };
