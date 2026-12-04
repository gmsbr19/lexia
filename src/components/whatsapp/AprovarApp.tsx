"use client"

// Página de aprovação de um rascunho de WhatsApp (plano B). Mostra destinatário,
// balões (e a mensagem citada) EXATAMENTE como vão sair, e tem três saídas:
// Enviar, Editar e enviar, Descartar. O envio só acontece no clique.
import { useState } from "react"
import { apiSend } from "@/lib/client/api"
import { BALAO_MAX_CHARS, BALOES_MAX } from "@/lib/whatsapp/rascunho-core"
import { formatarTelefone } from "@/lib/whatsapp/mensagens-core"

type RascunhoJson = {
  id: number
  chatId: number
  conversa: { nome: string | null; telefone: string | null; grupo: boolean; cliente: string | null; vinculo: string | null }
  baloes: string[]
  arquivos: { nome: string; resumo: string }[]
  responderA: { mensagemId: number; texto: string | null; autor: string | null } | null
  motivo: string
  status: string
  criadoEm: string
  expiraEm: string
  erro: string | null
}

type Consulta = { ok: true; rascunho: RascunhoJson } | { ok: false; motivo: string; rascunho: RascunhoJson | null }

type Resultado =
  | { tipo: "enviado" }
  | { tipo: "enviando" }
  | { tipo: "descartado" }
  | { tipo: "problema"; texto: string }

const VINCULO: Record<string, string> = {
  confirmado: "contato confirmado",
  manual: "contato vinculado",
  sugerido: "contato apenas SUGERIDO pelo número",
}

function dataBr(iso: string): string {
  return new Date(iso).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", dateStyle: "short", timeStyle: "short" })
}

