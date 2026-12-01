"use strict";
/* Base de dados persistente com suporte a SQLite nativo (node:sqlite) e fallback JSON.
 * - Mantém todas as coleções sincronizadas em db.sqlite (quando disponível no Node >= 22.5)
 *   e gera cópia JSON atómica + backups diários + callback onSave (usado pelo Cloudflare R2).
 * - Importa automaticamente db.json existente para db.sqlite no arranque.
 */
const fs = require("fs");
const path = require("path");

let DatabaseSync = null;
try {
  ({ DatabaseSync } = require("node:sqlite"));
} catch (_) {
  DatabaseSync = null;
}

const EMPTY = () => ({
  version: 2,
  restaurants: [],
  users: [],
  sessions: {},
  adminSessions: {},
  resetTokens: {},
  tables: [],
  orders: [],
  waiterCalls: [],
  analytics: {} // restaurantId -> dishId -> YYYY-MM-DD -> {views,ms,favs,taps}
});

function normalizeData(raw) {
  const d = Object.assign(EMPTY(), raw || {});
  if (!Array.isArray(d.restaurants)) d.restaurants = [];
  if (!Array.isArray(d.users)) d.users = [];
  if (!d.sessions || typeof d.sessions !== "object") d.sessions = {};
  if (!d.adminSessions || typeof d.adminSessions !== "object") d.adminSessions = {};
  if (!d.resetTokens || typeof d.resetTokens !== "object") d.resetTokens = {};
  if (!Array.isArray(d.tables)) d.tables = [];
  if (!Array.isArray(d.orders)) d.orders = [];
  if (!Array.isArray(d.waiterCalls)) d.waiterCalls = [];
  if (!d.analytics || typeof d.analytics !== "object") d.analytics = {};

  for (const r of d.restaurants) {
    if (!r.plan) r.plan = "free";
    if (r.active === undefined) r.active = true;
    if (!r.maxDishes) r.maxDishes = 300;
  }
  for (const u of d.users) {
    if (u.active === undefined) u.active = true;
    if (!u.name) u.name = "";
    if (!u.role) u.role = "dono";
  }
  return d;
}

class DB {
  constructor(file, backupDir, opts = {}) {
    this.file = file;
    this.sqliteFile = path.join(path.dirname(file), "db.sqlite");
    this.backupDir = backupDir;
    this.timer = null;
    this.lastBackupDay = null;
    this.onSave = opts.onSave || null;
    this.sqlite = null;
    this.driver = "json";

    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.mkdirSync(backupDir, { recursive: true });

    const wantsSqlite = (opts.driver || process.env.DB_DRIVER || "sqlite") !== "json";
    if (wantsSqlite && DatabaseSync) {
      try {
        this.sqlite = new DatabaseSync(this.sqliteFile);
        this.initSchema();
        this.driver = "sqlite";
      } catch (err) {
        console.warn("[db] SQLite indisponível, usando fallback JSON:", err.message);
        this.sqlite = null;
        this.driver = "json";
      }
    }

    this.data = this.load();
  }

