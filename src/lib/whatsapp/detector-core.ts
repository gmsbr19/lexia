// DETECTOR de lote do WhatsApp (fase 2) — PURO: sem prisma/env/relógio (o
// chamador injeta `agora`). Decide, a cada verificação do worker, se abre uma
// sessão do Claude e com quais conversas. Spec: docs/whatsapp-envio-briefing.md
// (Peça 1) · docs/whatsapp-envio-plano.md (fase 2).
import type { AutomacaoConfig } from "./automacao-core"
import { disparoExpirou } from "./disparo-core"

/** Depois de um `falhou` (token/URL ruins), espera isto antes de tentar de novo. */
export const FALHA_COOLDOWN_MIN = 10
/** Disparo `pendente` (a API ainda não respondeu) há mais que isto está preso: vira `incerto`. */
export const PENDENTE_PRESO_MIN = 2
/** Só mensagens gravadas há menos que isto entram (nada retroativo ao ligar). */
export const JANELA_PENDENTES_H = 24

/** Mensagem recebida, ao vivo, de conversa monitorada, ainda não coberta por um disparo. */
export interface MsgPendente {
  id: number
  chatId: number
  enviadaEm: Date
}

export interface DisparoRecente {
  status: string
  criadoEm: Date
  disparadoEm: Date | null
}

export interface EntradaDetector {
  config: AutomacaoConfig
  agora: Date
  pendentes: readonly MsgPendente[]
  /**
   * Última mensagem que a PESSOA escreveu (deMim, sem envioId — o que o Lexia
   * enviou volta como deMim mas não conta) por conversa.
   */
  respostaEm: ReadonlyMap<number, Date>
  /** Disparos das últimas horas (qualquer estado). */
  disparos: readonly DisparoRecente[]
  /** "AAAA-MM-DD" dos feriados nacionais. */
  feriados: ReadonlySet<string>
}

export type MotivoEspera =
  | "sem_usuario" // ninguém configurado como dono da rotina
  | "nada_pendente"
  | "ocupado" // uma sessão ainda está de pé
  | "fora_expediente"
  | "falha_recente"
  | "teto_hora"
  | "rotina_nao_configurada" // sem ROUTINE_FIRE_URL/TOKEN no serviço do worker
  | "aguardando_espera" // há mensagens, mas a conversa ainda está ativa

export interface FilaInfo {
  mensagens: number
  conversas: number
}

export type Decisao =
  | { acao: "disparar"; chatIds: number[]; mensagemIds: number[]; fila: FilaInfo }
  | { acao: "esperar"; motivo: MotivoEspera; fila: FilaInfo }

const MIN = 60_000

/** Data/hora em São Paulo (offset fixo -03:00: o Brasil aboliu o horário de verão em 2019). */
export function relogioSP(d: Date): { iso: string; hhmm: string; dow: number } {
  const sp = new Date(d.getTime() - 3 * 3_600_000)
  const iso = sp.toISOString().slice(0, 10)
  const hhmm = sp.toISOString().slice(11, 16)
  return { iso, hhmm, dow: sp.getUTCDay() }
}

/** Dia útil (dia da semana configurado e fora de feriado) dentro da janela do expediente. */
export function dentroDoExpediente(
  e: AutomacaoConfig["expediente"],
  agora: Date,
  feriados: ReadonlySet<string>,
): boolean {
  const { iso, hhmm, dow } = relogioSP(agora)
  if (!e.dias.includes(dow)) return false
  if (feriados.has(iso)) return false
  return hhmm >= e.inicio && hhmm < e.fim
}

/** Estados que contam para o teto por hora: a API aceitou (ou pode ter aceitado). */
const CONTA_NO_TETO = new Set(["disparado", "em_andamento", "concluido", "expirado", "incerto"])

/** O disparo ainda ocupa a vez? `pendente` (em voo) sempre; os demais até expirar. */
export function disparoOcupa(d: DisparoRecente, agora: Date, expiraMin: number): boolean {
  if (d.status === "pendente") return true
  if (d.status === "disparado" || d.status === "em_andamento" || d.status === "incerto") {
    return !disparoExpirou(d.disparadoEm ?? d.criadoEm, agora, expiraMin)
  }
  return false
}

/** Quantos disparos a API aceitou na última hora (alimenta o teto por hora). */
export function disparosNaUltimaHora(disparos: readonly DisparoRecente[], agora: Date): number {
  const desde = agora.getTime() - 60 * MIN
  return disparos.filter(
    (d) => CONTA_NO_TETO.has(d.status) && (d.disparadoEm ?? d.criadoEm).getTime() >= desde,
  ).length
}

