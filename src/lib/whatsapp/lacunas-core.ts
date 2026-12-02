// WhatsApp — núcleo PURO das LACUNAS de gravação. Sem prisma, Baileys, env nem
// relógio ambiente (o "agora" é sempre parâmetro), para ser testável.
//
// Origem (incidente de 02/12/2026): a fila de ingestão travou numa mídia cujo
// reenvio o celular nunca respondeu, a conexão caiu, e o que já tinha sido
// RECEBIDO foi descartado. Depois da reconexão tudo PARECIA íntegro: nenhuma
// resposta dizia que faltava mensagem. Daí as três peças deste arquivo:
//   1. a lacuna — o intervalo que pode estar incompleto, por conversa;
//   2. o histórico de quedas da sessão;
//   3. o aviso de "gravação atrasada", quando a fila não esvazia.
//
// Como uma lacuna é preenchida: o WhatsApp só sabe devolver mensagens ANTERIORES
// a uma mensagem conhecida (`fetchMessageHistory`). Então o ponto de partida é a
// mensagem gravada mais NOVA da conversa, desde que ela seja posterior ao início
// da lacuna — o pedido traz as N anteriores a ela e cobre o buraco.

/** Mensagens pedidas por rodada ao preencher uma lacuna. */
export const LACUNA_MENSAGENS = 50
/** Rodadas máximas por lacuna (cada uma anda mais para trás). */
export const LACUNA_MAX_RODADAS = 5
/** Quedas guardadas na sessão. */
export const MAX_QUEDAS = 10
/** Acima disso sem a fila esvaziar, a gravação é considerada ATRASADA. */
export const ATRASO_TOLERADO_MS = 3 * 60_000
/** Um trabalho de ingestão que passe disso é abandonado (a fila segue). */
export const INGESTAO_JOB_MAX_MS = 2 * 60_000
/** Teto do download de UMA mídia, reenvio pelo celular incluído. */
export const MIDIA_DOWNLOAD_MAX_MS = 90_000
/** Espera depois de reconectar antes de preencher: o servidor ainda entrega o atrasado. */
export const LACUNA_ESPERA_RECONEXAO_MS = 20_000
/**
 * Queda mais curta que isso NÃO abre lacuna (só vai para o histórico). O
 * servidor guarda as mensagens não confirmadas do aparelho e as reentrega na
 * reconexão; o que se perdia de verdade era o já RECEBIDO e descartado pela fila
 * — e falha de trabalho da fila abre a própria lacuna. Sem este limite, a queda
 * periódica do servidor (a cada ~50 min, vista em produção) faria o worker pedir
 * histórico de TODAS as conversas monitoradas toda vez.
 */
export const QUEDA_LACUNA_MIN_MS = 5 * 60_000

export function quedaAbreLacuna(queda: Intervalo): boolean {
  return queda.ate.getTime() - queda.de.getTime() >= QUEDA_LACUNA_MIN_MS
}

export type Intervalo = { de: Date; ate: Date }

/**
 * Junta a lacuna nova à que já estava aberta (uma conversa tem UMA lacuna:
 * duas quedas seguidas sem preenchimento viram um intervalo só, do início mais
 * antigo ao fim mais recente). Intervalo vazio ou invertido é ignorado.
 */
export function juntarLacuna(atual: Intervalo | null, nova: Intervalo): Intervalo | null {
  const valida = nova.ate.getTime() > nova.de.getTime()
  if (!valida) return atual
  if (!atual) return nova
  return {
    de: new Date(Math.min(atual.de.getTime(), nova.de.getTime())),
    ate: new Date(Math.max(atual.ate.getTime(), nova.ate.getTime())),
  }
}

/**
 * Onde a queda COMEÇOU de verdade. Não é o instante em que o socket fechou: se
 * a fila estava travada antes, as mensagens desde a última vez que ela esteve
 * vazia também se perderam. É o caso de 02/12 (fila parada às 16:11, queda às
 * 16:19).
 */
