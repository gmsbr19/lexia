// WhatsApp (Baileys) — decisões PURAS do módulo: nada de prisma, baileys, env ou
// relógio ambiente (quem chama passa `agora`). É o que os testes exercitam, e o
// que app web e worker compartilham.
import { casoStatusBucket } from "@/lib/casos/status"
import {
  HISTORICO_DIAS_MAX,
  HISTORICO_DIAS_MIN,
  HISTORICO_SYNC_DIAS,
  STATUS_VALIDOS,
  WORKER_TTL_MS,
  type WhatsappComando,
  type WhatsappEvento,
  type WhatsappStatus,
} from "./tipos"

// ── Códigos de desconexão ────────────────────────────────────────────────────
// Espelham o enum `DisconnectReason` do Baileys. Repetidos aqui (em vez de
// importados) porque este arquivo é PURO: o bundle do Next não pode puxar o
// baileys, que é ESM-only e carrega WASM. tests/whatsapp-core.test.ts afere
// valor por valor contra o enum real da versão instalada — se o upstream mudar
// um código, o teste quebra em vez de o worker reconectar para sempre.
export const CODIGO = {
  loggedOut: 401,
  forbidden: 403,
  connectionLost: 408,
  multideviceMismatch: 411,
  connectionClosed: 428,
  connectionReplaced: 440,
  badSession: 500,
  unavailableService: 503,
  restartRequired: 515,
} as const

/** O que fazer quando `connection.update` chega com `connection: "close"`. */
export type AcaoFechamento = "deslogar" | "reconectar" | "parar"

export type Fechamento = { acao: AcaoFechamento; esperaMs: number; motivo: string }

/** Backoff exponencial 1s → 60s (tentativa 0-based), como manda o brief. */
export function backoffMs(tentativa: number): number {
  const n = Number.isFinite(tentativa) && tentativa > 0 ? Math.floor(tentativa) : 0
  return Math.min(60_000, 1_000 * 2 ** Math.min(n, 30))
}

/**
 * Traduz o motivo do fechamento em ação. Três resultados, não dois:
 *  • `deslogar`  — a credencial MORREU (o usuário removeu o aparelho, ou a conta
 *    foi bloqueada). Reconectar com ela é inútil e chama atenção: apaga o
 *    WhatsappAuth e exige QR novo.
 *  • `parar`     — outra instância assumiu a MESMA sessão (`connectionReplaced`).
 *    Reconectar aqui derrubaria a outra, e as duas ficariam se derrubando em
 *    laço — para e espera comando manual.
 *  • `reconectar` — queda de rede/reinício: volta com backoff.
 */
export function decidirFechamento(codigo: number | undefined, tentativa: number): Fechamento {
  switch (codigo) {
    case CODIGO.loggedOut:
      return { acao: "deslogar", esperaMs: 0, motivo: "O aparelho foi desconectado no WhatsApp" }
    case CODIGO.forbidden:
      return { acao: "deslogar", esperaMs: 0, motivo: "O WhatsApp recusou a conexão desta conta (403)" }
    case CODIGO.multideviceMismatch:
      return { acao: "deslogar", esperaMs: 0, motivo: "A sessão ficou incompatível — é preciso ler o QR de novo" }
    case CODIGO.connectionReplaced:
      return { acao: "parar", esperaMs: 0, motivo: "Outra instância assumiu esta sessão" }
    case CODIGO.restartRequired:
      // O próprio Baileys pede o reinício do socket logo após o pareamento.
      return { acao: "reconectar", esperaMs: 0, motivo: "Reinício pedido pelo WhatsApp" }
    default:
      return { acao: "reconectar", esperaMs: backoffMs(tentativa), motivo: motivoDeCodigo(codigo) }
  }
}

/**
 * A sessão já foi pareada? NÃO basta `creds.registered`: o Baileys só o liga no
 * pareamento por CÓDIGO (`link_code_pairing`). Quem leu o QR fica com
 * `registered: false` para sempre — e o worker tratava toda queda dessas
 * sessões como "o WhatsApp recusou antes do QR", ENCERRANDO a sessão em vez de
 * reconectar (achado nos logs de produção de 02/12/2026: era por isso que o
 * usuário tinha de voltar ao Lexia a cada ~50 min). `me.id` é gravado no
 * `pair-success` dos dois caminhos.
 */
