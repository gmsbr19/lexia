import { describe, expect, it } from "vitest"
import { MAX_SUBSTITUICOES, SUBSTITUICAO_ESTAVEL_MS, decidirRetomada, decidirSubstituicao, ehStatus, lerComando, motivoDaQueda, sessaoPareada } from "@/lib/whatsapp/core"
import {
  LACUNA_MAX_RODADAS,
  ATOR_WORKER,
  LACUNA_MENSAGENS,
  QUEDA_LACUNA_MIN_MS,
  avaliarRodada,
  comPrazo,
  gravacaoAtrasada,
  inicioDaQueda,
  juntarLacuna,
  lerEventoConexao,
  lerQuedas,
  podePreencher,
  quedaAbreLacuna,
  registrarQueda,
  resumirQuedas,
  sincronizadoAte,
} from "@/lib/whatsapp/lacunas-core"
import { avisoLacuna, avisoSincronizacao, instanteEntrada } from "@/lib/whatsapp/mcp-core"

// 02/12/2026 em São Paulo (UTC-3).
const sp = (hhmm: string) => new Date(`2026-12-02T${hhmm}:00-03:00`)

describe("lacunas — junção e início da queda", () => {
  it("junta do início mais antigo ao fim mais recente", () => {
    const r = juntarLacuna({ de: sp("16:12"), ate: sp("16:20") }, { de: sp("16:15"), ate: sp("16:40") })
    expect(r).toEqual({ de: sp("16:12"), ate: sp("16:40") })
  })
  it("ignora intervalo vazio ou invertido", () => {
    expect(juntarLacuna(null, { de: sp("16:20"), ate: sp("16:20") })).toBeNull()
    const atual = { de: sp("16:00"), ate: sp("16:05") }
    expect(juntarLacuna(atual, { de: sp("16:30"), ate: sp("16:10") })).toBe(atual)
  })
  it("a queda começa quando a fila travou, não quando o socket fechou (caso de 02/12)", () => {
    expect(inicioDaQueda(sp("16:19"), sp("16:11"))).toEqual(sp("16:11"))
    expect(inicioDaQueda(sp("16:19"), null)).toEqual(sp("16:19"))
  })
})

describe("lacunas — histórico de quedas", () => {
  it("guarda a mais recente primeiro e apara em 10", () => {
    let json: string | null = null
    for (let i = 0; i < 12; i++) json = registrarQueda(json, { de: new Date(i * 1000), ate: new Date(i * 1000 + 500) })
    const q = lerQuedas(json)
    expect(q).toHaveLength(10)
    expect(q[0].de.getTime()).toBe(11_000)
  })
  it("lixo vira lista vazia", () => {
    expect(lerQuedas("{")).toEqual([])
    expect(lerQuedas('[{"de":"x","ate":"y"}]')).toEqual([])
    expect(lerQuedas(null)).toEqual([])
  })
})

describe("lacunas — preenchimento", () => {
  const lacuna = { de: sp("16:12"), ate: sp("16:20") }

  it("só pede quando há mensagem gravada DEPOIS do início da lacuna", () => {
    expect(podePreencher(lacuna.de, sp("16:21"))).toBe(true)
    expect(podePreencher(lacuna.de, sp("16:11"))).toBe(false)
    expect(podePreencher(lacuna.de, lacuna.de)).toBe(false)
    expect(podePreencher(null, sp("16:21"))).toBe(false)
  })

  it("fecha quando a resposta alcança o início e a âncora é posterior ao fim", () => {
    const r = avaliarRodada({
      lacuna,
      ancoraEm: sp("16:21"),
      maisAntigaRecebida: sp("15:30"),
      recebidas: LACUNA_MENSAGENS,
      pedidas: LACUNA_MENSAGENS,
      rodada: 1,
    })
    expect(r).toEqual({ acao: "fechar" })
  })

  it("resposta menor que o pedido = o aparelho não tem mais nada antes: conta como alcançado", () => {
    const r = avaliarRodada({
      lacuna,
      ancoraEm: sp("16:25"),
      maisAntigaRecebida: sp("16:16"),
      recebidas: 3,
      pedidas: LACUNA_MENSAGENS,
      rodada: 1,
    })
    expect(r.acao).toBe("fechar")
  })

  it("âncora dentro da lacuna: cobre o começo e sobra a cauda", () => {
    const r = avaliarRodada({
      lacuna,
      ancoraEm: sp("16:16"),
      maisAntigaRecebida: sp("16:00"),
      recebidas: LACUNA_MENSAGENS,
      pedidas: LACUNA_MENSAGENS,
      rodada: 1,
    })
    expect(r).toEqual({ acao: "encolher", lacuna: { de: sp("16:16"), ate: sp("16:20") } })
  })

  it("resposta cheia sem alcançar: continua a partir da mais antiga, até o teto de rodadas", () => {
    const base = { lacuna, ancoraEm: sp("17:00"), maisAntigaRecebida: sp("16:40"), recebidas: 50, pedidas: 50 }
    expect(avaliarRodada({ ...base, rodada: 1 })).toEqual({ acao: "continuar", anteriorA: sp("16:40") })
    expect(avaliarRodada({ ...base, rodada: LACUNA_MAX_RODADAS })).toEqual({ acao: "desistir" })
  })
})

