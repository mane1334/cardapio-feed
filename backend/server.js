"use strict";
/* Cardápio em Feed — servidor (Node 18+, sem dependências).
 * Serve o cardápio público, o painel do dono e a API, com tempo real por SSE.
 */
const http = require("http");
const fs = require("fs");
const path = require("path");
const { URL } = require("url");
const { DB } = require("./db");
const { R2Client } = require("./r2");
const { sendResetEmail } = require("./mailer");
const { generateVideoPoster } = require("./media");
const U = require("./util");

const { HttpError } = U;

const ROOT = path.resolve(__dirname, "..");
const THEMES = ["noite", "creme", "floresta", "brasa", "oceano"];
const THEME_BG = { noite: "#0b0b0b", creme: "#f4ecdc", floresta: "#08140d", brasa: "#140605", oceano: "#06121f" };
const ORDER_STATUS = ["novo", "preparo", "pronto", "entregue", "cancelado"];
const ROLES = ["dono", "cozinha", "garcom"];
const PLANS = ["free", "pro", "enterprise"];
const MIME = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8", ".svg": "image/svg+xml", ".webmanifest": "application/manifest+json",
  ".png": "image/png", ".jpg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif",
  ".mp4": "video/mp4", ".webm": "video/webm", ".ico": "image/x-icon", ".txt": "text/plain; charset=utf-8",
  ".apk": "application/vnd.android.package-archive"
};

function resolveDataDir(custom) {
  const target = path.resolve(custom || process.env.DATA_DIR || path.join(ROOT, "storage"));
  try {
    fs.mkdirSync(target, { recursive: true });
    fs.accessSync(target, fs.constants.W_OK);
    return target;
  } catch (err) {
    const fallback = path.join(ROOT, "storage");
    try {
      fs.mkdirSync(fallback, { recursive: true });
      console.warn(`[storage] Sem permissão para ${target} (${err.message}). Usando fallback: ${fallback}`);
      return fallback;
    } catch (_) {
      return target;
    }
  }
}

