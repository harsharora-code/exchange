// Shared by Next.js and WebSocket delivery; preserve the existing auth database.
import { DatabaseSync } from "node:sqlite";
import { getRedis, closeRedis } from "@repo/redis/client";
import { redisKey } from "@repo/redis/streams";
import { existsSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import {
  createHash,
  randomBytes,
  randomUUID,
  scrypt,
  timingSafeEqual,
} from "node:crypto";

export type User = {
  id: string;
  email: string;
  name: string;
  createdAt: string;
};
type UserRow = User & { password: string };
export const SESSION_COOKIE = "cex_session";
let database: DatabaseSync | undefined;
export async function closeAuthStore() {
  database?.close();
  database = undefined;
  await closeRedis();
}
function db() {
  if (database) return database;
  const path = process.env.AUTH_DB_PATH ?? defaultAuthPath();
  mkdirSync(dirname(path), { recursive: true });
  database = new DatabaseSync(path);
  database.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL, password TEXT NOT NULL, createdAt TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, userId TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, expiresAt INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS attempts (key TEXT PRIMARY KEY, count INTEGER NOT NULL, expiresAt INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS session_user ON sessions(userId);`);
  return database;
}
function defaultAuthPath() {
  let directory = process.cwd();
  while (!existsSync(resolve(directory, "turbo.json"))) {
    const parent = dirname(directory);
    if (parent === directory)
      throw new Error("Set AUTH_DB_PATH when running outside the monorepo.");
    directory = parent;
  }
  // Preserve existing accounts regardless of the directory used to launch Next.js.
  return resolve(directory, "apps", "web", ".data", "auth.sqlite");
}
const digest = (value: string) =>
  createHash("sha256").update(value).digest("hex");
function derive(password: string, salt: string) {
  return new Promise<Buffer>((resolve, reject) =>
    scrypt(
      password,
      salt,
      64,
      { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 },
      (error, key) => (error ? reject(error) : resolve(key)),
    ),
  );
}
async function hashPassword(password: string) {
  const salt = randomBytes(16).toString("hex");
  return `${salt}:${(await derive(password, salt)).toString("hex")}`;
}
async function verifyPassword(password: string, stored: string) {
  const [salt, hash] = stored.split(":");
  const actual = await derive(password, salt!);
  const expected = Buffer.from(hash!, "hex");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}
export async function createUser(
  email: string,
  password: string,
  name: string,
): Promise<User> {
  const user = {
    id: randomUUID(),
    email,
    name,
    createdAt: new Date().toISOString(),
  };
  const hashed = await hashPassword(password);
  try {
    db()
      .prepare("INSERT INTO users VALUES (?, ?, ?, ?, ?)")
      .run(user.id, email, name, hashed, user.createdAt);
  } catch (error) {
    if (String(error).includes("UNIQUE"))
      throw new Error("An account with this email already exists.");
    throw error;
  }
  return user;
}
export async function authenticate(
  email: string,
  password: string,
): Promise<User | null> {
  const user = db()
    .prepare("SELECT * FROM users WHERE email = ?")
    .get(email) as UserRow | undefined;
  // Perform the same expensive work for unknown addresses.
  const stored = user?.password ?? `${"0".repeat(32)}:${"0".repeat(128)}`;
  if (!(await verifyPassword(password, stored)) || !user) return null;
  const { password: _password, ...safe } = user;
  return safe;
}
export const sessionKey = (token: string) =>
  redisKey(`session:${digest(token)}`);
export async function createSession(userId: string) {
  const token = randomBytes(32).toString("hex");
  const expiresAt = Date.now() + 7 * 86400_000;
  if (!db().prepare("SELECT id FROM users WHERE id=?").get(userId))
    throw new Error("Unknown session user");
  await (
    await getRedis()
  ).set(sessionKey(token), JSON.stringify({ userId, expiresAt }), {
    PX: 7 * 86400_000,
  });
  return { token, expiresAt };
}
export async function sessionUser(token?: string): Promise<User | null> {
  if (!token || !/^[a-f0-9]{64}$/.test(token)) return null;
  const raw = await (await getRedis()).get(sessionKey(token));
  if (!raw) return null;
  let session: { userId: string; expiresAt: number };
  try {
    session = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!session.userId || session.expiresAt <= Date.now()) return null;
  const row = db()
    .prepare("SELECT id,email,name,createdAt FROM users WHERE id=?")
    .get(session.userId) as User | undefined;
  // SQLite rows have a null prototype; RSC props require ordinary objects.
  return row ? { ...row } : null;
}
export async function deleteSession(token: string) {
  await (await getRedis()).del(sessionKey(token));
  db().prepare("DELETE FROM sessions WHERE token=?").run(digest(token));
}
export function updateName(userId: string, name: string) {
  db().prepare("UPDATE users SET name=? WHERE id=?").run(name, userId);
}
export function rateLimit(key: string, limit = 10) {
  const now = Date.now();
  db().prepare("DELETE FROM attempts WHERE expiresAt < ?").run(now);
  db()
    .prepare(
      "INSERT INTO attempts VALUES (?, 1, ?) ON CONFLICT(key) DO UPDATE SET count=count+1",
    )
    .run(digest(key), now + 15 * 60_000);
  return (
    (
      db()
        .prepare("SELECT count FROM attempts WHERE key=?")
        .get(digest(key)) as { count: number }
    ).count <= limit
  );
}
