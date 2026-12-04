// Regras do AUTOMÁTICO (fase 4): o "Recebido!" do comprovante e a baixa do
// lançamento que ele quita. PURO: sem prisma/env/relógio — o chamador passa
// tudo. Briefing: docs/whatsapp-envio-briefing.md, Peça 3.
//
// Cada função devolve `{ok:true}` ou `{ok:false, regra, motivo}`. Falhar uma regra
// NUNCA é erro silencioso: o envio vira rascunho e a baixa vira sugestão no chat.
import type { AutomacaoConfig } from "./automacao-core"
import { dentroDoExpediente, relogioSP } from "./detector-core"

export const MODELO_RECEBIDO = "comprovante_recebido"
export const MODELOS_AUTOMATICOS = [MODELO_RECEBIDO] as const
export type ModeloAutomatico = (typeof MODELOS_AUTOMATICOS)[number]

/** No máximo uma mensagem automática por conversa nesta janela. */
export const JANELA_AUTOMATICO_MS = 24 * 60 * 60 * 1000
/** A data de pagamento lida no comprovante pode ser de até tantos dias atrás. */
export const BAIXA_DIAS_ATRAS_MAX = 10

export type Resultado = { ok: true } | { ok: false; regra: string; motivo: string }
const OK: Resultado = { ok: true }
const falha = (regra: string, motivo: string): Resultado => ({ ok: false, regra, motivo })

// ── Texto do modelo ─────────────────────────────────────────────────────────

const TITULOS = new Set(["dr", "dra", "sr", "sra", "dona", "seu", "prof", "profa", "eng", "des", "min"])

/**
 * Primeiro nome do CADASTRO do cliente (nunca do contato do WhatsApp: há contatos
 * salvos como emoji). Só devolve um nome que parece nome: letras, 2–20 caracteres.
 * "Dr. João", "🥰", "João123" e vazio → null (o modelo sai sem nome).
 */
