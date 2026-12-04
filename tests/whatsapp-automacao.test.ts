import { describe, expect, it } from "vitest"
import {
  DEFAULT_AUTOMACAO,
  automacaoEscritaSchema,
  automacaoSchema,
  expedienteValido,
  lerAutomacao,
} from "@/lib/whatsapp/automacao-core"

describe("configuração do disparo de WhatsApp", () => {
  it("o padrão é o lado seguro: nenhum usuário e tudo automático desligado", () => {
    expect(DEFAULT_AUTOMACAO.userId).toBeNull()
    expect(DEFAULT_AUTOMACAO.envioAutomaticoLigado).toBe(false)
    expect(DEFAULT_AUTOMACAO.baixaAutomaticaLigada).toBe(false)
    expect(DEFAULT_AUTOMACAO.tetoValorBaixaCents).toBe(0)
    expect(DEFAULT_AUTOMACAO.esperaMin).toBe(3)
    expect(DEFAULT_AUTOMACAO.tetoLoteMin).toBe(15)
    expect(DEFAULT_AUTOMACAO.expiraDisparoMin).toBe(30)
    expect(DEFAULT_AUTOMACAO.expediente).toEqual({ inicio: "08:00", fim: "19:00", dias: [1, 2, 3, 4, 5] })
  })

  it("lerAutomacao: ausente, lixo e campo desconhecido caem no padrão", () => {
    expect(lerAutomacao(null)).toEqual(DEFAULT_AUTOMACAO)
    expect(lerAutomacao("x")).toEqual(DEFAULT_AUTOMACAO)
    expect(lerAutomacao({ esperaMin: -1 })).toEqual(DEFAULT_AUTOMACAO)
    expect(lerAutomacao({ naoExiste: 1 })).toEqual(DEFAULT_AUTOMACAO)
  })

  it("lerAutomacao preserva o que foi configurado e completa o resto", () => {
    const c = lerAutomacao({ userId: 7, esperaMin: 5, envioAutomaticoLigado: true })
    expect(c.userId).toBe(7)
    expect(c.esperaMin).toBe(5)
    expect(c.envioAutomaticoLigado).toBe(true)
    expect(c.baixaAutomaticaLigada).toBe(false)
  })

  it("recusa horário malformado e expediente invertido ou sem dias", () => {
    expect(automacaoSchema.safeParse({ expediente: { inicio: "8h", fim: "19:00", dias: [1] } }).success).toBe(false)
    expect(expedienteValido({ inicio: "19:00", fim: "08:00", dias: [1] })).toBe(false)
    expect(expedienteValido({ inicio: "08:00", fim: "19:00", dias: [] })).toBe(false)
    expect(automacaoEscritaSchema.safeParse({ expediente: { inicio: "19:00", fim: "08:00", dias: [1] } }).success).toBe(false)
    expect(automacaoEscritaSchema.safeParse({}).success).toBe(true)
  })
})

import { origemSegura } from "@/lib/whatsapp/mensagens-core"

describe("origem da mensagem", () => {
  it("só 'aovivo' dispara; qualquer outra coisa é histórico (na dúvida, não dispara)", () => {
    expect(origemSegura("aovivo")).toBe("aovivo")
    expect(origemSegura("historico")).toBe("historico")
    expect(origemSegura(undefined)).toBe("historico")
    expect(origemSegura("AOVIVO")).toBe("historico")
  })
})
