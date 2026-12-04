"use client"

// Configuração do disparo de lotes (`whatsapp.automacao`) — só administrador.
// O PUT substitui a configuração INTEIRA, então os campos que esta tela não
// edita seguem como vieram.
import { useEffect, useState } from "react"
import { apiSend } from "@/lib/client/api"
import { toast } from "@/lib/client/toast"
import { automacaoEscritaSchema, type AutomacaoConfig } from "@/lib/whatsapp/automacao-core"
import type { MotivoEspera } from "@/lib/whatsapp/detector-core"
import type { FavorecidoView } from "@/lib/whatsapp/automatico"
import { formatBRL, parseBRLToCents } from "@/lib/finance/money"

type Usuario = { id: number; nome: string }
type DisparoLinha = {
  id: number
  status: string
  sessionUrl: string | null
  resumo: string | null
  criadoEm: string
  erro: string | null
}
type StatusJson = {
  fila: { mensagens: number; conversas: number }
  espera: { motivo: MotivoEspera; texto: string } | null
  tetoHora: { usados: number; teto: number; atingido: boolean }
  aguardandoAprovacao: number
}

const DIAS = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"]

const STATUS_LABEL: Record<string, string> = {
  pendente: "Chamando a API",
  disparado: "Disparado",
  em_andamento: "Em andamento",
  concluido: "Concluído",
  falhou: "Falhou",
  incerto: "Incerto",
  expirado: "Expirado",
}

function dataBr(iso: string): string {
  return new Date(iso).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", dateStyle: "short", timeStyle: "short" })
}

