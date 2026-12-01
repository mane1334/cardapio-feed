/* Painel SaaS (/admin): gestão de restaurantes, planos, suspensões e recuperação de acesso. */
(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const KEY = "cf.admin.token";
  const S = { token: read(KEY), admin: null, data: null, query: "" };

  function read(k) { try { return localStorage.getItem(k); } catch (_) { return null; } }
  function write(k, v) { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch (_) {} }

  function el(tag, props = {}, children = []) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (v == null || v === false) continue;
      if (k === "class") n.className = v;
      else if (k === "text") n.textContent = v;
      else if (k === "value" || k === "disabled" || k === "selected") n[k] = v;
      else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
      else n.setAttribute(k, v === true ? "" : v);
    }
    for (const c of [].concat(children)) if (c != null && c !== false) n.append(c);
    return n;
  }
  const clear = (n) => n.replaceChildren();
  const fmt = new Intl.NumberFormat("pt-PT", { maximumFractionDigits: 0 });

  let toastTimer;
  function toast(msg, isErr = false) {
    const t = $("toast");
    t.textContent = msg;
    t.classList.toggle("err", isErr);
    t.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove("show"), isErr ? 4000 : 2400);
  }

  async function api(path, { method = "GET", body } = {}) {
    const headers = {};
    if (S.token) headers.Authorization = `Bearer ${S.token}`;
    let payload;
    if (body !== undefined) { headers["Content-Type"] = "application/json"; payload = JSON.stringify(body); }
    const res = await fetch(path, { method, headers, body: payload });
    const json = await res.json().catch(() => ({}));
    if (res.status === 401 && S.token) { logout(true); throw new Error(json.error || "Sessão expirada."); }
    if (!res.ok) throw new Error(json.error || "Erro na requisição.");
    return json;
  }

  async function guard(btn, fn) {
    const label = btn?.textContent;
    if (btn) btn.disabled = true;
    try { return await fn(); }
    catch (err) { toast(err.message, true); }
    finally { if (btn) { btn.disabled = false; if (label != null) btn.textContent = label; } }
  }

  function modal(content) {
    const root = $("modalRoot");
    const close = () => { clear(root); document.removeEventListener("keydown", onKey); };
    const onKey = (e) => { if (e.key === "Escape") close(); };
    document.addEventListener("keydown", onKey);
    root.replaceChildren(el("div", { class: "modal-bg", onclick: (e) => { if (e.target.classList.contains("modal-bg")) close(); } }, [
      el("div", { class: "modal", role: "dialog", "aria-modal": "true" }, [
        content,
        el("button", { class: "btn", type: "button", text: "Fechar", style: "margin-top:14px", onclick: close })
      ])
    ]));
  }

  function showLogin(message = "") {
    $("app").hidden = true;
    const root = $("login");
    root.hidden = false;
    const err = el("div", { class: "err", role: "alert", text: message });
    const email = el("input", { type: "email", autocomplete: "email", required: true, placeholder: "admin@kutsakai.mz" });
    const pass = el("input", { type: "password", autocomplete: "current-password", required: true });
    const submit = el("button", { class: "btn primary", type: "submit", text: "Entrar no Admin" });
    const form = el("form", { novalidate: true }, [
      el("label", { class: "f" }, [el("span", { text: "Email de Administrador" }), email]),
      el("label", { class: "f" }, [el("span", { text: "Senha" }), pass]),
      err,
      submit
    ]);
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      err.textContent = "";
      submit.disabled = true;
      try {
        const res = await fetch("/api/admin/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email: email.value, password: pass.value })
        });
        const json = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(json.error || "Credenciais inválidas.");
        S.token = json.token; write(KEY, S.token);
        S.admin = json.admin;
        enterApp();
      } catch (ex) { err.textContent = ex.message; submit.disabled = false; }
    });
    clear(root);
    root.append(el("div", { class: "box card" }, [
      el("h1", { text: "Admin SaaS" }),
      el("p", { class: "muted", text: "Gere restaurantes, planos, limites e recuperação de senhas." }),
      form
    ]));
    email.focus();
  }

  function logout(expired = false) {
    if (S.token && !expired) api("/api/admin/logout", { method: "POST" }).catch(() => {});
    S.token = null; write(KEY, null);
    showLogin(expired ? "Sessão expirada. Entra de novo." : "");
  }

  async function enterApp() {
    $("login").hidden = true;
    $("app").hidden = false;
    $("adminEmail").textContent = S.admin?.email || "";
    $("btnLogout").onclick = () => logout(false);
    $("btnRefresh").onclick = () => loadOverview();
    await loadOverview();
  }

  async function loadOverview() {
    const view = $("view");
    view.replaceChildren(el("div", { class: "empty", text: "A carregar dados do SaaS…" }));
    try {
      S.data = await api("/api/admin/overview");
      renderOverview();
    } catch (err) {
      view.replaceChildren(el("div", { class: "empty", text: err.message }));
    }
  }

  function renderOverview() {
    const view = $("view");
    const { summary, restaurants } = S.data;
    const q = S.query.trim().toLowerCase();
    const filtered = q
      ? restaurants.filter((r) => `${r.name} ${r.slug} ${r.ownerEmail} ${r.plan}`.toLowerCase().includes(q))
      : restaurants;

    const search = el("input", {
      type: "text", value: S.query, placeholder: "Pesquisar restaurante, slug ou email…",
      style: "max-width:340px",
      oninput: (e) => { S.query = e.target.value; renderOverview(); }
    });

    view.replaceChildren(
      el("div", { class: "page-head" }, [
        el("div", {}, [
          el("h2", { text: "Visão geral da plataforma" }),
          el("span", { class: "muted small", text: `Base de dados: ${(summary.dbDriver || "json").toUpperCase()}` })
        ]),
        search
      ]),
      el("div", { class: "kpis" }, [
        kpi(String(summary.restaurants), "restaurantes registados", "lime"),
        kpi(String(summary.activeRestaurants), "ativos"),
        kpi(fmt.format(summary.orders), "pedidos acumulados"),
        kpi(fmt.format(summary.waiterCalls), "chamadas pendentes")
      ]),
      filtered.length
        ? el("div", { class: "admin-table" }, filtered.map(restaurantCard))
        : el("div", { class: "card empty", text: "Nenhum restaurante encontrado." })
    );
  }

  function kpi(value, label, cls = "") {
    return el("div", { class: `kpi ${cls}` }, [el("b", { text: value }), el("span", { text: label })]);
  }

  function restaurantCard(r) {
    const planSel = el("select", {
      style: "width:130px",
      onchange: (e) => guard(planSel, async () => {
        await api(`/api/admin/restaurants/${r.id}`, { method: "PATCH", body: { plan: e.target.value } });
        toast(`Plano de "${r.name}" atualizado!`);
        loadOverview();
      })
    }, [["free", "Plano Free"], ["pro", "Plano Pro"], ["enterprise", "Enterprise"]].map(([p, lbl]) =>
      el("option", { value: p, text: lbl, selected: r.plan === p })
    ));

    const capInput = el("input", {
      type: "number", min: "1", max: "300", value: String(r.maxDishes || 300),
      style: "width:84px", title: "Limite de pratos",
      onchange: (e) => guard(capInput, async () => {
        await api(`/api/admin/restaurants/${r.id}`, { method: "PATCH", body: { maxDishes: Number(e.target.value) || 300 } });
        toast("Limite de pratos atualizado.");
        loadOverview();
      })
    });

    return el("article", { class: `admin-card${r.active ? "" : " suspended"}` }, [
      el("div", { class: "row" }, [
        el("div", {}, [
          el("h3", { text: r.name }),
          el("span", { class: "muted small", text: `/${r.slug} · Dono: ${r.ownerEmail}` })
        ]),
        el("span", { class: "spacer" }),
        el("span", { class: `pill ${r.active ? "ok" : "danger"}`, text: r.active ? "Ativo" : "Suspenso" }),
        el("span", { class: "pill lime", text: (r.plan || "free").toUpperCase() })
      ]),
      el("div", { class: "admin-meta" }, [
        el("span", {}, ["Pratos: ", el("b", { text: `${r.dishCount}/${r.maxDishes}` })]),
        el("span", {}, ["Mesas: ", el("b", { text: String(r.tableCount) })]),
        el("span", {}, ["Equipa: ", el("b", { text: String(r.staffCount) })]),
        el("span", {}, ["Pedidos: ", el("b", { text: String(r.orderCount) })]),
        el("span", {}, ["Vendas: ", el("b", { text: `${fmt.format(r.revenue)} ${r.currency || "MT"}` })]),
        el("span", {}, ["Criado: ", el("b", { text: new Date(r.createdAt).toLocaleDateString("pt-PT") })])
      ]),
      el("div", { class: "row" }, [
        planSel,
        el("label", { class: "row small muted" }, ["Máx. pratos:", capInput]),
        el("a", { class: "btn sm", href: `/r/${encodeURIComponent(r.slug)}`, target: "_blank", rel: "noopener", text: "Abrir cardápio ↗" }),
        el("button", {
          class: "btn sm", type: "button", text: "Link de recuperação",
          onclick: (e) => guard(e.currentTarget, async () => {
            const out = await api(`/api/admin/restaurants/${r.id}/reset-link`, { method: "POST" });
            modal(el("div", { style: "text-align:left" }, [
              el("h3", { text: `Recuperar acesso · ${r.name}` }),
              el("p", { class: "muted small", text: `Envia este link ao dono (${out.email}). Expira em 30 minutos.` }),
              el("code", { style: "display:block;word-break:break-all;padding:10px;background:var(--soft);border-radius:8px;font-size:.8rem", text: out.resetUrl }),
              el("button", {
                class: "btn primary sm", type: "button", style: "margin-top:10px", text: "Copiar link",
                onclick: async () => { try { await navigator.clipboard.writeText(out.resetUrl); toast("Link copiado!"); } catch (_) {} }
              })
            ]));
          })
        }),
        el("button", {
          class: `btn sm ${r.active ? "danger" : "primary"}`, type: "button", text: r.active ? "Suspender" : "Reativar",
          onclick: (e) => guard(e.currentTarget, async () => {
            await api(`/api/admin/restaurants/${r.id}`, { method: "PATCH", body: { active: !r.active } });
            toast(r.active ? "Restaurante suspenso." : "Restaurante reativado!");
            loadOverview();
          })
        }),
        el("button", {
          class: "btn sm danger", type: "button", text: "Apagar",
          onclick: (e) => {
            if (!confirm(`Apagar permanentemente "${r.name}" e todos os seus dados?`)) return;
            guard(e.currentTarget, async () => {
              await api(`/api/admin/restaurants/${r.id}`, { method: "DELETE" });
              toast("Restaurante removido.");
              loadOverview();
            });
          }
        })
      ])
    ]);
  }

  (async function boot() {
    if (!S.token) return showLogin();
    try {
      const me = await api("/api/admin/me");
      S.admin = me.admin;
      enterApp();
    } catch (_) {
      S.token = null; write(KEY, null);
      showLogin();
    }
  })();
})();
