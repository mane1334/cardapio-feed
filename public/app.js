/* Cardápio em feed — cliente.
 * Feed vertical, categorias, favoritos, pedido com bandeja, acompanhamento do pedido,
 * 5 temas, estatísticas por prato enviadas ao servidor e cache offline do menu.
 */
(() => {
  "use strict";

  const qs = new URLSearchParams(location.search);
  const slug = qs.get("slug") || (location.pathname.match(/^\/r\/([^/]+)/) || [])[1] || "";
  const mesa = (qs.get("mesa") || "").replace(/[^\w-]/g, "").slice(0, 12);
  const preview = qs.get("preview") === "1"; // dentro do painel: não conta estatísticas nem pedidos

  const THEME_COLOR = { noite: "#0b0b0b", creme: "#f4ecdc", floresta: "#08140d", brasa: "#140605", oceano: "#06121f" };
  const VISIBLE_RATIO = 0.6;
  const MIN_VIEW_MS = 700;

  const I18N = {
    pt: {
      bestSeller: "Best seller", soldOut: "Esgotado",
      details: "Detalhes", save: "Guardar", share: "Enviar",
      order: "Pedir", choose: "Escolher", from: "Desde",
      addToOrder: "Adicionar ao pedido", add: "Adicionar",
      shareDish: "Enviar este prato",
      yourOrder: "O teu pedido", total: "Total", minOrder: "Pedido mínimo",
      yourName: "O teu nome", optional: "Opcional", notes: "Observações",
      notesPh: "Sem cebola, bem passado…",
      sendKitchen: "Enviar à cozinha", sending: "A enviar…", tryAgain: "Tentar de novo",
      viewOrder: "Ver pedido", item: "item", items: "itens",
      orderTitle: "Pedido", myOrders: "Os meus pedidos",
      noOrders: "Ainda não fizeste nenhum pedido.",
      cancelOrder: "Cancelar pedido", orderCancelled: "Pedido cancelado",
      noMesa: "Sem mesa", mesa: "Mesa",
      callWaiter: "Chamar garçom",
      mesaHint: "Indica o número ou nome da tua mesa para o garçom saber onde ir:",
      mesaSelected: (m) => `Mesa ${m} selecionada.`,
      whatNeed: "O que precisas?",
      alreadyCalled: "Garçom já chamado", notifying: "A avisar o garçom…",
      calledToast: (r, m) => `✔ Garçom avisado (${r}) para a mesa ${m}!`,
      askMesaToast: "Por favor indica o número ou nome da tua mesa.",
      infoMesa: (m) => `Estás na mesa ${m}. Os pedidos chegam diretamente à cozinha.`,
      whatsapp: "Falar no WhatsApp",
      linkCopied: "Link copiado", previewNoOrder: "Pré-visualização: o pedido não é enviado",
      previewNoWaiter: "Pré-visualização: o sinal não é enviado",
      orderReady: (c) => `Pedido ${c} pronto!`,
      addedToast: (n) => `${n} adicionado!`,
      variantTitle: "Escolhe a opção", extrasTitle: "Adicionais",
      availableHours: (s, e) => `Disponível das ${s} às ${e}`,
      emptyMenu: "O cardápio ainda está vazio ou fora do horário. Volta daqui a pouco.",
      steps: ["Recebido", "Preparo", "Pronto", "Entregue"],
      status: { novo: "Recebido", preparo: "Em preparo", pronto: "Pronto", entregue: "Entregue", cancelado: "Cancelado" },
      reasons: [
        { key: "Atendimento", label: "Atendimento", icon: "🙋" },
        { key: "Pedir a conta", label: "Pedir a conta", icon: "🧾" },
        { key: "Pagar no cartão / POS", label: "Pagar no cartão / POS", icon: "💳" },
        { key: "Mais água / copos", label: "Mais água / copos", icon: "💧" },
        { key: "Talheres / guardanapos", label: "Talheres / guardanapos", icon: "🍴" },
        { key: "Limpar a mesa", label: "Limpar a mesa", icon: "🧽" }
      ]
    },
    en: {
      bestSeller: "Best seller", soldOut: "Sold out",
      details: "Details", save: "Save", share: "Share",
      order: "Order", choose: "Choose", from: "From",
      addToOrder: "Add to order", add: "Add",
      shareDish: "Share this dish",
      yourOrder: "Your order", total: "Total", minOrder: "Minimum order",
      yourName: "Your name", optional: "Optional", notes: "Notes",
      notesPh: "No onions, well done…",
      sendKitchen: "Send to kitchen", sending: "Sending…", tryAgain: "Try again",
      viewOrder: "View order", item: "item", items: "items",
      orderTitle: "Order", myOrders: "My orders",
      noOrders: "You haven't placed any orders yet.",
      cancelOrder: "Cancel order", orderCancelled: "Order cancelled",
      noMesa: "No table", mesa: "Table",
      callWaiter: "Call waiter",
      mesaHint: "Enter your table number or name so the waiter knows where to go:",
      mesaSelected: (m) => `Table ${m} selected.`,
      whatNeed: "What do you need?",
      alreadyCalled: "Waiter already called", notifying: "Notifying waiter…",
      calledToast: (r, m) => `✔ Waiter notified (${r}) for table ${m}!`,
      askMesaToast: "Please enter your table number or name.",
      infoMesa: (m) => `You are at table ${m}. Orders go straight to the kitchen.`,
      whatsapp: "Chat on WhatsApp",
      linkCopied: "Link copied", previewNoOrder: "Preview: order is not sent",
      previewNoWaiter: "Preview: signal is not sent",
      orderReady: (c) => `Order ${c} is ready!`,
      addedToast: (n) => `${n} added!`,
      variantTitle: "Choose an option", extrasTitle: "Add-ons",
      availableHours: (s, e) => `Available ${s} – ${e}`,
      emptyMenu: "Menu is empty or outside serving hours. Check back soon.",
      steps: ["Received", "Preparing", "Ready", "Served"],
      status: { novo: "Received", preparo: "Preparing", pronto: "Ready", entregue: "Served", cancelado: "Cancelled" },
      reasons: [
        { key: "Atendimento", label: "Service", icon: "🙋" },
        { key: "Pedir a conta", label: "Ask for the bill", icon: "🧾" },
        { key: "Pagar no cartão / POS", label: "Pay by card / POS", icon: "💳" },
        { key: "Mais água / copos", label: "Water / glasses", icon: "💧" },
        { key: "Talheres / guardanapos", label: "Cutlery / napkins", icon: "🍴" },
        { key: "Limpar a mesa", label: "Clean the table", icon: "🧽" }
      ]
    }
  };

  const $ = (id) => document.getElementById(id);
  const $feed = $("feed");
  const $chips = $("chips");
  const $tray = $("trayBar");
  const $waiterBtn = $("waiterBtn");
  const $langBtn = $("langBtn");
  const $sheetRoot = $("sheetRoot");

  let activeMesa = mesa || "";

  const saveData = (navigator.connection && navigator.connection.saveData) || matchMedia("(prefers-reduced-motion: reduce)").matches;

  /* ---------- armazenamento (tolerante a falhas) ---------- */
  const store = {
    get(key, fallback) {
      try { const v = localStorage.getItem(key); return v == null ? fallback : JSON.parse(v); } catch (_) { return fallback; }
    },
    set(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch (_) { /* sem armazenamento */ } }
  };

  let lang = qs.get("lang") === "en" ? "en" : qs.get("lang") === "pt" ? "pt" : (store.get("cf.lang", "") || "");
  const T = () => I18N[lang === "en" ? "en" : "pt"];
  const pick = (ptVal, enVal) => (lang === "en" && enVal ? enVal : ptVal);
  const dName = (d) => pick(d.name, d.nameEn);
  const dDesc = (d) => pick(d.description, d.descriptionEn);
  const cLabel = (c) => pick(c.label, c.labelEn);
  const optName = (o) => pick(o.name, o.nameEn);

  const sessionId = (() => {
    let s = store.get("cf.sid", "");
    if (!s) { s = Math.random().toString(36).slice(2) + Date.now().toString(36); store.set("cf.sid", s); }
    return s;
  })();

  /* ---------- estado ---------- */
  let data = null; // { restaurant, categories, dishes }
  let settings = {};
  const byId = new Map();
  let favs = store.get(`cf.fav.${slug}`, {});

  // Carrinho suporta formato antigo ({ dishId: qty }) e novo ([{ key, dishId, variantId, extraIds, qty, note }])
  function loadCart() {
    const raw = store.get(`cf.cart.${slug}`, []);
    const map = new Map();
    if (Array.isArray(raw)) {
      for (const it of raw) {
        if (it && it.dishId && it.qty > 0) map.set(it.key || it.dishId, it);
      }
    } else if (raw && typeof raw === "object") {
      for (const [dishId, qty] of Object.entries(raw)) {
        if (Number(qty) > 0) map.set(dishId, { key: dishId, dishId, variantId: null, extraIds: [], qty: Number(qty), note: "" });
      }
    }
    return map;
  }
  let cart = loadCart();
  let muted = true;
  let myOrders = [];
  let ordersSheetOpen = false;

  /* ---------- util ---------- */
  function el(tag, props = {}, children = []) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (v == null || v === false) continue;
      if (k === "class") n.className = v;
      else if (k === "text") n.textContent = v;
      else if (k === "html") n.innerHTML = v; // só com strings estáticas do código
      else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
      else n.setAttribute(k, v === true ? "" : v);
    }
    for (const c of [].concat(children)) if (c != null && c !== false) n.append(c);
    return n;
  }

  const fmtNum = new Intl.NumberFormat("pt-PT", { maximumFractionDigits: 0 });
  const money = (v) => `${fmtNum.format(v)} ${settings.currency || "MT"}`;

  let toastTimer;
  function toast(msg) {
    const t = $("toast");
    t.textContent = msg;
    t.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove("show"), 2600);
  }

  async function api(path, opts = {}) {
    const res = await fetch(path, {
      ...opts,
      headers: { "Content-Type": "application/json", ...(opts.headers || {}) },
      body: opts.body ? JSON.stringify(opts.body) : undefined
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.error || "Algo correu mal. Tenta de novo.");
    return json;
  }

  const ICON = {
    heart: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20.500s-8-4.900-8-11A4.500 4.500 0 0 1 12 6.800 4.500 4.500 0 0 1 20 9.500c0 6.100-8 11-8 11z"/></svg>',
    share: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v12M7.500 7.500 12 3l4.500 4.500M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7"/></svg>',
    mute: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 10v4h4l5 4V6L7 10H3zm13.600 2 2.400-2.400-1.400-1.400-2.400 2.400-2.400-2.400-1.400 1.400 2.400 2.400-2.400 2.400 1.400 1.400 2.400-2.400 2.400 2.400 1.400-1.400L16.600 12z"/></svg>',
    sound: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 10v4h4l5 4V6L7 10H3zm13.500 2a4.500 4.500 0 0 0-2.500-4v8a4.500 4.500 0 0 0 2.500-4z"/></svg>',
    info: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5v.01"/></svg>',
    bell: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9M13.73 21a2 2 0 0 1-3.46 0"/></svg>'
  };

  /* ---------- tema ---------- */
  function luminance(hex) {
    const n = parseInt(hex.slice(1), 16);
    const f = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
    return 0.2126 * f((n >> 16) & 255) + 0.7152 * f((n >> 8) & 255) + 0.0722 * f(n & 255);
  }

  function applyTheme(s) {
    const theme = THEME_COLOR[qs.get("theme")] ? qs.get("theme") : THEME_COLOR[s.theme] ? s.theme : "noite";
    document.documentElement.dataset.theme = theme;
    const root = document.documentElement.style;
    if (/^#[0-9a-f]{6}$/i.test(s.accent || "")) {
      root.setProperty("--accent", s.accent);
      root.setProperty("--accent-ink", luminance(s.accent) > 0.38 ? "#111111" : "#ffffff");
    } else {
      root.removeProperty("--accent");
      root.removeProperty("--accent-ink");
    }
    document.querySelector('meta[name="theme-color"]').setAttribute("content", THEME_COLOR[theme]);
  }

  /* ---------- estatísticas ---------- */
  const pending = new Map();
  const viewing = new Map();

  function bump(id, key, v = 1) {
    const p = pending.get(id) || { d: id, views: 0, ms: 0, favs: 0, taps: 0 };
    p[key] += v;
    pending.set(id, p);
  }

  function startView(id) {
    if (!viewing.has(id)) viewing.set(id, { t0: performance.now(), counted: false });
  }

  function commit(id, entry, now) {
    const elapsed = now - entry.t0;
    if (!entry.counted) {
      if (elapsed < MIN_VIEW_MS) return;
      entry.counted = true;
      bump(id, "views");
    }
    bump(id, "ms", Math.round(elapsed));
    entry.t0 = now;
  }

  function stopView(id) {
    const entry = viewing.get(id);
    if (!entry) return;
    viewing.delete(id);
    commit(id, entry, performance.now());
  }

  function flush(beacon = false) {
    if (preview || !data) return;
    const now = performance.now();
    for (const [id, entry] of viewing) commit(id, entry, now);
    const events = [...pending.values()];
    pending.clear();
    const body = JSON.stringify({ restaurantId: data.restaurant.id, sessionId, mesa, events });
    if (beacon && navigator.sendBeacon) {
      navigator.sendBeacon("/api/track", new Blob([body], { type: "application/json" }));
      return;
    }
    fetch("/api/track", { method: "POST", headers: { "Content-Type": "application/json" }, body, keepalive: true })
      .then((r) => { if (!r.ok) throw new Error(r.status); })
      .catch(() => { for (const e of events) for (const k of ["views", "ms", "favs", "taps"]) bump(e.d, k, e[k]); });
  }

  /* ---------- carrinho (suporta variantes e extras) ---------- */
  const hasOptions = (dish) => Boolean((dish.variants && dish.variants.length) || (dish.extras && dish.extras.length));
  const cartKey = (dishId, variantId, extraIds = []) => `${dishId}::${variantId || ""}::${[...extraIds].sort().join(",")}`;

  function itemUnitPrice(it) {
    const dish = byId.get(it.dishId);
    if (!dish) return 0;
    let base = dish.price;
    if (it.variantId && Array.isArray(dish.variants)) {
      const v = dish.variants.find((x) => x.id === it.variantId);
      if (v) base = v.price;
    } else if (Array.isArray(dish.variants) && dish.variants.length) {
      base = dish.variants[0].price;
    }
    let extraSum = 0;
    if (Array.isArray(it.extraIds) && Array.isArray(dish.extras)) {
      for (const eid of it.extraIds) {
        const ex = dish.extras.find((x) => x.id === eid);
        if (ex) extraSum += ex.price;
      }
    }
    return base + extraSum;
  }

  function dishDisplayPrice(dish) {
    if (Array.isArray(dish.variants) && dish.variants.length) {
      return Math.min(...dish.variants.map((v) => v.price));
    }
    return dish.price;
  }

  const cartCount = () => [...cart.values()].reduce((n, it) => n + it.qty, 0);
  const cartTotal = () => [...cart.values()].reduce((n, it) => n + itemUnitPrice(it) * it.qty, 0);
  const dishCartQty = (dishId) => [...cart.values()].filter((it) => it.dishId === dishId).reduce((n, it) => n + it.qty, 0);

  function persistCart() { store.set(`cf.cart.${slug}`, [...cart.values()]); }

  function refreshDishBuy(dishId) {
    const dish = byId.get(dishId);
    if (!dish) return;
    const buy = $feed.querySelector(`[data-id="${CSS.escape(dishId)}"] .buy`);
    if (buy) renderBuy(buy, dish);
  }

  function addToCart(dishId, { variantId = null, extraIds = [], qty = 1, note = "" } = {}) {
    const dish = byId.get(dishId);
    if (!dish || dish.soldOut) return;
    const key = cartKey(dishId, variantId, extraIds);
    const prev = cart.get(key);
    const nextQty = Math.min(20, (prev?.qty || 0) + qty);
    cart.set(key, { key, dishId, variantId, extraIds: [...extraIds].sort(), qty: nextQty, note: note || prev?.note || "" });
    persistCart();
    refreshDishBuy(dishId);
    updateTray();
  }

  function setCartEntryQty(key, qty) {
    const entry = cart.get(key);
    if (!entry) return;
    qty = Math.max(0, Math.min(20, qty));
    if (qty === 0) cart.delete(key);
    else entry.qty = qty;
    persistCart();
    refreshDishBuy(entry.dishId);
    updateTray();
  }

  function setQty(id, qty) {
    const dish = byId.get(id);
    if (!dish || dish.soldOut) return;
    qty = Math.max(0, Math.min(20, qty));
    const key = cartKey(id, null, []);
    if (qty === 0) cart.delete(key);
    else cart.set(key, { key, dishId: id, variantId: null, extraIds: [], qty, note: "" });
    persistCart();
    refreshDishBuy(id);
    updateTray();
  }

  /* ---------- feed ---------- */
  function renderBuy(host, dish) {
    const t = T();
    const minP = dishDisplayPrice(dish);
    const priceLabel = (dish.variants && dish.variants.length > 1) ? `${t.from} ${money(minP)}` : money(minP);
    host.replaceChildren(el("span", { class: "price", text: priceLabel }));
    if (dish.soldOut || !settings.orderingEnabled) return;
    const qty = dishCartQty(dish.id);
    if (hasOptions(dish)) {
      const btnText = qty ? `${t.choose} (${qty})` : t.order;
      host.append(el("button", { class: "order", type: "button", text: btnText, onclick: () => dishOptionsSheet(dish) }));
      return;
    }
    if (!qty) {
      host.append(el("button", { class: "order", type: "button", text: t.order, onclick: () => setQty(dish.id, 1) }));
    } else {
      host.append(el("div", { class: "stepper" }, [
        el("button", { type: "button", "aria-label": "Menos um", text: "−", onclick: () => setQty(dish.id, qty - 1) }),
        el("b", { text: String(qty) }),
        el("button", { type: "button", "aria-label": "Mais um", text: "+", onclick: () => setQty(dish.id, qty + 1) })
      ]));
    }
  }

  /* ---------- mídias e slider ---------- */
  function getDishMedia(dish) {
    const list = [];
    const videos = Array.isArray(dish.videos) && dish.videos.length ? dish.videos : (dish.video ? [dish.video] : []);
    const images = Array.isArray(dish.images) && dish.images.length ? dish.images : (dish.image ? [dish.image] : []);

    for (const v of videos) list.push({ type: "video", url: v, poster: dish.poster });
    for (const img of images) list.push({ type: "image", url: img });

    if (!list.length) list.push({ type: "empty" });
    return list;
  }

  function buildMedia(dish) {
    const mediaList = getDishMedia(dish);
    const media = el("div", { class: "media" });
    media.style.setProperty("--c1", dish.colors?.[0] || "#222");
    media.style.setProperty("--c2", dish.colors?.[1] || "#555");

    if (mediaList.length === 1 && mediaList[0].type === "empty") {
      media.classList.add("plain");
      media.append(el("div", { class: "art", "aria-hidden": "true", text: dish.emoji || "🍽️" }));
      return media;
    }

    const slider = el("div", { class: "media-slider" });
    const dots = mediaList.length > 1 ? el("div", { class: "media-dots" }) : null;

    mediaList.forEach((m, idx) => {
      const slide = el("div", { class: `media-slide ${m.type}`, "data-idx": String(idx) });
      if (m.type === "image") {
        slide.append(el("img", { src: m.url, alt: dName(dish), loading: idx === 0 ? "eager" : "lazy", decoding: "async" }));
      } else if (m.type === "video" && !saveData) {
        const video = el("video", {
          muted: true, loop: true, playsinline: true, preload: "none", "data-src": m.url
        });
        if (m.poster) video.setAttribute("poster", m.poster);
        video.muted = muted;
        slide.append(video);
      }
      slider.append(slide);

      if (dots) {
        dots.append(el("span", { class: `dot${idx === 0 ? " active" : ""}` }));
      }
    });

    media.append(slider);

    if (dots) {
      media.append(dots);
      slider.addEventListener("scroll", () => {
        const width = slider.clientWidth || 1;
        const activeIdx = Math.round(slider.scrollLeft / width);
        dots.querySelectorAll(".dot").forEach((d, i) => d.classList.toggle("active", i === activeIdx));
      }, { passive: true });
    }

    if (mediaList.length > 1) {
      const prev = el("button", {
        class: "slide-nav prev", type: "button", "aria-label": "Anterior",
        onclick: (e) => { e.stopPropagation(); slider.scrollBy({ left: -slider.clientWidth, behavior: "smooth" }); }
      }, [el("span", { html: "&#10094;" })]);
      const next = el("button", {
        class: "slide-nav next", type: "button", "aria-label": "Próximo",
        onclick: (e) => { e.stopPropagation(); slider.scrollBy({ left: slider.clientWidth, behavior: "smooth" }); }
      }, [el("span", { html: "&#10095;" })]);
      media.append(prev, next);
    }

    return media;
  }

  function buildDish(dish) {
    const t = T();
    const tags = el("div", { class: "tags" });
    if (dish.soldOut) tags.append(el("span", { class: "tag out", text: t.soldOut }));
    if (dish.bestSeller) tags.append(el("span", { class: "tag hot", text: t.bestSeller }));
    for (const tg of dish.tags || []) tags.append(el("span", { class: "tag", text: tg }));

    const buy = el("div", { class: "buy" });
    renderBuy(buy, dish);

    const detail = el("button", { class: "act", type: "button", "aria-label": `${t.details} — ${dName(dish)}`, onclick: () => dishDetailSheet(dish) },
      [el("span", { class: "ico", html: ICON.info }), el("span", { text: t.details })]);

    const fav = el("button", {
      class: "act", type: "button", "aria-pressed": String(Boolean(favs[dish.id])), "aria-label": `${t.save} ${dName(dish)}`,
      onclick: (e) => {
        const on = !favs[dish.id];
        if (on) { favs[dish.id] = 1; bump(dish.id, "favs"); if (navigator.vibrate) navigator.vibrate(12); }
        else delete favs[dish.id];
        store.set(`cf.fav.${slug}`, favs);
        e.currentTarget.setAttribute("aria-pressed", String(on));
      }
    }, [el("span", { class: "ico", html: ICON.heart }), el("span", { text: t.save })]);

    const share = el("button", { class: "act", type: "button", "aria-label": `${t.share} ${dName(dish)}`, onclick: () => shareDish(dish) },
      [el("span", { class: "ico", html: ICON.share }), el("span", { text: t.share })]);

    const hasVid = Boolean((dish.videos && dish.videos.length) || dish.video);
    const sound = el("button", { class: "sound", type: "button", "aria-label": "Som / Sound", html: ICON.mute, onclick: toggleSound });

    const desc = dDesc(dish);
    const info = el("div", { class: "info" }, [
      el("div", { class: "text" }, [
        tags.childElementCount ? tags : null,
        el("h2", { class: "name", text: dName(dish) }),
        desc ? el("p", { class: "desc", text: desc }) : null,
        buy
      ]),
      el("div", { class: "side" }, [detail, fav, share])
    ]);

    const article = el("article", {
      class: "dish" + (hasVid && !saveData ? " has-video" : ""), "data-id": dish.id, "data-cat": dish.category, id: `p-${dish.id}`, "aria-label": dName(dish)
    }, [buildMedia(dish), el("div", { class: "shade" }), sound, info]);
    article.addEventListener("click", (e) => { if (!e.target.closest("button")) bump(dish.id, "taps"); });
    return article;
  }

  async function shareDish(dish) {
    const url = `${location.origin}/r/${data.restaurant.slug}${mesa ? `?mesa=${mesa}` : ""}#${dish.id}`;
    try {
      if (navigator.share) { await navigator.share({ title: `${dName(dish)} · ${data.restaurant.name}`, url }); return; }
      await navigator.clipboard.writeText(url);
      toast(T().linkCopied);
    } catch (_) { /* cancelado */ }
  }

  /* ---------- selector de variantes e extras ---------- */
  function dishOptionsSheet(dish) {
    const t = T();
    openSheet(dName(dish), (body) => {
      const variants = dish.variants || [];
      const extras = dish.extras || [];
      let selectedVariant = variants[0] ? variants[0].id : null;
      const selectedExtras = new Set();
      let qty = 1;

      const calcUnit = () => {
        const v = variants.find((x) => x.id === selectedVariant);
        let p = v ? v.price : dish.price;
        for (const eid of selectedExtras) {
          const ex = extras.find((x) => x.id === eid);
          if (ex) p += ex.price;
        }
        return p;
      };

      const desc = dDesc(dish);
      if (desc) body.append(el("p", { class: "muted", text: desc }));

      if (variants.length) {
        const pills = el("div", { class: "opt-pills" });
        const drawPills = () => {
          pills.replaceChildren(...variants.map((v) => el("button", {
            class: "opt-pill", type: "button", role: "radio",
            "aria-checked": String(v.id === selectedVariant),
            text: `${optName(v)} · ${money(v.price)}`,
            onclick: () => { selectedVariant = v.id; drawPills(); updateBtn(); }
          })));
        };
        drawPills();
        body.append(el("div", { class: "opt-group" }, [el("p", { class: "opt-title", text: t.variantTitle }), pills]));
      }

      if (extras.length) {
        const list = el("div", { class: "extra-list" });
        for (const ex of extras) {
          const cb = el("input", { type: "checkbox" });
          cb.addEventListener("change", () => {
            if (cb.checked) selectedExtras.add(ex.id); else selectedExtras.delete(ex.id);
            updateBtn();
          });
          list.append(el("label", { class: "extra-item" }, [
            el("span", { class: "e-left" }, [cb, optName(ex)]),
            el("span", { class: "e-price", text: `+ ${money(ex.price)}` })
          ]));
        }
        body.append(el("div", { class: "opt-group" }, [el("p", { class: "opt-title", text: t.extrasTitle }), list]));
      }

      const noteInput = el("input", { type: "text", maxlength: "120", placeholder: t.notesPh });
      body.append(el("label", { class: "field" }, [el("span", { text: `${t.notes} (${t.optional})` }), noteInput]));

      const qtyB = el("b", { text: "1" });
      const stepperRow = el("div", { class: "detail-buy", style: "margin-top:16px" }, [
        el("div", { class: "stepper", style: "background:var(--sheet-line);color:var(--sheet-fg)" }, [
          el("button", { type: "button", text: "−", onclick: () => { if (qty > 1) { qty--; qtyB.textContent = String(qty); updateBtn(); } } }),
          qtyB,
          el("button", { type: "button", text: "+", onclick: () => { if (qty < 20) { qty++; qtyB.textContent = String(qty); updateBtn(); } } })
        ])
      ]);

      const addBtn = el("button", { class: "order", type: "button" });
      const updateBtn = () => {
        addBtn.textContent = `${t.add} · ${money(calcUnit() * qty)}`;
      };
      updateBtn();
      addBtn.addEventListener("click", () => {
        addToCart(dish.id, { variantId: selectedVariant, extraIds: [...selectedExtras], qty, note: noteInput.value.trim() });
        closeSheet();
        toast(t.addedToast(dName(dish)));
      });
      stepperRow.append(addBtn);
      body.append(stepperRow);
    });
  }

  /* ---------- detalhes do prato ---------- */
  function dishDetailSheet(dish) {
    const t = T();
    bump(dish.id, "taps");
    openSheet(dName(dish), (body) => {
      const hero = el("div", { class: "detail-hero" });
      hero.style.setProperty("--c1", dish.colors?.[0] || "#222");
      hero.style.setProperty("--c2", dish.colors?.[1] || "#555");
      const mediaList = getDishMedia(dish);

      if (mediaList.length === 1 && mediaList[0].type === "empty") {
        hero.classList.add("plain");
        hero.append(el("div", { class: "detail-emoji", "aria-hidden": "true", text: dish.emoji || "🍽️" }));
      } else {
        const slider = el("div", { class: "detail-slider" });
        const dots = mediaList.length > 1 ? el("div", { class: "detail-dots" }) : null;

        mediaList.forEach((m, idx) => {
          const slide = el("div", { class: "detail-slide" });
          if (m.type === "image") {
            slide.append(el("img", { src: m.url, alt: dName(dish) }));
          } else if (m.type === "video") {
            const v = el("video", {
              src: m.url, controls: true, playsinline: true, muted: false, preload: "metadata"
            });
            if (m.poster) v.poster = m.poster;
            slide.append(v);
          }
          slider.append(slide);

          if (dots) {
            dots.append(el("span", { class: `dot${idx === 0 ? " active" : ""}` }));
          }
        });

        hero.append(slider);

        if (dots) {
          hero.append(dots);
          slider.addEventListener("scroll", () => {
            const width = slider.clientWidth || 1;
            const activeIdx = Math.round(slider.scrollLeft / width);
            dots.querySelectorAll(".dot").forEach((d, i) => d.classList.toggle("active", i === activeIdx));
          }, { passive: true });
        }
      }
      body.append(hero);

      if (dish.soldOut || dish.bestSeller || (dish.tags && dish.tags.length) || dish.schedule?.enabled) {
        const tags = el("div", { class: "tags", style: "margin: 14px 0 8px;" });
        if (dish.soldOut) tags.append(el("span", { class: "tag out", text: t.soldOut }));
        if (dish.bestSeller) tags.append(el("span", { class: "tag hot", text: t.bestSeller }));
        if (dish.schedule?.enabled) tags.append(el("span", { class: "tag", text: t.availableHours(dish.schedule.start, dish.schedule.end) }));
        for (const tg of dish.tags || []) tags.append(el("span", { class: "tag", text: tg }));
        body.append(tags);
      }

      const desc = dDesc(dish);
      if (desc) {
        body.append(el("p", { class: "detail-desc", text: desc }));
      }

      if (hasOptions(dish)) {
        const previewBox = el("div", { class: "detail-opts-preview" });
        if (dish.variants?.length) {
          previewBox.append(el("div", { text: `${t.variantTitle}: ${dish.variants.map((v) => `${optName(v)} (${money(v.price)})`).join(" · ")}` }));
        }
        if (dish.extras?.length) {
          previewBox.append(el("div", { class: "muted", style: "margin-top:4px", text: `${t.extrasTitle}: ${dish.extras.map((e) => `${optName(e)} (+${money(e.price)})`).join(" · ")}` }));
        }
        body.append(previewBox);
      }

      const buyRow = el("div", { class: "detail-buy" });
      buyRow.append(el("span", { class: "detail-price", text: money(dishDisplayPrice(dish)) }));
      if (!dish.soldOut && settings.orderingEnabled) {
        if (hasOptions(dish)) {
          buyRow.append(el("button", {
            class: "order", type: "button", text: t.choose,
            onclick: () => dishOptionsSheet(dish)
          }));
        } else {
          const qty = dishCartQty(dish.id);
          if (!qty) {
            buyRow.append(el("button", {
              class: "order", type: "button", text: t.addToOrder,
              onclick: () => { setQty(dish.id, 1); closeSheet(); toast(t.addedToast(dName(dish))); }
            }));
          } else {
            buyRow.append(el("div", { class: "stepper" }, [
              el("button", { type: "button", "aria-label": "Menos um", text: "−", onclick: () => { setQty(dish.id, qty - 1); dishDetailSheet(dish); } }),
              el("b", { text: String(qty) }),
              el("button", { type: "button", "aria-label": "Mais um", text: "+", onclick: () => { setQty(dish.id, qty + 1); dishDetailSheet(dish); } })
            ]));
          }
        }
      }
      body.append(buyRow);

      body.append(el("button", {
        class: "btn ghost", type: "button",
        text: t.shareDish,
        onclick: () => shareDish(dish)
      }));
    });
  }

  /* ---------- chamar garçom ---------- */
  let waiterCooldown = false;

  function callWaiterSheet() {
    const t = T();
    openSheet(t.callWaiter, (body) => {
      let currentMesa = activeMesa || mesa || store.get(`cf.mesa.${slug}`, "");
      let mesaInput;
      if (!currentMesa) {
        mesaInput = el("input", { type: "text", maxlength: "12", placeholder: "Ex: 4 ou mesaum", autocomplete: "off" });
        body.append(
          el("p", { text: t.mesaHint }),
          el("label", { class: "field" }, [el("span", { text: `${t.mesa} *` }), mesaInput])
        );
      } else {
        body.append(el("p", { class: "muted", text: t.mesaSelected(currentMesa) }));
      }

      body.append(el("p", { style: "font-weight:700; margin:12px 0 6px;", text: t.whatNeed }));

      let selectedReason = t.reasons[0];
      const optButtons = [];

      const updateConfirmBtn = () => {
        const mesaPart = currentMesa ? ` · ${t.mesa} ${currentMesa}` : "";
        btn.innerHTML = `<span style="display:inline-flex;align-items:center;gap:8px;justify-content:center">${ICON.bell} ${t.callWaiter} (${selectedReason.label})${mesaPart}</span>`;
      };

      const grid = el("div", { class: "waiter-options-grid" });
      t.reasons.forEach((r, idx) => {
        const optBtn = el("button", {
          class: "waiter-opt-btn" + (idx === 0 ? " active" : ""),
          type: "button",
          onclick: () => {
            selectedReason = r;
            optButtons.forEach((b) => b.classList.remove("active"));
            optBtn.classList.add("active");
            updateConfirmBtn();
          }
        }, [
          el("span", { class: "ico", text: r.icon }),
          el("span", { text: r.label })
        ]);
        optButtons.push(optBtn);
        grid.append(optBtn);
      });
      body.append(grid);

      const btn = el("button", { class: "btn", type: "button" });
      updateConfirmBtn();

      if (waiterCooldown) {
        btn.disabled = true;
        btn.textContent = t.alreadyCalled;
      }
      btn.addEventListener("click", async (e) => {
        if (e) e.preventDefault();
        if (preview) { toast(t.previewNoWaiter); return; }
        if (waiterCooldown) return;
        const targetMesa = (currentMesa || mesaInput?.value || "").trim().replace(/[^\w-]/g, "");
        if (!targetMesa) {
          toast(t.askMesaToast);
          mesaInput?.focus();
          return;
        }
        if (!currentMesa) {
          activeMesa = targetMesa;
          store.set(`cf.mesa.${slug}`, targetMesa);
          $("mesaLabel").textContent = `· ${t.mesa} ${targetMesa}`;
          currentMesa = targetMesa;
        }
        btn.disabled = true;
        btn.textContent = t.notifying;
        try {
          await api("/api/call-waiter", {
            method: "POST",
            body: { restaurantId: data.restaurant.id, mesa: targetMesa, note: selectedReason.label }
          });
          waiterCooldown = true;
          toast(t.calledToast(selectedReason.label, targetMesa));
          if (navigator.vibrate) {
            try { navigator.vibrate([80, 40, 80]); } catch (_) {}
          }
          closeSheet();
          setTimeout(() => { waiterCooldown = false; }, 60_000);
        } catch (err) {
          toast(err.message);
          btn.disabled = false;
          btn.innerHTML = `<span style="display:inline-flex;align-items:center;gap:8px;justify-content:center">${ICON.bell} ${t.tryAgain}</span>`;
        }
      });
      body.append(btn);
    });
  }

  function toggleSound() {
    muted = !muted;
    for (const v of $feed.querySelectorAll("video")) v.muted = muted;
    for (const b of $feed.querySelectorAll(".sound")) b.innerHTML = muted ? ICON.mute : ICON.sound;
  }

  /* ---------- categorias ---------- */
  let chipDefs = [];

  function renderChips() {
    const t = T();
    chipDefs = [];
    if (data.dishes.some((d) => d.bestSeller)) chipDefs.push({ id: "__best", label: t.bestSeller, first: data.dishes.find((d) => d.bestSeller) });
    for (const c of data.categories) chipDefs.push({ id: c.id, label: cLabel(c), first: data.dishes.find((d) => d.category === c.id) });
    $chips.replaceChildren(...chipDefs.filter((c) => c.first).map((c) => el("button", {
      class: "chip", type: "button", "data-cat": c.id, text: c.label,
      onclick: () => {
        $(`p-${c.first.id}`)?.scrollIntoView({ behavior: "smooth", block: "start" });
        setActiveChip(c.id);
      }
    })));
  }

  function setActiveChip(catId) {
    for (const chip of $chips.children) {
      const on = chip.dataset.cat === catId;
      chip.setAttribute("aria-current", String(on));
      if (on) chip.scrollIntoView({ inline: "center", block: "nearest", behavior: "smooth" });
    }
  }

  /* ---------- observação do scroll ---------- */
  function observe() {
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) {
        const node = e.target;
        const id = node.dataset.id;
        if (e.isIntersecting && e.intersectionRatio >= VISIBLE_RATIO) {
          startView(id);
          const dish = byId.get(id);
          setActiveChip(dish.category);
          const vids = node.querySelectorAll("video");
          for (const v of vids) {
            if (!v.src && v.dataset.src) v.src = v.dataset.src;
            v.muted = muted;
            v.play().catch(() => {});
          }
        } else {
          stopView(id);
          for (const v of node.querySelectorAll("video")) v.pause();
        }
      }
    }, { root: $feed, threshold: [0, VISIBLE_RATIO, 1] });

    const pre = new IntersectionObserver((entries) => {
      for (const e of entries) {
        for (const v of e.target.querySelectorAll("video")) {
          if (e.isIntersecting && !v.src && v.dataset.src) { v.preload = "metadata"; v.src = v.dataset.src; }
        }
      }
    }, { root: $feed, rootMargin: "100% 0px 100% 0px" });

    for (const node of $feed.children) { io.observe(node); pre.observe(node); }
  }

  /* ---------- painéis (sheets) ---------- */
  let closeSheet = () => {};

  function openSheet(title, build) {
    const existingSheet = $sheetRoot.querySelector(".sheet");
    if (existingSheet) {
      existingSheet.setAttribute("aria-label", title);
      const h2 = existingSheet.querySelector("h2");
      if (h2) h2.textContent = title;
      const b = existingSheet.querySelector(".body");
      if (b) {
        b.replaceChildren();
        build(b);
        return;
      }
    }
    closeSheet();
    document.body.classList.add("sheet-open");
    const body = el("div", { class: "body" });
    const sheet = el("section", { class: "sheet", role: "dialog", "aria-modal": "true", "aria-label": title }, [
      el("div", { class: "grab" }),
      el("header", {}, [el("h2", { text: title }), el("button", { class: "x", type: "button", "aria-label": "Fechar", text: "✕", onclick: () => closeSheet() })]),
      body
    ]);
    const backdrop = el("div", { class: "backdrop", onclick: () => closeSheet() });
    const onKey = (e) => { if (e.key === "Escape") closeSheet(); };
    document.addEventListener("keydown", onKey);
    $sheetRoot.replaceChildren(backdrop, sheet);
    closeSheet = () => {
      document.removeEventListener("keydown", onKey);
      document.body.classList.remove("sheet-open");
      $sheetRoot.replaceChildren();
      ordersSheetOpen = false;
      closeSheet = () => {};
    };
    build(body);
    try { sheet.querySelector(".x")?.focus({ preventScroll: true }); } catch (_) {}
  }

  function infoSheet() {
    const t = T();
    openSheet(data.restaurant.name, (body) => {
      const welcomeTxt = pick(settings.welcome, settings.welcomeEn);
      if (welcomeTxt) body.append(el("p", { text: welcomeTxt }));
      const currentM = activeMesa || mesa || store.get(`cf.mesa.${slug}`, "");
      if (currentM) body.append(el("p", { class: "muted", text: t.infoMesa(currentM) }));
      if (settings.orderingEnabled) body.append(el("button", { class: "btn", type: "button", text: t.myOrders, onclick: ordersSheet }));
      body.append(el("button", {
        class: "btn ghost", type: "button",
        html: `<span style="display:inline-flex;align-items:center;gap:8px;justify-content:center">${ICON.bell} ${t.callWaiter}</span>`,
        onclick: () => callWaiterSheet()
      }));
      if (settings.whatsapp) body.append(el("a", { class: "btn ghost", href: `https://wa.me/${settings.whatsapp}`, target: "_blank", rel: "noopener", text: t.whatsapp }));
      if (settings.instagram) body.append(el("a", { class: "btn ghost", href: `https://instagram.com/${settings.instagram}`, target: "_blank", rel: "noopener", text: `Instagram @${settings.instagram}` }));
    });
  }

  /* ---------- bandeja e pedidos ---------- */
  function entrySubtitle(entry, dish) {
    const parts = [];
    if (entry.variantId && Array.isArray(dish.variants)) {
      const v = dish.variants.find((x) => x.id === entry.variantId);
      if (v) parts.push(optName(v));
    }
    if (Array.isArray(entry.extraIds) && Array.isArray(dish.extras)) {
      for (const eid of entry.extraIds) {
        const ex = dish.extras.find((x) => x.id === eid);
        if (ex) parts.push(`+ ${optName(ex)}`);
      }
    }
    if (entry.note) parts.push(entry.note);
    return parts.join(" · ");
  }

  function traySheet() {
    const t = T();
    openSheet(t.yourOrder, (body) => {
      const render = () => {
        if (!cart.size) { closeSheet(); return; }
        body.replaceChildren();
        for (const [key, entry] of cart) {
          const d = byId.get(entry.dishId);
          if (!d) continue;
          const sub = entrySubtitle(entry, d);
          const unit = itemUnitPrice(entry);
          body.append(el("div", { class: "line" }, [
            el("span", { class: "n" }, [
              dName(d),
              sub ? el("small", { class: "tray-sub", text: sub }) : null
            ]),
            el("span", { class: "t", text: money(unit * entry.qty) }),
            el("div", { class: "stepper" }, [
              el("button", { type: "button", "aria-label": "Menos um", text: "−", onclick: () => { setCartEntryQty(key, entry.qty - 1); render(); } }),
              el("b", { text: String(entry.qty) }),
              el("button", { type: "button", "aria-label": "Mais um", text: "+", onclick: () => { setCartEntryQty(key, entry.qty + 1); render(); } })
            ])
          ]));
        }
        body.append(el("div", { class: "total" }, [el("span", { text: t.total }), el("span", { text: money(cartTotal()) })]));
        if (settings.minOrder > cartTotal()) body.append(el("p", { class: "muted", text: `${t.minOrder}: ${money(settings.minOrder)}` }));
        const name = el("input", { type: "text", maxlength: "40", autocomplete: "given-name", placeholder: t.optional });
        const note = el("textarea", { rows: "2", maxlength: "200", placeholder: t.notesPh });
        body.append(
          el("label", { class: "field" }, [el("span", { text: t.yourName }), name]),
          el("label", { class: "field" }, [el("span", { text: t.notes }), note])
        );
        const send = el("button", { class: "btn", type: "button", text: mesa ? `${t.sendKitchen} · ${t.mesa} ${mesa}` : t.sendKitchen });
        send.addEventListener("click", async () => {
          if (preview) { toast(t.previewNoOrder); return; }
          send.disabled = true;
          send.textContent = t.sending;
          try {
            const payloadItems = [...cart.values()].map((entry) => ({
              dishId: entry.dishId,
              qty: entry.qty,
              ...(entry.variantId ? { variantId: entry.variantId } : {}),
              ...(entry.extraIds?.length ? { extraIds: entry.extraIds } : {}),
              ...(entry.note ? { note: entry.note } : {})
            }));
            const out = await api("/api/orders", {
              method: "POST",
              body: { restaurantId: data.restaurant.id, sessionId, mesa: activeMesa || mesa, name: name.value, note: note.value, items: payloadItems }
            });
            cart = new Map();
            persistCart();
            for (const b of $feed.querySelectorAll(".buy")) renderBuy(b, byId.get(b.closest(".dish").dataset.id));
            myOrders = [out.order, ...myOrders.filter((o) => o.id !== out.order.id)];
            updateTray();
            ordersSheet();
          } catch (err) {
            toast(err.message);
            send.disabled = false;
            send.textContent = t.tryAgain;
          }
        });
        body.append(send);
      };
      render();
    });
  }

  async function refreshOrders() {
    if (preview || !data) return;
    try {
      const out = await api(`/api/myorders?restaurantId=${data.restaurant.id}&sessionId=${encodeURIComponent(sessionId)}`);
      const was = JSON.stringify(myOrders.map((o) => [o.id, o.status]));
      myOrders = out.orders;
      if (JSON.stringify(myOrders.map((o) => [o.id, o.status])) !== was) {
        updateTray();
        if (ordersSheetOpen) ordersSheet(true);
        const ready = myOrders.find((o) => o.status === "pronto");
        if (ready && !store.get(`cf.ready.${ready.id}`, false)) {
          store.set(`cf.ready.${ready.id}`, true);
          toast(T().orderReady(ready.code));
          if (navigator.vibrate) navigator.vibrate([120, 60, 120]);
        }
      }
    } catch (_) { /* offline: tenta no próximo ciclo */ }
  }

  function ordersSheet(silent = false) {
    const t = T();
    ordersSheetOpen = true;
    const stepOf = { novo: 0, preparo: 1, pronto: 2, entregue: 3, cancelado: -1 };
    const build = (body) => {
      if (!myOrders.length) { body.append(el("p", { class: "muted", text: t.noOrders })); return; }
      for (const o of myOrders) {
        const stStep = stepOf[o.status] ?? 0;
        const stLabel = t.status[o.status] || t.status.novo;
        const card = el("div", { class: "order-card" }, [
          el("div", { class: "row" }, [el("span", { class: "code", text: o.code }), el("span", { class: "status-pill", text: stLabel })]),
          el("ul", {}, o.items.map((i) => el("li", { text: `${i.qty}× ${i.name}` }))),
          el("div", { class: "row" }, [el("span", { class: "muted", text: o.mesa ? `${t.mesa} ${o.mesa}` : t.noMesa }), el("b", { text: money(o.total) })])
        ]);
        if (stStep >= 0) {
          card.append(
            el("div", { class: "steps" }, [0, 1, 2, 3].map((i) => el("i", { class: (i <= stStep ? "on" : "") + (i === stStep ? " active-step" : "") }))),
            el("div", { class: "steps-l" }, t.steps.map((lbl, idx) => el("span", { class: idx === stStep ? "active" : "", text: lbl })))
          );
        }
        if (o.status === "novo" && Date.now() - o.createdAt < 180_000) {
          card.append(el("button", {
            class: "btn ghost", type: "button", text: t.cancelOrder,
            onclick: async () => {
              try { await api(`/api/orders/${o.id}/cancel`, { method: "POST", body: { sessionId } }); toast(t.orderCancelled); refreshOrders(); }
              catch (err) { toast(err.message); }
            }
          }));
        }
        body.append(card);
      }
    };
    if (silent && $sheetRoot.querySelector(".sheet")) {
      const body = $sheetRoot.querySelector(".sheet .body");
      body.replaceChildren();
      build(body);
      return;
    }
    openSheet(t.myOrders, build);
    ordersSheetOpen = true;
    refreshOrders();
  }

  function updateTray() {
    const t = T();
    const n = cartCount();
    const active = myOrders.find((o) => ["novo", "preparo", "pronto"].includes(o.status));

    if (n) {
      $tray.hidden = false;
      $tray.onclick = traySheet;
      $tray.replaceChildren(el("span", { text: `${t.viewOrder} · ${n} ${n === 1 ? t.item : t.items}` }), el("span", { text: money(cartTotal()) }));
    } else if (active) {
      $tray.hidden = false;
      $tray.onclick = () => ordersSheet();
      $tray.replaceChildren(el("span", { text: `${t.orderTitle} ${active.code}` }), el("span", { text: t.status[active.status] || active.status }));
    } else {
      $tray.hidden = true;
    }
    document.body.classList.toggle("has-tray", !$tray.hidden);
  }

  function renderAllFeed() {
    if (!data) return;
    if (!data.dishes.length) {
      $feed.replaceChildren(el("div", { class: "dish" }, [el("div", { class: "empty", text: T().emptyMenu })]));
      renderChips();
      updateTray();
      return;
    }
    const order = data.categories.map((c) => c.id);
    const sorted = [...data.dishes].sort((a, b) => order.indexOf(a.category) - order.indexOf(b.category));
    $feed.replaceChildren(...sorted.map(buildDish));
    renderChips();
    observe();
    updateTray();
  }

  function syncLangBtn() {
    if ($langBtn) $langBtn.textContent = lang === "en" ? "EN" : "PT";
    document.documentElement.lang = lang === "en" ? "en" : "pt";
  }

  /* ---------- arranque ---------- */
  async function init() {
    const skeleton = el("div", { class: "dish" }, [el("div", { class: "skeleton" })]);
    $feed.replaceChildren(skeleton);
    try {
      data = await api(`/api/menu${slug ? `?slug=${encodeURIComponent(slug)}` : ""}`, { headers: {} });
    } catch (err) {
      $feed.replaceChildren(el("p", { class: "msg", text: err.message || "Não foi possível carregar o cardápio." }));
      return;
    }
    settings = data.restaurant.settings;
    if (!lang) lang = settings.defaultLang === "en" ? "en" : "pt";
    syncLangBtn();

    const man = document.querySelector('link[rel="manifest"]');
    if (man && data.restaurant.slug) man.setAttribute("href", `/r/${encodeURIComponent(data.restaurant.slug)}/manifest.webmanifest`);

    for (const d of data.dishes) byId.set(d.id, d);
    for (const [key, entry] of [...cart.entries()]) {
      if (!byId.has(entry.dishId) || byId.get(entry.dishId).soldOut) cart.delete(key);
    }

    applyTheme(settings);
    document.title = data.restaurant.name;
    $("brandName").textContent = data.restaurant.name;
    const initialMesa = activeMesa || mesa || store.get(`cf.mesa.${slug}`, "");
    if (initialMesa) $("mesaLabel").textContent = `· ${T().mesa} ${initialMesa}`;
    $("infoBtn").addEventListener("click", infoSheet);

    if ($langBtn) {
      $langBtn.addEventListener("click", () => {
        lang = lang === "en" ? "pt" : "en";
        store.set("cf.lang", lang);
        syncLangBtn();
        if (initialMesa) $("mesaLabel").textContent = `· ${T().mesa} ${initialMesa}`;
        renderAllFeed();
      });
    }

    if ($waiterBtn) {
      $waiterBtn.addEventListener("click", (e) => {
        if (e) e.preventDefault();
        callWaiterSheet();
      });
    }

    renderAllFeed();

    if (location.hash.length > 1) $(`p-${decodeURIComponent(location.hash.slice(1))}`)?.scrollIntoView({ block: "start" });

    if (!preview) {
      refreshOrders();
      setInterval(() => { if (!document.hidden && (myOrders.some((o) => ["novo", "preparo", "pronto"].includes(o.status)) || ordersSheetOpen)) refreshOrders(); }, 8000);
      setInterval(() => { if (!document.hidden) flush(); }, 12000);
      flush();
      document.addEventListener("visibilitychange", () => {
        if (document.hidden) { flush(true); for (const v of $feed.querySelectorAll("video")) v.pause(); }
        else refreshOrders();
      });
      addEventListener("pagehide", () => flush(true));
      if ("serviceWorker" in navigator) addEventListener("load", () => navigator.serviceWorker.register("/sw.js").catch(() => {}));
    }
  }

  // Pré-visualização ao vivo vinda do painel (mesma origem).
  addEventListener("message", (e) => {
    if (e.origin !== location.origin || !e.data || e.data.type !== "cf-preview") return;
    settings = { ...settings, ...e.data.settings };
    applyTheme(settings);
    if (e.data.name) $("brandName").textContent = e.data.name;
  });

  init();
})();