export function primeiroNomeConfiavel(nomeCompleto: string | null | undefined): string | null {
  const t = (nomeCompleto ?? "").trim().split(/\s+/)[0] ?? ""
  const limpo = t.replace(/\.$/, "")
  if (!limpo) return null
  if (TITULOS.has(limpo.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase())) return null
  if (!/^\p{L}+(?:[-']\p{L}+)*$/u.test(limpo)) return null
  if (limpo.length < 2 || limpo.length > 20) return null
  const baixo = limpo.toLocaleLowerCase("pt-BR")
  return baixo.charAt(0).toLocaleUpperCase("pt-BR") + baixo.slice(1)
}

/** Um balão, texto FIXO do código. Sem nome confiável, sai sem nome. */
export function textoModelo(modelo: ModeloAutomatico, nomeCliente: string | null | undefined): string[] {
  switch (modelo) {
    case MODELO_RECEBIDO: {
      const nome = primeiroNomeConfiavel(nomeCliente)
      return [nome ? `Recebido! Muito obrigado, ${nome}!` : "Recebido! Muito obrigado!"]
    }
  }
}

// ── Regras 1 a 3: a conversa e a mensagem-gatilho (valem para os dois) ──────

export interface EntradaConversa {
  chat: { grupo: boolean; vinculo: string | null; clienteId: number | null }
  gatilho: { deMim: boolean; tipo: string; midiaMime: string | null } | null
  /** O usuário respondeu a conversa DEPOIS do gatilho (deMim com envioId nulo). */
  respondeuDepois: boolean
}

/** Anexo que pode ser um comprovante: imagem ou PDF. */
export function anexoDeComprovante(g: { tipo: string; midiaMime: string | null }): boolean {
  const mime = (g.midiaMime ?? "").toLowerCase()
  if (g.tipo === "imagem") return true
  return mime.startsWith("image/") || mime === "application/pdf"
}

export function avaliarConversa(e: EntradaConversa): Resultado {
  if (e.chat.grupo) return falha("conversa_individual", "Em grupo nada sai nem é baixado sozinho.")
  if (e.chat.clienteId == null) return falha("vinculo", "A conversa não tem cliente vinculado.")
  if (e.chat.vinculo !== "confirmado" && e.chat.vinculo !== "manual") {
    return falha("vinculo", "O vínculo com o cliente é só sugerido: confirme na página de conversas.")
  }
  const g = e.gatilho
  if (!g) return falha("gatilho", "Mensagem-gatilho não encontrada nesta conversa.")
  if (g.deMim) return falha("gatilho", "A mensagem-gatilho precisa ter sido recebida do contato.")
  if (!anexoDeComprovante(g)) return falha("gatilho", "A mensagem-gatilho não tem anexo de imagem ou PDF.")
  if (e.respondeuDepois) return falha("gatilho", "O usuário já respondeu a conversa depois do comprovante.")
  return OK
}

// ── "Recebido!" ─────────────────────────────────────────────────────────────

export interface EntradaRecebido extends EntradaConversa {
  config: Pick<AutomacaoConfig, "envioAutomaticoLigado" | "expediente">
  agora: Date
  feriados: ReadonlySet<string>
  /** Quando saiu (ou está saindo) a última mensagem automática desta conversa. */
  ultimoAutomaticoEm: Date | null
}

export function avaliarRecebido(e: EntradaRecebido): Resultado {
  if (!e.config.envioAutomaticoLigado) return falha("chave", "O envio automático está desligado em /whatsapp/automacao.")
  const c = avaliarConversa(e)
  if (!c.ok) return c
  if (!dentroDoExpediente(e.config.expediente, e.agora, e.feriados)) return falha("expediente", "Fora do expediente.")
  if (e.ultimoAutomaticoEm && e.agora.getTime() - e.ultimoAutomaticoEm.getTime() < JANELA_AUTOMATICO_MS) {
    return falha("limite_24h", "Já saiu uma mensagem automática nesta conversa nas últimas 24 horas.")
  }
  return OK
}

// ── Favorecido ──────────────────────────────────────────────────────────────

export interface Favorecido {
  id: number
  nome: string
  /** Só dígitos (CPF/CNPJ). */
  documento: string
  chavePix: string | null
  contaId: number
}

function semAcento(s: string): string {
  return s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase()
}
const palavras = (s: string) => semAcento(s).replace(/[^a-z0-9]+/g, " ").trim()
const digitos = (s: string) => s.replace(/\D/g, "")

export type AchadoFavorecido = { ok: true; favorecido: Favorecido } | { ok: false; motivo: string }

/**
 * O favorecido lido no comprovante bate com a lista do escritório? Por CPF/CNPJ
 * (11+ dígitos contidos no texto lido), por chave PIX ou pelo NOME inteiro. Nome só
 * conta com 6+ letras (evita "Ana" casar com qualquer coisa). Se mais de uma conta
 * distinta casar, é ambíguo e não baixa.
 */
export function acharFavorecido(lido: string, lista: readonly Favorecido[]): AchadoFavorecido {
  const txt = palavras(lido)
  const dig = digitos(lido)
  if (!txt) return { ok: false, motivo: "O favorecido lido está vazio." }
  const achados = lista.filter((f) => {
    const doc = digitos(f.documento)
    if (doc.length >= 11 && dig.includes(doc)) return true
    const pix = (f.chavePix ?? "").trim()
    if (pix) {
      const pixTxt = semAcento(pix)
      if (pixTxt.length >= 5 && semAcento(lido).includes(pixTxt)) return true
      const pixDig = digitos(pix)
      if (pixDig.length >= 11 && dig.includes(pixDig)) return true
    }
    const nome = palavras(f.nome)
    return nome.length >= 6 && (txt === nome || txt.includes(nome))
  })
  if (achados.length === 0) return { ok: false, motivo: "O favorecido do comprovante não está na lista de favorecidos do escritório." }
  if (new Set(achados.map((f) => f.contaId)).size > 1) {
    return { ok: false, motivo: "O favorecido do comprovante casa com mais de uma conta: ambíguo." }
  }
  return { ok: true, favorecido: achados[0] }
}

// ── Baixa ───────────────────────────────────────────────────────────────────

/** `YYYY-MM-DD` real (rejeita 2026-02-30). */
export function dataIsoValida(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false
  const d = new Date(s + "T00:00:00Z")
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s
}

/** Dia (ISO) `n` dias antes de outro dia ISO. */
export function diasAntes(iso: string, n: number): string {
  const d = new Date(iso + "T00:00:00Z")
  d.setUTCDate(d.getUTCDate() - n)
  return d.toISOString().slice(0, 10)
}

export interface EntradaBaixa extends EntradaConversa {
  config: Pick<AutomacaoConfig, "baixaAutomaticaLigada" | "tetoValorBaixaCents">
  agora: Date
  lancamento: { tipo: string; status: string; clienteId: number | null; valorCents: number; isAnomalia: boolean } | null
  /** Lançamentos de receita em aberto do MESMO cliente com o mesmo valor, contando o próprio. */
  emAbertoMesmoValor: number
  valorCentsLido: number
  dataPagamentoLida: string
  favorecido: AchadoFavorecido
  /** Esse arquivo (hash) já quitou outra baixa. */
  hashJaUsado: boolean
  /** O hash do arquivo foi calculado (bytes guardados)? */
  temBytes: boolean
}

export function avaliarBaixa(e: EntradaBaixa): Resultado {
  if (!e.config.baixaAutomaticaLigada) return falha("chave", "A baixa automática está desligada em /whatsapp/automacao.")
  const c = avaliarConversa(e)
  if (!c.ok) return c
  const l = e.lancamento
  if (!l) return falha("lancamento", "Lançamento não encontrado.")
  if (l.tipo !== "entrada" || l.isAnomalia) return falha("lancamento", "O lançamento não é uma receita.")
  if (l.status !== "aberto") return falha("lancamento", "O lançamento não está em aberto.")
  if (l.clienteId !== e.chat.clienteId) return falha("lancamento", "O lançamento não é do cliente desta conversa.")
  if (!Number.isInteger(e.valorCentsLido) || e.valorCentsLido <= 0) return falha("valor", "O valor lido é inválido.")
  if (e.valorCentsLido !== l.valorCents) return falha("valor", "O valor do comprovante é diferente do valor do lançamento (sem tolerância).")
  if (e.emAbertoMesmoValor !== 1) return falha("valor", "O cliente tem mais de um lançamento em aberto com esse valor: não dá para saber qual o comprovante quita.")
  if (!e.favorecido.ok) return falha("favorecido", e.favorecido.motivo)
  if (!dataIsoValida(e.dataPagamentoLida)) return falha("data", "A data de pagamento lida é inválida (use AAAA-MM-DD).")
  const hoje = relogioSP(e.agora).iso
  if (e.dataPagamentoLida > hoje || e.dataPagamentoLida < diasAntes(hoje, BAIXA_DIAS_ATRAS_MAX)) {
    return falha("data", `A data de pagamento precisa estar entre ${BAIXA_DIAS_ATRAS_MAX} dias atrás e hoje.`)
  }
  if (!e.temBytes) return falha("hash", "O arquivo do comprovante não está guardado: sem ele não há como evitar uso em dobro.")
  if (e.hashJaUsado) return falha("hash", "Este comprovante já foi usado em outra baixa.")
  if (e.config.tetoValorBaixaCents <= 0 || l.valorCents > e.config.tetoValorBaixaCents) {
    return falha("teto", "O valor passa do teto da baixa automática (ou o teto não foi definido).")
  }
  return OK
}
