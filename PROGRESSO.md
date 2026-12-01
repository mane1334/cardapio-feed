# Cardápio em Feed — registo de progresso

> Atualizar sempre que uma funcionalidade for concluída.

## 1. Ideia
Cardápio digital estilo rede social: o cliente encosta o telemóvel (NFC) ou lê um QR e desliza num feed vertical, um prato por ecrã, com foto ou vídeo curto, preço, favoritos e categorias. Pede pelo prato. O dono gere tudo num painel com login, pedidos em tempo real e métricas.

## 2. Estado atual
- **Cliente Web & Mobile** (`public/index.html`, `app.js`, `styles.css`, `themes.css`):
  - Feed vertical, chips de categoria, favoritos, partilha e PWA offline (`sw.js` em `cardapio-v8`).
  - **Slide de mídia por prato:** suporte a até **4 fotos e 2 vídeos** por prato com navegação lateral e indicadores.
  - **Botão de chamar garçom no topo** ao lado de Informações, com opções rápidas por toque (Atendimento, Pedir a conta, Pagar no cartão/POS, Mais água/copos, Talheres/guardanapos, Limpar a mesa).
  - **Pedir + bandeja + acompanhamento** em tempo real com barra de progresso animada.
- **Versão Tablet & App Android Kiosk:**
  - **Layout adaptativo:** modo retrato expandido (até 720px) e modo paisagem em 2 colunas (mídia à esquerda + consola do prato à direita), modais centrais flutuantes e ocultação automática da barra inferior ao abrir modais.
  - **App nativo Android** (`android/`, `com.kutsakai.cardapio.tablet`) com WebView acelerada, ecrã sempre ligado, modo kiosk imersivo, configuração de mesa/URL e pacote pronto em `cardapio-tablet.apk` / `public/cardapio-tablet.apk`.
- **5 temas:** Noite, Creme, Floresta, Brasa, Oceano. Cada restaurante escolhe o seu e uma cor de destaque. Pré-visualização com `?theme=`.
- **Painel** (`public/painel.*`): **Pedidos**, **Garçom** (chamadas por mesa em tempo real com sinal sonoro), **Métricas**, **Cardápio** (gestão de até 4 fotos e 2 vídeos por prato), **Mesas e QR**, **Aparência**, **Conta**.
- **Backend** (`backend/`): Node sem dependências, multi-restaurante, SSE (`orders`, `metrics`, `waiter-call`), base JSON com gravação atómica, cópia diária e sincronização/armazenamento opcional em **Cloudflare R2** (`backend/r2.js`) para média e `db.json`.
- **Testes:** `npm test` → **19 testes** automatizados (`test/api.test.js` e `test/r2.test.js`: auth, pedidos, isolamento entre restaurantes, slide multi-média, uploads com Range, chamadas de garçom, mesas, SSE, segurança, persistência e integração Cloudflare R2).
- **Hospedagem & Deploy:** GitHub + Render + Cloudflare (domínio e R2), além de `Dockerfile`, `docker-compose.yml`, `Caddyfile`, `DEPLOY.md` e `iniciar.bat`.

## 3. Arquitetura
```
cliente ── POST /api/track (a cada 12 s) ──▶ server ── SSE /api/stream ──▶ painel
cliente ── POST /api/orders · /api/call-waiter ──▶ db.json (+ R2 sync) ◀── painel
painel ── PUT /api/menu · /api/settings · POST /api/upload · /api/tables ─▶ db.json · media/ (ou Cloudflare R2)
```
- Tokens aleatórios de 7 dias, guardados com hash SHA-256; senhas com scrypt.
- Cada restaurante tem `slug`: `/r/<slug>?mesa=<n>`.
- O servidor calcula sempre o preço e o total do pedido (nunca confia no cliente).
- Métricas por dia (`views`, `ms`, `favs`, `taps`) por prato; "a ver agora" por presença (45 s).