export function inicioDaQueda(fechouEm: Date, filaEmDiaEm: Date | null): Date {
  if (!filaEmDiaEm) return fechouEm
  return filaEmDiaEm.getTime() < fechouEm.getTime() ? filaEmDiaEm : fechouEm
}

export type QuedaJson = { de: string; ate: string; motivo?: string }
/** Queda do histórico: o intervalo e, quando se sabe, o motivo (código do close, restart do serviço). */
export type Queda = Intervalo & { motivo?: string }

/** Lê o JSON de quedas da sessão; lixo vira lista vazia. */
export function lerQuedas(json: string | null | undefined): Queda[] {
  if (!json) return []
  try {
    const v: unknown = JSON.parse(json)
    if (!Array.isArray(v)) return []
    return v.flatMap((q) => {
      if (!q || typeof q !== "object") return []
      const de = new Date((q as QuedaJson).de)
      const ate = new Date((q as QuedaJson).ate)
      if (Number.isNaN(de.getTime()) || Number.isNaN(ate.getTime())) return []
      const motivo = (q as QuedaJson).motivo
      return [typeof motivo === "string" && motivo ? { de, ate, motivo } : { de, ate }]
    })
  } catch {
    return []
  }
}

/** Acrescenta uma queda (mais recente primeiro) e apara em MAX_QUEDAS. */
export function registrarQueda(json: string | null | undefined, queda: Queda): string {
  const lista = [queda, ...lerQuedas(json)].slice(0, MAX_QUEDAS)
  return JSON.stringify(
    lista.map((q) => ({ de: q.de.toISOString(), ate: q.ate.toISOString(), ...(q.motivo ? { motivo: q.motivo } : {}) })),
  )
}

/**
 * De onde pedir para preencher a lacuna: a mensagem gravada mais nova, se ela é
 * POSTERIOR ao início da lacuna. Sem isso, pedir "as anteriores" à mensagem mais
 * nova devolveria o que já está gravado e não tocaria no buraco — então espera
 * chegar uma mensagem nova nesta conversa.
 */
export function podePreencher(lacunaDe: Date | null, maisNovaEm: Date | null): boolean {
  return !!lacunaDe && !!maisNovaEm && maisNovaEm.getTime() > lacunaDe.getTime()
}

export type ResultadoRodada =
  /** O intervalo foi coberto até o fim da lacuna: fecha. */
  | { acao: "fechar" }
  /** Cobriu o começo, mas a âncora é anterior ao fim da lacuna: sobra a cauda. */
  | { acao: "encolher"; lacuna: Intervalo }
  /** A resposta veio cheia e não alcançou o início: pede mais, anterior a `ate`. */
  | { acao: "continuar"; anteriorA: Date }
  /** Esgotou as rodadas sem alcançar: deixa aberta (o aviso continua). */
  | { acao: "desistir" }

/**
 * O que fazer depois que a resposta de uma rodada chegou.
 *
 * - `maisAntigaRecebida`: a mensagem mais antiga da resposta (null = veio vazia).
 * - `recebidas`: quantas mensagens a resposta trouxe (novas ou já gravadas).
 * - `ancoraEm`: a data da mensagem a partir da qual a rodada foi pedida.
 *
 * Resposta menor que o pedido significa que o aparelho não tem mais nada antes:
 * o começo está coberto, mesmo sem alcançar `lacuna.de`.
 */
export function avaliarRodada(a: {
  lacuna: Intervalo
  ancoraEm: Date
  maisAntigaRecebida: Date | null
  recebidas: number
  pedidas: number
  rodada: number
}): ResultadoRodada {
  const alcancou =
    a.recebidas < a.pedidas ||
    (!!a.maisAntigaRecebida && a.maisAntigaRecebida.getTime() <= a.lacuna.de.getTime())
  if (!alcancou) {
    if (a.rodada >= LACUNA_MAX_RODADAS || !a.maisAntigaRecebida) return { acao: "desistir" }
    return { acao: "continuar", anteriorA: a.maisAntigaRecebida }
  }
  if (a.ancoraEm.getTime() >= a.lacuna.ate.getTime()) return { acao: "fechar" }
  return { acao: "encolher", lacuna: { de: a.ancoraEm, ate: a.lacuna.ate } }
}

