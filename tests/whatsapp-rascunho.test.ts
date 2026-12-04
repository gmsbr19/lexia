import { describe, expect, it } from "vitest"
import {
  RASCUNHO_VALIDADE_MS,
  atrasoEntreBaloes,
  cabeEnviar,
  foiSuperado,
  gerarTokenAprovacao,
  hashToken,
  lerIds,
  lerLista,
  normalizarBaloes,
  problemaDoRascunho,
  textoDoProblema,
  tokenPlausivel,
  tokenUtil,
} from "@/lib/whatsapp/rascunho-core"
import { concluirLote, disparoExpirou, iniciarLote, ocupaAVez } from "@/lib/whatsapp/disparo-core"
import { baloesIguais } from "@/lib/whatsapp/rascunho-core"

const T0 = new Date("2026-12-04T12:00:00Z")
const depois = (ms: number) => new Date(T0.getTime() + ms)

describe("balões", () => {
  it("apara, descarta vazios e preserva a ordem", () => {
    expect(normalizarBaloes(["  Oi!  ", "", "Tudo bem?"])).toEqual({ ok: true, baloes: ["Oi!", "Tudo bem?"] })
  })
  it("recusa lista vazia, tipo errado, balão gigante e excesso de balões", () => {
    expect(normalizarBaloes([]).ok).toBe(false)
    expect(normalizarBaloes(["  "]).ok).toBe(false)
    expect(normalizarBaloes("oi").ok).toBe(false)
    expect(normalizarBaloes([1]).ok).toBe(false)
    expect(normalizarBaloes(["x".repeat(4_001)]).ok).toBe(false)
    expect(normalizarBaloes(Array.from({ length: 9 }, () => "a")).ok).toBe(false)
  })
  it("lê listas gravadas, e lixo vira vazio", () => {
    expect(lerLista('["a","b"]')).toEqual(["a", "b"])
    expect(lerLista("{")).toEqual([])
    expect(lerIds("[1,2,-3,1.5,\"x\"]")).toEqual([1, 2])
  })
})

describe("rascunho utilizável", () => {
  it("aguardando e recente pode sair", () => {
    expect(problemaDoRascunho({ status: "aguardando", criadoEm: T0 }, depois(1000))).toBeNull()
  })
  it("recusa enviado, descartado, superado", () => {
    for (const s of ["enviado", "descartado", "superado", "falhou"]) {
      expect(problemaDoRascunho({ status: s, criadoEm: T0 }, depois(1000))).toBe("nao_aguardando")
    }
    expect(textoDoProblema("enviado", "nao_aguardando")).toMatch(/já foi enviado/)
  })
  it("recusa com mais de 24 h, mas não exatamente em 24 h", () => {
    expect(problemaDoRascunho({ status: "aguardando", criadoEm: T0 }, depois(RASCUNHO_VALIDADE_MS))).toBeNull()
    expect(problemaDoRascunho({ status: "aguardando", criadoEm: T0 }, depois(RASCUNHO_VALIDADE_MS + 1))).toBe("vencido")
  })
})

describe("rascunho superado", () => {
  it("mensagem minha, sem envio do Lexia, depois da criação supera", () => {
    expect(foiSuperado(T0, [{ deMim: true, envioId: null, enviadaEm: depois(5000) }])).toBe(true)
  })
  it("a cópia do que o Lexia enviou NÃO supera", () => {
    expect(foiSuperado(T0, [{ deMim: true, envioId: 9, enviadaEm: depois(5000) }])).toBe(false)
  })
  it("mensagem do contato ou anterior à criação não supera", () => {
    expect(foiSuperado(T0, [{ deMim: false, envioId: null, enviadaEm: depois(5000) }])).toBe(false)
    expect(foiSuperado(T0, [{ deMim: true, envioId: null, enviadaEm: depois(-5000) }])).toBe(false)
    expect(foiSuperado(T0, [{ deMim: true, envioId: null, enviadaEm: T0 }])).toBe(false)
  })
})

describe("token de aprovação", () => {
  it("é aleatório, plausível e só o hash identifica", () => {
    const a = gerarTokenAprovacao()
    const b = gerarTokenAprovacao()
    expect(a.token).not.toBe(b.token)
    expect(tokenPlausivel(a.token)).toBe(true)
    expect(a.hash).toBe(hashToken(a.token))
    expect(a.hash).not.toContain(a.token)
    expect(tokenPlausivel("curto")).toBe(false)
    expect(tokenPlausivel(`${a.token}!`)).toBe(false)
    expect(tokenPlausivel(undefined)).toBe(false)
  })
  it("uso único e validade", () => {
    const exp = depois(1000)
    expect(tokenUtil({ tokenExpiraEm: exp, tokenUsadoEm: null }, T0)).toBe(true)
    expect(tokenUtil({ tokenExpiraEm: exp, tokenUsadoEm: T0 }, T0)).toBe(false)
    expect(tokenUtil({ tokenExpiraEm: exp, tokenUsadoEm: null }, depois(1000))).toBe(false)
    expect(tokenUtil({ tokenExpiraEm: null, tokenUsadoEm: null }, T0)).toBe(false)
  })
})