export function AprovarApp({ token, consulta, conectado }: { token: string; consulta: Consulta; conectado: boolean }) {
  const rascunho = consulta.rascunho
  const [baloes, setBaloes] = useState<string[]>(rascunho?.baloes ?? [])
  const [editando, setEditando] = useState(false)
  const [ocupado, setOcupado] = useState(false)
  const [resultado, setResultado] = useState<Resultado | null>(null)

  async function agir(acao: "enviar" | "descartar") {
    setOcupado(true)
    try {
      const r = await apiSend<{ result?: { estado?: string; erro?: string } }>(
        `/api/whatsapp/aprovar/${encodeURIComponent(token)}`,
        "POST",
        acao === "enviar" ? { acao, ...(editando ? { baloes } : {}) } : { acao },
      )
      if (acao === "descartar") return setResultado({ tipo: "descartado" })
      const estado = r.result?.estado
      if (estado === "enviado") setResultado({ tipo: "enviado" })
      else if (estado === "enviando") setResultado({ tipo: "enviando" })
      else
        setResultado({
          tipo: "problema",
          texto:
            estado === "incerto"
              ? "Não deu para confirmar o envio (o WhatsApp não respondeu a tempo). Confira a conversa antes de tentar de novo — pode ter saído."
              : (r.result?.erro ?? "O envio falhou."),
        })
    } catch (e) {
      setResultado({ tipo: "problema", texto: e instanceof Error ? e.message : "Não foi possível concluir." })
    } finally {
      setOcupado(false)
    }
  }

  const nome = rascunho?.conversa.nome ?? formatarTelefone(rascunho?.conversa.telefone ?? null) ?? "conversa"
  const podeAgir = consulta.ok && !resultado
  const temArquivos = (rascunho?.arquivos.length ?? 0) > 0
  const baloesValidos = (baloes.some((b) => b.trim()) || temArquivos) && baloes.length <= BALOES_MAX

  return (
    <div style={{ maxWidth: 680, margin: "0 auto", padding: "24px 24px 64px", display: "grid", gap: 16 }}>
      <header style={{ display: "grid", gap: 6 }}>
        <h1 style={{ fontSize: 24, fontWeight: 500, letterSpacing: "-0.02em", margin: 0 }}>Aprovar resposta no WhatsApp</h1>
        <p style={{ margin: 0, color: "var(--text-muted)", fontSize: 13 }}>
          Nada foi enviado ainda. A mensagem só sai quando você clicar em Enviar.
        </p>
      </header>

      {!consulta.ok && (
        <section style={{ ...cartao, borderColor: "var(--crit, #B3261E)" }}>
          <strong style={{ fontSize: 14, fontWeight: 500 }}>Este rascunho não pode ser enviado</strong>
          <p style={{ margin: "6px 0 0", fontSize: 13, color: "var(--text-muted)" }}>{consulta.motivo}</p>
        </section>
      )}

      {rascunho && (
        <>
          <section style={cartao}>
            <div style={{ display: "flex", gap: 8, alignItems: "baseline", flexWrap: "wrap" }}>
              <span style={rotulo}>Para</span>
              <strong style={{ fontSize: 15, fontWeight: 500 }}>{nome}</strong>
              {rascunho.conversa.telefone && (
                <span style={{ fontSize: 13, color: "var(--text-muted)", fontVariantNumeric: "tabular-nums" }}>
                  {formatarTelefone(rascunho.conversa.telefone)}
                </span>
              )}
              {rascunho.conversa.grupo && <span style={etiqueta}>Grupo</span>}
            </div>
            <p style={{ margin: "6px 0 0", fontSize: 12, color: "var(--text-subtle)" }}>
              {rascunho.conversa.cliente
                ? `${rascunho.conversa.cliente} · ${VINCULO[rascunho.conversa.vinculo ?? ""] ?? "contato"}`
                : "Sem contato vinculado"}
              {" · válido até "}
              {dataBr(rascunho.expiraEm)}
            </p>
            {!conectado && podeAgir && (
              <p style={{ margin: "8px 0 0", fontSize: 12, color: "var(--fin-amber, #C98A14)" }}>
                O WhatsApp não está conectado agora. Conecte em /whatsapp/conectar; este link continua valendo.
              </p>
            )}
          </section>

          <section style={cartao}>
            <span style={rotulo}>Por que esta resposta</span>
            <p style={{ margin: "6px 0 0", fontSize: 13, whiteSpace: "pre-wrap" }}>{rascunho.motivo}</p>
          </section>

          <section style={{ ...cartao, display: "grid", gap: 8 }}>
            <span style={rotulo}>{editando ? "Mensagens (edite à vontade)" : "Como vai sair"}</span>
            {rascunho.responderA && (
              <div
                style={{
                  borderLeft: "3px solid var(--border-strong)",
                  padding: "4px 10px",
                  fontSize: 12,
                  color: "var(--text-muted)",
                  background: "var(--bg-sunken)",
                  borderRadius: "0 8px 8px 0",
                }}
              >
                <strong style={{ fontWeight: 500 }}>Respondendo a {rascunho.responderA.autor ?? "mensagem"}:</strong>{" "}
                {(rascunho.responderA.texto ?? "(anexo)").slice(0, 200)}
              </div>
            )}
            {baloes.map((b, i) =>
              editando && podeAgir ? (
                <textarea
                  key={i}
                  value={b}
                  maxLength={BALAO_MAX_CHARS}
                  rows={Math.min(6, Math.max(2, Math.ceil(b.length / 60)))}
                  onChange={(e) => setBaloes((xs) => xs.map((x, j) => (j === i ? e.target.value : x)))}
                  style={entrada}
                  aria-label={`Mensagem ${i + 1}`}
                />
              ) : (
                <div key={i} style={balao}>
                  {b}
                </div>
              ),
            )}
            {rascunho.arquivos.map((a, i) => (
              <div key={"a" + i} style={balao}>
                📎 {a.resumo}
              </div>
            ))}
            {temArquivos && (
              <p style={{ margin: 0, fontSize: 11, color: "var(--text-subtle)" }}>
                O arquivo é baixado na hora do envio; se mudou desde o rascunho, o envio é recusado.
              </p>
            )}
          </section>

          {resultado && (
            <section style={{ ...cartao, borderColor: resultado.tipo === "problema" ? "var(--crit, #B3261E)" : "var(--ok, #2E7D53)" }}>
              <strong style={{ fontSize: 14, fontWeight: 500 }}>
                {resultado.tipo === "enviado" && "Enviado"}
                {resultado.tipo === "enviando" && "Enviando…"}
                {resultado.tipo === "descartado" && "Rascunho descartado"}
                {resultado.tipo === "problema" && "Não saiu"}
              </strong>
              <p style={{ margin: "6px 0 0", fontSize: 13, color: "var(--text-muted)" }}>
                {resultado.tipo === "enviado" && "A mensagem foi enviada e aparece na conversa."}
                {resultado.tipo === "enviando" && "O WhatsApp está demorando; confira a conversa em alguns instantes."}
                {resultado.tipo === "descartado" && "Nada foi enviado e o link não vale mais."}
                {resultado.tipo === "problema" && resultado.texto}
              </p>
            </section>
          )}

          {podeAgir && (
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <button
                type="button"
                style={botao}
                disabled={ocupado || !baloesValidos}
                onClick={() => agir("enviar")}
              >
                {ocupado ? "Enviando…" : editando ? "Enviar editado" : "Enviar"}
              </button>
              {!editando && (
                <button type="button" style={botaoSec} disabled={ocupado} onClick={() => setEditando(true)}>
                  Editar e enviar
                </button>
              )}
              {editando && (
                <button
                  type="button"
                  style={botaoSec}
                  disabled={ocupado}
                  onClick={() => {
                    setBaloes(rascunho.baloes)
                    setEditando(false)
                  }}
                >
                  Cancelar edição
                </button>
              )}
              <span style={{ flex: 1 }} />
              <button type="button" style={botaoSec} disabled={ocupado} onClick={() => agir("descartar")}>
                Descartar
              </button>
            </div>
          )}
        </>
      )}
    </div>
  )
}