export function AutomacaoApp({
  inicial,
  usuarios,
  favorecidos,
  contas,
}: {
  inicial: AutomacaoConfig
  usuarios: Usuario[]
  favorecidos: FavorecidoView[]
  contas: { id: number; nome: string }[]
}) {
  const [tetoTexto, setTetoTexto] = useState(inicial.tetoValorBaixaCents ? formatBRL(inicial.tetoValorBaixaCents) : "")
  const [salvo, setSalvo] = useState<AutomacaoConfig>(inicial)
  const [cfg, setCfg] = useState<AutomacaoConfig>(inicial)
  const [salvando, setSalvando] = useState(false)
  const [status, setStatus] = useState<StatusJson | null>(null)
  const [disparos, setDisparos] = useState<DisparoLinha[] | null>(null)

  const sujo = JSON.stringify(cfg) !== JSON.stringify(salvo)
  const validacao = automacaoEscritaSchema.safeParse(cfg)

  // Recarregar o acompanhamento: o contador sobe depois de salvar.
  const [tick, setTick] = useState(0)
  useEffect(() => {
    let vivo = true
    const ler = async () => {
      try {
        const [s, d] = await Promise.all([
          fetch("/api/whatsapp/disparador", { cache: "no-store" }),
          fetch("/api/whatsapp/disparos", { cache: "no-store" }),
        ])
        if (!vivo) return
        if (s.ok) setStatus((await s.json()) as StatusJson)
        if (d.ok) setDisparos((await d.json()) as DisparoLinha[])
      } catch {
        /* painel de acompanhamento é opcional */
      }
    }
    void ler()
    const t = setInterval(() => void ler(), 30_000)
    return () => {
      vivo = false
      clearInterval(t)
    }
  }, [tick])

  function num<K extends keyof AutomacaoConfig>(k: K, v: string) {
    setCfg((c) => ({ ...c, [k]: v === "" ? 0 : Number(v) }))
  }
  function expediente(p: Partial<AutomacaoConfig["expediente"]>) {
    setCfg((c) => ({ ...c, expediente: { ...c.expediente, ...p } }))
  }
  function alternarDia(d: number) {
    const dias = cfg.expediente.dias.includes(d) ? cfg.expediente.dias.filter((x) => x !== d) : [...cfg.expediente.dias, d].sort()
    expediente({ dias })
  }

  async function salvar() {
    if (!validacao.success) return
    setSalvando(true)
    try {
      await apiSend("/api/whatsapp/automacao", "PUT", validacao.data)
      setSalvo(validacao.data)
      setCfg(validacao.data)
      toast("Configuração salva")
      setTick((t) => t + 1)
    } catch (e) {
      toast(e instanceof Error ? e.message : "Não foi possível salvar", { kind: "error" })
    } finally {
      setSalvando(false)
    }
  }

  return (
    <div style={{ maxWidth: 720, margin: "0 auto", padding: "32px 24px 64px", display: "grid", gap: 16 }}>
      <div style={{ display: "grid", gap: 4 }}>
        <h1 style={{ fontSize: 22, fontWeight: 500, margin: 0 }}>Rotina do WhatsApp</h1>
        <p style={{ margin: 0, fontSize: 13, color: "var(--text-muted)" }}>
          Quando o Lexia junta as mensagens recebidas e abre uma sessão do Claude. Nada dispara sem um dono
          escolhido abaixo e sem <code style={mono}>ROUTINE_FIRE_URL</code> e{" "}
          <code style={mono}>ROUTINE_FIRE_TOKEN</code> no serviço do worker.
        </p>
      </div>

      {status && (
        <Caixa titulo="Agora">
          <div style={{ fontSize: 13, color: "var(--text)", display: "grid", gap: 4 }}>
            <span>
              Fila: <strong>{status.fila.mensagens}</strong> mensagem(ns) em <strong>{status.fila.conversas}</strong>{" "}
              conversa(s) · disparos na última hora:{" "}
              <strong>
                {status.tetoHora.usados}/{status.tetoHora.teto}
              </strong>{" "}
              · rascunhos aguardando: <strong>{status.aguardandoAprovacao}</strong>
            </span>
            <span style={{ color: "var(--text-muted)" }}>{status.espera ? status.espera.texto : "Pronto para disparar no próximo ciclo (a cada 30 s)."}</span>
          </div>
        </Caixa>
      )}

      <Caixa titulo="Dono da rotina">
        <Campo rotulo="Usuário" dica="O detector olha só as conversas deste usuário. Vazio = nada dispara.">
          <select
            value={cfg.userId ?? ""}
            onChange={(e) => setCfg((c) => ({ ...c, userId: e.target.value ? Number(e.target.value) : null }))}
            style={entrada}
          >
            <option value="">Ninguém (desligado)</option>
            {usuarios.map((u) => (
              <option key={u.id} value={u.id}>
                {u.nome}
              </option>
            ))}
          </select>
        </Campo>
      </Caixa>

      <Caixa titulo="Lote">
        <Grade>
          <Campo rotulo="Espera por conversa (min)" dica="Pronta depois de tantos minutos sem mensagem nova.">
            <input type="number" min={1} max={60} value={cfg.esperaMin} onChange={(e) => num("esperaMin", e.target.value)} style={entrada} />
          </Campo>
          <Campo rotulo="Teto do lote (min)" dica="Fecha o lote mesmo que a conversa continue ativa.">
            <input type="number" min={1} max={240} value={cfg.tetoLoteMin} onChange={(e) => num("tetoLoteMin", e.target.value)} style={entrada} />
          </Campo>
          <Campo rotulo="Expira sem conclusão (min)" dica="Passado isso, o próximo lote é liberado.">
            <input type="number" min={5} max={240} value={cfg.expiraDisparoMin} onChange={(e) => num("expiraDisparoMin", e.target.value)} style={entrada} />
          </Campo>
          <Campo rotulo="Disparos por hora (teto)" dica="A API da rotina aceita no máximo 30 por hora.">
            <input type="number" min={1} max={30} value={cfg.tetoDisparosHora} onChange={(e) => num("tetoDisparosHora", e.target.value)} style={entrada} />
          </Campo>
        </Grade>
      </Caixa>

      <Caixa titulo="Expediente (horário de São Paulo)">
        <p style={{ margin: 0, fontSize: 12, color: "var(--text-muted)" }}>
          Fora dele, e nos feriados nacionais, as mensagens acumulam e saem num lote único no início do próximo expediente.
        </p>
        <Grade>
          <Campo rotulo="Início">
            <input type="time" value={cfg.expediente.inicio} onChange={(e) => expediente({ inicio: e.target.value })} style={entrada} />
          </Campo>
          <Campo rotulo="Fim">
            <input type="time" value={cfg.expediente.fim} onChange={(e) => expediente({ fim: e.target.value })} style={entrada} />
          </Campo>
        </Grade>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          {DIAS.map((nome, d) => {
            const on = cfg.expediente.dias.includes(d)
            return (
              <button
                key={d}
                type="button"
                onClick={() => alternarDia(d)}
                aria-pressed={on}
                style={{
                  ...botao,
                  background: on ? "var(--accent-soft)" : "transparent",
                  color: on ? "var(--accent-strong)" : "var(--text-muted)",
                  borderColor: on ? "var(--accent-strong)" : "var(--border-strong)",
                }}
              >
                {nome}
              </button>
            )
          })}
        </div>
      </Caixa>

      <Caixa titulo="Envio">
        <Grade>
          <Campo rotulo="Envios por minuto (geral)" dica="Mandar mensagem demais aumenta o risco de banimento.">
            <input type="number" min={1} max={60} value={cfg.tetoEnviosPorMinuto} onChange={(e) => num("tetoEnviosPorMinuto", e.target.value)} style={entrada} />
          </Campo>
          <Campo rotulo="Envios por minuto (por conversa)">
            <input type="number" min={1} max={30} value={cfg.tetoEnviosPorMinutoConversa} onChange={(e) => num("tetoEnviosPorMinutoConversa", e.target.value)} style={entrada} />
          </Campo>
        </Grade>
      </Caixa>

      <Caixa titulo="Automático (comprovantes)">
        <p style={{ margin: 0, fontSize: 12, color: "var(--text-muted)" }}>
          Só ligue depois de 1–2 semanas com a rotina rodando apenas em rascunho. Vale só em conversa individual com vínculo
          confirmado ou manual; qualquer regra que falhe vira rascunho (envio) ou sugestão no chat (baixa).
        </p>
        <Chave
          ligada={cfg.envioAutomaticoLigado}
          onChange={(v) => setCfg((c) => ({ ...c, envioAutomaticoLigado: v }))}
          titulo="Responder “Recebido!” sozinho"
          dica="Modelo fixo, uma vez por conversa a cada 24 h, dentro do expediente."
        />
        <Chave
          ligada={cfg.baixaAutomaticaLigada}
          onChange={(v) => setCfg((c) => ({ ...c, baixaAutomaticaLigada: v }))}
          titulo="Dar baixa sozinho no lançamento que o comprovante quita"
          dica="Valor idêntico, favorecido da lista abaixo, data de até 10 dias atrás, comprovante nunca usado antes."
        />
        <Campo rotulo="Teto de valor da baixa automática (R$)" dica="Acima disso a baixa só sai com você. Vazio = nenhum valor passa.">
          <input
            inputMode="decimal"
            placeholder="0,00"
            value={tetoTexto}
            onChange={(e) => {
              setTetoTexto(e.target.value)
              setCfg((c) => ({ ...c, tetoValorBaixaCents: e.target.value.trim() ? parseBRLToCents(e.target.value) : 0 }))
            }}
            style={entrada}
          />
        </Campo>
      </Caixa>

      <Favorecidos inicial={favorecidos} contas={contas} />

      {!validacao.success && (
        <div style={{ fontSize: 12, color: "var(--neg, #c0392b)" }}>
          {validacao.error.issues[0]?.message ?? "Configuração inválida."}
        </div>
      )}
      <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
        <button type="button" disabled={!sujo || salvando || !validacao.success} onClick={() => void salvar()} style={{ ...botao, background: "var(--accent-strong)", color: "var(--bg)", opacity: !sujo || salvando || !validacao.success ? 0.5 : 1 }}>
          {salvando ? "Salvando…" : "Salvar"}
        </button>
        {sujo && (
          <button type="button" onClick={() => setCfg(salvo)} style={botao}>
            Descartar
          </button>
        )}
      </div>

      <Caixa titulo="Últimos disparos">
        {!disparos ? (
          <span style={{ fontSize: 12, color: "var(--text-subtle)" }}>Carregando…</span>
        ) : disparos.length === 0 ? (
          <span style={{ fontSize: 12, color: "var(--text-subtle)" }}>Nenhum disparo ainda.</span>
        ) : (
          <div style={{ display: "grid", gap: 6 }}>
            {disparos.map((d) => (
              <div key={d.id} style={{ fontSize: 12.5, display: "grid", gap: 2, paddingBottom: 6, borderBottom: "1px solid var(--border)" }}>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap", color: "var(--text)" }}>
                  <strong>#{d.id}</strong>
                  <span>{STATUS_LABEL[d.status] ?? d.status}</span>
                  <span style={{ color: "var(--text-muted)" }}>{dataBr(d.criadoEm)}</span>
                  {d.sessionUrl && (
                    <a href={d.sessionUrl} target="_blank" rel="noreferrer">
                      sessão
                    </a>
                  )}
                </div>
                {d.resumo && <div style={{ color: "var(--text-muted)" }}>{d.resumo}</div>}
                {d.erro && <div style={{ color: "var(--neg, #c0392b)" }}>{d.erro}</div>}
              </div>
            ))}
          </div>
        )}
      </Caixa>
    </div>
  )
}