/**
 * Até quando a conversa está confirmadamente gravada: o início da lacuna, se
 * houver uma aberta; senão o "em dia" da sessão.
 */
export function sincronizadoAte(lacunaDe: Date | null, sessaoEmDia: Date | null): Date | null {
  if (lacunaDe && sessaoEmDia) return lacunaDe.getTime() < sessaoEmDia.getTime() ? lacunaDe : sessaoEmDia
  return lacunaDe ?? sessaoEmDia
}

/** A gravação está atrasada? Só faz sentido com a conexão de pé. */
export function gravacaoAtrasada(sincronizadoEm: Date | null, agora: Date): boolean {
  if (!sincronizadoEm) return false
  return agora.getTime() - sincronizadoEm.getTime() > ATRASO_TOLERADO_MS
}

/**
 * Promessa com prazo. Usado na fila de ingestão e no download de mídia: o
 * Baileys espera a resposta do celular a um pedido de reenvio de mídia SEM
 * prazo nenhum, e foi exatamente isso que travou a fila em 02/12.
 */
export function comPrazo<T>(p: Promise<T>, ms: number, rotulo: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const prazo = new Promise<never>((_, rej) => {
    timer = setTimeout(() => rej(new Error(`${rotulo}: tempo esgotado (${Math.round(ms / 1000)} s)`)), ms)
  })
  return Promise.race([p, prazo]).finally(() => clearTimeout(timer))
}

// ── Registro de eventos de conexão ──────────────────────────────────────────
// Feedback de 02/12/2026: só as reconexões MANUAIS (botão Conectar →
// `whatsapp.conectar`, auditado com o e-mail da pessoa) apareciam no AuditLog;
// quedas, reconexões automáticas e reinícios do serviço não deixavam rastro
// consultável. O worker agora grava cada um no AuditLog com este ator, e a
// ferramenta `whatsapp_eventos` lê os dois lados.

/** Ator das linhas que o WORKER grava — distingue automático de manual. */
export const ATOR_WORKER = "whatsapp-worker@sistema"

export type EventoConexao =
  | "queda"
  | "conectada"
  | "sessao_encerrada"
  | "servico_iniciado"
  | "servico_parado"
  | "servico_erro"

export type EventoLinha = { ts: Date; actorEmail: string; action: string; payload: string | null }

/** Linha do AuditLog → evento legível. `dataHora` formata (São Paulo). */
export function lerEventoConexao(l: EventoLinha, dataHora: (d: Date) => string): Record<string, unknown> {
  let dados: Record<string, unknown> = {}
  try {
    const v: unknown = l.payload ? JSON.parse(l.payload) : null
    if (v && typeof v === "object" && !Array.isArray(v)) dados = v as Record<string, unknown>
  } catch {
    // payload quebrado: o evento sai sem detalhe, mas sai
  }
  const automatico = l.actorEmail === ATOR_WORKER
  const resto = { ...dados }
  delete resto.origem
  return {
    em: dataHora(l.ts),
    origem: automatico ? "automatica" : "manual",
    evento: l.action.replace(/^whatsapp./, ""),
    ...(automatico ? resto : {}),
  }
}

/** Contagem por motivo das quedas de uma lista de eventos já lidos. */
export function resumirQuedas(eventos: Record<string, unknown>[]): Record<string, number> {
  const r: Record<string, number> = {}
  for (const e of eventos) {
    if (e.evento !== "queda") continue
    const chave = typeof e.motivo === "string" && e.motivo ? e.motivo.replace(/ — .*$/, "") : "sem motivo"
    r[chave] = (r[chave] ?? 0) + 1
  }
  return r
}
