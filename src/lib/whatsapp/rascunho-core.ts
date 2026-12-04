// Rascunhos de resposta, token de aprovação e limite de envio — núcleo PURO
// (sem prisma/env/relógio: `agora` e o aleatório vêm de quem chama).
// Plano B de aprovação (docs/whatsapp-envio-plano.md, decisão 8): a sessão da
// rotina nunca envia. Ela cria o rascunho e recebe um LINK de uso único; o
// envio só acontece no clique do dono, logado, na página do Lexia.
import { createHash, randomBytes } from "node:crypto"

export const RASCUNHO_STATUS = ["aguardando", "enviado", "descartado", "superado", "falhou"] as const
export type RascunhoStatus = (typeof RASCUNHO_STATUS)[number]

/** Rascunho com mais que isto não sai mais. */
export const RASCUNHO_VALIDADE_MS = 24 * 60 * 60 * 1000
/** O link de aprovação vale o mesmo que o rascunho. */
export const TOKEN_VALIDADE_MS = RASCUNHO_VALIDADE_MS

export const BALAO_MAX_CHARS = 4_000
export const BALOES_MAX = 8

// ── Balões ──────────────────────────────────────────────────────────────────

export type ResultadoBaloes = { ok: true; baloes: string[] } | { ok: false; erro: string }

/**
 * Cada item vira UMA mensagem, na ordem. Itens vazios são descartados (não
 * mandamos balão em branco), mas um rascunho sem nenhum texto é recusado — a
 * não ser que `semTexto` diga que há arquivo (só o arquivo, sem mensagem).
 */
export function normalizarBaloes(entrada: unknown, opts: { semTexto?: boolean } = {}): ResultadoBaloes {
  if (!Array.isArray(entrada)) return { ok: false, erro: "baloes precisa ser uma lista de textos." }
  const baloes: string[] = []
  for (const b of entrada) {
    if (typeof b !== "string") return { ok: false, erro: "Cada balão precisa ser um texto." }
    const t = b.replace(/\r\n/g, "\n").trim()
    if (!t) continue
    if (t.length > BALAO_MAX_CHARS) return { ok: false, erro: `Cada balão tem no máximo ${BALAO_MAX_CHARS} caracteres.` }
    baloes.push(t)
  }
  if (baloes.length === 0 && !opts.semTexto) return { ok: false, erro: "O rascunho precisa de ao menos um balão com texto (ou um arquivo)." }
  if (baloes.length > BALOES_MAX) return { ok: false, erro: `No máximo ${BALOES_MAX} balões por rascunho.` }
  return { ok: true, baloes }
}

/** Lê um JSON de lista de textos gravado no banco; lixo vira lista vazia. */
export function lerLista(json: string | null | undefined): string[] {
  try {
    const v = JSON.parse(json ?? "[]")
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []
  } catch {
    return []
  }
}

/** Lê um JSON de lista de inteiros positivos (ids). */
export function lerIds(json: string | null | undefined): number[] {
  try {
    const v = JSON.parse(json ?? "[]")
    return Array.isArray(v) ? v.filter((x): x is number => Number.isInteger(x) && x > 0) : []
  } catch {
    return []
  }
}

/** Os balões repetidos na chamada são IDÊNTICOS aos salvos (mesma ordem, texto aparado)? */
export function baloesIguais(salvos: string[], recebidos: unknown): boolean {
  const b = normalizarBaloes(recebidos, { semTexto: true })
  return b.ok && b.baloes.length === salvos.length && b.baloes.every((x, i) => x === salvos[i])
}

// ── Utilizável? ─────────────────────────────────────────────────────────────

export type ProblemaRascunho = "nao_aguardando" | "vencido"

/** Motivo pelo qual o rascunho não pode sair, ou null quando pode. */
export function problemaDoRascunho(r: { status: string; criadoEm: Date }, agora: Date): ProblemaRascunho | null {
  if (r.status !== "aguardando") return "nao_aguardando"
  if (agora.getTime() - r.criadoEm.getTime() > RASCUNHO_VALIDADE_MS) return "vencido"
  return null
}

/** Frase pt-BR para a página/ferramenta. */
export function textoDoProblema(status: string, p: ProblemaRascunho): string {
  if (p === "vencido") return "Este rascunho tem mais de 24 horas e não pode mais ser enviado."
  switch (status) {
    case "enviado":
      return "Este rascunho já foi enviado."
    case "descartado":
      return "Este rascunho foi descartado."
    case "superado":
      return "Você respondeu essa conversa depois que o rascunho foi criado, então ele não sai mais."
    case "falhou":
      return "O envio deste rascunho falhou."
    default:
      return "Este rascunho não está mais aguardando."
  }
}

/**
 * Superado: apareceu mensagem DO USUÁRIO na conversa depois da criação do
 * rascunho. Conta só `deMim` com `envioId` nulo — o que o próprio Lexia enviou
 * volta como `deMim` (cópia) e NÃO supera nada.
 */
export function foiSuperado(
  criadoEm: Date,
  mensagens: { deMim: boolean; envioId: number | null; enviadaEm: Date }[],
): boolean {
  return mensagens.some((m) => m.deMim && m.envioId === null && m.enviadaEm.getTime() > criadoEm.getTime())
}

// ── Token de aprovação ──────────────────────────────────────────────────────

/** Token aleatório (256 bits) e o hash que vai para o banco. O token nunca é guardado. */
export function gerarTokenAprovacao(): { token: string; hash: string } {
  const token = randomBytes(32).toString("base64url")
  return { token, hash: hashToken(token) }
}

export function hashToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex")
}

/** Formato plausível, para recusar lixo antes de ir ao banco. */
export function tokenPlausivel(token: unknown): token is string {
  return typeof token === "string" && /^[A-Za-z0-9_-]{43}$/.test(token)
}

export function tokenUtil(t: { tokenExpiraEm: Date | null; tokenUsadoEm: Date | null }, agora: Date): boolean {
  return !!t.tokenExpiraEm && !t.tokenUsadoEm && t.tokenExpiraEm.getTime() > agora.getTime()
}

export function caminhoAprovacao(token: string): string {
  return "/whatsapp/aprovar/" + token
}

// ── Cadência e limite de envio ──────────────────────────────────────────────

/** 1 a 2 s entre balões (`aleatorio` em [0,1)). */
export function atrasoEntreBaloes(aleatorio: number): number {
  const a = Math.min(Math.max(aleatorio, 0), 0.999999)
  return 1_000 + Math.floor(a * 1_000)
}

export type LimiteEnvio = { porMinuto: number; porMinutoConversa: number }

/**
 * Cabe mais um balão agora? `global` e `daConversa` são os instantes (ms) dos
 * envios recentes. Mandar muito e rápido aumenta o risco de banimento de uma
 * conexão não oficial. Devolve quanto esperar quando não cabe.
 */
export function cabeEnviar(
  global: number[],
  daConversa: number[],
  agora: number,
  lim: LimiteEnvio,
): { ok: true } | { ok: false; esperaMs: number } {
  const JANELA = 60_000
  const espera = (xs: number[], teto: number) => {
    const na = xs.filter((t) => agora - t < JANELA).sort((a, b) => a - b)
    return na.length >= teto ? na[na.length - teto]! + JANELA - agora : 0
  }
  const e = Math.max(espera(global, lim.porMinuto), espera(daConversa, lim.porMinutoConversa))
  return e > 0 ? { ok: false, esperaMs: e } : { ok: true }
}