function Chave({ ligada, onChange, titulo, dica }: { ligada: boolean; onChange: (v: boolean) => void; titulo: string; dica: string }) {
  return (
    <label style={{ display: "flex", gap: 10, alignItems: "flex-start", cursor: "pointer" }}>
      <input type="checkbox" checked={ligada} onChange={(e) => onChange(e.target.checked)} style={{ marginTop: 3 }} />
      <span style={{ display: "grid", gap: 2 }}>
        <span style={{ fontSize: 13, color: "var(--text)" }}>{titulo}</span>
        <span style={{ fontSize: 11, color: "var(--text-subtle)" }}>{dica}</span>
      </span>
    </label>
  )
}

/** Quem recebe honorários: a baixa automática só vale para um favorecido desta lista, e a conta vem dele. */
function Favorecidos({ inicial, contas }: { inicial: FavorecidoView[]; contas: { id: number; nome: string }[] }) {
  const [lista, setLista] = useState(inicial)
  const [nome, setNome] = useState("")
  const [documento, setDocumento] = useState("")
  const [chavePix, setChavePix] = useState("")
  const [contaId, setContaId] = useState<number | "">(contas[0]?.id ?? "")
  const [ocupado, setOcupado] = useState(false)

  async function recarregar() {
    const r = await fetch("/api/whatsapp/favorecidos", { cache: "no-store" })
    if (r.ok) setLista((await r.json()) as FavorecidoView[])
  }
  async function adicionar() {
    if (contaId === "") return
    setOcupado(true)
    try {
      await apiSend("/api/whatsapp/favorecidos", "POST", { nome, documento, chavePix: chavePix || null, contaId })
      setNome("")
      setDocumento("")
      setChavePix("")
      await recarregar()
      toast("Favorecido adicionado")
    } catch (e) {
      toast(e instanceof Error ? e.message : "Não foi possível adicionar", { kind: "error" })
    } finally {
      setOcupado(false)
    }
  }
  async function alternar(f: FavorecidoView) {
    try {
      await apiSend("/api/whatsapp/favorecidos/" + f.id, "PATCH", { ativo: !f.ativo })
      await recarregar()
    } catch (e) {
      toast(e instanceof Error ? e.message : "Não foi possível salvar", { kind: "error" })
    }
  }
  async function remover(f: FavorecidoView) {
    if (!window.confirm("Remover " + f.nome + " da lista de favorecidos?")) return
    try {
      await apiSend("/api/whatsapp/favorecidos/" + f.id, "DELETE", {})
      await recarregar()
    } catch (e) {
      toast(e instanceof Error ? e.message : "Não foi possível remover", { kind: "error" })
    }
  }

  return (
    <Caixa titulo="Favorecidos do escritório">
      <p style={{ margin: 0, fontSize: 12, color: "var(--text-muted)" }}>
        Nome, CPF/CNPJ e chave PIX de quem recebe honorários. O favorecido lido no comprovante precisa bater com um destes; a conta
        escolhida é a que entra na baixa.
      </p>
      {lista.length === 0 ? (
        <span style={{ fontSize: 12, color: "var(--text-subtle)" }}>Nenhum favorecido: nenhuma baixa automática vai passar.</span>
      ) : (
        <div style={{ display: "grid", gap: 6 }}>
          {lista.map((f) => (
            <div key={f.id} style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", fontSize: 12.5, opacity: f.ativo ? 1 : 0.55 }}>
              <strong style={{ color: "var(--text)" }}>{f.nome}</strong>
              <span style={{ color: "var(--text-muted)" }}>{[f.documento, f.chavePix, f.contaNome && "conta " + f.contaNome].filter(Boolean).join(" · ")}</span>
              <button type="button" onClick={() => void alternar(f)} style={{ ...botao, padding: "3px 8px", fontSize: 12 }}>
                {f.ativo ? "Desativar" : "Ativar"}
              </button>
              <button type="button" onClick={() => void remover(f)} style={{ ...botao, padding: "3px 8px", fontSize: 12 }}>
                Remover
              </button>
            </div>
          ))}
        </div>
      )}
      <Grade>
        <Campo rotulo="Nome (como no comprovante)">
          <input value={nome} onChange={(e) => setNome(e.target.value)} style={entrada} />
        </Campo>
        <Campo rotulo="CPF / CNPJ">
          <input value={documento} onChange={(e) => setDocumento(e.target.value)} style={entrada} />
        </Campo>
        <Campo rotulo="Chave PIX (opcional)">
          <input value={chavePix} onChange={(e) => setChavePix(e.target.value)} style={entrada} />
        </Campo>
        <Campo rotulo="Conta que recebe">
          <select value={contaId} onChange={(e) => setContaId(e.target.value ? Number(e.target.value) : "")} style={entrada}>
            {contas.map((c) => (
              <option key={c.id} value={c.id}>
                {c.nome}
              </option>
            ))}
          </select>
        </Campo>
      </Grade>
      <div>
        <button type="button" disabled={ocupado || nome.trim().length < 3 || contaId === ""} onClick={() => void adicionar()} style={{ ...botao, opacity: ocupado || nome.trim().length < 3 ? 0.5 : 1 }}>
          Adicionar favorecido
        </button>
      </div>
    </Caixa>
  )
}

