"use strict";
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { DB } = require("../backend/db");
const { createApp } = require("../backend/server");
const { clearRateLimits } = require("../backend/util");

let app, base, dir;

async function call(method, url, { token, body, headers = {} } = {}) {
  const h = { ...headers };
  if (token) h.Authorization = `Bearer ${token}`;
  let payload;
  if (body !== undefined) {
    h["Content-Type"] = "application/json";
    payload = JSON.stringify(body);
  }
  const res = await fetch(base + url, { method, headers: h, body: payload });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch (_) { json = null; }
  return { status: res.status, json, text, headers: res.headers };
}

async function register(name, email) {
  const r = await call("POST", "/api/auth/register", { body: { restaurantName: name, email, password: "senha-segura-1" } });
  assert.equal(r.status, 201, r.text);
  return { token: r.json.token, user: r.json.user, restaurant: r.json.restaurant };
}

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "cardapio-feat-"));
  app = createApp({
    dataDir: dir,
    demo: true,
    adminEmail: "saas@kutsakai.mz",
    adminPassword: "saas-password-99"
  });
  await new Promise((r) => app.server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${app.server.address().port}`;
});

after(async () => {
  await app.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test("SQLite: migra automaticamente de db.json e persiste sem precisar do JSON", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cardapio-sql-"));
  try {
    const jsonFile = path.join(tmp, "db.json");
    const sqliteFile = path.join(tmp, "db.sqlite");
    const legacy = {
      version: 1,
      restaurants: [{ id: "r1", slug: "antigo", name: "Restaurante Antigo", settings: {}, menu: { categories: [], dishes: [] } }],
      users: [], sessions: {}, tables: [], orders: [], waiterCalls: [], analytics: {}
    };
    fs.writeFileSync(jsonFile, JSON.stringify(legacy));

    const db1 = new DB(jsonFile, path.join(tmp, "backups"), { driver: "auto" });
    assert.equal(db1.driver, "sqlite");
    assert.equal(db1.data.restaurants.length, 1);
    assert.equal(db1.data.restaurants[0].slug, "antigo");
    db1.data.restaurants.push({ id: "r2", slug: "novo", name: "Novo SQLite", settings: {}, menu: { categories: [], dishes: [] } });
    db1.close();

    assert.ok(fs.existsSync(sqliteFile));
    // Apagar db.json prova que a leitura subsequente vem diretamente do SQLite
    fs.unlinkSync(jsonFile);
    const db2 = new DB(jsonFile, path.join(tmp, "backups"), { driver: "auto" });
    assert.equal(db2.data.restaurants.length, 2);
    assert.equal(db2.data.restaurants[1].slug, "novo");
    db2.close();
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("variantes, extras, horário por prato e PT/EN", async () => {
  clearRateLimits();
  const a = await register("Bistrô Global", "bistro@exemplo.mz");
  const full = (await call("GET", "/api/menu/full", { token: a.token })).json;
  full.categories[0].labelEn = "Appetizers";

  // Calcula uma janela garantidamente ativa e uma janela garantidamente inativa na hora local do servidor
  const local = new Date(Date.now() + app.cfg.tzOffsetMin * 60_000);
  const hhmm = (m) => `${String(Math.floor(m / 60) % 24).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
  const nowMin = local.getUTCHours() * 60 + local.getUTCMinutes();
  const activeStart = hhmm((nowMin + 1440 - 30) % 1440);
  const activeEnd = hhmm((nowMin + 30) % 1440);
  const closedStart = hhmm((nowMin + 120) % 1440);
  const closedEnd = hhmm((nowMin + 180) % 1440);

  const d0 = full.dishes[0];
  d0.nameEn = "Grilled Chicken";
  d0.descriptionEn = "With basil pesto";
  d0.variants = [
    { id: "media", name: "Média", nameEn: "Medium", price: 250 },
    { id: "grande", name: "Grande", nameEn: "Large", price: 400 }
  ];
  d0.extras = [
    { id: "queijo", name: "Queijo extra", nameEn: "Extra cheese", price: 50 },
    { id: "bacon", name: "Bacon", nameEn: "Bacon", price: 75 }
  ];
  d0.schedule = { enabled: true, start: activeStart, end: activeEnd, days: [] };

  const d1 = full.dishes[1];
  d1.schedule = { enabled: true, start: closedStart, end: closedEnd, days: [] };

  const put = await call("PUT", "/api/menu", { token: a.token, body: { categories: full.categories, dishes: full.dishes } });
  assert.equal(put.status, 200);

  const pub = (await call("GET", `/api/menu?slug=${a.restaurant.slug}`)).json;
  assert.equal(pub.categories[0].labelEn, "Appetizers");
  assert.ok(pub.dishes.some((d) => d.id === d0.id));
  assert.ok(!pub.dishes.some((d) => d.id === d1.id), "prato fora de horário não aparece no menu público");
  const pubD0 = pub.dishes.find((d) => d.id === d0.id);
  assert.equal(pubD0.nameEn, "Grilled Chicken");
  assert.equal(pubD0.variants.length, 2);
  assert.equal(pubD0.extras.length, 2);

  // Pedido fora do horário deve falhar com 409
  const closedOrder = await call("POST", "/api/orders", {
    body: { restaurantId: a.restaurant.id, sessionId: "sess-sch", items: [{ dishId: d1.id, qty: 1 }] }
  });
  assert.equal(closedOrder.status, 409);

  // Pedido com variante Grande (400) + extras Queijo (50) + Bacon (75) x 2 = 1050 MT calculado no servidor
  const ord = await call("POST", "/api/orders", {
    body: {
      restaurantId: a.restaurant.id,
      sessionId: "sess-var",
      mesa: "7",
      items: [{ dishId: d0.id, variantId: "grande", extraIds: ["queijo", "bacon", "queijo"], qty: 2, price: 1 }]
    }
  });
  assert.equal(ord.status, 201, ord.text);
  assert.equal(ord.json.order.total, 1050);
  assert.match(ord.json.order.items[0].name, /\(Grande\)/);
  assert.match(ord.json.order.items[0].name, /Queijo extra/);
});