/**
 * Tira as mensagens que a pessoa já cobriu: respondeu depois delas, ela já
 * tratou. Mensagem posterior à resposta continua valendo.
 */
export function semAsRespondidas(
  pendentes: readonly MsgPendente[],
  respostaEm: ReadonlyMap<number, Date>,
): MsgPendente[] {
  return pendentes.filter((m) => {
    const r = respostaEm.get(m.chatId)
    return !r || m.enviadaEm.getTime() > r.getTime()
  })
}

/** Agrupa por conversa, mantendo a ordem cronológica dentro de cada uma. */
function porConversa(ms: readonly MsgPendente[]): Map<number, MsgPendente[]> {
  const out = new Map<number, MsgPendente[]>()
  for (const m of [...ms].sort((a, b) => a.enviadaEm.getTime() - b.enviadaEm.getTime() || a.id - b.id)) {
    const l = out.get(m.chatId)
    if (l) l.push(m)
    else out.set(m.chatId, [m])
  }
  return out
}

/**
 * Conversa pronta: `esperaMin` sem mensagem nova, OU a primeira mensagem dela
 * já tem `tetoLoteMin` (o lote fecha mesmo que a conversa continue ativa).
 */
export function conversaPronta(
  msgs: readonly MsgPendente[],
  agora: Date,
  esperaMin: number,
  tetoLoteMin: number,
): boolean {
  if (!msgs.length) return false
  const primeira = msgs[0].enviadaEm.getTime()
  const ultima = msgs[msgs.length - 1].enviadaEm.getTime()
  const t = agora.getTime()
  return t - ultima >= esperaMin * MIN || t - primeira >= tetoLoteMin * MIN
}

export function decidirDisparo(e: EntradaDetector): Decisao {
  const { config, agora } = e
  const vivas = semAsRespondidas(e.pendentes, e.respostaEm)
  const grupos = porConversa(vivas)
  const fila: FilaInfo = { mensagens: vivas.length, conversas: grupos.size }
  const esperar = (motivo: MotivoEspera): Decisao => ({ acao: "esperar", motivo, fila })

  if (config.userId == null) return esperar("sem_usuario")
  // Um disparo por vez: com uma sessão de pé, acumula.
  if (e.disparos.some((d) => disparoOcupa(d, agora, config.expiraDisparoMin))) return esperar("ocupado")
  if (!vivas.length) return esperar("nada_pendente")
  // Fora do expediente acumula, e o lote único sai no início do próximo.
  if (!dentroDoExpediente(config.expediente, agora, e.feriados)) return esperar("fora_expediente")

  // Falha de configuração (token/URL) não pode virar um laço de disparos a cada batida.
  const ultimo = [...e.disparos].sort((a, b) => b.criadoEm.getTime() - a.criadoEm.getTime())[0]
  if (ultimo?.status === "falhou" && agora.getTime() - ultimo.criadoEm.getTime() < FALHA_COOLDOWN_MIN * MIN) {
    return esperar("falha_recente")
  }
  if (disparosNaUltimaHora(e.disparos, agora) >= config.tetoDisparosHora) return esperar("teto_hora")

  const chatIds: number[] = []
  const mensagemIds: number[] = []
  for (const [chatId, msgs] of grupos) {
    if (!conversaPronta(msgs, agora, config.esperaMin, config.tetoLoteMin)) continue
    chatIds.push(chatId)
    mensagemIds.push(...msgs.map((m) => m.id))
  }
  if (!chatIds.length) return esperar("aguardando_espera")
  return { acao: "disparar", chatIds, mensagemIds, fila }
}

/** Texto curto, em pt-BR, para a tela explicar por que não disparou. */
export function textoDoMotivo(m: MotivoEspera): string {
  switch (m) {
    case "sem_usuario":
      return "Nenhum usuário configurado como dono da rotina."
    case "nada_pendente":
      return "Nada novo para processar."
    case "ocupado":
      return "Há uma sessão em andamento; o próximo lote sai quando ela concluir."
    case "fora_expediente":
      return "Fora do expediente; o lote acumulado sai no início do próximo."
    case "falha_recente":
      return `A última tentativa falhou; nova tentativa em até ${FALHA_COOLDOWN_MIN} min.`
    case "teto_hora":
      return "Teto de disparos por hora atingido; volta a disparar na próxima hora."
    case "rotina_nao_configurada":
      return "Faltam ROUTINE_FIRE_URL e ROUTINE_FIRE_TOKEN no serviço do worker."
    case "aguardando_espera":
      return "As conversas ainda estão ativas; o lote fecha depois do tempo de espera."
  }
}
