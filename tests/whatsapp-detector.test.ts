import { describe, expect, it, vi } from "vitest"
import { DEFAULT_AUTOMACAO, type AutomacaoConfig } from "@/lib/whatsapp/automacao-core"
import {
  FALHA_COOLDOWN_MIN,
  conversaPronta,
  decidirDisparo,
  dentroDoExpediente,
  disparosNaUltimaHora,
  relogioSP,
  semAsRespondidas,
  type DisparoRecente,
  type EntradaDetector,
  type MsgPendente,
} from "@/lib/whatsapp/detector-core"
import { dispararRotina } from "@/lib/whatsapp/rotina-api"

// Quarta-feira 2026-12-02, 10:00 em São Paulo = 13:00Z.
const AGORA = new Date("2026-12-02T13:00:00Z")
const min = (n: number) => new Date(AGORA.getTime() - n * 60_000)
const cfg = (o: Partial<AutomacaoConfig> = {}): AutomacaoConfig => ({ ...DEFAULT_AUTOMACAO, userId: 1, ...o })
const msg = (id: number, chatId: number, minAtras: number): MsgPendente => ({ id, chatId, enviadaEm: min(minAtras) })
const disp = (status: string, minAtras: number): DisparoRecente => ({
  status,
  criadoEm: min(minAtras),
  disparadoEm: status === "pendente" || status === "falhou" ? null : min(minAtras),
})

function entrada(o: Partial<EntradaDetector> = {}): EntradaDetector {
  return { config: cfg(), agora: AGORA, pendentes: [], respostaEm: new Map(), disparos: [], feriados: new Set(), ...o }
}

describe("relógio e expediente (São Paulo)", () => {
  it("converte para -03:00 e acerta o dia da semana", () => {
    expect(relogioSP(AGORA)).toEqual({ iso: "2026-12-02", hhmm: "10:00", dow: 3 })
    // 01:00Z ainda é o dia anterior em SP
    expect(relogioSP(new Date("2026-12-03T01:00:00Z"))).toEqual({ iso: "2026-12-02", hhmm: "22:00", dow: 3 })
  })
  const exp = DEFAULT_AUTOMACAO.expediente
  it("dentro, nas bordas e fora", () => {
    expect(dentroDoExpediente(exp, AGORA, new Set())).toBe(true)
    expect(dentroDoExpediente(exp, new Date("2026-12-02T11:00:00Z"), new Set())).toBe(true) // 08:00 inclui
    expect(dentroDoExpediente(exp, new Date("2026-12-02T22:00:00Z"), new Set())).toBe(false) // 19:00 exclui
    expect(dentroDoExpediente(exp, new Date("2026-12-02T10:59:00Z"), new Set())).toBe(false) // 07:59
  })
  it("fim de semana e feriado ficam de fora", () => {
    expect(dentroDoExpediente(exp, new Date("2026-12-05T13:00:00Z"), new Set())).toBe(false) // sábado
    expect(dentroDoExpediente(exp, AGORA, new Set(["2026-12-02"]))).toBe(false)
  })
})

describe("conversa pronta", () => {
  it("espera N min sem mensagem nova", () => {
    expect(conversaPronta([msg(1, 1, 2)], AGORA, 3, 15)).toBe(false)
    expect(conversaPronta([msg(1, 1, 3)], AGORA, 3, 15)).toBe(true)
  })
  it("o teto fecha o lote mesmo com a conversa ativa", () => {
    expect(conversaPronta([msg(1, 1, 16), msg(2, 1, 0.5)], AGORA, 3, 15)).toBe(true)
    expect(conversaPronta([msg(1, 1, 14), msg(2, 1, 0.5)], AGORA, 3, 15)).toBe(false)
  })
})

describe("'o Thiago já respondeu'", () => {
  it("resposta depois da mensagem tira a mensagem; a posterior fica", () => {
    const ms = [msg(1, 1, 10), msg(2, 1, 4)]
    const r = semAsRespondidas(ms, new Map([[1, min(6)]]))
    expect(r.map((m) => m.id)).toEqual([2])
  })
  it("conversa sem resposta mantém tudo", () => {
    expect(semAsRespondidas([msg(1, 1, 10)], new Map([[2, min(1)]]))).toHaveLength(1)
  })
})