## 4. API
| Método | Rota | Auth | Descrição |
|---|---|---|---|
| POST | `/api/auth/register` | — | cria restaurante + dono + cardápio base |
| POST | `/api/auth/login` | — | `{email,password}` → `{token,user,restaurant}` |
| GET | `/api/auth/me` | Bearer | sessão atual |
| POST | `/api/auth/logout` | Bearer | termina a sessão |
| POST | `/api/auth/password` | Bearer | altera a senha e termina as outras sessões |
| GET | `/api/menu?slug=` | — | menu público (sem pratos ocultos) |
| GET | `/api/menu/full` | Bearer | menu completo para edição |
| PUT | `/api/menu` | Bearer | grava `{categories,dishes}` (até 4 fotos e 2 vídeos por prato) |
| PUT | `/api/settings` | Bearer | nome, tema, cor, boas-vindas, WhatsApp, Instagram, pedido mínimo… |
| POST | `/api/upload?kind=image\|video` | Bearer | corpo bruto → `{url}` (imagem ≤ 8 MB, vídeo ≤ 25 MB, envia para R2 se configurado) |
| POST | `/api/track` | — | `{restaurantId,sessionId,events[]}` estatísticas + presença |
| GET | `/api/metrics?range=today\|7d\|30d\|all` | Bearer | totais, por prato, série diária, online |
| GET | `/api/stream?token=` | token | SSE: `orders`, `metrics` e `waiter-call` em tempo real |
| GET/POST/DELETE | `/api/tables` | Bearer | mesas |
| POST | `/api/orders` | — | novo pedido (valida prato, esgotado, mínimo) |
| GET | `/api/orders` | Bearer | pedidos das últimas 24 h |
| PATCH | `/api/orders/:id` | Bearer | `novo → preparo → pronto → entregue` ou `cancelado` |
| GET | `/api/myorders?restaurantId=&sessionId=` | — | pedidos do próprio cliente |
| POST | `/api/orders/:id/cancel` | sessão | cliente cancela nos primeiros 3 min, se ainda "novo" |
| POST | `/api/call-waiter` | — | chama o garçom com mesa e motivo rápido |
| GET/PATCH/DELETE | `/api/waiter-calls` | Bearer | lista, marca como atendida ou remove chamadas de garçom |
| GET | `/health` | — | estado do servidor |

## 5. Decisões
- Zero dependências no backend: corre em qualquer PC com Node, sem `npm install`.
- SSE em vez de WebSocket: simples e chega para o tempo real do painel.
- Uploads em corpo bruto (sem multipart); fotos reduzidas no navegador antes de enviar (poupa dados).
- Persistência em `db.json` com gravação atómica e sincronização opcional para Cloudflare R2 (evita perda de dados em planos gratuitos sem disco persistente).
- Menu guardado dentro do restaurante em `db.json`; limites de 300 pratos e 30 categorias.
- Texto do utilizador nunca entra como HTML: o cliente e o painel usam `textContent`.
- QR gerado por `api.qrserver.com` (precisa de internet ao imprimir).

## 6. Por fazer
### Próximas prioridades
- Variantes e extras por prato (tamanho, adicionais), horário por prato, idiomas PT/EN.
- Vários utilizadores por restaurante (cozinha, garçom) com permissões.
- Painel do dono do SaaS (`/admin`) para gerir restaurantes e planos.
- Manifest PWA por restaurante (hoje o "instalar" abre a raiz).
- Recuperação de senha por email.
- Miniaturas de vídeo/imagens geradas no servidor.
- Migrar de JSON para SQLite/PostgreSQL acima de algumas dezenas de restaurantes.

### Adiado / Sob demanda do cliente
- Pagamento M-Pesa / e-Mola no pedido e cobrança automática (aguarda API/credenciais).
- Publicação de APK em loja / assinatura release (fica a cargo do cliente que contratar o serviço).