describe("lacunas — sincronizadoAte, atraso e prazo", () => {
  it("sincronizadoAte é o menor entre o início da lacuna e o em dia da sessão", () => {
    expect(sincronizadoAte(sp("16:12"), sp("17:00"))).toEqual(sp("16:12"))
    expect(sincronizadoAte(null, sp("17:00"))).toEqual(sp("17:00"))
    expect(sincronizadoAte(null, null)).toBeNull()
  })

  it("conectado com a fila parada há mais de 3 min vira aviso de atraso", () => {
    expect(gravacaoAtrasada(sp("16:11"), sp("16:20"))).toBe(true)
    expect(gravacaoAtrasada(sp("16:19"), sp("16:20"))).toBe(false)
    const aviso = avisoSincronizacao("conectado", true, sp("16:11"), sp("16:30"))
    expect(aviso).toMatch(/ATRASADA/)
    expect(aviso).toMatch(/2026-12-02 16:11/)
    expect(avisoSincronizacao("conectado", true, sp("16:29"), sp("16:30"))).toBeUndefined()
  })

  it("aviso de lacuna cita o intervalo em hora de São Paulo", () => {
    expect(avisoLacuna({ de: sp("16:12"), ate: sp("16:20") })).toMatch(/2026-12-02 16:12 e 2026-12-02 16:20/)
    expect(avisoLacuna(null)).toBeUndefined()
  })

  it("comPrazo rejeita promessa pendurada e não atrapalha a que resolve", async () => {
    await expect(comPrazo(new Promise(() => {}), 20, "teste")).rejects.toThrow(/tempo esgotado/)
    await expect(comPrazo(Promise.resolve(7), 1_000, "teste")).resolves.toBe(7)
  })
})

describe("datas com hora (leitura incremental)", () => {
  it("AAAA-MM-DD HH:MM é hora de São Paulo", () => {
    expect(instanteEntrada("2026-12-02 16:18")).toEqual(sp("16:18"))
    expect(instanteEntrada("2026-12-02T16:18:30")).toEqual(new Date("2026-12-02T16:18:30-03:00"))
  })
  it("recusa hora impossível e data inexistente", () => {
    expect(instanteEntrada("2026-12-02 24:00")).toBeNull()
    expect(instanteEntrada("2026-02-30 10:00")).toBeNull()
  })
})

describe("comando sincronizar", () => {
  it("é aceito com chatId e recusado sem", () => {
    expect(lerComando(JSON.stringify({ tipo: "sincronizar", userId: 1, chatId: 13 }))).toEqual({
      tipo: "sincronizar",
      userId: 1,
      chatId: 13,
    })
    expect(lerComando(JSON.stringify({ tipo: "sincronizar", userId: 1 }))).toBeNull()
  })
})