describe("decidirDisparo", () => {
  it("sem dono da rotina nada dispara", () => {
    const d = decidirDisparo(entrada({ config: cfg({ userId: null }), pendentes: [msg(1, 1, 10)] }))
    expect(d).toMatchObject({ acao: "esperar", motivo: "sem_usuario" })
  })
  it("nada pendente", () => {
    expect(decidirDisparo(entrada())).toMatchObject({ acao: "esperar", motivo: "nada_pendente" })
  })
  it("dispara com a conversa pronta e leva todas as mensagens dela", () => {
    const d = decidirDisparo(entrada({ pendentes: [msg(1, 1, 10), msg(2, 1, 5)] }))
    expect(d).toEqual({ acao: "disparar", chatIds: [1], mensagemIds: [1, 2], fila: { mensagens: 2, conversas: 1 } })
  })
  it("5 mensagens seguidas em 2 minutos = um disparo só, depois da espera", () => {
    const ms = [1, 2, 3, 4, 5].map((i) => msg(i, 7, 2 + (5 - i) * 0.1))
    expect(decidirDisparo(entrada({ pendentes: ms }))).toMatchObject({ acao: "esperar", motivo: "aguardando_espera" })
    const depois = decidirDisparo(entrada({ agora: new Date(AGORA.getTime() + 2 * 60_000), pendentes: ms }))
    expect(depois).toMatchObject({ acao: "disparar", chatIds: [7], mensagemIds: [1, 2, 3, 4, 5] })
  })
  it("só as conversas prontas entram; a ativa espera o próximo lote", () => {
    const d = decidirDisparo(entrada({ pendentes: [msg(1, 1, 10), msg(2, 2, 1)] }))
    expect(d).toMatchObject({ acao: "disparar", chatIds: [1], mensagemIds: [1] })
  })
  it("resposta do Thiago tira a conversa do lote", () => {
    const d = decidirDisparo(entrada({ pendentes: [msg(1, 1, 10)], respostaEm: new Map([[1, min(5)]]) }))
    expect(d).toMatchObject({ acao: "esperar", motivo: "nada_pendente" })
  })
  it("um disparo por vez: acumula enquanto a sessão está de pé", () => {
    for (const status of ["pendente", "disparado", "em_andamento", "incerto"]) {
      const d = decidirDisparo(entrada({ pendentes: [msg(1, 1, 10)], disparos: [disp(status, 5)] }))
      expect(d, status).toMatchObject({ acao: "esperar", motivo: "ocupado", fila: { mensagens: 1 } })
    }
  })
  it("30 min sem conclusão solta o próximo", () => {
    const d = decidirDisparo(entrada({ pendentes: [msg(1, 1, 10)], disparos: [disp("em_andamento", 31)] }))
    expect(d.acao).toBe("disparar")
  })
  it("concluído libera na hora", () => {
    const d = decidirDisparo(entrada({ pendentes: [msg(1, 1, 10)], disparos: [disp("concluido", 2)] }))
    expect(d.acao).toBe("disparar")
  })
  it("fora do expediente acumula (fim de semana, noite e feriado)", () => {
    const p = [msg(1, 1, 10)]
    const sab = new Date("2026-12-05T13:00:00Z")
    expect(decidirDisparo(entrada({ agora: sab, pendentes: [{ ...p[0], enviadaEm: new Date(sab.getTime() - 600_000) }] }))).toMatchObject({ motivo: "fora_expediente" })
    expect(decidirDisparo(entrada({ pendentes: p, feriados: new Set(["2026-12-02"]) }))).toMatchObject({ motivo: "fora_expediente" })
    const noite = new Date("2026-12-02T23:00:00Z")
    expect(decidirDisparo(entrada({ agora: noite, pendentes: [{ ...p[0], enviadaEm: new Date(noite.getTime() - 600_000) }] }))).toMatchObject({ motivo: "fora_expediente" })
  })
  it("abre o expediente e leva o lote único acumulado", () => {
    const abre = new Date("2026-12-02T11:00:00Z") // 08:00 SP
    const antigas = [msg(1, 1, 900), msg(2, 2, 700)].map((m) => ({ ...m, enviadaEm: new Date(m.enviadaEm.getTime() - (AGORA.getTime() - abre.getTime()) + 0) }))
    const d = decidirDisparo(entrada({ agora: abre, pendentes: antigas }))
    expect(d).toMatchObject({ acao: "disparar", chatIds: [1, 2] })
  })
  it("teto por hora: só conta o que a API aceitou", () => {
    const cheio = Array.from({ length: 20 }, () => disp("concluido", 30))
    expect(decidirDisparo(entrada({ pendentes: [msg(1, 1, 10)], disparos: cheio }))).toMatchObject({ motivo: "teto_hora" })
    const comFalhas = [...Array.from({ length: 19 }, () => disp("concluido", 30)), ...Array.from({ length: 5 }, () => disp("falhou", 30))]
    expect(decidirDisparo(entrada({ pendentes: [msg(1, 1, 10)], disparos: comFalhas })).acao).toBe("disparar")
  })
  it("o teto olha a ÚLTIMA HORA, não o dia", () => {
    const ontemCheio = Array.from({ length: 25 }, () => disp("concluido", 90))
    expect(disparosNaUltimaHora(ontemCheio, AGORA)).toBe(0)
    expect(decidirDisparo(entrada({ pendentes: [msg(1, 1, 10)], disparos: ontemCheio })).acao).toBe("disparar")
  })
  it("falha recente segura o laço, depois libera", () => {
    const p = [msg(1, 1, 10)]
    expect(decidirDisparo(entrada({ pendentes: p, disparos: [disp("falhou", 2)] }))).toMatchObject({ motivo: "falha_recente" })
    expect(decidirDisparo(entrada({ pendentes: p, disparos: [disp("falhou", FALHA_COOLDOWN_MIN + 1)] })).acao).toBe("disparar")
  })
})