export function sessaoPareada(creds: { registered?: boolean; me?: { id?: string } | null } | null | undefined): boolean {
  return !!creds?.registered || !!creds?.me?.id
}

/**
 * `connectionReplaced` (440) nem sempre é outra instância de verdade: o
 * servidor do WhatsApp também o manda sozinho, e o worker tem trava de
 * instância única (advisory lock 7333). Parar de vez deixava a sessão morta até
 * alguém clicar em Conectar. Então tenta de novo com espera longa — e só para
 * depois de MAX_SUBSTITUICOES seguidas, que é o sinal de que existe mesmo outra
 * conexão disputando (o laço de uma derrubar a outra). Uma conexão que ficou de
 * pé por SUBSTITUICAO_ESTAVEL_MS zera a contagem.
 */
export const MAX_SUBSTITUICOES = 3
export const SUBSTITUICAO_ESTAVEL_MS = 10 * 60_000

export type Substituicao = { acao: "reconectar" | "parar"; esperaMs: number; contagem: number }

export function decidirSubstituicao(anteriores: number, ficouAbertaMs: number | null): Substituicao {
  const base = ficouAbertaMs != null && ficouAbertaMs >= SUBSTITUICAO_ESTAVEL_MS ? 0 : Math.max(0, anteriores)
  const contagem = base + 1
  if (contagem > MAX_SUBSTITUICOES) return { acao: "parar", esperaMs: 0, contagem }
  return { acao: "reconectar", esperaMs: 30_000 * 2 ** (contagem - 1), contagem }
}

/** Motivo de queda legível, com o código quando houver (é o que a investigação lê depois). */
export function motivoDaQueda(motivo: string, codigo: number | undefined, detalhe?: string): string {
  const cod = codigo != null && !motivo.includes(String(codigo)) ? " [" + codigo + "]" : ""
  const det = detalhe ? " — " + detalhe.slice(0, 120) : ""
  return (motivo + cod + det).slice(0, 200)
}

/**
 * Para um close que NÃO é `deslogar` nem `parar`, o que fazer:
 *  • `reinicio`    — o 515 (`restartRequired`). É o passo que CONCLUI a leitura
 *    do QR: o WhatsApp manda reabrir o socket, agora como sessão registrada.
 *    Nunca é erro, e nunca é expiração — tratá-lo como tal trava o primeiro
 *    pareamento para sempre (foi o que aconteceu no primeiro teste real).
 *  • `expirou`     — caiu sem a sessão NUNCA ter sido pareada: o código na tela
 *    expirou. Reconectar geraria QR para sempre, para uma tela que ninguém está
 *    olhando, então para e espera o usuário clicar em Conectar.
 *  • `recusada`    — caiu sem ter sido pareada E sem NENHUM código ter chegado à
 *    tela: o WhatsApp recusou a conexão antes do QR (ex.: 405 quando a versão do
 *    WA Web que mandamos ficou velha). Dizer "o tempo para ler o código terminou"
 *    de um QR que nunca existiu esconde a causa (foi o que aconteceu em dez/2026).
 *  • `reconectar`  — sessão real que caiu: volta com backoff.
 */
export type Retomada = "reinicio" | "expirou" | "recusada" | "reconectar"

export function decidirRetomada(
  codigo: number | undefined,
  registrada: boolean,
  codigoMostrado: boolean,
): Retomada {
  if (codigo === CODIGO.restartRequired) return "reinicio"
  if (registrada) return "reconectar"
  return codigoMostrado ? "expirou" : "recusada"
}

/** Mensagem da tela quando o WhatsApp recusa a conexão antes de emitir o QR. */
export function motivoRecusa(codigo: number | undefined): string {
  if (codigo === 405) {
    return "O WhatsApp recusou a conexão (código 405) antes de gerar o QR — costuma ser versão do WhatsApp Web desatualizada. Tente de novo; se persistir, reinicie o serviço do WhatsApp."
  }
  return "O WhatsApp recusou a conexão antes de gerar o QR" + (codigo ? " (código " + codigo + ")" : "") + " — tente de novo em instantes."
}