test("equipa e permissões: dono, cozinha e garçom", async () => {
  clearRateLimits();
  const owner = await register("Equipa Grill", "owner-eq@exemplo.mz");

  // Criar cozinha e garçom
  const cRes = await call("POST", "/api/team", {
    token: owner.token,
    body: { name: "Chef Cozinha", email: "cozinha@exemplo.mz", password: "senha-cozinha-1", role: "cozinha" }
  });
  assert.equal(cRes.status, 201);
  assert.equal(cRes.json.member.role, "cozinha");

  const gRes = await call("POST", "/api/team", {
    token: owner.token,
    body: { name: "Garçom João", email: "garcom-eq@exemplo.mz", password: "senha-garcom-1", role: "garcom" }
  });
  assert.equal(gRes.status, 201);

  const teamList = await call("GET", "/api/team", { token: owner.token });
  assert.equal(teamList.status, 200);
  assert.equal(teamList.json.members.length, 3);

  const cookTok = (await call("POST", "/api/auth/login", { body: { email: "cozinha@exemplo.mz", password: "senha-cozinha-1" } })).json.token;
  const waiterTok = (await call("POST", "/api/auth/login", { body: { email: "garcom-eq@exemplo.mz", password: "senha-garcom-1" } })).json.token;

  // Criar pedido e chamada de garçom
  const dish = (await call("GET", `/api/menu?slug=${owner.restaurant.slug}`)).json.dishes[0];
  const ord = (await call("POST", "/api/orders", {
    body: { restaurantId: owner.restaurant.id, sessionId: "s-eq", mesa: "2", items: [{ dishId: dish.id, qty: 1 }] }
  })).json.order;
  const wc = (await call("POST", "/api/call-waiter", {
    body: { restaurantId: owner.restaurant.id, mesa: "2", note: "Atendimento" }
  })).json.call;

  // Cozinha: pode ver e atualizar pedidos; bloqueada em menu, métricas, chamadas de garçom e equipa
  assert.equal((await call("GET", "/api/orders", { token: cookTok })).status, 200);
  assert.equal((await call("PATCH", `/api/orders/${ord.id}`, { token: cookTok, body: { status: "preparo" } })).status, 200);
  assert.equal((await call("GET", "/api/menu/full", { token: cookTok })).status, 403);
  assert.equal((await call("GET", "/api/waiter-calls", { token: cookTok })).status, 403);
  assert.equal((await call("GET", "/api/metrics", { token: cookTok })).status, 403);
  assert.equal((await call("GET", "/api/team", { token: cookTok })).status, 403);

  // Garçom: pode ver/atualizar chamadas e ver pedidos/mesas; bloqueado em editar menu, criar mesas e equipa
  assert.equal((await call("GET", "/api/waiter-calls", { token: waiterTok })).status, 200);
  assert.equal((await call("PATCH", `/api/waiter-calls/${wc.id}`, { token: waiterTok, body: { status: "atendido" } })).status, 200);
  assert.equal((await call("GET", "/api/tables", { token: waiterTok })).status, 200);
  assert.equal((await call("POST", "/api/tables", { token: waiterTok, body: { number: "99" } })).status, 403);
  assert.equal((await call("GET", "/api/menu/full", { token: waiterTok })).status, 403);

  // Remover colaborador invalida a sua sessão
  assert.equal((await call("DELETE", `/api/team/${cRes.json.member.id}`, { token: owner.token })).status, 200);
  assert.equal((await call("GET", "/api/orders", { token: cookTok })).status, 401);
});

