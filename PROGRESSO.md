# Cardápio em Feed — registo de progresso

> Atualizar sempre que uma funcionalidade for concluída.

## 1. Ideia
Cardápio digital estilo rede social: o cliente encosta o telemóvel (NFC) ou lê um QR e desliza num feed vertical, um prato por ecrã, com foto ou vídeo curto, preço, favoritos e categorias. Pede pelo prato. O dono gere tudo num painel com login, pedidos em tempo real e métricas.

## 2. Estado atual
- **Cliente Web & Mobile** (`public/index.html`, `app.js`, `styles.css`, `themes.css`):
  - Feed vertical, chips de categoria, favoritos, partilha e PWA offline (`sw.js` em `cardapio-v9`).
  - **Manifest PWA dinâmico por restaurante** (`/r/<slug>/manifest.webmanifest`): ao instalar no telemóvel abre direto no cardápio do restaurante com o nome e cor do tema.
  - **Slide de mídia por prato:** suporte a até **4 fotos e 2 vídeos** por prato com navegação lateral e indicadores.
  - **Variantes, extras, horário e idiomas PT/EN:** seletor de tamanhos/variantes e adicionais por prato, ocultação/bloqueio fora de horário configurado e alternância instantânea **PT / EN**.
  - **Botão de chamar garçom no topo** ao lado de Informações, com opções rápidas por toque (Atendimento, Pedir a conta, Pagar no cartão/POS, Mais água/copos, Talheres/guardanapos, Limpar a mesa).
  - **Pedir + bandeja + acompanhamento** em tempo real com barra de progresso animada.
- **Versão Tablet & App Android Kiosk:**
  - **Layout adaptativo:** modo retrato expandido (até 720px) e modo paisagem em 2 colunas (mídia à esquerda + consola do prato à direita), modais centrais flutuantes e ocultação automática da barra inferior ao abrir modais.
  - **App nativo Android** (`android/`, `com.kutsakai.cardapio.tablet`) com WebView acelerada, ecrã sempre ligado, modo kiosk imersivo, configuração de mesa/URL e pacote pronto em `cardapio-tablet.apk` / `public/cardapio-tablet.apk`.
- **5 temas:** Noite, Creme, Floresta, Brasa, Oceano. Cada restaurante escolhe o seu e uma cor de destaque. Pré-visualização com `?theme=`.
- **Painel do Restaurante** (`public/painel.*`):
  - **Permissões por perfil:** `dono` (acesso total), `cozinha` (pedidos) e `garcom` (pedidos e chamadas de mesa).
  - **Abas:** **Pedidos**, **Garçom**, **Métricas**, **Cardápio** (até 4 fotos/2 vídeos, variantes, extras, horários, traduções EN e captura automática de miniatura de vídeo), **Mesas e QR**, **Aparência** (incluindo boas-vindas EN e idioma padrão), **Equipa** e **Conta**.
  - **Recuperação de senha:** fluxo "Esqueci a senha" (`/api/auth/forgot` e `/api/auth/reset`) com envio via **Resend API** (`backend/mailer.js`, se configurada) ou link direto pelo `/admin`.
- **Painel SaaS (`/admin`):** (`public/admin.html`, `public/admin.js`) autenticado por `ADMIN_EMAIL` / `ADMIN_PASSWORD` para gerir restaurantes, planos (`free`, `pro`, `enterprise`), limite de pratos, suspensão/reativação, links de recuperação de senha e remoção.
- **Backend** (`backend/`): Node sem dependências, SQLite nativo (`node:sqlite` -> `db.sqlite`) com fallback JSON, migração automática de `db.json` e sincronização contínua com **Cloudflare R2** (`backend/r2.js`), miniaturas automáticas (`backend/media.js`), SSE (`orders`, `metrics`, `waiter-call`) e cálculo autoritativo no servidor (variantes, extras e horários).
- **Testes:** `npm test` → **25 testes** automatizados (`test/api.test.js`, `test/features.test.js` e `test/r2.test.js`).
- **Hospedagem & Deploy:** GitHub + Render + Cloudflare (domínio e R2), além de `Dockerfile`, `docker-compose.yml`, `Caddyfile`, `DEPLOY.md` e `iniciar.bat`.