describe("quedas — reconexão automática", () => {
  it("440 tenta de novo com espera crescente e só para depois de várias seguidas", () => {
    let n = 0
    const esperas: number[] = []
    for (let i = 0; i < MAX_SUBSTITUICOES; i++) {
      const d = decidirSubstituicao(n, 30_000)
      expect(d.acao).toBe("reconectar")
      esperas.push(d.esperaMs)
      n = d.contagem
    }
    expect(esperas).toEqual([30_000, 60_000, 120_000])
    expect(decidirSubstituicao(n, 30_000).acao).toBe("parar")
  })
  it("conexão que ficou de pé tempo suficiente zera a contagem de 440", () => {
    expect(decidirSubstituicao(MAX_SUBSTITUICOES, SUBSTITUICAO_ESTAVEL_MS)).toEqual({
      acao: "reconectar",
      esperaMs: 30_000,
      contagem: 1,
    })
  })
  it("motivo da queda leva o código e o detalhe, sem repetir o código", () => {
    expect(motivoDaQueda("Conexão perdida", 408, "Timed Out")).toBe("Conexão perdida [408] — Timed Out")
    expect(motivoDaQueda("Conexão caiu (código 499)", 499)).toBe("Conexão caiu (código 499)")
  })
  it("o histórico guarda o motivo e lê o formato antigo sem motivo", () => {
    const antigo = JSON.stringify([{ de: "2026-12-02T19:00:00.000Z", ate: "2026-12-02T19:05:00.000Z" }])
    const json = registrarQueda(antigo, {
      de: sp("16:10"),
      ate: sp("16:12"),
      motivo: "Serviço do WhatsApp reiniciado (deploy/restart)",
    })
    const q = lerQuedas(json)
    expect(q[0].motivo).toMatch(/reiniciado/)
    expect(q[1].motivo).toBeUndefined()
  })
  it("reconectando é status válido e não manda o usuário reconectar à mão", () => {
    expect(ehStatus("reconectando")).toBe(true)
    const aviso = avisoSincronizacao("reconectando", true)
    expect(aviso).toMatch(/voltando sozinha/)
    expect(aviso).not.toMatch(/Reconecte em/)
  })
})

describe("queda de sessão pareada pelo QR (logs de produção, 02/12/2026)", () => {
  it("QR deixa registered=false: a sessão conta como pareada pelo me.id", () => {
    expect(sessaoPareada({ registered: false, me: { id: "5511999999999:3@s.whatsapp.net" } })).toBe(true)
    expect(sessaoPareada({ registered: true })).toBe(true)
    expect(sessaoPareada({ registered: false, me: null })).toBe(false)
    expect(sessaoPareada(null)).toBe(false)
  })
  it("um 500 numa sessão pareada pelo QR reconecta, nunca vira 'recusada'", () => {
    const pareada = sessaoPareada({ registered: false, me: { id: "x@s.whatsapp.net" } })
    expect(decidirRetomada(500, pareada, false)).toBe("reconectar")
  })
  it("queda curta não abre lacuna (o servidor reentrega); longa abre", () => {
    expect(quedaAbreLacuna({ de: sp("16:00"), ate: sp("16:01") })).toBe(false)
    expect(quedaAbreLacuna({ de: sp("16:00"), ate: new Date(sp("16:00").getTime() + QUEDA_LACUNA_MIN_MS) })).toBe(true)
  })
})

describe("registro de eventos de conexão", () => {
  const fmt = (d: Date) => d.toISOString()
  it("separa automático (worker) de manual (a pessoa) e tira o prefixo", () => {
    const auto = lerEventoConexao(
      { ts: sp("16:20"), actorEmail: ATOR_WORKER, action: "whatsapp.queda", payload: JSON.stringify({ origem: "automatica", codigo: 500, motivo: "Sessão inválida [500] — Stream Errored (ack)" }) },
      fmt,
    )
    expect(auto).toMatchObject({ origem: "automatica", evento: "queda", codigo: 500 })
    expect(auto).not.toHaveProperty("origem", "manual")
    const manual = lerEventoConexao({ ts: sp("16:22"), actorEmail: "pessoa@ncm.adv.br", action: "whatsapp.conectar", payload: "{\"userId\":2}" }, fmt)
    expect(manual).toEqual({ em: sp("16:22").toISOString(), origem: "manual", evento: "conectar" })
  })
  it("payload quebrado não derruba a leitura", () => {
    expect(lerEventoConexao({ ts: sp("16:00"), actorEmail: ATOR_WORKER, action: "whatsapp.servico_iniciado", payload: "{" }, fmt).evento).toBe("servico_iniciado")
  })
  it("resume as quedas por motivo, sem o detalhe", () => {
    const r = resumirQuedas([
      { evento: "queda", motivo: "Sessão inválida [500] — Stream Errored (ack)" },
      { evento: "queda", motivo: "Sessão inválida [500] — outro detalhe" },
      { evento: "conectada" },
      { evento: "queda" },
    ])
    expect(r).toEqual({ "Sessão inválida [500]": 2, "sem motivo": 1 })
  })
})