function motivoDeCodigo(codigo: number | undefined): string {
  switch (codigo) {
    case CODIGO.connectionClosed:
      return "Conexão fechada"
    case CODIGO.connectionLost:
      return "Conexão perdida"
    case CODIGO.badSession:
      return "Sessão inválida"
    case CODIGO.unavailableService:
      return "Serviço do WhatsApp indisponível"
    default:
      return codigo ? "Conexão caiu (código " + codigo + ")" : "Conexão caiu"
  }
}

// ── JID / telefone ───────────────────────────────────────────────────────────

export function ehGrupo(jid: string): boolean {
  return jid.endsWith("@g.us")
}

/**
 * Contato identificado só por LID: o telefone NÃO vem no jid. Cobre também
 * `@hosted.lid` — que NÃO termina em "@lid" e, sem esta linha, passaria por um
 * telefone, gerando vínculo com o cliente errado.
 */
export function ehLid(jid: string): boolean {
  return jid.endsWith("@lid") || jid.endsWith("@hosted.lid")
}

/** Conversa que não é de pessoa: lista de transmissão, status, canal, bot. */
export function ehDifusao(jid: string): boolean {
  return jid.endsWith("@broadcast") || jid.endsWith("@newsletter") || jid.endsWith("@bot")
}

/**
 * Telefone de um jid de contato (`5511999998888@s.whatsapp.net`, com ou sem
 * `:device`). Grupo e LID devolvem null — é onde o vínculo automático com
 * cliente não se aplica (fase 3).
 */
export function jidParaNumero(jid: string | null | undefined): string | null {
  if (!jid) return null
  if (ehGrupo(jid) || ehLid(jid)) return null
  const local = jid.split("@")[0]?.split(":")[0] ?? ""
  const digitos = local.replace(/\D/g, "")
  return digitos.length >= 10 ? digitos : null
}

/**
 * Normaliza um telefone digitado/cadastrado para "só dígitos com DDI 55".
 * Medido na base real (ver CLAUDE.md §11): 10/11 dígitos = sem DDI → prefixa 55;
 * 12/13 = já tem DDI; qualquer outro tamanho é lixo e vira null em vez de um
 * número inventado.
 */
export function normalizarTelefone(raw: string | null | undefined): string | null {
  if (!raw) return null
  const d = raw.replace(/\D/g, "").replace(/^0+/, "")
  if (d.length === 10 || d.length === 11) return "55" + d
  if (d.length === 12 || d.length === 13) return d
  return null
}

/**
 * Número aceito pelo `requestPairingCode`: dígitos com DDI, sem "+". Recusa o
 * que não parecer um telefone brasileiro completo, para não gastar tentativa.
 */
export function numeroParaPareamento(raw: string | null | undefined): string | null {
  const n = normalizarTelefone(raw)
  if (!n) return null
  return n.length === 12 || n.length === 13 ? n : null
}

// ── Textos e validações de borda ─────────────────────────────────────────────

/** Mensagem de erro guardada em WhatsappSessao.ultimoErro (nunca o stack). */
export function truncarErro(msg: unknown, max = 400): string {
  const s = msg instanceof Error ? msg.message : typeof msg === "string" ? msg : String(msg ?? "")
  const limpo = s.replace(/\s+/g, " ").trim()
  if (!limpo) return "Erro desconhecido"
  return limpo.length > max ? limpo.slice(0, max - 1) + "…" : limpo
}

export function ehStatus(v: unknown): v is WhatsappStatus {
  return typeof v === "string" && (STATUS_VALIDOS as readonly string[]).includes(v)
}

/** O worker está vivo? `batidaEm` é o heartbeat do AppSetting. */
export function workerOnline(batidaEm: string | null | undefined, agora: number): boolean {
  if (!batidaEm) return false
  const t = Date.parse(batidaEm)
  return Number.isFinite(t) && agora - t <= WORKER_TTL_MS
}

/**
 * Parse defensivo do payload de NOTIFY. O canal é compartilhado, então um
 * payload estranho é DESCARTADO em silêncio em vez de derrubar o listener.
 */