describe("cadência e limite de envio", () => {
  it("atraso fica entre 1 e 2 s", () => {
    expect(atrasoEntreBaloes(0)).toBe(1000)
    expect(atrasoEntreBaloes(0.5)).toBe(1500)
    expect(atrasoEntreBaloes(5)).toBeLessThan(2000)
    expect(atrasoEntreBaloes(-1)).toBe(1000)
  })
  it("cabe até o teto por minuto e diz quanto esperar", () => {
    const agora = 1_000_000
    const lim = { porMinuto: 3, porMinutoConversa: 2 }
    expect(cabeEnviar([], [], agora, lim)).toEqual({ ok: true })
    expect(cabeEnviar([agora - 10_000, agora - 5_000], [], agora, lim)).toEqual({ ok: true })
    expect(cabeEnviar([agora - 50_000, agora - 20_000, agora - 5_000], [], agora, lim)).toEqual({
      ok: false,
      esperaMs: 10_000,
    })
    // por conversa
    expect(cabeEnviar([], [agora - 30_000, agora - 1_000], agora, lim)).toEqual({ ok: false, esperaMs: 30_000 })
    // envios com mais de 1 min não contam
    expect(cabeEnviar([agora - 90_000, agora - 80_000, agora - 70_000], [], agora, lim)).toEqual({ ok: true })
  })
})

describe("ciclo do disparo", () => {
  it("só um disparo 'disparado' pode ser assumido; a segunda sessão é recusada", () => {
    expect(iniciarLote("disparado").ok).toBe(true)
    const r = iniciarLote("em_andamento")
    expect(r.ok).toBe(false)
    expect(iniciarLote("pendente").ok).toBe(false)
    expect(iniciarLote("concluido").ok).toBe(false)
    expect(iniciarLote("expirado").ok).toBe(false)
    expect(iniciarLote("incerto").ok).toBe(true) // a sessão pode ter aberto sem a API responder
  })
  it("concluir libera o próximo; em disparo expirado grava mas não libera de novo", () => {
    expect(concluirLote("em_andamento")).toEqual({ ok: true, liberaProximo: true })
    expect(concluirLote("expirado")).toEqual({ ok: true, liberaProximo: false })
    expect(concluirLote("concluido").ok).toBe(false)
    expect(concluirLote("pendente").ok).toBe(false)
  })
  it("expira depois do prazo e ocupa a vez só enquanto aberto", () => {
    expect(disparoExpirou(T0, depois(30 * 60_000), 30)).toBe(false)
    expect(disparoExpirou(T0, depois(30 * 60_000 + 1), 30)).toBe(true)
    expect(disparoExpirou(null, depois(1e9), 30)).toBe(false)
    expect(ocupaAVez("disparado")).toBe(true)
    expect(ocupaAVez("em_andamento")).toBe(true)
    expect(ocupaAVez("concluido")).toBe(false)
    expect(ocupaAVez("incerto")).toBe(false)
  })
})

import { lerComando } from "@/lib/whatsapp/core"

describe("comando enviar", () => {
  it("é um toque com userId; sem userId é descartado", () => {
    expect(lerComando(JSON.stringify({ tipo: "enviar", userId: 3 }))).toEqual({ tipo: "enviar", userId: 3 })
    expect(lerComando(JSON.stringify({ tipo: "enviar" }))).toBeNull()
  })
})

describe("envio aprovado no chat: balões idênticos ao rascunho", () => {
  const salvos = ["Oi, Maria!", "Segue o documento."]
  it("aceita o mesmo texto (espaços nas pontas não contam)", () => {
    expect(baloesIguais(salvos, ["  Oi, Maria!", "Segue o documento.  "])).toBe(true)
  })
  it("recusa texto alterado, ordem trocada, balão a mais ou a menos e entrada inválida", () => {
    expect(baloesIguais(salvos, ["Oi, Maria!", "Segue o contrato."])).toBe(false)
    expect(baloesIguais(salvos, ["Segue o documento.", "Oi, Maria!"])).toBe(false)
    expect(baloesIguais(salvos, ["Oi, Maria!"])).toBe(false)
    expect(baloesIguais(salvos, [...salvos, "Extra"])).toBe(false)
    expect(baloesIguais(salvos, "Oi")).toBe(false)
    expect(baloesIguais(salvos, [])).toBe(false)
  })
})
