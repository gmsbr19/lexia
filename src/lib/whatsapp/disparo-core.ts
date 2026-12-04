// Ciclo de vida do DISPARO (lote que abre uma sessão do Claude) — PURO.
// pendente → disparado → em_andamento → concluido, mais falhou, incerto e
// expirado. Ver docs/whatsapp-envio-plano.md (decisão 10).
export const DISPARO_STATUS = [
  "pendente",
  "disparado",
  "em_andamento",
  "concluido",
  "falhou",
  "incerto",
  "expirado",
] as const
export type DisparoStatus = (typeof DISPARO_STATUS)[number]

/** Estados em que o disparo ainda ocupa a vez (nenhum outro dispara por cima). */
export function ocupaAVez(status: string): boolean {
  return status === "disparado" || status === "em_andamento"
}

/**
 * `whatsapp_lote`: a sessão assume o disparo. Só um disparo `disparado` (a API
 * aceitou) pode ser assumido; uma SEGUNDA sessão para o mesmo disparo é recusada
 * — é a barreira contra a duplicata que um retry da API criaria.
 */
export function iniciarLote(status: string): { ok: true } | { ok: false; motivo: string } {
  // `incerto`: a API não respondeu, mas a sessão pode ter aberto — assume uma vez.
  if (status === "disparado" || status === "incerto") return { ok: true }
  if (status === "em_andamento") {
    return { ok: false, motivo: "Este disparo já está em andamento em outra sessão. Não repita: encerre esta sessão." }
  }
  if (status === "concluido") return { ok: false, motivo: "Este disparo já foi concluído." }
  if (status === "expirado") return { ok: false, motivo: "Este disparo expirou (30 min sem conclusão)." }
  return { ok: false, motivo: "Este disparo não está pronto para ser processado." }
}

/**
 * `whatsapp_concluir_lote`. Disparo `expirado` ainda grava o resumo, mas NÃO
 * libera o próximo de novo (já foi liberado quando expirou).
 */
export function concluirLote(
  status: string,
): { ok: true; liberaProximo: boolean } | { ok: false; motivo: string } {
  if (status === "em_andamento" || status === "disparado" || status === "incerto") return { ok: true, liberaProximo: true }
  if (status === "expirado") return { ok: true, liberaProximo: false }
  if (status === "concluido") return { ok: false, motivo: "Este disparo já foi concluído." }
  return { ok: false, motivo: "Este disparo não pode ser concluído neste estado." }
}

/** Passou do prazo sem conclusão? (`disparadoEm` é quando a API aceitou.) */
export function disparoExpirou(disparadoEm: Date | null, agora: Date, expiraMin: number): boolean {
  return !!disparadoEm && agora.getTime() - disparadoEm.getTime() > expiraMin * 60_000
}