test("recuperação de senha via token", async () => {
  clearRateLimits();
  await register("Recupera Bar", "recupera@exemplo.mz");
  const forgot = await call("POST", "/api/auth/forgot", { body: { email: "recupera@exemplo.mz" } });
  assert.equal(forgot.status, 200);
  assert.ok(forgot.json.previewResetUrl, "em modo demo sem SMTP devolve previewResetUrl");

  const token = forgot.json.previewResetUrl.split("#recuperar=")[1];
  assert.ok(token);

  const reset = await call("POST", "/api/auth/reset", { body: { token, password: "nova-senha-segura" } });
  assert.equal(reset.status, 200);

  // Token usado não pode ser reutilizado
  assert.equal((await call("POST", "/api/auth/reset", { body: { token, password: "outra-senha-123" } })).status, 400);

  // Login antigo falha, login novo entra
  assert.equal((await call("POST", "/api/auth/login", { body: { email: "recupera@exemplo.mz", password: "senha-segura-1" } })).status, 401);
  assert.equal((await call("POST", "/api/auth/login", { body: { email: "recupera@exemplo.mz", password: "nova-senha-segura" } })).status, 200);
});

test("painel SaaS /admin: planos, suspensão, reset-link e remoção", async () => {
  clearRateLimits();
  const r = await register("Cliente SaaS", "cliente-saas@exemplo.mz");

  assert.equal((await fetch(base + "/admin")).status, 200);
  assert.equal((await call("GET", "/api/admin/overview")).status, 401);
  assert.equal((await call("POST", "/api/admin/login", { body: { email: "saas@kutsakai.mz", password: "errada" } })).status, 401);

  const adm = await call("POST", "/api/admin/login", { body: { email: "saas@kutsakai.mz", password: "saas-password-99" } });
  assert.equal(adm.status, 200);
  const adminTok = adm.json.token;

  const ov = await call("GET", "/api/admin/overview", { token: adminTok });
  assert.equal(ov.status, 200);
  assert.ok(ov.json.summary.restaurants >= 1);
  assert.ok(ov.json.restaurants.some((x) => x.id === r.restaurant.id));

  // Alterar plano e suspender restaurante
  const patch = await call("PATCH", `/api/admin/restaurants/${r.restaurant.id}`, {
    token: adminTok,
    body: { plan: "pro", maxDishes: 80, active: false }
  });
  assert.equal(patch.status, 200);
  assert.equal(patch.json.restaurant.plan, "pro");
  assert.equal(patch.json.restaurant.active, false);

  // Restaurante suspenso bloqueado no cardápio público e no login
  assert.equal((await call("GET", `/api/menu?slug=${r.restaurant.slug}`)).status, 403);
  assert.equal((await call("POST", "/api/auth/login", { body: { email: "cliente-saas@exemplo.mz", password: "senha-segura-1" } })).status, 403);

  // Reativar e gerar link de recuperação
  await call("PATCH", `/api/admin/restaurants/${r.restaurant.id}`, { token: adminTok, body: { active: true } });
  assert.equal((await call("GET", `/api/menu?slug=${r.restaurant.slug}`)).status, 200);

  const rl = await call("POST", `/api/admin/restaurants/${r.restaurant.id}/reset-link`, { token: adminTok });
  assert.equal(rl.status, 200);
  assert.match(rl.json.resetUrl, /\/painel#recuperar=/);

  // Remover restaurante pelo admin
  assert.equal((await call("DELETE", `/api/admin/restaurants/${r.restaurant.id}`, { token: adminTok })).status, 200);
  assert.equal((await call("GET", `/api/menu?slug=${r.restaurant.slug}`)).status, 404);
});

test("manifest PWA dinâmico por restaurante", async () => {
  clearRateLimits();
  const r = await register("Café PWA", "pwa@exemplo.mz");
  await call("PUT", "/api/settings", { token: r.token, body: { theme: "creme" } });

  const manRes = await fetch(`${base}/r/${r.restaurant.slug}/manifest.webmanifest`);
  assert.equal(manRes.status, 200);
  const man = await manRes.json();
  assert.equal(man.name, "Café PWA");
  assert.equal(man.start_url, `/r/${r.restaurant.slug}`);
  assert.equal(man.theme_color, "#f4ecdc");

  const htmlRes = await fetch(`${base}/r/${r.restaurant.slug}`);
  const html = await htmlRes.text();
  assert.match(html, new RegExp(`href="/r/${r.restaurant.slug}/manifest\\.webmanifest"`));
});