export function lerComando(payload: string): WhatsappComando | null {
  const o = parseObj(payload)
  if (!o) return null
  const userId = idValido(o.userId)
  if (!userId) return null
  if (o.tipo === "iniciar" || o.tipo === "desconectar" || o.tipo === "recarregar" || o.tipo === "historico-fila" || o.tipo === "enviar") {
    return { tipo: o.tipo, userId }
  }
  if (o.tipo === "historico" || o.tipo === "sincronizar") {
    const chatId = idValido(o.chatId)
    return chatId ? { tipo: o.tipo, userId, chatId } : null
  }
  if (o.tipo === "pareamento") {
    const numero = numeroParaPareamento(typeof o.numero === "string" ? o.numero : null)
    return numero ? { tipo: "pareamento", userId, numero } : null
  }
  return null
}

export function lerEvento(payload: string): WhatsappEvento | null {
  const o = parseObj(payload)
  if (!o) return null
  const userId = idValido(o.userId)
  if (!userId) return null
  switch (o.tipo) {
    case "qr":
      return typeof o.qr === "string" && o.qr ? { tipo: "qr", userId, qr: o.qr } : null
    case "pareamento":
      return typeof o.codigo === "string" && o.codigo ? { tipo: "pareamento", userId, codigo: o.codigo } : null
    case "conectado":
      return { tipo: "conectado", userId, numero: typeof o.numero === "string" ? o.numero : null }
    case "erro":
      return { tipo: "erro", userId, mensagem: truncarErro(o.mensagem) }
    case "deslogado":
      return { tipo: "deslogado", userId }
    case "status":
      return ehStatus(o.status) ? { tipo: "status", userId, status: o.status } : null
    default:
      return null
  }
}

function idValido(v: unknown): number | null {
  return typeof v === "number" && Number.isInteger(v) && v > 0 ? v : null
}

function parseObj(payload: string): Record<string, unknown> | null {
  try {
    const o: unknown = JSON.parse(payload)
    return o && typeof o === "object" && !Array.isArray(o) ? (o as Record<string, unknown>) : null
  } catch {
    return null
  }
}

/**
 * Espelha `proto.HistorySync.HistorySyncType` do Baileys. Duplicado aqui pelo
 * mesmo motivo de CODIGO (este arquivo é PURO e o pacote é ESM-only), e
 * aferido contra o enum real em tests/whatsapp-historico.test.ts.
 */
export const SYNC = { initialBootstrap: 0, full: 2, recent: 3, onDemand: 6 } as const

/**
 * Os dias a usar: a escolha do usuário, aparada na faixa, ou o padrão. Valor
 * quebrado no banco (de uma versão futura, de um script) cai no padrão em vez
 * de virar uma janela absurda — nem zero, que não gravaria nada e pareceria o
 * módulo quebrado.
 */
export function diasDoHistorico(escolha: number | null | undefined): number {
  if (typeof escolha !== "number" || !Number.isFinite(escolha)) return HISTORICO_SYNC_DIAS
  const inteiro = Math.trunc(escolha)
  if (inteiro < HISTORICO_DIAS_MIN) return HISTORICO_DIAS_MIN
  if (inteiro > HISTORICO_DIAS_MAX) return HISTORICO_DIAS_MAX
  return inteiro
}

/**
 * Até onde gravar as mensagens de um trecho de histórico — `null` = sem limite.
 *
 * O sync do pareamento despeja tudo o que o aparelho tiver, e guardar isso
 * inteiro pesa à toa: o que interessa no dia a dia é a última semana. O que fica
 * de fora não se perde para sempre — a âncora continua andando para trás, e o
 * botão "Anteriores" alcança esse passado quando alguém quiser.
 *
 * O pedido SOB DEMANDA não tem limite, justamente porque ali o usuário está
 * pedindo o passado de propósito.
 */
export function limiteDoHistorico(
  syncType: number | null | undefined,
  agora: Date,
  escolha?: number | null,
): Date | null {
  if (syncType === SYNC.onDemand) return null
  return new Date(agora.getTime() - diasDoHistorico(escolha) * 86_400_000)
}