  initSchema() {
    this.sqlite.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      CREATE TABLE IF NOT EXISTS meta (
        k TEXT PRIMARY KEY,
        v TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS restaurants (
        id TEXT PRIMARY KEY,
        slug TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        plan TEXT NOT NULL DEFAULT 'free',
        active INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL,
        settings_json TEXT NOT NULL,
        menu_json TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        restaurant_id TEXT NOT NULL,
        email TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL DEFAULT '',
        pass_hash TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'dono',
        active INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS sessions (
        token_key TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        exp INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS admin_sessions (
        token_key TEXT PRIMARY KEY,
        email TEXT NOT NULL,
        exp INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS reset_tokens (
        token_key TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        exp INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS tables_list (
        id TEXT PRIMARY KEY,
        restaurant_id TEXT NOT NULL,
        number TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS orders (
        id TEXT PRIMARY KEY,
        restaurant_id TEXT NOT NULL,
        code TEXT NOT NULL,
        mesa TEXT NOT NULL DEFAULT '',
        name TEXT NOT NULL DEFAULT '',
        note TEXT NOT NULL DEFAULT '',
        session_id TEXT NOT NULL,
        items_json TEXT NOT NULL,
        total INTEGER NOT NULL,
        status TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS waiter_calls (
        id TEXT PRIMARY KEY,
        restaurant_id TEXT NOT NULL,
        mesa TEXT NOT NULL,
        note TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS analytics (
        restaurant_id TEXT NOT NULL,
        dish_id TEXT NOT NULL,
        day TEXT NOT NULL,
        views INTEGER NOT NULL DEFAULT 0,
        ms INTEGER NOT NULL DEFAULT 0,
        favs INTEGER NOT NULL DEFAULT 0,
        taps INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (restaurant_id, dish_id, day)
      );
      CREATE INDEX IF NOT EXISTS idx_orders_rest ON orders(restaurant_id, created_at);
      CREATE INDEX IF NOT EXISTS idx_calls_rest ON waiter_calls(restaurant_id, created_at);
      CREATE INDEX IF NOT EXISTS idx_tables_rest ON tables_list(restaurant_id);
      CREATE INDEX IF NOT EXISTS idx_users_rest ON users(restaurant_id);
    `);
  }

  readJsonFile() {
    try {
      const raw = fs.readFileSync(this.file, "utf8");
      return normalizeData(JSON.parse(raw));
    } catch (err) {
      if (err.code !== "ENOENT") {
        const broken = `${this.file}.corrompido-${Date.now()}`;
        try { fs.copyFileSync(this.file, broken); } catch (_) {}
        console.error(`[db] Não foi possível ler ${this.file} (${err.message}). Cópia em ${broken}`);
      }
      return null;
    }
  }

  loadFromSqlite() {
    const versionRow = this.sqlite.prepare("SELECT v FROM meta WHERE k = 'version'").get();
    const restCount = this.sqlite.prepare("SELECT COUNT(*) AS c FROM restaurants").get().c;
    const sessCount = this.sqlite.prepare("SELECT COUNT(*) AS c FROM sessions").get().c;
    if (!versionRow && restCount === 0 && sessCount === 0) return null;

    const d = EMPTY();
    d.version = Number(versionRow?.v || 2);

    for (const r of this.sqlite.prepare("SELECT * FROM restaurants").all()) {
      d.restaurants.push({
        id: r.id,
        slug: r.slug,
        name: r.name,
        plan: r.plan || "free",
        active: r.active !== 0,
        createdAt: r.created_at,
        settings: JSON.parse(r.settings_json),
        menu: JSON.parse(r.menu_json)
      });
    }
    for (const u of this.sqlite.prepare("SELECT * FROM users").all()) {
      d.users.push({
        id: u.id,
        restaurantId: u.restaurant_id,
        email: u.email,
        name: u.name || "",
        passHash: u.pass_hash,
        role: u.role || "dono",
        active: u.active !== 0,
        createdAt: u.created_at
      });
    }
    for (const s of this.sqlite.prepare("SELECT * FROM sessions").all()) {
      d.sessions[s.token_key] = { userId: s.user_id, exp: s.exp };
    }
    for (const s of this.sqlite.prepare("SELECT * FROM admin_sessions").all()) {
      d.adminSessions[s.token_key] = { email: s.email, exp: s.exp };
    }
    for (const pr of this.sqlite.prepare("SELECT * FROM reset_tokens").all()) {
      d.resetTokens[pr.token_key] = { userId: pr.user_id, exp: pr.exp };
    }
    for (const t of this.sqlite.prepare("SELECT * FROM tables_list").all()) {
      d.tables.push({ id: t.id, restaurantId: t.restaurant_id, number: t.number });
    }
    for (const o of this.sqlite.prepare("SELECT * FROM orders").all()) {
      d.orders.push({
        id: o.id,
        restaurantId: o.restaurant_id,
        code: o.code,
        mesa: o.mesa,
        name: o.name,
        note: o.note,
        sessionId: o.session_id,
        items: JSON.parse(o.items_json),
        total: o.total,
        status: o.status,
        createdAt: o.created_at,
        updatedAt: o.updated_at
      });
    }
    for (const c of this.sqlite.prepare("SELECT * FROM waiter_calls").all()) {
      d.waiterCalls.push({
        id: c.id,
        restaurantId: c.restaurant_id,
        mesa: c.mesa,
        note: c.note,
        status: c.status,
        createdAt: c.created_at,
        updatedAt: c.updated_at
      });
    }
    for (const a of this.sqlite.prepare("SELECT * FROM analytics").all()) {
      const byRest = (d.analytics[a.restaurant_id] ||= {});
      const byDish = (byRest[a.dish_id] ||= {});
      byDish[a.day] = { views: a.views, ms: a.ms, favs: a.favs, taps: a.taps };
    }
    return normalizeData(d);
  }

  writeToSqlite(d) {
    if (!this.sqlite) return;
    this.sqlite.exec("BEGIN IMMEDIATE");
    try {
      this.sqlite.exec(`
        DELETE FROM meta;
        DELETE FROM restaurants;
        DELETE FROM users;
        DELETE FROM sessions;
        DELETE FROM admin_sessions;
        DELETE FROM reset_tokens;
        DELETE FROM tables_list;
        DELETE FROM orders;
        DELETE FROM waiter_calls;
        DELETE FROM analytics;
      `);

      this.sqlite.prepare("INSERT INTO meta (k, v) VALUES (?, ?)").run("version", String(d.version || 2));

      const insRest = this.sqlite.prepare(
        "INSERT INTO restaurants (id, slug, name, plan, active, created_at, settings_json, menu_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
      );
      for (const r of d.restaurants) {
        insRest.run(r.id, r.slug, r.name, r.plan || "free", r.active === false ? 0 : 1, r.createdAt || Date.now(), JSON.stringify(r.settings || {}), JSON.stringify(r.menu || { categories: [], dishes: [] }));
      }

      const insUser = this.sqlite.prepare(
        "INSERT INTO users (id, restaurant_id, email, name, pass_hash, role, active, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
      );
      for (const u of d.users) {
        insUser.run(u.id, u.restaurantId || "", u.email, u.name || "", u.passHash, u.role || "dono", u.active === false ? 0 : 1, u.createdAt || Date.now());
      }

      const insSess = this.sqlite.prepare(
        "INSERT INTO sessions (token_key, user_id, exp) VALUES (?, ?, ?)"
      );
      for (const [k, s] of Object.entries(d.sessions || {})) {
        insSess.run(k, s.userId || "", s.exp || 0);
      }

      const insAdminSess = this.sqlite.prepare(
        "INSERT INTO admin_sessions (token_key, email, exp) VALUES (?, ?, ?)"
      );
      for (const [k, s] of Object.entries(d.adminSessions || {})) {
        insAdminSess.run(k, s.email || "", s.exp || 0);
      }

      const insReset = this.sqlite.prepare(
        "INSERT INTO reset_tokens (token_key, user_id, exp) VALUES (?, ?, ?)"
      );
      for (const [k, pr] of Object.entries(d.resetTokens || {})) {
        insReset.run(k, pr.userId, pr.exp);
      }

      const insTable = this.sqlite.prepare("INSERT INTO tables_list (id, restaurant_id, number) VALUES (?, ?, ?)");
      for (const t of d.tables) {
        insTable.run(t.id, t.restaurantId, t.number);
      }

      const insOrder = this.sqlite.prepare(
        "INSERT INTO orders (id, restaurant_id, code, mesa, name, note, session_id, items_json, total, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
      );
      for (const o of d.orders) {
        insOrder.run(o.id, o.restaurantId, o.code, o.mesa || "", o.name || "", o.note || "", o.sessionId, JSON.stringify(o.items || []), o.total || 0, o.status || "novo", o.createdAt || Date.now(), o.updatedAt || Date.now());
      }

      const insCall = this.sqlite.prepare(
        "INSERT INTO waiter_calls (id, restaurant_id, mesa, note, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
      );
      for (const c of d.waiterCalls || []) {
        insCall.run(c.id, c.restaurantId, c.mesa, c.note || "", c.status || "pendente", c.createdAt || Date.now(), c.updatedAt || Date.now());
      }

      const insAnal = this.sqlite.prepare(
        "INSERT INTO analytics (restaurant_id, dish_id, day, views, ms, favs, taps) VALUES (?, ?, ?, ?, ?, ?, ?)"
      );
      for (const [rid, byDish] of Object.entries(d.analytics || {})) {
        for (const [did, byDay] of Object.entries(byDish || {})) {
          for (const [day, slot] of Object.entries(byDay || {})) {
            insAnal.run(rid, did, day, slot.views || 0, slot.ms || 0, slot.favs || 0, slot.taps || 0);
          }
        }
      }

      this.sqlite.exec("COMMIT");
    } catch (err) {
      try { this.sqlite.exec("ROLLBACK"); } catch (_) {}
      throw err;
    }
  }

  load() {
    if (this.sqlite) {
      const fromSqlite = this.loadFromSqlite();
      if (fromSqlite) return fromSqlite;
      const fromJson = this.readJsonFile();
      if (fromJson) {
        this.writeToSqlite(fromJson);
        return fromJson;
      }
      return EMPTY();
    }
    return this.readJsonFile() || EMPTY();
  }

  save() {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.flush();
    }, 200);
    if (this.timer.unref) this.timer.unref();
  }

  flush() {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.sqlite) {
      this.writeToSqlite(this.data);
    }
    const tmp = `${this.file}.tmp`;
    const str = JSON.stringify(this.data);
    fs.writeFileSync(tmp, str);
    fs.renameSync(tmp, this.file);
    this.dailyBackup();
    if (this.onSave) {
      try { this.onSave(str, this.data); } catch (_) {}
    }
  }

  dailyBackup() {
    const day = new Date().toISOString().slice(0, 10);
    if (this.lastBackupDay === day) return;
    this.lastBackupDay = day;
    try {
      fs.copyFileSync(this.file, path.join(this.backupDir, `db-${day}.json`));
      const files = fs.readdirSync(this.backupDir).filter((f) => /^db-\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort();
      for (const old of files.slice(0, Math.max(0, files.length - 14))) {
        fs.unlinkSync(path.join(this.backupDir, old));
      }
    } catch (err) {
      console.error("[db] Falha na cópia diária:", err.message);
    }
  }

  close() {
    this.flush();
    if (this.sqlite) {
      try { this.sqlite.close(); } catch (_) {}
      this.sqlite = null;
    }
  }
}

module.exports = { DB, EMPTY };