function createApp(opts = {}) {
  const env = process.env;
  const cfg = {
    dataDir: resolveDataDir(opts.dataDir),
    publicDir: path.join(ROOT, "public"),
    demo: opts.demo ?? (env.DEMO_MODE ? env.DEMO_MODE !== "off" : env.NODE_ENV !== "production"),
    registration: opts.registration ?? env.REGISTRATION !== "off",
    trustProxy: opts.trustProxy ?? (env.TRUST_PROXY === "1" || env.RENDER === "true" || !!env.RENDER),
    tzOffsetMin: Number(opts.tzOffsetMin ?? env.TZ_OFFSET_MIN ?? 120), // Maputo = UTC+2
    sessionDays: Number(env.SESSION_DAYS || 7),
    dbDriver: opts.dbDriver || env.DB_DRIVER || "auto",
    adminEmail: U.str(opts.adminEmail ?? env.ADMIN_EMAIL ?? "", 120).toLowerCase(),
    adminPassword: opts.adminPassword ?? env.ADMIN_PASSWORD ?? ""
  };
  if (cfg.demo && !cfg.adminEmail && !cfg.adminPassword) {
    cfg.adminEmail = "admin@kutsakai.mz";
    cfg.adminPassword = "admin12345";
  }
  cfg.mediaDir = path.join(cfg.dataDir, "media");
  fs.mkdirSync(cfg.mediaDir, { recursive: true });

  const r2 = opts.r2 || new R2Client();
  let r2SyncTimer = null;
  const db = new DB(path.join(cfg.dataDir, "db.json"), path.join(cfg.dataDir, "backups"), {
    driver: cfg.dbDriver,
    onSave(str) {
      if (!r2.isConfigured()) return;
      if (r2SyncTimer) clearTimeout(r2SyncTimer);
      r2SyncTimer = setTimeout(() => {
        r2SyncTimer = null;
        r2.putObject("data/db.json", str, "application/json").catch((err) => {
          console.warn("[r2] Erro ao sincronizar db.json para o R2:", err.message);
        });
      }, 500);
      if (r2SyncTimer.unref) r2SyncTimer.unref();
    }
  });
  const D = db.data;

  const seedMenu = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "seed-menu.json"), "utf8"));

  /* ---------- tempo real ---------- */
  const streams = new Map(); // restaurantId -> Set<{ res, role }>
  const presence = new Map(); // restaurantId -> Map<sessionId, ts>
  const dirtyMetrics = new Set();

  function broadcast(restId, event, data) {
    const set = streams.get(restId);
    if (!set) return;
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const client of set) {
      if (event === "metrics" && client.role !== "dono") continue;
      if (event === "waiter-call" && client.role === "cozinha") continue;
      client.res.write(payload);
    }
  }

  const metricsTimer = setInterval(() => {
    for (const restId of dirtyMetrics) broadcast(restId, "metrics", { online: onlineCount(restId) });
    dirtyMetrics.clear();
  }, 3000);
  metricsTimer.unref();

  function touchPresence(restId, sessionId) {
    if (!sessionId) return;
    let m = presence.get(restId);
    if (!m) presence.set(restId, (m = new Map()));
    m.set(sessionId, Date.now());
    dirtyMetrics.add(restId);
  }

  function onlineCount(restId) {
    const m = presence.get(restId);
    if (!m) return 0;
    const limit = Date.now() - 45_000;
    let n = 0;
    for (const [sid, ts] of m) {
      if (ts < limit) m.delete(sid);
      else n += 1;
    }
    return n;
  }

  /* ---------- auxiliares ---------- */
  const dayKey = (ts = Date.now()) => new Date(ts + cfg.tzOffsetMin * 60_000).toISOString().slice(0, 10);

  function clientIp(req) {
    if (cfg.trustProxy) {
      const xf = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
      if (xf) return xf;
    }
    return req.socket.remoteAddress || "?";
  }

  function defaultSettings(name) {
    return {
      theme: "noite", accent: "", welcome: `Bem-vindo ao ${name}. Desliza para ver o cardápio.`,
      welcomeEn: `Welcome to ${name}. Swipe to explore the menu.`,
      whatsapp: "", instagram: "", orderingEnabled: true, minOrder: 0, currency: "MT", defaultLang: "pt"
    };
  }

  function createRestaurant(name, email, password, preferredSlug) {
    let slug = U.slugify(preferredSlug || name) || "restaurante";
    const base = slug;
    let n = 1;
    while (D.restaurants.some((r) => r.slug === slug)) slug = `${base}-${++n}`;
    const restaurant = {
      id: U.id(6), slug, name, createdAt: Date.now(),
      plan: "free", active: true, maxDishes: 300,
      settings: defaultSettings(name),
      menu: JSON.parse(JSON.stringify({ categories: seedMenu.categories, dishes: seedMenu.dishes }))
    };
    const user = { id: U.id(6), restaurantId: restaurant.id, name: "Dono", email, passHash: U.hashPassword(password), role: "dono", createdAt: Date.now() };
    D.restaurants.push(restaurant);
    D.users.push(user);
    db.save();
    return { restaurant, user };
  }

  function publicRestaurant(r) {
    return { id: r.id, slug: r.slug, name: r.name, plan: r.plan || "free", active: r.active !== false, settings: r.settings };
  }

  function findRestaurant({ slug, id }) {
    if (id) return D.restaurants.find((r) => r.id === id);
    if (slug) return D.restaurants.find((r) => r.slug === slug);
    return D.restaurants[0];
  }

  function requestOrigin(req) {
    const proto = cfg.trustProxy ? (String(req.headers["x-forwarded-proto"] || "http").split(",")[0].trim() || "http") : "http";
    const host = String(req.headers["x-forwarded-host"] || req.headers.host || "localhost").split(",")[0].trim();
    return `${proto}://${host}`;
  }

  function newSession(user) {
    const token = U.id(32);
    D.sessions[U.sha256(token)] = { userId: user.id, exp: Date.now() + cfg.sessionDays * 86_400_000 };
    db.save();
    return token;
  }

  function authFrom(token, roles = null) {
    if (!token) throw new HttpError(401, "Sessão inválida. Entra de novo.");
    const key = U.sha256(token);
    const s = D.sessions[key];
    if (!s || s.exp < Date.now()) {
      if (s) { delete D.sessions[key]; db.save(); }
      throw new HttpError(401, "Sessão expirada. Entra de novo.");
    }
    const user = D.users.find((u) => u.id === s.userId);
    const restaurant = user && D.restaurants.find((r) => r.id === user.restaurantId);
    if (!user || !restaurant) throw new HttpError(401, "Sessão inválida. Entra de novo.");
    if (restaurant.active === false) throw new HttpError(403, "Conta do restaurante suspensa. Contacta o suporte.");
    const role = user.role || "dono";
    if (roles && !roles.includes(role)) throw new HttpError(403, "Sem permissão para esta secção.");
    return { user, restaurant, tokenKey: key, role };
  }

  const auth = (ctx, roles = null) => authFrom((ctx.req.headers.authorization || "").replace(/^Bearer\s+/i, ""), roles);

  function adminAuth(ctx) {
    const token = (ctx.req.headers.authorization || "").replace(/^Bearer\s+/i, "");
    if (!token) throw new HttpError(401, "Sessão admin inválida.");
    const key = U.sha256(token);
    const s = D.adminSessions && D.adminSessions[key];
    if (!s || s.exp < Date.now()) {
      if (s) { delete D.adminSessions[key]; db.save(); }
      throw new HttpError(401, "Sessão admin expirada.");
    }
    return { email: s.email, tokenKey: key };
  }

  function createResetTokenForUser(user) {
    const rawToken = U.id(24);
    D.resetTokens ||= {};
    D.resetTokens[U.sha256(rawToken)] = { userId: user.id, exp: Date.now() + 30 * 60_000 };
    db.save();
    return rawToken;
  }

  /* ---------- sanitização do menu ---------- */
  const SAFE_ID = /^[a-z0-9][a-z0-9_-]{0,59}$/;
  const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;

  function safeMedia(url, restId) {
    if (url == null || url === "") return null;
    const s = String(url).slice(0, 500);
    if (new RegExp(`^/media/${restId}/[a-f0-9]{16}\\.(jpg|png|webp|gif|mp4|webm)$`).test(s)) return s;
    if (/^https:\/\/[^\s"'<>]+$/.test(s)) return s;
    return null;
  }

  function sanitizeOptions(list, limit, prefix) {
    if (!Array.isArray(list)) return [];
    const seen = new Set();
    const out = [];
    for (const item of list.slice(0, limit)) {
      if (!item || typeof item !== "object") continue;
      const name = U.str(item.name, 40);
      if (!name) continue;
      let id = U.str(item.id, 40).toLowerCase();
      if (!SAFE_ID.test(id) || seen.has(id)) {
        id = U.slugify(name) || `${prefix}-${out.length + 1}`;
        let n = 1;
        while (seen.has(id)) id = `${U.slugify(name).slice(0, 30) || prefix}-${++n}`;
      }
      seen.add(id);
      const nameEn = U.str(item.nameEn, 40);
      out.push({
        id,
        name,
        ...(nameEn ? { nameEn } : {}),
        price: Math.round(U.num(item.price, 0, 10_000_000, 0))
      });
    }
    return out;
  }

  function sanitizeSchedule(raw) {
    if (!raw || typeof raw !== "object" || raw.enabled !== true) {
      return { enabled: false, start: "08:00", end: "22:00", days: [] };
    }
    const start = HHMM.test(raw.start) ? raw.start : "08:00";
    const end = HHMM.test(raw.end) ? raw.end : "22:00";
    const days = Array.isArray(raw.days)
      ? [...new Set(raw.days.map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n <= 6))].sort()
      : [];
    return { enabled: true, start, end, days };
  }

  function isDishAvailable(dish, tzOffsetMin = 120, nowMs = Date.now()) {
    const sch = dish.schedule;
    if (!sch || !sch.enabled) return true;
    const local = new Date(nowMs + tzOffsetMin * 60_000);
    const day = local.getUTCDay();
    if (Array.isArray(sch.days) && sch.days.length && !sch.days.includes(day)) return false;
    const toMin = (hhmm) => {
      const m = HHMM.exec(String(hhmm || ""));
      return m ? Number(m[1]) * 60 + Number(m[2]) : null;
    };
    const start = toMin(sch.start);
    const end = toMin(sch.end);
    if (start == null || end == null || start === end) return true;
    const curMin = local.getUTCHours() * 60 + local.getUTCMinutes();
    if (start < end) return curMin >= start && curMin <= end;
    return curMin >= start || curMin <= end;
  }

  function sanitizeMenu(input, restId, maxDishes = 300) {
    if (!Array.isArray(input.categories) || !Array.isArray(input.dishes)) {
      throw new HttpError(400, "Menu inválido: faltam categorias ou pratos.");
    }
    if (input.categories.length > 30) throw new HttpError(400, "No máximo 30 categorias.");
    const cap = Math.max(1, Math.min(300, Number(maxDishes) || 300));
    if (input.dishes.length > cap) throw new HttpError(400, `No máximo ${cap} pratos para este plano.`);

    const seenCat = new Set();
    const categories = [];
    for (const c of input.categories) {
      const cid = U.str(c.id, 60).toLowerCase();
      const label = U.str(c.label, 30);
      if (!SAFE_ID.test(cid) || !label || seenCat.has(cid)) continue;
      seenCat.add(cid);
      const labelEn = U.str(c.labelEn, 30);
      categories.push({ id: cid, label, ...(labelEn ? { labelEn } : {}) });
    }
    if (!categories.length) throw new HttpError(400, "Precisas de pelo menos uma categoria.");

    const seenDish = new Set();
    const dishes = [];
    for (const d of input.dishes) {
      const did = U.str(d.id, 60).toLowerCase();
      const name = U.str(d.name, 60);
      if (!SAFE_ID.test(did) || !name || seenDish.has(did)) continue;
      seenDish.add(did);
      const colors = Array.isArray(d.colors) ? d.colors.filter((x) => U.HEX.test(x)).slice(0, 2) : [];
      let images = [];
      if (Array.isArray(d.images)) {
        images = d.images.map((img) => safeMedia(img, restId)).filter(Boolean).slice(0, 4);
      } else if (d.image) {
        const single = safeMedia(d.image, restId);
        if (single) images.push(single);
      }

      let videos = [];
      if (Array.isArray(d.videos)) {
        videos = d.videos.map((vid) => safeMedia(vid, restId)).filter(Boolean).slice(0, 2);
      } else if (d.video) {
        const singleV = safeMedia(d.video, restId);
        if (singleV) videos.push(singleV);
      }

      const nameEn = U.str(d.nameEn, 60);
      const descriptionEn = U.str(d.descriptionEn, 220);

      dishes.push({
        id: did,
        category: seenCat.has(d.category) ? d.category : categories[0].id,
        name,
        ...(nameEn ? { nameEn } : {}),
        description: U.str(d.description, 220),
        ...(descriptionEn ? { descriptionEn } : {}),
        price: Math.round(U.num(d.price, 0, 10_000_000, 0)),
        variants: sanitizeOptions(d.variants, 10, "var"),
        extras: sanitizeOptions(d.extras, 15, "ext"),
        schedule: sanitizeSchedule(d.schedule),
        bestSeller: d.bestSeller === true,
        soldOut: d.soldOut === true,
        hidden: d.hidden === true,
        tags: Array.isArray(d.tags) ? [...new Set(d.tags.map((t) => U.str(t, 20).toLowerCase()).filter(Boolean))].slice(0, 5) : [],
        emoji: U.str(d.emoji, 8),
        colors: colors.length === 2 ? colors : ["#2b2b2b", "#555555"],
        images,
        videos,
        image: images[0] || null,
        video: videos[0] || null,
        poster: safeMedia(d.poster, restId)
      });
    }
    return { categories, dishes };
  }

  function sanitizeSettings(input, current) {
    const s = { ...current };
    if (input.theme !== undefined) {
      if (!THEMES.includes(input.theme)) throw new HttpError(400, "Tema inválido.");
      s.theme = input.theme;
    }
    if (input.accent !== undefined) {
      if (input.accent !== "" && !U.HEX.test(input.accent)) throw new HttpError(400, "Cor inválida.");
      s.accent = input.accent;
    }
    if (input.welcome !== undefined) s.welcome = U.str(input.welcome, 200);
    if (input.welcomeEn !== undefined) s.welcomeEn = U.str(input.welcomeEn, 200);
    if (input.whatsapp !== undefined) s.whatsapp = String(input.whatsapp).replace(/\D/g, "").slice(0, 15);
    if (input.instagram !== undefined) s.instagram = U.str(input.instagram, 40).replace(/^@/, "").replace(/[^\w.]/g, "");
    if (input.orderingEnabled !== undefined) s.orderingEnabled = input.orderingEnabled === true;
    if (input.minOrder !== undefined) s.minOrder = Math.round(U.num(input.minOrder, 0, 1_000_000, 0));
    if (input.currency !== undefined) s.currency = U.str(input.currency, 6) || "MT";
    if (input.defaultLang !== undefined) s.defaultLang = input.defaultLang === "en" ? "en" : "pt";
    return s;
  }

  /* ---------- rotas ---------- */
  const routes = [];
  const route = (method, pattern, handler) => routes.push({ method, re: new RegExp(`^${pattern}$`), handler });

  /* auth */
  const publicUser = (u) => ({ id: u.id, name: u.name || u.email.split("@")[0], email: u.email, role: u.role || "dono" });

  route("POST", "/api/auth/register", async (ctx) => {
    if (!cfg.registration) throw new HttpError(403, "Os registos estão fechados.");
    if (!U.rateLimit(`reg:${ctx.ip}`, 5, 3_600_000)) throw new HttpError(429, "Demasiados registos. Tenta mais tarde.");
    const b = await U.readJSON(ctx.req);
    const email = U.str(b.email, 120).toLowerCase();
    const name = U.str(b.restaurantName, 60);
    const password = typeof b.password === "string" ? b.password : "";
    if (!U.EMAIL.test(email)) throw new HttpError(400, "Email inválido.");
    if (!name) throw new HttpError(400, "Indica o nome do restaurante.");
    if (password.length < 8 || password.length > 100) throw new HttpError(400, "A senha precisa de pelo menos 8 caracteres.");
    if (D.users.some((u) => u.email === email)) throw new HttpError(409, "Já existe uma conta com este email.");
    const { restaurant, user } = createRestaurant(name, email, password);
    return { status: 201, body: { token: newSession(user), user: publicUser(user), restaurant: publicRestaurant(restaurant) } };
  });

  route("POST", "/api/auth/login", async (ctx) => {
    const b = await U.readJSON(ctx.req);
    const email = U.str(b.email, 120).toLowerCase();
    if (!U.rateLimit(`login:${ctx.ip}`, 15, 600_000) || !U.rateLimit(`loginmail:${email}`, 8, 900_000)) {
      throw new HttpError(429, "Demasiadas tentativas. Espera uns minutos.");
    }
    const user = D.users.find((u) => u.email === email);
    const ok = user && U.verifyPassword(String(b.password || ""), user.passHash);
    if (!ok) throw new HttpError(401, "Email ou senha incorretos.");
    const restaurant = D.restaurants.find((r) => r.id === user.restaurantId);
    if (!restaurant || restaurant.active === false) throw new HttpError(403, "Conta do restaurante suspensa. Contacta o suporte.");
    return { body: { token: newSession(user), user: publicUser(user), restaurant: publicRestaurant(restaurant) } };
  });

  route("GET", "/api/auth/me", (ctx) => {
    const { user, restaurant } = auth(ctx);
    return { body: { user: publicUser(user), restaurant: publicRestaurant(restaurant) } };
  });

  route("POST", "/api/auth/logout", (ctx) => {
    const { tokenKey } = auth(ctx);
    delete D.sessions[tokenKey];
    db.save();
    return { body: { ok: true } };
  });

  route("POST", "/api/auth/password", async (ctx) => {
    const { user, tokenKey } = auth(ctx);
    const b = await U.readJSON(ctx.req);
    if (!U.verifyPassword(String(b.current || ""), user.passHash)) throw new HttpError(401, "A senha atual está incorreta.");
    const next = typeof b.next === "string" ? b.next : "";
    if (next.length < 8 || next.length > 100) throw new HttpError(400, "A nova senha precisa de pelo menos 8 caracteres.");
    user.passHash = U.hashPassword(next);
    // termina as outras sessões deste utilizador
    for (const [k, s] of Object.entries(D.sessions)) if (s.userId === user.id && k !== tokenKey) delete D.sessions[k];
    db.save();
    return { body: { ok: true } };
  });

  route("POST", "/api/auth/forgot", async (ctx) => {
    const b = await U.readJSON(ctx.req);
    const email = U.str(b.email, 120).toLowerCase();
    if (!U.rateLimit(`forgot:${ctx.ip}`, 8, 900_000) || (email && !U.rateLimit(`forgotm:${email}`, 5, 900_000))) {
      throw new HttpError(429, "Demasiados pedidos de recuperação. Espera uns minutos.");
    }
    const user = U.EMAIL.test(email) ? D.users.find((u) => u.email === email) : null;
    let previewResetUrl;
    if (user) {
      const restaurant = D.restaurants.find((r) => r.id === user.restaurantId);
      const token = createResetTokenForUser(user);
      const resetUrl = `${requestOrigin(ctx.req)}/painel#recuperar=${token}`;
      const mailOut = await sendResetEmail({ to: user.email, restaurantName: restaurant?.name || "", resetUrl });
      if (cfg.demo && !mailOut.sent) previewResetUrl = resetUrl;
    }
    return {
      body: {
        ok: true,
        message: "Se o email estiver registado, enviámos as instruções de recuperação.",
        ...(previewResetUrl ? { previewResetUrl } : {})
      }
    };
  });

  route("POST", "/api/auth/reset", async (ctx) => {
    const b = await U.readJSON(ctx.req);
    const rawToken = U.str(b.token, 120);
    const next = typeof b.password === "string" ? b.password : "";
    if (!rawToken) throw new HttpError(400, "Código de recuperação em falta.");
    if (next.length < 8 || next.length > 100) throw new HttpError(400, "A nova senha precisa de pelo menos 8 caracteres.");
    const key = U.sha256(rawToken);
    const entry = D.resetTokens && D.resetTokens[key];
    if (!entry || entry.exp < Date.now()) {
      if (entry) { delete D.resetTokens[key]; db.save(); }
      throw new HttpError(400, "Link de recuperação inválido ou expirado.");
    }
    const user = D.users.find((u) => u.id === entry.userId);
    if (!user) throw new HttpError(404, "Utilizador não encontrado.");
    user.passHash = U.hashPassword(next);
    delete D.resetTokens[key];
    for (const [sk, s] of Object.entries(D.sessions)) if (s.userId === user.id) delete D.sessions[sk];
    db.save();
    return { body: { ok: true } };
  });

  /* equipa e permissões */
  route("GET", "/api/team", (ctx) => {
    const { restaurant } = auth(ctx, ["dono"]);
    const members = D.users
      .filter((u) => u.restaurantId === restaurant.id)
      .map((u) => ({ ...publicUser(u), createdAt: u.createdAt }))
      .sort((a, b) => a.createdAt - b.createdAt);
    return { body: { members } };
  });

  route("POST", "/api/team", async (ctx) => {
    const { restaurant } = auth(ctx, ["dono"]);
    const b = await U.readJSON(ctx.req);
    const name = U.str(b.name, 50);
    const email = U.str(b.email, 120).toLowerCase();
    const password = typeof b.password === "string" ? b.password : "";
    const role = ROLES.includes(b.role) ? b.role : "garcom";
    if (!name) throw new HttpError(400, "Indica o nome do colaborador.");
    if (!U.EMAIL.test(email)) throw new HttpError(400, "Email inválido.");
    if (password.length < 8 || password.length > 100) throw new HttpError(400, "A senha precisa de pelo menos 8 caracteres.");
    if (D.users.some((u) => u.email === email)) throw new HttpError(409, "Já existe uma conta com este email.");
    const mine = D.users.filter((u) => u.restaurantId === restaurant.id);
    if (mine.length >= 30) throw new HttpError(400, "Limite de 30 colaboradores por restaurante.");
    const member = { id: U.id(6), restaurantId: restaurant.id, name, email, passHash: U.hashPassword(password), role, createdAt: Date.now() };
    D.users.push(member);
    db.save();
    return { status: 201, body: { member: { ...publicUser(member), createdAt: member.createdAt } } };
  });

  route("PATCH", "/api/team/([a-f0-9]+)", async (ctx, uid) => {
    const { user: currentUser, restaurant } = auth(ctx, ["dono"]);
    const b = await U.readJSON(ctx.req);
    const target = D.users.find((u) => u.id === uid && u.restaurantId === restaurant.id);
    if (!target) throw new HttpError(404, "Colaborador não encontrado.");
    if (b.name !== undefined) {
      const name = U.str(b.name, 50);
      if (name) target.name = name;
    }
    if (b.role !== undefined) {
      if (!ROLES.includes(b.role)) throw new HttpError(400, "Perfil inválido.");
      if (target.id === currentUser.id && b.role !== "dono") throw new HttpError(400, "Não podes remover o teu próprio perfil de dono.");
      target.role = b.role;
    }
    if (b.password !== undefined && b.password !== "") {
      const next = typeof b.password === "string" ? b.password : "";
      if (next.length < 8 || next.length > 100) throw new HttpError(400, "A nova senha precisa de pelo menos 8 caracteres.");
      target.passHash = U.hashPassword(next);
      for (const [sk, s] of Object.entries(D.sessions)) if (s.userId === target.id) delete D.sessions[sk];
    }
    db.save();
    return { body: { member: { ...publicUser(target), createdAt: target.createdAt } } };
  });

  route("DELETE", "/api/team/([a-f0-9]+)", (ctx, uid) => {
    const { user: currentUser, restaurant } = auth(ctx, ["dono"]);
    if (uid === currentUser.id) throw new HttpError(400, "Não podes apagar a tua própria conta.");
    const idx = D.users.findIndex((u) => u.id === uid && u.restaurantId === restaurant.id);
    if (idx < 0) throw new HttpError(404, "Colaborador não encontrado.");
    const target = D.users[idx];
    if ((target.role || "dono") === "dono" && D.users.filter((u) => u.restaurantId === restaurant.id && (u.role || "dono") === "dono").length <= 1) {
      throw new HttpError(400, "É preciso manter pelo menos um dono.");
    }
    D.users.splice(idx, 1);
    for (const [sk, s] of Object.entries(D.sessions)) if (s.userId === target.id) delete D.sessions[sk];
    db.save();
    return { body: { ok: true } };
  });

  /* menu */
  route("GET", "/api/menu", (ctx) => {
    const r = findRestaurant({ slug: ctx.query.get("slug") });
    if (!r) throw new HttpError(404, "Restaurante não encontrado.");
    if (r.active === false) throw new HttpError(403, "Este restaurante está temporariamente indisponível.");
    const dishes = r.menu.dishes.filter((d) => !d.hidden && isDishAvailable(d, cfg.tzOffsetMin));
    const used = new Set(dishes.map((d) => d.category));
    return {
      body: { restaurant: publicRestaurant(r), categories: r.menu.categories.filter((c) => used.has(c.id)), dishes },
      headers: { "Cache-Control": "no-cache" }
    };
  });

  route("GET", "/api/menu/full", (ctx) => {
    const { restaurant } = auth(ctx, ["dono"]);
    return { body: { restaurant: publicRestaurant(restaurant), ...restaurant.menu } };
  });

  route("PUT", "/api/menu", async (ctx) => {
    const { restaurant } = auth(ctx, ["dono"]);
    const b = await U.readJSON(ctx.req, 2 * 1024 * 1024);
    restaurant.menu = sanitizeMenu(b, restaurant.id, restaurant.maxDishes || 300);
    db.save();
    return { body: { ok: true, ...restaurant.menu } };
  });

  route("PUT", "/api/settings", async (ctx) => {
    const { restaurant } = auth(ctx, ["dono"]);
    const b = await U.readJSON(ctx.req);
    if (b.name !== undefined) {
      const name = U.str(b.name, 60);
      if (!name) throw new HttpError(400, "O nome não pode ficar vazio.");
      restaurant.name = name;
    }
    restaurant.settings = sanitizeSettings(b, restaurant.settings);
    db.save();
    return { body: { restaurant: publicRestaurant(restaurant) } };
  });

  /* uploads + miniatura automática no servidor */
  route("POST", "/api/upload", async (ctx) => {
    const { restaurant } = auth(ctx, ["dono"]);
    if (!U.rateLimit(`up:${restaurant.id}`, 60, 600_000)) throw new HttpError(429, "Demasiados uploads. Espera um pouco.");
    const wants = ctx.query.get("kind") === "video" ? "video" : "image";
    const limit = wants === "video" ? 25 * 1024 * 1024 : 8 * 1024 * 1024;
    const buf = await U.readBody(ctx.req, limit);
    const type = U.sniff(buf);
    if (!type || type.kind !== wants) {
      throw new HttpError(415, wants === "video" ? "Ficheiro inválido. Usa MP4 ou WebM." : "Imagem inválida. Usa JPG, PNG, WebP ou GIF.");
    }
    const dir = path.join(cfg.mediaDir, restaurant.id);
    fs.mkdirSync(dir, { recursive: true });
    const name = `${U.id(8)}.${type.ext}`;
    const filePath = path.join(dir, name);
    fs.writeFileSync(filePath, buf);

    let url = `/media/${restaurant.id}/${name}`;
    let posterUrl = null;

    if (r2.isConfigured()) {
      const r2Key = `media/${restaurant.id}/${name}`;
      try {
        await r2.putObject(r2Key, buf, type.mime);
        if (r2.publicUrl) url = `${r2.publicUrl}/${r2Key}`;
      } catch (err) {
        console.warn("[r2] Falha no upload para R2, fallback local:", err.message);
      }
    }

    if (wants === "video") {
      const posterName = `${U.id(8)}.jpg`;
      const posterPath = path.join(dir, posterName);
      if (await generateVideoPoster(filePath, posterPath)) {
        posterUrl = `/media/${restaurant.id}/${posterName}`;
        if (r2.isConfigured()) {
          const r2PosterKey = `media/${restaurant.id}/${posterName}`;
          try {
            await r2.putObject(r2PosterKey, fs.readFileSync(posterPath), "image/jpeg");
            if (r2.publicUrl) posterUrl = `${r2.publicUrl}/${r2PosterKey}`;
          } catch (_) {}
        }
      }
    }

    return { status: 201, body: { url, bytes: buf.length, ...(posterUrl ? { posterUrl } : {}) } };
  });

  /* tracking público */
  route("POST", "/api/track", async (ctx) => {
    if (!U.rateLimit(`track:${ctx.ip}`, 600, 60_000)) throw new HttpError(429, "Demasiados pedidos.");
    const b = await U.readJSON(ctx.req, 64 * 1024);
    const r = findRestaurant({ id: U.str(b.restaurantId, 20) });
    if (!r) throw new HttpError(404, "Restaurante não encontrado.");
    const sid = U.str(b.sessionId, 40);
    touchPresence(r.id, sid);
    if (Array.isArray(b.events) && b.events.length) {
      const day = dayKey();
      const known = new Set(r.menu.dishes.map((d) => d.id));
      const byDish = ((D.analytics[r.id] ||= {}));
      for (const ev of b.events.slice(0, 60)) {
        const did = U.str(ev.d, 60);
        if (!known.has(did)) continue;
        const slot = (((byDish[did] ||= {})[day]) ||= { views: 0, ms: 0, favs: 0, taps: 0 });
        slot.views += Math.round(U.num(ev.views, 0, 5, 0));
        slot.ms += Math.round(U.num(ev.ms, 0, 600_000, 0));
        slot.favs += Math.round(U.num(ev.favs, 0, 3, 0));
        slot.taps += Math.round(U.num(ev.taps, 0, 20, 0));
      }
      db.save();
    }
    return { body: { ok: true } };
  });

  /* métricas */
  route("GET", "/api/metrics", (ctx) => {
    const { restaurant } = auth(ctx, ["dono"]);
    const range = ["today", "7d", "30d", "all"].includes(ctx.query.get("range")) ? ctx.query.get("range") : "7d";
    const today = dayKey();
    const span = { today: 1, "7d": 7, "30d": 30, all: 3650 }[range];
    const first = dayKey(Date.now() - (span - 1) * 86_400_000);
    const inRange = (day) => day >= first && day <= today;

    const per = {};
    const daily = {};
    const totals = { views: 0, ms: 0, favs: 0, taps: 0, orders: 0, revenue: 0, items: 0 };
    const mine = D.analytics[restaurant.id] || {};
    for (const [dishId, days] of Object.entries(mine)) {
      for (const [day, s] of Object.entries(days)) {
        if (!inRange(day)) continue;
        const p = (per[dishId] ||= { views: 0, ms: 0, favs: 0, taps: 0, qty: 0, revenue: 0 });
        const dd = (daily[day] ||= { views: 0, ms: 0, favs: 0, orders: 0, revenue: 0 });
        for (const k of ["views", "ms", "favs", "taps"]) { p[k] += s[k]; totals[k] += s[k]; }
        dd.views += s.views; dd.ms += s.ms; dd.favs += s.favs;
      }
    }
    for (const o of D.orders) {
      if (o.restaurantId !== restaurant.id || o.status === "cancelado") continue;
      const day = dayKey(o.createdAt);
      if (!inRange(day)) continue;
      totals.orders += 1;
      totals.revenue += o.total;
      const dd = (daily[day] ||= { views: 0, ms: 0, favs: 0, orders: 0, revenue: 0 });
      dd.orders += 1; dd.revenue += o.total;
      for (const it of o.items) {
        totals.items += it.qty;
        const p = (per[it.dishId] ||= { views: 0, ms: 0, favs: 0, taps: 0, qty: 0, revenue: 0 });
        p.qty += it.qty; p.revenue += it.qty * it.price;
      }
    }
    const series = [];
    for (let i = Math.min(span, 30) - 1; i >= 0; i--) {
      const day = dayKey(Date.now() - i * 86_400_000);
      series.push({ day, ...(daily[day] || { views: 0, ms: 0, favs: 0, orders: 0, revenue: 0 }) });
    }
    return { body: { range, totals, per, series, online: onlineCount(restaurant.id) } };
  });

  /* tempo real */
  route("GET", "/api/stream", (ctx) => {
    const { restaurant, role } = authFrom(ctx.query.get("token"));
    const res = ctx.res;
    res.writeHead(200, {
      "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive", "X-Accel-Buffering": "no"
    });
    res.write(`retry: 3000\nevent: hello\ndata: {"online":${onlineCount(restaurant.id)}}\n\n`);
    let set = streams.get(restaurant.id);
    if (!set) streams.set(restaurant.id, (set = new Set()));
    const client = { res, role };
    set.add(client);
    const beat = setInterval(() => res.write(": ping\n\n"), 25_000);
    ctx.req.on("close", () => { clearInterval(beat); set.delete(client); });
    return { handled: true };
  });

  /* mesas */
  route("GET", "/api/tables", (ctx) => {
    const { restaurant } = auth(ctx, ["dono", "garcom"]);
    const tables = D.tables.filter((t) => t.restaurantId === restaurant.id)
      .sort((a, b) => a.number.localeCompare(b.number, "pt", { numeric: true }));
    return { body: { tables, slug: restaurant.slug } };
  });

  route("POST", "/api/tables", async (ctx) => {
    const { restaurant } = auth(ctx, ["dono"]);
    const b = await U.readJSON(ctx.req);
    const number = U.str(String(b.number ?? ""), 12).replace(/[^\w-]/g, "");
    if (!number) throw new HttpError(400, "Indica o número ou nome da mesa.");
    const mine = D.tables.filter((t) => t.restaurantId === restaurant.id);
    if (mine.length >= 150) throw new HttpError(400, "Limite de 150 mesas.");
    if (mine.some((t) => t.number === number)) throw new HttpError(409, "Já existe uma mesa com esse número.");
    const table = { id: U.id(5), restaurantId: restaurant.id, number };
    D.tables.push(table);
    db.save();
    return { status: 201, body: { table } };
  });

  route("DELETE", "/api/tables/([a-f0-9]+)", (ctx, tid) => {
    const { restaurant } = auth(ctx, ["dono"]);
    const i = D.tables.findIndex((t) => t.id === tid && t.restaurantId === restaurant.id);
    if (i < 0) throw new HttpError(404, "Mesa não encontrada.");
    D.tables.splice(i, 1);
    db.save();
    return { body: { ok: true } };
  });

  /* pedidos */
  const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  function newCode(restId) {
    const recent = new Set(D.orders.filter((o) => o.restaurantId === restId && Date.now() - o.createdAt < 86_400_000).map((o) => o.code));
    for (let i = 0; i < 50; i++) {
      let c = "";
      for (let j = 0; j < 4; j++) c += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
      if (!recent.has(c)) return c;
    }
    return U.id(3).toUpperCase();
  }

  const clientOrder = (o) => ({
    id: o.id, code: o.code, status: o.status, total: o.total, mesa: o.mesa, createdAt: o.createdAt,
    items: o.items.map((i) => ({ name: i.name, qty: i.qty, price: i.price }))
  });

  route("POST", "/api/orders", async (ctx) => {
    if (!U.rateLimit(`order:${ctx.ip}`, 60, 600_000)) throw new HttpError(429, "Demasiados pedidos seguidos. Chama o empregado.");
    const b = await U.readJSON(ctx.req, 64 * 1024);
    const r = findRestaurant({ id: U.str(b.restaurantId, 20) });
    if (!r) throw new HttpError(404, "Restaurante não encontrado.");
    if (r.active === false) throw new HttpError(403, "Este restaurante está temporariamente indisponível.");
    if (!r.settings.orderingEnabled) throw new HttpError(403, "Este restaurante não está a aceitar pedidos pelo cardápio.");
    const sessionId = U.str(b.sessionId, 40);
    if (!sessionId) throw new HttpError(400, "Sessão em falta.");
    if (!Array.isArray(b.items) || !b.items.length) throw new HttpError(400, "O pedido está vazio.");
    if (b.items.length > 30) throw new HttpError(400, "Pedido demasiado grande.");

    const items = [];
    let total = 0;
    for (const raw of b.items) {
      const dish = r.menu.dishes.find((d) => d.id === raw.dishId && !d.hidden);
      if (!dish) throw new HttpError(409, "Um dos pratos já não está disponível.");
      if (dish.soldOut) throw new HttpError(409, `${dish.name} está esgotado.`);
      if (!isDishAvailable(dish, cfg.tzOffsetMin)) {
        throw new HttpError(409, `${dish.name} só está disponível das ${dish.schedule.start} às ${dish.schedule.end}.`);
      }
      const qty = Math.round(U.num(raw.qty, 1, 20, 1));
      let basePrice = dish.price;
      let variantId = null;
      let variantName = "";
      if (Array.isArray(dish.variants) && dish.variants.length) {
        const v = dish.variants.find((x) => x.id === raw.variantId) || dish.variants[0];
        variantId = v.id;
        variantName = v.name;
        basePrice = v.price;
      }
      const chosenExtras = [];
      let extrasTotal = 0;
      if (Array.isArray(raw.extraIds) && Array.isArray(dish.extras) && dish.extras.length) {
        const seenEx = new Set();
        for (const eid of raw.extraIds.slice(0, 15)) {
          if (seenEx.has(eid)) continue;
          const ex = dish.extras.find((x) => x.id === eid);
          if (ex) {
            seenEx.add(eid);
            chosenExtras.push({ id: ex.id, name: ex.name, price: ex.price });
            extrasTotal += ex.price;
          }
        }
      }
      const unitPrice = basePrice + extrasTotal;
      const displayName = [
        dish.name,
        variantName ? `(${variantName})` : "",
        chosenExtras.length ? `+ ${chosenExtras.map((e) => e.name).join(", ")}` : ""
      ].filter(Boolean).join(" ");
      items.push({
        dishId: dish.id, name: displayName, variantId, variantName,
        extras: chosenExtras, price: unitPrice, qty, note: U.str(raw.note, 120)
      });
      total += unitPrice * qty; // preço sempre vem do servidor
    }
    if (total < r.settings.minOrder) throw new HttpError(400, `Pedido mínimo: ${r.settings.minOrder} ${r.settings.currency}.`);

    const order = {
      id: U.id(6), restaurantId: r.id, code: newCode(r.id), mesa: U.str(String(b.mesa ?? ""), 12).replace(/[^\w-]/g, ""),
      name: U.str(b.name, 40), note: U.str(b.note, 200), sessionId, items, total,
      status: "novo", createdAt: Date.now(), updatedAt: Date.now()
    };
    D.orders.push(order);
    db.save();
    broadcast(r.id, "orders", { type: "new", order });
    return { status: 201, body: { order: clientOrder(order) } };
  });

  route("GET", "/api/orders", (ctx) => {
    const { restaurant } = auth(ctx, ["dono", "cozinha", "garcom"]);
    const status = ctx.query.get("status");
    const since = Number(ctx.query.get("since")) || Date.now() - 86_400_000;
    const list = D.orders
      .filter((o) => o.restaurantId === restaurant.id && o.createdAt >= since && (!status || o.status === status))
      .sort((a, b) => b.createdAt - a.createdAt).slice(0, 300);
    return { body: { orders: list } };
  });

  route("PATCH", "/api/orders/([a-f0-9]+)", async (ctx, oid) => {
    const { restaurant } = auth(ctx, ["dono", "cozinha", "garcom"]);
    const b = await U.readJSON(ctx.req);
    const order = D.orders.find((o) => o.id === oid && o.restaurantId === restaurant.id);
    if (!order) throw new HttpError(404, "Pedido não encontrado.");
    if (!ORDER_STATUS.includes(b.status)) throw new HttpError(400, "Estado inválido.");
    order.status = b.status;
    order.updatedAt = Date.now();
    db.save();
    broadcast(restaurant.id, "orders", { type: "update", order });
    return { body: { order } };
  });

  route("GET", "/api/myorders", (ctx) => {
    const r = findRestaurant({ id: ctx.query.get("restaurantId") });
    const sid = U.str(ctx.query.get("sessionId") || "", 40);
    if (!r || !sid) return { body: { orders: [] } };
    const orders = D.orders
      .filter((o) => o.restaurantId === r.id && o.sessionId === sid && Date.now() - o.createdAt < 12 * 3_600_000)
      .sort((a, b) => b.createdAt - a.createdAt).slice(0, 10).map(clientOrder);
    return { body: { orders } };
  });

  /* chamar garçom */
  route("POST", "/api/call-waiter", async (ctx) => {
    if (!U.rateLimit(`call:${ctx.ip}`, 10, 60_000)) throw new HttpError(429, "Espera um momento antes de chamar de novo.");
    const b = await U.readJSON(ctx.req);
    const r = findRestaurant({ id: U.str(b.restaurantId, 20) });
    if (!r) throw new HttpError(404, "Restaurante não encontrado.");
    if (r.active === false) throw new HttpError(403, "Este restaurante está temporariamente indisponível.");
    const mesa = U.str(String(b.mesa ?? ""), 12).replace(/[^\w-]/g, "");
    if (!mesa) throw new HttpError(400, "Indica o número ou nome da mesa.");
    const note = U.str(b.note, 100);
    const call = {
      id: U.id(6),
      restaurantId: r.id,
      mesa,
      note,
      status: "pendente",
      createdAt: Date.now(),
      updatedAt: Date.now()
    };
    D.waiterCalls ||= [];
    D.waiterCalls.push(call);
    db.save();
    broadcast(r.id, "waiter-call", { type: "new", call });
    return { status: 201, body: { ok: true, call } };
  });

  route("GET", "/api/waiter-calls", (ctx) => {
    const { restaurant } = auth(ctx, ["dono", "garcom"]);
    D.waiterCalls ||= [];
    const calls = D.waiterCalls
      .filter((c) => c.restaurantId === restaurant.id && Date.now() - c.createdAt < 24 * 3_600_000)
      .sort((a, b) => b.createdAt - a.createdAt);
    return { body: { calls } };
  });

  route("PATCH", "/api/waiter-calls/([a-f0-9]+)", async (ctx, cid) => {
    const { restaurant } = auth(ctx, ["dono", "garcom"]);
    const b = await U.readJSON(ctx.req);
    D.waiterCalls ||= [];
    const call = D.waiterCalls.find((c) => c.id === cid && c.restaurantId === restaurant.id);
    if (!call) throw new HttpError(404, "Chamada não encontrada.");
    if (b.status && ["pendente", "atendido", "cancelado"].includes(b.status)) {
      call.status = b.status;
      call.updatedAt = Date.now();
      db.save();
      broadcast(restaurant.id, "waiter-call", { type: "update", call });
    }
    return { body: { call } };
  });

  route("DELETE", "/api/waiter-calls/([a-f0-9]+)", (ctx, cid) => {
    const { restaurant } = auth(ctx, ["dono", "garcom"]);
    D.waiterCalls ||= [];
    const i = D.waiterCalls.findIndex((c) => c.id === cid && c.restaurantId === restaurant.id);
    if (i < 0) throw new HttpError(404, "Chamada não encontrada.");
    const [removed] = D.waiterCalls.splice(i, 1);
    db.save();
    broadcast(restaurant.id, "waiter-call", { type: "delete", call: removed });
    return { body: { ok: true } };
  });

  route("POST", "/api/orders/([a-f0-9]+)/cancel", async (ctx, oid) => {
    const b = await U.readJSON(ctx.req);
    const order = D.orders.find((o) => o.id === oid && o.sessionId === U.str(b.sessionId, 40));
    if (!order) throw new HttpError(404, "Pedido não encontrado.");
    if (order.status !== "novo" || Date.now() - order.createdAt > 180_000) {
      throw new HttpError(409, "Já não é possível cancelar. Fala com o empregado.");
    }
    order.status = "cancelado";
    order.updatedAt = Date.now();
    db.save();
    broadcast(order.restaurantId, "orders", { type: "update", order });
    return { body: { order: clientOrder(order) } };
  });

  /* SaaS Super Admin (/admin) */
  route("POST", "/api/admin/login", async (ctx) => {
    if (!cfg.adminEmail || !cfg.adminPassword) {
      throw new HttpError(403, "Painel SaaS desativado. Configura ADMIN_EMAIL e ADMIN_PASSWORD.");
    }
    if (!U.rateLimit(`adminlogin:${ctx.ip}`, 10, 600_000)) {
      throw new HttpError(429, "Demasiadas tentativas. Espera uns minutos.");
    }
    const b = await U.readJSON(ctx.req);
    const email = U.str(b.email, 120).toLowerCase();
    const password = String(b.password || "");
    const emailMatch = email === cfg.adminEmail;
    const passBufA = Buffer.from(U.sha256(password), "hex");
    const passBufB = Buffer.from(U.sha256(cfg.adminPassword), "hex");
    const passMatch = require("crypto").timingSafeEqual(passBufA, passBufB);
    if (!emailMatch || !passMatch) throw new HttpError(401, "Credenciais de administrador incorretas.");
    const token = U.id(32);
    D.adminSessions ||= {};
    D.adminSessions[U.sha256(token)] = { email: cfg.adminEmail, exp: Date.now() + 86_400_000 };
    db.save();
    return { body: { token, admin: { email: cfg.adminEmail } } };
  });

  route("GET", "/api/admin/me", (ctx) => {
    const { email } = adminAuth(ctx);
    return { body: { admin: { email } } };
  });

  route("POST", "/api/admin/logout", (ctx) => {
    const { tokenKey } = adminAuth(ctx);
    if (D.adminSessions) delete D.adminSessions[tokenKey];
    db.save();
    return { body: { ok: true } };
  });

  route("GET", "/api/admin/overview", (ctx) => {
    adminAuth(ctx);
    const list = D.restaurants.map((r) => {
      const owner = D.users.find((u) => u.restaurantId === r.id && (u.role || "dono") === "dono");
      const orders = D.orders.filter((o) => o.restaurantId === r.id && o.status !== "cancelado");
      const revenue = orders.reduce((s, o) => s + o.total, 0);
      const pendingCalls = (D.waiterCalls || []).filter((c) => c.restaurantId === r.id && c.status === "pendente").length;
      return {
        id: r.id,
        name: r.name,
        slug: r.slug,
        plan: r.plan || "free",
        active: r.active !== false,
        maxDishes: r.maxDishes || 300,
        createdAt: r.createdAt,
        ownerEmail: owner?.email || "—",
        staffCount: D.users.filter((u) => u.restaurantId === r.id).length,
        dishCount: r.menu?.dishes?.length || 0,
        tableCount: D.tables.filter((t) => t.restaurantId === r.id).length,
        orderCount: orders.length,
        revenue,
        currency: r.settings?.currency || "MT",
        pendingCalls
      };
    }).sort((a, b) => b.createdAt - a.createdAt);

    const summary = {
      restaurants: list.length,
      activeRestaurants: list.filter((r) => r.active).length,
      orders: list.reduce((s, r) => s + r.orderCount, 0),
      revenue: list.reduce((s, r) => s + r.revenue, 0),
      waiterCalls: list.reduce((s, r) => s + r.pendingCalls, 0),
      dbDriver: db.driver
    };
    return { body: { summary, restaurants: list } };
  });

  route("PATCH", "/api/admin/restaurants/([a-f0-9]+)", async (ctx, rid) => {
    adminAuth(ctx);
    const r = D.restaurants.find((x) => x.id === rid);
    if (!r) throw new HttpError(404, "Restaurante não encontrado.");
    const b = await U.readJSON(ctx.req);
    if (b.plan !== undefined) {
      if (!PLANS.includes(b.plan)) throw new HttpError(400, "Plano inválido.");
      r.plan = b.plan;
    }
    if (b.active !== undefined) {
      r.active = b.active === true;
      if (!r.active) {
        const uids = new Set(D.users.filter((u) => u.restaurantId === r.id).map((u) => u.id));
        for (const [sk, s] of Object.entries(D.sessions)) if (uids.has(s.userId)) delete D.sessions[sk];
      }
    }
    if (b.maxDishes !== undefined) r.maxDishes = Math.round(U.num(b.maxDishes, 1, 300, 300));
    db.save();
    return { body: { restaurant: { id: r.id, name: r.name, slug: r.slug, plan: r.plan, active: r.active !== false, maxDishes: r.maxDishes } } };
  });

  route("DELETE", "/api/admin/restaurants/([a-f0-9]+)", (ctx, rid) => {
    adminAuth(ctx);
    const idx = D.restaurants.findIndex((x) => x.id === rid);
    if (idx < 0) throw new HttpError(404, "Restaurante não encontrado.");
    const [removed] = D.restaurants.splice(idx, 1);
    const uids = new Set(D.users.filter((u) => u.restaurantId === removed.id).map((u) => u.id));
    D.users = D.users.filter((u) => u.restaurantId !== removed.id);
    for (const [sk, s] of Object.entries(D.sessions)) if (uids.has(s.userId)) delete D.sessions[sk];
    for (const [rk, rt] of Object.entries(D.resetTokens ||= {})) if (uids.has(rt.userId)) delete D.resetTokens[rk];
    D.tables = D.tables.filter((t) => t.restaurantId !== removed.id);
    D.orders = D.orders.filter((o) => o.restaurantId !== removed.id);
    D.waiterCalls = (D.waiterCalls || []).filter((c) => c.restaurantId !== removed.id);
    if (D.analytics) delete D.analytics[removed.id];
    db.save();
    return { body: { ok: true } };
  });

  route("POST", "/api/admin/restaurants/([a-f0-9]+)/reset-link", (ctx, rid) => {
    adminAuth(ctx);
    const owner = D.users.find((u) => u.restaurantId === rid && (u.role || "dono") === "dono");
    if (!owner) throw new HttpError(404, "Dono do restaurante não encontrado.");
    const token = createResetTokenForUser(owner);
    const resetUrl = `${requestOrigin(ctx.req)}/painel#recuperar=${token}`;
    return { body: { email: owner.email, resetUrl } };
  });

  route("GET", "/health", () => ({ body: { ok: true, restaurants: D.restaurants.length, dbDriver: db.driver, uptime: Math.round(process.uptime()) } }));

  /* ---------- ficheiros estáticos ---------- */
  function sendFile(req, res, file, extra = {}) {
    fs.stat(file, (err, st) => {
      if (err || !st.isFile()) return notFound(res);
      const ext = path.extname(file).toLowerCase();
      const headers = { "Content-Type": MIME[ext] || "application/octet-stream", "Accept-Ranges": "bytes", ...extra };
      const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || "");
      if (range && (range[1] || range[2])) {
        let start = range[1] ? Number(range[1]) : st.size - Number(range[2]);
        let end = range[1] && range[2] ? Number(range[2]) : st.size - 1;
        end = Math.min(end, st.size - 1);
        if (start > end || start < 0) {
          res.writeHead(416, { "Content-Range": `bytes */${st.size}` });
          return res.end();
        }
        res.writeHead(206, { ...headers, "Content-Range": `bytes ${start}-${end}/${st.size}`, "Content-Length": end - start + 1 });
        return req.method === "HEAD" ? res.end() : fs.createReadStream(file, { start, end }).pipe(res);
      }
      res.writeHead(200, { ...headers, "Content-Length": st.size });
      if (req.method === "HEAD") return res.end();
      fs.createReadStream(file).pipe(res);
    });
  }

  function notFound(res) {
    res.writeHead(404, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ error: "Não encontrado." }));
  }

  function inside(base, target) {
    const rel = path.relative(base, target);
    return rel && !rel.startsWith("..") && !path.isAbsolute(rel);
  }

  function buildManifest(r) {
    const bg = THEME_BG[r?.settings?.theme] || "#0b0b0b";
    const name = r ? r.name : "Cardápio Digital";
    return {
      name,
      short_name: name.slice(0, 12),
      description: r?.settings?.welcome || "Cardápio digital em feed com foto e vídeo por prato.",
      lang: r?.settings?.defaultLang === "en" ? "en" : "pt",
      start_url: r ? `/r/${encodeURIComponent(r.slug)}` : "./",
      scope: "/",
      display: "standalone",
      orientation: "any",
      background_color: bg,
      theme_color: bg,
      icons: [
        { src: "/icon.svg", sizes: "any", type: "image/svg+xml", purpose: "any maskable" }
      ]
    };
  }

  function serveStatic(req, res, pathname, query) {
    if (pathname.startsWith("/media/")) {
      const rel = path.normalize(decodeURIComponent(pathname.slice(7)));
      const file = path.join(cfg.mediaDir, rel);
      if (!inside(cfg.mediaDir, file)) return notFound(res);
      if (fs.existsSync(file)) {
        return sendFile(req, res, file, { "Cache-Control": "public, max-age=2592000, immutable" });
      }
      if (r2.isConfigured()) {
        const cleanKey = `media/${rel.replace(/\\/g, "/")}`;
        if (r2.publicUrl) {
          res.writeHead(302, { Location: `${r2.publicUrl}/${cleanKey}` });
          return res.end();
        }
        r2.getObject(cleanKey).then((buf) => {
          if (!buf) return notFound(res);
          try {
            fs.mkdirSync(path.dirname(file), { recursive: true });
            fs.writeFileSync(file, buf);
          } catch (_) {}
          sendFile(req, res, file, { "Cache-Control": "public, max-age=2592000, immutable" });
        }).catch(() => notFound(res));
        return;
      }
      return notFound(res);
    }

    const manMatch = /^\/r\/([^/]+)\/manifest\.webmanifest$/.exec(pathname);
    if (manMatch || (pathname === "/manifest.webmanifest" && query.get("slug"))) {
      const slug = decodeURIComponent(manMatch ? manMatch[1] : query.get("slug"));
      const r = findRestaurant({ slug });
      if (manMatch && !r) return notFound(res);
      const body = JSON.stringify(buildManifest(r));
      res.writeHead(200, { "Content-Type": "application/manifest+json; charset=utf-8", "Cache-Control": "no-cache" });
      return req.method === "HEAD" ? res.end() : res.end(body);
    }

    const slugPage = /^\/r\/([^/]+)\/?$/.exec(pathname);
    if (slugPage) {
      const slug = decodeURIComponent(slugPage[1]);
      const r = findRestaurant({ slug });
      const htmlPath = path.join(cfg.publicDir, "index.html");
      try {
        let html = fs.readFileSync(htmlPath, "utf8");
        html = html.replace('href="/manifest.webmanifest"', `href="/r/${encodeURIComponent(slug)}/manifest.webmanifest"`);
        if (r) {
          const safeTitle = String(r.name || "Cardápio").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
          const bg = THEME_BG[r.settings?.theme] || "#0b0b0b";
          html = html.replace("<title>Cardápio</title>", `<title>${safeTitle}</title>`);
          html = html.replace('<meta name="theme-color" content="#0b0b0b">', `<meta name="theme-color" content="${bg}">`);
        }
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache" });
        return req.method === "HEAD" ? res.end() : res.end(html);
      } catch (_) {
        return notFound(res);
      }
    }

    let rel = pathname;
    if (rel === "/") rel = "/index.html";
    else if (rel === "/painel" || rel === "/painel/") rel = "/painel.html";
    else if (rel === "/admin" || rel === "/admin/") rel = "/admin.html";
    const file = path.join(cfg.publicDir, path.normalize(decodeURIComponent(rel)));
    if (!inside(cfg.publicDir, file)) return notFound(res);
    const extra = { "Cache-Control": "no-cache" };
    if (rel === "/sw.js") extra["Service-Worker-Allowed"] = "/";
    sendFile(req, res, file, extra);
  }

  /* ---------- servidor ---------- */
  const SECURITY = {
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "X-Frame-Options": "SAMEORIGIN",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
    "Content-Security-Policy":
      "default-src 'self'; img-src 'self' data: blob: https:; media-src 'self' blob: https:; " +
      "style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'self'; base-uri 'self'; form-action 'self'"
  };

  async function handle(req, res) {
    const started = Date.now();
    for (const [k, v] of Object.entries(SECURITY)) res.setHeader(k, v);
    const url = new URL(req.url, "http://localhost");
    const pathname = url.pathname;

    if (!pathname.startsWith("/api/") && pathname !== "/health") {
      if (req.method !== "GET" && req.method !== "HEAD") return notFound(res);
      return serveStatic(req, res, pathname, url.searchParams);
    }

    const ctx = { req, res, query: url.searchParams, ip: clientIp(req) };
    try {
      let matched = false;
      for (const r of routes) {
        if (r.method !== req.method) continue;
        const m = r.re.exec(pathname);
        if (!m) continue;
        matched = true;
        const out = await r.handler(ctx, ...m.slice(1));
        if (out && out.handled) return;
        res.writeHead(out.status || 200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...(out.headers || {}) });
        res.end(JSON.stringify(out.body));
        break;
      }
      if (!matched) throw new HttpError(404, "Rota não encontrada.");
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      if (status === 500) console.error("[erro]", req.method, pathname, err);
      if (!res.headersSent) {
        res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
        res.end(JSON.stringify({ error: status === 500 ? "Erro interno. Tenta de novo." : err.message }));
      }
    } finally {
      if (process.env.LOG_REQUESTS === "1") console.log(`${new Date().toISOString()} ${req.method} ${pathname} ${res.statusCode} ${Date.now() - started}ms`);
    }
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((e) => { console.error(e); try { res.end(); } catch (_) {} });
  });
  server.keepAliveTimeout = 65_000;

  /* ---------- manutenção ---------- */
  function maintenance() {
    const now = Date.now();
    for (const [k, s] of Object.entries(D.sessions)) if (s.exp < now) delete D.sessions[k];
    for (const [k, s] of Object.entries(D.adminSessions ||= {})) if (s.exp < now) delete D.adminSessions[k];
    for (const [k, s] of Object.entries(D.resetTokens ||= {})) if (s.exp < now) delete D.resetTokens[k];
    const cutoff = now - 90 * 86_400_000;
    D.orders = D.orders.filter((o) => o.createdAt >= cutoff);
    D.waiterCalls = (D.waiterCalls || []).filter((c) => c.createdAt >= (now - 24 * 3_600_000));
    db.save();
  }
  maintenance();
  const maint = setInterval(maintenance, 6 * 3_600_000);
  maint.unref();

  /* ---------- demonstração ---------- */
  if (cfg.demo && D.restaurants.length === 0) {
    const { restaurant } = createRestaurant("Café Kutsakai", "dono@kutsakai.mz", "kutsakai123", "cafe-kutsakai");
    D.tables.push(...["1", "2", "3"].map((n) => ({ id: U.id(5), restaurantId: restaurant.id, number: n })));
    db.save();
  }

  return {
    server, db, cfg, r2,
    close() {
      clearInterval(metricsTimer); clearInterval(maint);
      for (const set of streams.values()) for (const c of set) c.res.end();
      db.close();
      return new Promise((resolve) => server.close(resolve));
    }
  };
}