/**
 * Quantas mensagens antigas pedir por vez. O WhatsApp decide quanto entrega de
 * fato (pode vir menos, ou nada, se o aparelho não tiver mais aquele trecho);
 * pedir de novo caminha mais para trás, porque a âncora anda junto.
 */
export const MENSAGENS_HISTORICO = 50

/**
 * Teto de conversas que UMA marcação em lote põe na fila de uma vez. Não é o
 * freio da rajada — esse é o `HISTORICO_FILA_INTERVALO_MS`, no worker —, é só
 * uma válvula contra o caso patológico: marcar mil conversas enfileiraria mil
 * pedidos, horas de trabalho de fundo que ninguém pediu conscientemente.
 */
export const HISTORICO_FILA_MAX = 200

/**
 * Intervalo entre dois pedidos de histórico da fila. Cada pedido é uma operação
 * enviada ao APARELHO do usuário, que responde um trecho por vez; os clientes
 * oficiais pedem histórico na cadência de alguém rolando a conversa para cima.
 * Disparar tudo junto é o tipo de comportamento que põe em risco uma conexão
 * não oficial — e não há pressa: a fila é trabalho de fundo, sobrevive a
 * restart e a página mostra o quanto falta.
 */
export const HISTORICO_FILA_INTERVALO_MS = 15_000

/**
 * Se dá para pedir o passado desta conversa. Regra única, usada pelo APP ao
 * enfileirar e pelo WORKER ao drenar — entre um e outro o usuário pode ter
 * desmarcado a conversa, e aí o pedido sairia só para a ingestão descartar o
 * resultado (ela só grava conversa monitorada). Sem âncora o WhatsApp não tem
 * de onde contar para trás.
 */
export function podePedirHistorico(chat: { monitorar: boolean; temAncora: boolean }): boolean {
  return chat.monitorar && chat.temAncora
}

/**
 * Quais das conversas recém-marcadas entram na fila: só as que têm âncora, e no
 * máximo `teto` delas.
 *
 * O filtro vem ANTES do corte de propósito: conversa sem âncora não pode gastar
 * uma vaga. A ordem é a que o chamador entrega (mensagem mais recente
 * primeiro), que é a ordem em que o passado costuma importar — e, como a fila é
 * drenada nessa mesma ordem, é também a ordem em que ele vai chegando.
 */
export function aEnfileirarHistorico(
  chats: readonly { id: number; temAncora: boolean }[],
  teto: number = HISTORICO_FILA_MAX,
): number[] {
  return chats
    .filter((c) => c.temAncora)
    .slice(0, Math.max(0, teto))
    .map((c) => c.id)
}


// ── Sugestão de monitoramento ────────────────────────────────────────────────
// A página oferece ligar em lote as conversas que claramente são de trabalho:
// contato JÁ vinculado a um cliente que tem caso ativo. É sugestão, nunca
// automático — gravar conversa de cliente continua sendo escolha explícita do
// usuário, que é a regra do módulo desde a fase 3.

/**
 * Os clientes com ao menos um caso ATIVO. O status do caso é texto livre por
 * herança do Astrea, então a decisão passa por `casoStatusBucket` (a mesma do
 * resto do app, tolerante a caixa/acento/sinônimo e que trata vazio como
 * ativo) — um `status = 'Ativo'` em SQL perderia "ativo" e os nulos.
 */
export function clientesComCasoAtivo(
  casos: readonly { clientePrincipalId: number | null; status: string | null }[],
): Set<number> {
  const ativos = new Set<number>()
  for (const c of casos) {
    if (c.clientePrincipalId == null) continue
    if (casoStatusBucket(c.status) === "ativo") ativos.add(c.clientePrincipalId)
  }
  return ativos
}

/**
 * A conversa entra na sugestão? Grupo nunca entra (não é de um cliente, e nasce
 * desligado de propósito), nem conversa já monitorada ou sem contato vinculado.
 */
export function sugereMonitorar(
  chat: { grupo: boolean; monitorar: boolean; clienteId: number | null },
  clientesAtivos: ReadonlySet<number>,
): boolean {
  if (chat.grupo || chat.monitorar || chat.clienteId == null) return false
  return clientesAtivos.has(chat.clienteId)
}