describe("dispararRotina", () => {
  const base = { url: "https://api.exemplo/fire", token: "segredo", texto: "disparoId=9", esperar: async () => {} }
  const resp = (status: number, corpo?: unknown, h: Record<string, string> = {}) =>
    new Response(corpo === undefined ? null : JSON.stringify(corpo), { status, headers: h })

  it("aceita e devolve a sessão; manda os cabeçalhos e o corpo certos", async () => {
    const f = vi.fn().mockResolvedValue(resp(200, { claude_code_session_id: "s1", claude_code_session_url: "https://u/s1" }))
    const r = await dispararRotina({ ...base, beta: "b1", fetchImpl: f })
    expect(r).toEqual({ tipo: "aceito", sessionId: "s1", sessionUrl: "https://u/s1" })
    const [, init] = f.mock.calls[0]
    expect(init.headers).toMatchObject({ Authorization: "Bearer segredo", "anthropic-version": "2026-10-21", "anthropic-beta": "b1" })
    expect(init.body).toBe('{"text":"disparoId=9"}')
  })
  it("não manda anthropic-beta quando vazio", async () => {
    const f = vi.fn().mockResolvedValue(resp(200, {}))
    await dispararRotina({ ...base, fetchImpl: f })
    expect(f.mock.calls[0][1].headers["anthropic-beta"]).toBeUndefined()
  })
  it("429 repete respeitando Retry-After e depois aceita", async () => {
    const f = vi.fn().mockResolvedValueOnce(resp(429, {}, { "retry-after": "3" })).mockResolvedValueOnce(resp(200, {}))
    const esperar = vi.fn().mockResolvedValue(undefined)
    const r = await dispararRotina({ ...base, fetchImpl: f, esperar })
    expect(r.tipo).toBe("aceito")
    expect(f).toHaveBeenCalledTimes(2)
    expect(esperar).toHaveBeenCalledWith(3000)
  })
  it("5xx esgotado vira falhou", async () => {
    const f = vi.fn().mockImplementation(async () => resp(503))
    const r = await dispararRotina({ ...base, fetchImpl: f })
    expect(r).toMatchObject({ tipo: "falhou", status: 503 })
    expect(f).toHaveBeenCalledTimes(3)
  })
  it("400/401/403/404 não repetem", async () => {
    for (const s of [400, 401, 403, 404]) {
      const f = vi.fn().mockResolvedValue(resp(s, { erro: "x" }))
      expect(await dispararRotina({ ...base, fetchImpl: f })).toMatchObject({ tipo: "falhou", status: s })
      expect(f).toHaveBeenCalledTimes(1)
    }
  })
  it("timeout/rede = incerto, SEM retry", async () => {
    const f = vi.fn().mockRejectedValue(Object.assign(new Error("t"), { name: "TimeoutError" }))
    const r = await dispararRotina({ ...base, fetchImpl: f })
    expect(r.tipo).toBe("incerto")
    expect(f).toHaveBeenCalledTimes(1)
  })
  it("o token não aparece no resultado", async () => {
    const f = vi.fn().mockResolvedValue(resp(401, { erro: "bad" }))
    expect(JSON.stringify(await dispararRotina({ ...base, fetchImpl: f }))).not.toContain("segredo")
  })
})
