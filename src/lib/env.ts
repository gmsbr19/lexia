// Startup environment validation — fail fast with a readable list of missing
// vars instead of crashing mid-request. Imported at the top of every server
// entry seam (`src/lib/db/client.ts`, `src/lib/auth/index.ts`) so any server
// boot path validates before serving. See `.env.example` for documentation.
// SERVER ONLY.
import { z } from "zod"

const envSchema = z.object({
  DATABASE_URL: z.string().min(1, "DATABASE_URL é obrigatória (ex.: postgresql://usuario:senha@localhost:5432/ncm)"),
  AUTH_SECRET: z.string().min(32, "AUTH_SECRET deve ter pelo menos 32 caracteres (gere com: openssl rand -base64 32)"),
  // Optional — only needed for the respective import CLIs / PDF generation.
  ASTREA_BACKUP_DIR: z.string().optional(),
  GENIONS_CSV: z.string().optional(),
  PUPPETEER_EXECUTABLE_PATH: z.string().optional(),
  CONTRATO_BANK_INFO: z.string().optional(),
  ANTHROPIC_API_KEY: z.string().optional(), // enables the LexIA chat (Claude API)
  ANTHROPIC_ADMIN_KEY: z.string().optional(), // Admin key (sk-ant-admin…) for the Consumo (cost) tab
  // Shared secret guarding the cron-triggered jobs (e.g. POST /api/jobs/notificacoes).
  // The app is request-driven (no worker); an external cron calls the endpoint with
  // header `X-Job-Token: <JOBS_TOKEN>`. When unset, the job endpoint is disabled.
  JOBS_TOKEN: z.string().optional(),
  // Default safety margin (dias úteis antes da data fatal) for new prazos.
  PRAZO_MARGEM_DIAS: z.coerce.number().int().min(0).max(30).optional().default(2),
  // How many days ahead the notifications job looks for upcoming prazos/compromissos.
  NOTIF_ANTECEDENCIA_DIAS: z.coerce.number().int().min(1).max(60).optional().default(7),
  // Chave PÚBLICA da API do DataJud (CNJ) — divulgada na wiki oficial, pode rotacionar.
  // Sem ela, a captura de ANDAMENTOS (DataJud) fica desabilitada (a de intimações via
  // Comunica/DJEN não precisa de chave). Ver .env.example para o valor público atual.
  DATAJUD_API_KEY: z.string().optional(),
  // Janela (dias) varrida a cada rodada de captura de intimações no Comunica/DJEN.
  CAPTURA_JANELA_DIAS: z.coerce.number().int().min(1).max(60).optional().default(7),
  // ── Notificações por e-mail (canal opcional) ───────────────────────────────
  // Sem SMTP configurado o app funciona 100% (só registra em log em vez de enviar).
  // Base absoluta para os deep-links dos e-mails (ex.: https://lexia.escritorio.com).
  // Reusa AUTH_URL quando presente; sem nenhum dos dois, o e-mail fica desabilitado.
  APP_BASE_URL: z.string().url().optional(),
  SMTP_HOST: z.string().optional(),
  SMTP_PORT: z.coerce.number().int().min(1).max(65535).optional(),
  SMTP_USER: z.string().optional(),
  SMTP_PASS: z.string().optional(),
  SMTP_SECURE: z
    .enum(["true", "false"])
    .optional()
    .transform((v) => v === "true"),
  SMTP_FROM: z.string().optional(), // ex.: "Lexia <no-reply@escritorio.com>"
  // ── E-mail via Microsoft Graph (alternativa ao SMTP) ───────────────────────
  // App registration (Entra ID) com permissão de APLICAÇÃO Mail.Send + consent
  // de admin. Envia como a caixa GRAPH_MAIL_SENDER (UPN/objectId). Pode apontar
  // para o mesmo app do ONEDRIVE_*. Sem essas vars, cai no SMTP/noop.
  GRAPH_TENANT_ID: z.string().optional(),
  GRAPH_CLIENT_ID: z.string().optional(),
  GRAPH_CLIENT_SECRET: z.string().optional(),
  GRAPH_MAIL_SENDER: z.string().optional(),
  // Backend de e-mail: "auto" (graph se configurado, senão smtp), "graph", "smtp".
  MAIL_PROVIDER: z.enum(["auto", "graph", "smtp"]).optional().default("auto"),
  // Backend de armazenamento dos anexos da LexIA (default "db" = base64 no banco).
  ANEXO_STORAGE: z.enum(["db", "onedrive"]).optional().default("db"),
  // OneDrive do escritório — esqueleto (só usado quando ANEXO_STORAGE=onedrive).
  ONEDRIVE_TENANT_ID: z.string().optional(),
  ONEDRIVE_CLIENT_ID: z.string().optional(),
  ONEDRIVE_CLIENT_SECRET: z.string().optional(),
  ONEDRIVE_DRIVE_ID: z.string().optional(),
  ONEDRIVE_FOLDER: z.string().optional(),
  // Biblioteca de onde o WhatsApp envia arquivos ("NCM Advogados - Documentos"); cai em ONEDRIVE_DRIVE_ID.
  WHATSAPP_ARQUIVOS_DRIVE_ID: z.string().optional(),
  // Disparo da rotina do Claude (fase 2): URL completa do endpoint "fire" e o token dela.
  // Só o WORKER usa. Sem as duas, o detector não dispara. NUNCA no banco nem em log.
  ROUTINE_FIRE_URL: z.string().url().optional(),
  ROUTINE_FIRE_TOKEN: z.string().optional(),
  ROUTINE_FIRE_VERSION: z.string().optional(),
  ROUTINE_FIRE_BETA: z.string().optional(),
  // ── Captação — feed CSV de conversões offline (Google Ads lê por HTTPS) ─────
  // Credenciais de HTTP Basic Auth dos 2 feeds públicos GET /feeds/google-ads/
  // {conversions,adjustments}.csv (o Google Ads AGENDA a leitura, uma vez por
  // dia — não é push, não há chamada de API, nenhuma credencial do Google
  // entra no app). Sem as 2 vars, os feeds ficam desabilitados (404). NUNCA em
  // AppSetting (texto claro no backup) — só aqui.
  GADS_FEED_USER: z.string().optional(),
  GADS_FEED_PASS: z.string().optional(),
  // ── Captação — segredo compartilhado com o site institucional (ncm.adv.br) ──
  // O site é público/anônimo: o visitante nunca tem sessão. Em vez de abrir a
  // API do Lexia para a internet, o site recebe o POST do navegador
  // (same-origin), valida/rate-limita/honeypot, e repassa o lead pela rede
  // interna do projeto (http://lexia:3000) autenticando com o header
  // `x-ncm-secret`. Vale SÓ para POST /api/lead — nenhuma outra rota aceita
  // esse header. Sem a var configurada, a autenticação por header nunca passa
  // (mesmo padrão de JOBS_TOKEN/GADS_FEED_*: só serve quando propositalmente
  // ligado). NUNCA em AppSetting (texto claro no backup) — só aqui.
  LEXIA_SECRET: z.string().optional(),
  // ── Servidor MCP (conector do claude.ai → POST/GET /api/mcp) ────────────────
  // Token que autoriza o conector. Aceito em header (`authorization` com/sem
  // "Bearer ", `x-api-key`, `x-auth-token`) OU como último segmento do path
  // (/api/mcp/<token>). Sem a var (ou vazia) o endpoint inteiro responde 404 —
  // desligado por omissão, igual a JOBS_TOKEN. Use hex (`openssl rand -hex 32`):
  // base64 pode conter "/" e "+", que quebram a forma "token no path".
  LEXIA_MCP_TOKEN: z.string().optional(),
  // Token do endpoint da ROTINA (/api/mcp-automacao): perfil restrito (leitura, lote,
  // rascunhos, tarefas) que roda como o usuário de `whatsapp.automacao`. Valor DIFERENTE
  // do LEXIA_MCP_TOKEN. Ausente ⇒ o endpoint responde 404.
  LEXIA_MCP_AUTOMACAO_TOKEN: z.string().optional(),
  // Origens extras aceitas no header `Origin` do /api/mcp, separadas por vírgula
  // (ex.: "claude.site,meu-proxy.exemplo"). Sem Origin, Origin igual ao host e os
  // domínios do Claude já passam por padrão — ver lib/mcp/auth.ts originOk, que
  // explica por que o Origin não é a fronteira de segurança desta rota.
  LEXIA_MCP_ORIGENS: z.string().optional(),
  // E-mail do usuário de serviço sob o qual as ações MCP rodam (papel admin, sem
  // senha). Criado por `npm run mcp:user`. A auditoria (AuditLog.actorEmail) o
  // distingue do que veio pela UI.
  LEXIA_MCP_USER: z.string().optional().default("mcp@lexia.local"),
  // Liga/desliga as ferramentas de SQL somente-leitura (sql_consultar/sql_schema).
  LEXIA_MCP_SQL: z.enum(["on", "off"]).optional().default("on"),
  // OPCIONAL (plano B do SQL): URL de um role Postgres só com SELECT (ex. `lexia_ro`).
  // Quando setada, sql_consultar usa um 2º PrismaClient com ela — defesa em
  // profundidade além do SET TRANSACTION READ ONLY (que já basta contra escrita).
  // Redirect URIs extras aceitas no Registro Dinamico do OAuth do MCP,
  // separadas por virgula (ex.: um proxy do escritorio). O callback dos
  // aplicativos do Claude (https://claude.ai/api/mcp/auth_callback) e os
  // enderecos de loopback JA sao aceitos por padrao — ver lib/oauth/core.ts
  // redirectUriPermitido. O endpoint de registro e publico, entao esta lista
  // e o que impede um terceiro de registrar um redirect proprio.
  // Liga/desliga o servidor de autorizacao OAuth do MCP (metadados,
  // /oauth/register, /oauth/token, /oauth/revoke e o bearer no /api/mcp).
  // Com "off", essas rotas respondem 404 e so o token estatico autentica —
  // util para voltar atras sem deploy. Default "on".
  LEXIA_MCP_OAUTH: z.enum(["on", "off"]).optional().default("on"),
  LEXIA_OAUTH_REDIRECTS: z.string().optional(),
  DATABASE_URL_RO: z.string().optional(),
  // ── WhatsApp (Baileys, multiusuário) ───────────────────────────────────────
  // Chave de 32 bytes (hex de 64 caracteres ou base64) que cifra o auth state do
  // Baileys em WhatsappAuth.valor — quem tem aquela linha + esta chave TEM o
  // WhatsApp da pessoa, então ela vive só aqui, NUNCA no banco. Sem a var, o
  // módulo inteiro fica desligado (as rotas e a página respondem "não
  // configurado" e o worker se recusa a subir) — mesmo padrão de LEXIA_MCP_TOKEN:
  // só serve quando propositalmente ligado. Trocar a chave invalida as sessões
  // já gravadas (todos leem o QR de novo).
  WHATSAPP_AUTH_KEY: z.string().optional(),
})

const parsed = envSchema.safeParse(process.env)

if (!parsed.success) {
  const issues = parsed.error.issues
    .map((issue) => `  - ${issue.path.join(".")}: ${issue.message}`)
    .join("\n")
  throw new Error(`Variáveis de ambiente inválidas ou ausentes:\n${issues}`)
}

export const env = parsed.data