function Caixa({ titulo, children }: { titulo: string; children: React.ReactNode }) {
  return (
    <section className="card" style={{ padding: 16, display: "grid", gap: 12 }}>
      <h2 style={{ margin: 0, fontSize: 13, fontWeight: 500, color: "var(--text)" }}>{titulo}</h2>
      {children}
    </section>
  )
}

function Grade({ children }: { children: React.ReactNode }) {
  return <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: 12 }}>{children}</div>
}

function Campo({ rotulo, dica, children }: { rotulo: string; dica?: string; children: React.ReactNode }) {
  return (
    <label style={{ display: "grid", gap: 4 }}>
      <span style={{ fontSize: 12, color: "var(--text-muted)" }}>{rotulo}</span>
      {children}
      {dica && <span style={{ fontSize: 11, color: "var(--text-subtle)" }}>{dica}</span>}
    </label>
  )
}

const mono: React.CSSProperties = { fontFamily: "var(--font-mono)" }

const entrada: React.CSSProperties = {
  border: "1px solid var(--border-strong)",
  borderRadius: 8,
  background: "var(--bg)",
  color: "var(--text)",
  fontSize: 13,
  padding: "8px 10px",
  width: "100%",
}

const botao: React.CSSProperties = {
  appearance: "none",
  border: "1px solid var(--border-strong)",
  borderRadius: 8,
  background: "transparent",
  color: "var(--text)",
  fontSize: 13,
  fontWeight: 500,
  padding: "8px 12px",
  cursor: "pointer",
}