module.exports = { createApp, THEMES };

if (require.main === module) {
  const port = Number(process.argv[2] || process.env.PORT || 3001);
  const host = process.env.HOST || "0.0.0.0";
  (async () => {
    const dataDir = resolveDataDir();
    const dbFile = path.join(dataDir, "db.json");
    const sqliteFile = path.join(dataDir, "db.sqlite");
    const r2 = new R2Client();
    if (r2.isConfigured() && !fs.existsSync(dbFile) && !fs.existsSync(sqliteFile)) {
      console.log("[r2] A verificar backup do banco de dados no Cloudflare R2...");
      try {
        const remoteData = await r2.getObject("data/db.json");
        if (remoteData && remoteData.length) {
          fs.mkdirSync(dataDir, { recursive: true });
          fs.writeFileSync(dbFile, remoteData);
          console.log(`[r2] Banco restaurado do R2 com sucesso (${remoteData.length} bytes).`);
        }
      } catch (err) {
        console.warn("[r2] Não foi possível restaurar do R2:", err.message);
      }
    }
    const app = createApp({ r2, dataDir });
    app.server.listen(port, host, () => {
      console.log(`Cardápio em Feed a correr em http://localhost:${port}`);
      if (app.cfg.demo) console.log("Modo demonstração: dono@kutsakai.mz / kutsakai123  (admin: admin@kutsakai.mz / admin12345)");
      console.log(`Dados em ${app.cfg.dataDir} (driver: ${app.db.driver})`);
      if (r2.isConfigured()) {
        console.log(`Cloudflare R2 ativo! Bucket: ${r2.bucket}`);
      }
    });
    const stop = () => { app.db.close(); process.exit(0); };
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);
  })();
}
