// Cliente da API de disparo da rotina (Claude Code routines `fire`).
// Sem chave de idempotência: cada POST aceito abre uma sessão NOVA, então:
//  · repete SÓ com 429 (respeitando Retry-After) ou 5xx — a API recusou;
//  · timeout/erro de rede = `incerto`, SEM retry (a sessão pode ter aberto);
//  · 400/401/403/404 = `falhou`.
// O token nunca é logado nem devolvido. Dependências injetadas (fetch/espera).
export type ResultadoFire =
  | { tipo: "aceito"; sessionId: string | null; sessionUrl: string | null }
  | { tipo: "incerto"; motivo: string }
  | { tipo: "falhou"; status: number | null; motivo: string }

export interface OpcoesFire {
  url: string
  token: string
  texto: string
  versao?: string
  /** Cabeçalho `anthropic-beta`; vazio/undefined = não envia. */
  beta?: string
  timeoutMs?: number
  tentativasMax?: number
  fetchImpl?: typeof fetch
  esperar?: (ms: number) => Promise<void>
}

export const ROUTINE_VERSAO_PADRAO = "2026-10-21"
const RETRY_AFTER_MAX_MS = 60_000
const BACKOFF_MS = [2_000, 5_000, 10_000]

const dormir = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

function retryAfterMs(h: string | null, tentativa: number): number {
  const s = h ? Number(h) : NaN
  const base = Number.isFinite(s) && s >= 0 ? s * 1000 : BACKOFF_MS[Math.min(tentativa, BACKOFF_MS.length - 1)]
  return Math.min(base, RETRY_AFTER_MAX_MS)
}

function curto(t: string): string {
  return t.replace(/\s+/g, " ").trim().slice(0, 200)
}

export async function dispararRotina(o: OpcoesFire): Promise<ResultadoFire> {
  const f = o.fetchImpl ?? fetch
  const espera = o.esperar ?? dormir
  const max = o.tentativasMax ?? 3
  const headers: Record<string, string> = {
    Authorization: `Bearer ${o.token}`,
    "anthropic-version": o.versao || ROUTINE_VERSAO_PADRAO,
    "Content-Type": "application/json",
  }
  if (o.beta) headers["anthropic-beta"] = o.beta

  let ultimaRecusa: ResultadoFire = { tipo: "falhou", status: null, motivo: "sem resposta" }
  for (let i = 0; i < max; i++) {
    let resp: Response
    try {
      resp = await f(o.url, {
        method: "POST",
        headers,
        body: JSON.stringify({ text: o.texto }),
        signal: AbortSignal.timeout(o.timeoutMs ?? 15_000),
      })
    } catch (e) {
      // Sem resposta: a requisição pode ter chegado. NUNCA repete.
      const nome = e instanceof Error ? e.name : ""
      return {
        tipo: "incerto",
        motivo: nome === "TimeoutError" || nome === "AbortError" ? "A API não respondeu a tempo." : "Falha de rede ao chamar a API.",
      }
    }
    if (resp.ok) {
      let corpo: unknown = null
      try {
        corpo = await resp.json()
      } catch {
        /* 2xx sem JSON: a sessão abriu mesmo assim */
      }
      const c = (corpo && typeof corpo === "object" ? corpo : {}) as Record<string, unknown>
      const str = (v: unknown) => (typeof v === "string" && v ? v : null)
      return {
        tipo: "aceito",
        sessionId: str(c.claude_code_session_id),
        sessionUrl: str(c.claude_code_session_url),
      }
    }
    const detalhe = curto(await resp.text().catch(() => ""))
    const motivo = `A API respondeu ${resp.status}${detalhe ? `: ${detalhe}` : ""}`
    if (resp.status === 429 || resp.status >= 500) {
      ultimaRecusa = { tipo: "falhou", status: resp.status, motivo: `A API respondeu ${resp.status} em ${i + 1} tentativa(s).` }
      if (i < max - 1) await espera(retryAfterMs(resp.headers.get("retry-after"), i))
      continue
    }
    return { tipo: "falhou", status: resp.status, motivo }
  }
  return ultimaRecusa
}