## 3. Arquitetura
```
cliente ── POST /api/track (a cada 12 s) ──▶ server ── SSE /api/stream ──▶ painel (por perfil)
cliente ── POST /api/orders · /api/call-waiter ──▶ db.sqlite + db.json (+ R2 sync) ◀── painel / /admin
painel ── PUT /api/menu · /api/settings · POST /api/upload · /api/team ─▶ db.sqlite · media/ (ou R2)
```
- Tokens aleatórios de 7 dias, guardados com hash SHA-256; senhas com scrypt.
- Cada restaurante tem `slug`: `/r/<slug>?mesa=<n>` e `/r/<slug>/manifest.webmanifest`.
- O servidor calcula sempre o preço (base/variante + extras) e valida o horário do prato antes de criar o pedido.
- Métricas por dia (`views`, `ms`, `favs`, `taps`) por prato; "a ver agora" por presença (45 s).

## 4. API
| Método | Rota | Auth | Descrição |
|---|---|---|---|
| POST | `/api/auth/register` | — | cria restaurante + dono + cardápio base |
| POST | `/api/auth/login` | — | `{email,password}` → `{token,user,restaurant}` |
| GET | `/api/auth/me` | Bearer | sessão atual |
| POST | `/api/auth/logout` | Bearer | termina a sessão |
| POST | `/api/auth/password` | Bearer | altera a senha e termina as outras sessões |
| POST | `/api/auth/forgot` | — | inicia recuperação de senha (Resend API ou link demo) |
| POST | `/api/auth/reset` | — | define nova senha com token de recuperação |
| GET/POST/PATCH/DELETE | `/api/team` | Dono | gere colaboradores (`dono`, `cozinha`, `garcom`) |
| GET | `/api/menu?slug=` | — | menu público (filtra ocultos e fora de horário) |
| GET | `/api/menu/full` | Dono | menu completo para edição |
| PUT | `/api/menu` | Dono | grava categorias e pratos (mídia, variantes, extras, horário, PT/EN) |
| PUT | `/api/settings` | Dono | nome, tema, cor, boas-vindas PT/EN, idioma padrão, WhatsApp, etc. |
| POST | `/api/upload?kind=image\|video` | Dono | corpo bruto → `{url, posterUrl?}` (R2 se configurado + poster via ffmpeg/cliente) |
| POST | `/api/track` | — | `{restaurantId,sessionId,events[]}` estatísticas + presença |
| GET | `/api/metrics?range=today\|7d\|30d\|all` | Dono | totais, por prato, série diária, online |
| GET | `/api/stream?token=` | token | SSE: `orders`, `metrics` e `waiter-call` filtrados por perfil |
| GET/POST/DELETE | `/api/tables` | Dono/Garçom | lista mesas (só `dono` cria/apaga) |
| POST | `/api/orders` | — | novo pedido (valida prato, variantes, extras, horário, esgotado, mínimo) |
| GET/PATCH | `/api/orders` | Dono/Cozinha/Garçom | lista e atualiza estado do pedido |
| GET | `/api/myorders?restaurantId=&sessionId=` | — | pedidos do próprio cliente |
| POST | `/api/orders/:id/cancel` | sessão | cliente cancela nos primeiros 3 min, se ainda "novo" |
| POST | `/api/call-waiter` | — | chama o garçom com mesa e motivo rápido |
| GET/PATCH/DELETE | `/api/waiter-calls` | Dono/Garçom | lista, marca como atendida ou remove chamadas de garçom |
| POST/GET | `/api/admin/*` | Super Admin | login, overview SaaS, planos/suspensão, link de reset e remoção |
| GET | `/r/:slug/manifest.webmanifest` | — | manifest PWA dinâmico do restaurante |
| GET | `/health` | — | estado do servidor e driver da BD |

## 5. Decisões
- Zero dependências no backend: corre em qualquer Node sem `npm install`, com `node:sqlite` nativo quando disponível e fallback JSON automático.
- SSE em vez de WebSocket: simples e chega para o tempo real do painel.
- Uploads em corpo bruto (sem multipart); fotos reduzidas e frames de vídeo extraídos no navegador (mais `ffmpeg` opcional no servidor).
- Persistência local em `db.sqlite` + `db.json` com gravação atómica e sincronização contínua para **Cloudflare R2** (sem depender do disco do Render).
- Menu guardado por restaurante; limites configuráveis por plano no `/admin` (até 300 pratos e 30 categorias).
- Texto do utilizador nunca entra como HTML: o cliente e os painéis usam `textContent`.
- QR gerado por `api.qrserver.com` (precisa de internet ao imprimir).

## 6. Por fazer / Adiado
- Pagamento M-Pesa / e-Mola no pedido e cobrança automática (aguarda API/credenciais).
- Publicação de APK em loja / assinatura release (fica a cargo do cliente que contratar o serviço).
