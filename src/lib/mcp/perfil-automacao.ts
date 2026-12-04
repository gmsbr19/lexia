// Perfil "automação" do MCP — o que a ROTINA (sessão do Claude disparada pelo
// Lexia) enxerga. PURO.
//
// Motivo (teste de 04/12/2026): a sessão da rotina NÃO para em aprovação, e no
// conector LexIA inteiro ela executaria pagar_lancamento, excluir_* etc. sem
// perguntar. Então a rotina usa um endpoint próprio (/api/mcp-automacao) que só
// expõe: leitura, o ciclo do lote, rascunhos (que NÃO enviam: devolvem um link
// para o Thiago aprovar), tarefas e anotação de cliente. A segurança não vem do
// prompt: o que não está aqui NÃO EXISTE para a sessão.

/** Ferramentas de escrita do registry da LexIA liberadas à rotina. */
export const ESCRITA_REGISTRY_AUTOMACAO: ReadonlySet<string> = new Set(["criar_tarefa", "concluir_tarefa", "anotar_cliente"])

/** Ferramentas de WhatsApp liberadas (nenhuma envia texto livre ou arquivo). */
export const WHATSAPP_AUTOMACAO: ReadonlySet<string> = new Set([
  "whatsapp_status",
  "whatsapp_conversas",
  "whatsapp_ler_conversa",
  "whatsapp_pendencias",
  "whatsapp_anexo",
  "whatsapp_eventos",
  "whatsapp_marcar_tratadas",
  "whatsapp_lote",
  "whatsapp_concluir_lote",
  "whatsapp_rascunho_criar",
  "whatsapp_rascunho_editar",
  "whatsapp_rascunho_descartar",
  // Envia SÓ o rascunho já salvo, idêntico, com o lote concluído. A aprovação é do usuário, no chat da sessão.
  "whatsapp_enviar",
  // Fases 3–4 (modelo fixo do código, sem texto livre) entram aqui quando existirem:
  "whatsapp_enviar_automatico",
  "financeiro_baixa_automatica",
])

/** Uma ferramenta do registry (leitura ou escrita liberada)? */
export function registryPermitidaNaAutomacao(t: { name: string; kind: string }): boolean {
  return t.kind === "readonly" || ESCRITA_REGISTRY_AUTOMACAO.has(t.name)
}

/** Uma ferramenta de WhatsApp? Só as da lista. */
export function whatsappPermitidaNaAutomacao(name: string): boolean {
  return WHATSAPP_AUTOMACAO.has(name)
}
