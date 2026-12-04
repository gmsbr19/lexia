import { describe, expect, it } from "vitest"
import { DEFAULT_AUTOMACAO } from "@/lib/whatsapp/automacao-core"
import {
  acharFavorecido,
  avaliarBaixa,
  avaliarRecebido,
  dataIsoValida,
  diasAntes,
  primeiroNomeConfiavel,
  textoModelo,
  MODELO_RECEBIDO,
  type EntradaBaixa,
  type EntradaRecebido,
  type Favorecido,
} from "@/lib/whatsapp/automatico-core"

// Quinta-feira, 12h em São Paulo (15:00Z).
const AGORA = new Date("2026-12-03T15:00:00Z")
const gatilho = { deMim: false, tipo: "imagem", midiaMime: "image/jpeg" }
const chat = { grupo: false, vinculo: "confirmado", clienteId: 7 }

const recebido = (o: Partial<EntradaRecebido> = {}): EntradaRecebido => ({
  config: { ...DEFAULT_AUTOMACAO, envioAutomaticoLigado: true },
  agora: AGORA,
  feriados: new Set(),
  chat,
  gatilho,
  respondeuDepois: false,
  ultimoAutomaticoEm: null,
  ...o,
})

const favs: Favorecido[] = [
  { id: 1, nome: "NCM Advogados Associados", documento: "12.345.678/0001-90", chavePix: "pix@ncm.adv.br", contaId: 3 },
  { id: 2, nome: "Leandro Silva", documento: "123.456.789-09", chavePix: null, contaId: 4 },
]

const baixa = (o: Partial<EntradaBaixa> = {}): EntradaBaixa => ({
  config: { baixaAutomaticaLigada: true, tetoValorBaixaCents: 500_000 },
  agora: AGORA,
  chat,
  gatilho,
  respondeuDepois: false,
  lancamento: { tipo: "entrada", status: "aberto", clienteId: 7, valorCents: 150_000, isAnomalia: false },
  emAbertoMesmoValor: 1,
  valorCentsLido: 150_000,
  dataPagamentoLida: "2026-12-02",
  favorecido: acharFavorecido("NCM ADVOGADOS ASSOCIADOS", favs),
  hashJaUsado: false,
  temBytes: true,
  ...o,
})

const regra = (r: { ok: boolean; regra?: string }) => (r.ok ? "ok" : r.regra)

describe("primeiroNomeConfiavel / textoModelo", () => {
  it("usa o primeiro nome do cadastro", () => {
    expect(primeiroNomeConfiavel("MARIA da Silva")).toBe("Maria")
    expect(primeiroNomeConfiavel("  joão-pedro Souza")).toBe("João-pedro")
  })
  it("rejeita o que não parece nome", () => {
    for (const n of ["🥰", "", null, undefined, "João123", "Dr. Paulo", "A", "x".repeat(25)]) {
      expect(primeiroNomeConfiavel(n as string | null)).toBeNull()
    }
  })
  it("modelo fixo, com e sem nome", () => {
    expect(textoModelo(MODELO_RECEBIDO, "Ana Lima")).toEqual(["Recebido! Muito obrigado, Ana!"])
    expect(textoModelo(MODELO_RECEBIDO, "🥰")).toEqual(["Recebido! Muito obrigado!"])
  })
})

describe("avaliarRecebido", () => {
  it("passa no caso feliz", () => expect(regra(avaliarRecebido(recebido()))).toBe("ok"))
  it("chave desligada", () => expect(regra(avaliarRecebido(recebido({ config: { ...DEFAULT_AUTOMACAO } })))).toBe("chave"))
  it("grupo nunca", () => expect(regra(avaliarRecebido(recebido({ chat: { ...chat, grupo: true } })))).toBe("conversa_individual"))
  it("vínculo sugerido ou ausente não vale; manual vale", () => {
    expect(regra(avaliarRecebido(recebido({ chat: { ...chat, vinculo: "sugerido" } })))).toBe("vinculo")
    expect(regra(avaliarRecebido(recebido({ chat: { ...chat, clienteId: null, vinculo: null } })))).toBe("vinculo")
    expect(regra(avaliarRecebido(recebido({ chat: { ...chat, vinculo: "manual" } })))).toBe("ok")
  })
  it("gatilho: de mim, sem anexo, texto, áudio e já respondido falham; PDF vale", () => {
    expect(regra(avaliarRecebido(recebido({ gatilho: { ...gatilho, deMim: true } })))).toBe("gatilho")
    expect(regra(avaliarRecebido(recebido({ gatilho: { deMim: false, tipo: "texto", midiaMime: null } })))).toBe("gatilho")
    expect(regra(avaliarRecebido(recebido({ gatilho: { deMim: false, tipo: "audio", midiaMime: "audio/ogg" } })))).toBe("gatilho")
    expect(regra(avaliarRecebido(recebido({ gatilho: null })))).toBe("gatilho")
    expect(regra(avaliarRecebido(recebido({ respondeuDepois: true })))).toBe("gatilho")
    expect(regra(avaliarRecebido(recebido({ gatilho: { deMim: false, tipo: "documento", midiaMime: "application/pdf" } })))).toBe("ok")
  })
  it("expediente: sábado, feriado e noite", () => {
    expect(regra(avaliarRecebido(recebido({ agora: new Date("2026-12-05T15:00:00Z") })))).toBe("expediente")
    expect(regra(avaliarRecebido(recebido({ feriados: new Set(["2026-12-03"]) })))).toBe("expediente")
    expect(regra(avaliarRecebido(recebido({ agora: new Date("2026-12-04T01:00:00Z") })))).toBe("expediente")
  })
  it("uma por conversa a cada 24 h", () => {
    expect(regra(avaliarRecebido(recebido({ ultimoAutomaticoEm: new Date(AGORA.getTime() - 23 * 3_600_000) })))).toBe("limite_24h")
    expect(regra(avaliarRecebido(recebido({ ultimoAutomaticoEm: new Date(AGORA.getTime() - 25 * 3_600_000) })))).toBe("ok")
  })
})

