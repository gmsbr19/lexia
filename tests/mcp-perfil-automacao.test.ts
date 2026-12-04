import { describe, expect, it } from "vitest"
import {
  ESCRITA_REGISTRY_AUTOMACAO,
  WHATSAPP_AUTOMACAO,
  registryPermitidaNaAutomacao,
  whatsappPermitidaNaAutomacao,
} from "@/lib/mcp/perfil-automacao"

describe("perfil da rotina (automação)", () => {
  it("leitura do registry passa; escrita só a da lista", () => {
    expect(registryPermitidaNaAutomacao({ name: "listar_lancamentos", kind: "readonly" })).toBe(true)
    expect(registryPermitidaNaAutomacao({ name: "criar_tarefa", kind: "mutation" })).toBe(true)
    expect(registryPermitidaNaAutomacao({ name: "concluir_tarefa", kind: "mutation" })).toBe(true)
    expect(registryPermitidaNaAutomacao({ name: "anotar_cliente", kind: "mutation" })).toBe(true)
  })

  it("nada que paga, edita dinheiro ou exclui chega à rotina", () => {
    for (const name of [
      "pagar_lancamento",
      "editar_lancamento",
      "criar_lancamento",
      "excluir_lancamento",
      "excluir_cliente",
      "mesclar_clientes",
      "definir_rateio",
      "editar_tarefa",
      "comentar_tarefa",
    ]) {
      expect(registryPermitidaNaAutomacao({ name, kind: "mutation" }), name).toBe(false)
    }
  })

  it("WhatsApp: ciclo do lote e rascunhos sim; monitorar, vincular e sincronizar não", () => {
    for (const n of ["whatsapp_lote", "whatsapp_concluir_lote", "whatsapp_rascunho_criar", "whatsapp_rascunho_editar", "whatsapp_rascunho_descartar", "whatsapp_marcar_tratadas", "whatsapp_ler_conversa"]) {
      expect(whatsappPermitidaNaAutomacao(n), n).toBe(true)
    }
    for (const n of ["whatsapp_monitorar", "whatsapp_vincular_cliente", "whatsapp_buscar_anteriores", "whatsapp_sincronizar"]) {
      expect(whatsappPermitidaNaAutomacao(n), n).toBe(false)
    }
  })

  it("envia só pelo whatsapp_enviar (rascunho idêntico, aprovado no chat); sem desfazer baixa", () => {
    expect(WHATSAPP_AUTOMACAO.has("whatsapp_enviar")).toBe(true)
    expect(WHATSAPP_AUTOMACAO.has("financeiro_desfazer_baixa")).toBe(false)
    expect([...ESCRITA_REGISTRY_AUTOMACAO].sort()).toEqual(["anotar_cliente", "concluir_tarefa", "criar_tarefa"])
  })
})