const cartao: React.CSSProperties = {
  border: "1px solid var(--border)",
  borderRadius: 14,
  background: "var(--bg-soft)",
  padding: 16,
}

const rotulo: React.CSSProperties = {
  fontSize: 11,
  textTransform: "uppercase",
  letterSpacing: "0.08em",
  color: "var(--text-subtle)",
  fontWeight: 500,
}

const etiqueta: React.CSSProperties = {
  fontSize: 11,
  padding: "2px 8px",
  borderRadius: 6,
  background: "var(--bg-sunken)",
  color: "var(--text-muted)",
}

const balao: React.CSSProperties = {
  alignSelf: "start",
  justifySelf: "start",
  maxWidth: "88%",
  padding: "8px 12px",
  borderRadius: 10,
  background: "var(--accent-soft, var(--bg-sunken))",
  border: "1px solid var(--border)",
  fontSize: 14,
  whiteSpace: "pre-wrap",
}

const entrada: React.CSSProperties = {
  width: "100%",
  boxSizing: "border-box",
  padding: "8px 12px",
  borderRadius: 8,
  border: "1px solid var(--border-strong)",
  background: "var(--bg)",
  color: "var(--text)",
  fontSize: 14,
  fontFamily: "inherit",
  resize: "vertical",
}

const botao: React.CSSProperties = {
  appearance: "none",
  border: "1px solid transparent",
  borderRadius: 8,
  background: "var(--accent-strong)",
  color: "#fff",
  fontSize: 13,
  fontWeight: 500,
  padding: "8px 14px",
  cursor: "pointer",
}

const botaoSec: React.CSSProperties = {
  appearance: "none",
  border: "1px solid var(--border-strong)",
  borderRadius: 8,
  background: "transparent",
  color: "var(--text)",
  fontSize: 13,
  fontWeight: 500,
  padding: "8px 14px",
  cursor: "pointer",
}