describe("acharFavorecido", () => {
  it("casa por nome, por documento e por PIX", () => {
    expect(acharFavorecido("Ncm Advogados Associados Ltda", favs)).toMatchObject({ ok: true, favorecido: { id: 1 } })
    expect(acharFavorecido("CPF 123.456.789-09", favs)).toMatchObject({ ok: true, favorecido: { id: 2 } })
    expect(acharFavorecido("chave pix@ncm.adv.br", favs)).toMatchObject({ ok: true, favorecido: { id: 1 } })
  })
  it("não casa com desconhecido nem com nome curto demais", () => {
    expect(acharFavorecido("Fulano de Tal", favs).ok).toBe(false)
    expect(acharFavorecido("Ana", [{ id: 9, nome: "Ana", documento: "", chavePix: null, contaId: 1 }]).ok).toBe(false)
    expect(acharFavorecido("", favs).ok).toBe(false)
  })
  it("ambíguo entre contas diferentes não baixa", () => {
    const dup: Favorecido[] = [
      { id: 1, nome: "Escritorio Silva", documento: "", chavePix: null, contaId: 1 },
      { id: 2, nome: "Escritorio Silva", documento: "", chavePix: null, contaId: 2 },
    ]
    expect(acharFavorecido("Escritorio Silva", dup).ok).toBe(false)
  })
})

describe("avaliarBaixa", () => {
  it("passa no caso feliz", () => expect(regra(avaliarBaixa(baixa()))).toBe("ok"))
  it("chave desligada e regras da conversa", () => {
    expect(regra(avaliarBaixa(baixa({ config: { baixaAutomaticaLigada: false, tetoValorBaixaCents: 1e6 } })))).toBe("chave")
    expect(regra(avaliarBaixa(baixa({ chat: { ...chat, vinculo: "sugerido" } })))).toBe("vinculo")
    expect(regra(avaliarBaixa(baixa({ chat: { ...chat, grupo: true } })))).toBe("conversa_individual")
  })
  it("lançamento: saída, fechado, de outro cliente, anomalia", () => {
    const l = { tipo: "entrada", status: "aberto", clienteId: 7, valorCents: 150_000, isAnomalia: false }
    expect(regra(avaliarBaixa(baixa({ lancamento: { ...l, tipo: "saida" } })))).toBe("lancamento")
    expect(regra(avaliarBaixa(baixa({ lancamento: { ...l, status: "feito" } })))).toBe("lancamento")
    expect(regra(avaliarBaixa(baixa({ lancamento: { ...l, clienteId: 8 } })))).toBe("lancamento")
    expect(regra(avaliarBaixa(baixa({ lancamento: { ...l, isAnomalia: true } })))).toBe("lancamento")
    expect(regra(avaliarBaixa(baixa({ lancamento: null })))).toBe("lancamento")
  })
  it("valor exato e único em aberto", () => {
    expect(regra(avaliarBaixa(baixa({ valorCentsLido: 149_999 })))).toBe("valor")
    expect(regra(avaliarBaixa(baixa({ emAbertoMesmoValor: 2 })))).toBe("valor")
    expect(regra(avaliarBaixa(baixa({ valorCentsLido: 0 })))).toBe("valor")
  })
  it("favorecido fora da lista", () => {
    expect(regra(avaliarBaixa(baixa({ favorecido: acharFavorecido("Outra Pessoa Qualquer", favs) })))).toBe("favorecido")
  })
  it("data: entre 10 dias atrás e hoje", () => {
    expect(regra(avaliarBaixa(baixa({ dataPagamentoLida: "2026-12-03" })))).toBe("ok")
    expect(regra(avaliarBaixa(baixa({ dataPagamentoLida: "2026-11-23" })))).toBe("ok")
    expect(regra(avaliarBaixa(baixa({ dataPagamentoLida: "2026-11-22" })))).toBe("data")
    expect(regra(avaliarBaixa(baixa({ dataPagamentoLida: "2026-12-04" })))).toBe("data")
    expect(regra(avaliarBaixa(baixa({ dataPagamentoLida: "2026-02-30" })))).toBe("data")
    expect(regra(avaliarBaixa(baixa({ dataPagamentoLida: "03/12/2026" })))).toBe("data")
  })
  it("hash repetido e arquivo sem bytes", () => {
    expect(regra(avaliarBaixa(baixa({ hashJaUsado: true })))).toBe("hash")
    expect(regra(avaliarBaixa(baixa({ temBytes: false })))).toBe("hash")
  })
  it("teto: acima do teto e teto zero", () => {
    expect(regra(avaliarBaixa(baixa({ config: { baixaAutomaticaLigada: true, tetoValorBaixaCents: 100_000 } })))).toBe("teto")
    expect(regra(avaliarBaixa(baixa({ config: { baixaAutomaticaLigada: true, tetoValorBaixaCents: 0 } })))).toBe("teto")
    expect(regra(avaliarBaixa(baixa({ config: { baixaAutomaticaLigada: true, tetoValorBaixaCents: 150_000 } })))).toBe("ok")
  })
})

describe("datas", () => {
  it("dataIsoValida e diasAntes", () => {
    expect(dataIsoValida("2026-12-03")).toBe(true)
    expect(dataIsoValida("2026-02-30")).toBe(false)
    expect(diasAntes("2026-12-03", 10)).toBe("2026-11-23")
    expect(diasAntes("2026-01-05", 10)).toBe("2025-12-26")
  })
})
