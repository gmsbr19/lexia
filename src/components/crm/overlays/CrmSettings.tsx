"use client"

// LexIA · CRM — Configurações modal. UAC-gated section nav (admin sees all;
// 'admin' implicit-passes every check). Ported from the design prototype
// (crm-settings.jsx), wired to the real backend: section data is fetched lazily
// when a section opens. Money is centavos; dates are ISO strings.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { CrmAvatar, CrmBadge, CrmEmpty, FxInput, FxLabel, FxSegmented, FxSelect, useCrmToast } from "../crm-kit"
import { useModalGuard } from "@/lib/client/modal-guard"
import { ApiError } from "@/lib/client/api"
import type { SessaoView, WhatsappStatus } from "@/lib/whatsapp/tipos"
import { Icon, type CrmIconName } from "../crm-icons"
import { crmDate, crmMoney, crmTime } from "../crm-fmt"
import { lexGlass, lexGlassStrong } from "@/styles/glass.css"
import { glassElevation } from "@/styles/glass"
import {
  createUser,
  deleteUser,
  enviarEmailTeste,
  type EmailTesteResult,
  getAudit,
  getConsumo,
  getConsumoInterno,
  getEscritorio,
  getImportacao,
  getModulosConfig,
  getWhatsappStatus,
  putModulosConfig,
  getMotivosConfig,
  putMotivosConfig,
  getNotificacoesConfig,
  putNotificacoesConfig,
  getPipelineConfig,
  putPipelineConfig,
  getScoringConfig,
  putScoringConfig,
  getFollowupConfig,
  putFollowupConfig,
  getCaptacaoFunilConfig,
  putCaptacaoFunilConfig,
  getCaptacaoValoresConfig,
  putCaptacaoValoresConfig,
  getValorPreview,
  getFeedStatus,
  listLandingPages,
  createLandingPage,
  updateLandingPage,
  revokeLandingPage,
  rotateLandingPageKey,
  getCampanhaOptions,
  listUsers,
  listAreasComUso,
  createAreaAdmin,
  patchAreaAdmin,
  deleteAreaAdmin,
  type AreaComUsoResult,
  patchMe,
  patchUser,
  reenviarConvite,
  putEscritorio,
  putOrcamentoConsumo,
  type AuditRow,
} from "../crm-api"
import { Combobox } from "@/components/ui/Combobox"
import { toAreaOptions, useAreasStore } from "@/lib/areas/store"
import { useModulosStore } from "@/lib/modulos/store"
import { usePipelineStore } from "@/lib/comercial/pipeline/store"
import { useScoringStore } from "@/lib/comercial/scoring/store"
import type {
  CampanhaOption,
  CanalToque,
  CriterioFit,
  CrmDataset,
  EscritorioConfig,
  FollowupConfig,
  FunilConfig,
  ImportacaoInfo,
  LandingPageInput,
  LandingPageRow,
  ModulosConfig,
  MotivoPerda,
  NotificacoesConfig,
  OpcaoScore,
  PipelineStage,
  Role,
  ScoringConfig,
  ToqueCadencia,
  UserRow,
  ValoresConfig,
} from "../crm-types"
import type { ConsumoData, ConsumoInterno, ConsumoPeriodo } from "@/lib/consumo/types"
import { apiSend } from "@/lib/client/api"
import type { NotifPrefs } from "@/lib/notificacoes/preferencias-core"
import { type Modulo, MODULO_LABEL, MODULOS, type Prioridade } from "@/lib/notificacoes/types"

interface Props {
  role: Role
  realRole: Role
  dark: boolean
  onToggleTheme: () => void
  userName: string
  userEmail: string
  onClose: () => void
  onAnonimizar: () => void
  dataset: CrmDataset
}

type SecId =
  | "perfil"
  | "aparencia"
  | "notificacoes"
  | "whatsapp"
  | "usuarios"
  | "areas"
  | "pipeline"
  | "score"
  | "captacao"
  | "landingpages"
  | "financeiro"
  | "consumo"
  | "escritorio"
  | "modulos"
  | "importacao"
  | "lgpd"
  | "debug"

const SECTIONS: { id: SecId; label: string; icon: CrmIconName; roles: Role[] }[] = [
  { id: "perfil", label: "Perfil", icon: "user", roles: ["admin", "socio", "advogado", "estagiario", "financeiro", "staff"] },
  { id: "aparencia", label: "Aparência", icon: "sun", roles: ["admin", "socio", "advogado", "estagiario", "financeiro", "staff"] },
  { id: "notificacoes", label: "Notificações", icon: "bell", roles: ["admin", "socio", "advogado", "estagiario", "financeiro", "staff"] },
  // Conexão PESSOAL: qualquer usuário ativo liga o próprio aparelho, e ninguém vê
  // o de outro. Não tem item de sidebar de propósito — a entrada é aqui.
  { id: "whatsapp", label: "WhatsApp", icon: "messageCircle", roles: ["admin", "socio", "advogado", "estagiario", "financeiro", "staff"] },
  { id: "usuarios", label: "Usuários & permissões", icon: "users", roles: ["admin"] },
  { id: "areas", label: "Áreas do Direito", icon: "scale", roles: ["admin"] },
  { id: "pipeline", label: "Pipeline comercial", icon: "funnel", roles: ["admin", "socio"] },
  { id: "score", label: "Score de leads", icon: "target", roles: ["admin", "socio"] },
  { id: "captacao", label: "Captação & conversões", icon: "mousePointerClick", roles: ["admin"] },
  { id: "landingpages", label: "Landing pages", icon: "globe", roles: ["admin"] },
  { id: "financeiro", label: "Financeiro", icon: "wallet", roles: ["admin", "socio"] },
  { id: "consumo", label: "Consumo (IA)", icon: "zap", roles: ["admin", "socio"] },
  { id: "escritorio", label: "Escritório & documentos", icon: "building", roles: ["admin"] },
  { id: "modulos", label: "Módulos", icon: "scale", roles: ["admin"] },
  { id: "importacao", label: "Importação & integrações", icon: "upload", roles: ["admin"] },
  { id: "lgpd", label: "LGPD & Auditoria", icon: "scale", roles: ["admin"] },
  { id: "debug", label: "Debug & simulação", icon: "zap", roles: ["admin"] },
]

const ROLE_LABEL: Record<Role, string> = {
  admin: "Administrador",
  socio: "Sócio",
  advogado: "Advogado(a)",
  estagiario: "Estagiário(a)",
  financeiro: "Financeiro",
  staff: "Equipe",
}
const ROLE_TONE: Record<Role, "gold" | "blue" | "neutral"> = {
  admin: "gold",
  socio: "blue",
  advogado: "blue",
  estagiario: "neutral",
  financeiro: "blue",
  staff: "neutral",
}

// ─────────────────────────── small atoms ───────────────────────────
function CrmField({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <div style={{ marginBottom: 14 }}>
      <FxLabel>{label}</FxLabel>
      {children}
    </div>
  )
}

function CrmSwitch({ on, onChange, disabled }: { on: boolean; onChange: () => void; disabled?: boolean }) {
  return (
    <button
      onClick={onChange}
      disabled={disabled}
      style={{
        width: 38, height: 22, borderRadius: 999, border: "none", cursor: disabled ? "default" : "pointer",
        padding: 2, background: on ? "var(--accent-strong)" : "var(--border-strong)", transition: "background .15s",
        flexShrink: 0, opacity: disabled ? 0.6 : 1,
      }}
    >
      <span
        style={{
          display: "block", width: 18, height: 18, borderRadius: "50%", background: "#fff",
          boxShadow: "0 1px 2px rgba(0,0,0,0.2)", transform: on ? "translateX(16px)" : "translateX(0)", transition: "transform .15s",
        }}
      />
    </button>
  )
}

function SectionTitle({ children, style }: { children: ReactNode; style?: React.CSSProperties }) {
  return <div style={{ fontSize: 13, fontWeight: 500, color: "var(--text)", marginBottom: 4, ...style }}>{children}</div>
}
function SectionSub({ children }: { children: ReactNode }) {
  return <div style={{ fontSize: 12, color: "var(--text-muted)", marginBottom: 12 }}>{children}</div>
}

export function CrmSettings({
  role,
  realRole: _realRole,
  dark,
  onToggleTheme,
  userName,
  userEmail,
  onClose,
  onAnonimizar,
  dataset: _dataset,
}: Props) {
  const { toast } = useCrmToast()
  const visible = useMemo(() => SECTIONS.filter((s) => s.roles.includes(role)), [role])
  const [sec, setSec] = useState<SecId>("perfil")

  useEffect(() => {
    if (!visible.find((v) => v.id === sec)) setSec("perfil")
  }, [role, sec, visible])

  useModalGuard()
  useEffect(() => {
    const h = (e: KeyboardEvent) => { if (e.key === "Escape") onClose() }
    window.addEventListener("keydown", h)
    return () => window.removeEventListener("keydown", h)
  }, [onClose])

  const current = visible.find((v) => v.id === sec) ?? visible[0]

  return (
    <div
      onMouseDown={onClose}
      className="crm-scope"
      style={{
        position: "fixed", inset: 0, zIndex: 1200, display: "flex", alignItems: "center", justifyContent: "center",
        background: "transparent", padding: 24,
      }}
    >
      <div
        onMouseDown={(e) => e.stopPropagation()}
        className={`crm-pop-in ${lexGlass}`}
        style={{
          width: 820, maxWidth: "100%", height: 580, maxHeight: "92%", display: "flex",
          borderRadius: 14,
          ...glassElevation("0 40px 100px rgba(2,13,37,0.42), 0 12px 32px rgba(2,13,37,0.24)"),
        }}
      >
        {/* nav */}
        <div style={{ width: 232, flexShrink: 0, background: "color-mix(in srgb, var(--bg-soft) 55%, transparent)", borderRight: "1px solid var(--border)", padding: "18px 12px", display: "flex", flexDirection: "column" }}>
          <div style={{ fontSize: 16, fontWeight: 500, letterSpacing: "-0.02em", color: "var(--text)", padding: "0 8px 14px" }}>Configurações</div>
          <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
            {visible.map((s) => (
              <button
                key={s.id}
                onClick={() => setSec(s.id)}
                style={{
                  display: "flex", alignItems: "center", gap: 10, padding: "8px 10px", borderRadius: 8, border: "none", cursor: "pointer", textAlign: "left",
                  background: sec === s.id ? "var(--accent-soft)" : "transparent", color: sec === s.id ? "var(--accent)" : "var(--text-muted)",
                  fontSize: 13, fontWeight: 500, fontFamily: "var(--font-sans)", letterSpacing: "-0.01em",
                }}
              >
                <Icon name={s.icon} size={16} />
                {s.label}
              </button>
            ))}
          </div>
          <div style={{ marginTop: "auto", fontSize: 11, color: "var(--text-subtle)", padding: "0 8px", lineHeight: 1.5 }}>
            Seções visíveis conforme seu papel ({ROLE_LABEL[role]}).
          </div>
        </div>

        {/* content */}
        <div style={{ flex: 1, display: "flex", flexDirection: "column", minWidth: 0 }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "16px 22px", borderBottom: "1px solid var(--border)" }}>
            <div style={{ fontSize: 16, fontWeight: 500, color: "var(--text)", letterSpacing: "-0.01em" }}>{current?.label}</div>
            <button onClick={onClose} className="btn btn-ghost" style={{ width: 30, height: 30, padding: 0, borderRadius: 8 }}>
              <Icon name="x" size={16} />
            </button>
          </div>
          <div style={{ flex: 1, overflowY: "auto", padding: "22px" }}>
            {sec === "perfil" && <PerfilSection userName={userName} userEmail={userEmail} />}
            {sec === "aparencia" && <AparenciaSection dark={dark} onToggleTheme={onToggleTheme} />}
            {sec === "notificacoes" && <NotificacoesSection />}
            {sec === "whatsapp" && <WhatsappSection />}
            {sec === "usuarios" && <UsuariosSection />}
            {sec === "areas" && <AreasSection />}
            {sec === "pipeline" && <PipelineSection />}
            {sec === "score" && <ScoreSection />}
            {sec === "captacao" && <CaptacaoSection />}
            {sec === "landingpages" && <LandingPagesSection />}
            {sec === "financeiro" && <FinanceiroSection />}
            {sec === "consumo" && <ConsumoSection />}
            {sec === "escritorio" && <EscritorioSection />}
            {sec === "modulos" && <ModulosSection />}
            {sec === "importacao" && <ImportacaoSection />}
            {sec === "lgpd" && <LgpdSection onClose={onClose} onAnonimizar={onAnonimizar} />}
            {sec === "debug" && <DebugSection meEmail={userEmail} />}
          </div>
        </div>
      </div>
    </div>
  )

  // ─────────────────────────── Perfil ───────────────────────────
  function PerfilSection({ userName, userEmail }: { userName: string; userEmail: string }) {
    const [nome, setNome] = useState(userName)
    const [senhaAtual, setSenhaAtual] = useState("")
    const [novaSenha, setNovaSenha] = useState("")
    const [busy, setBusy] = useState(false)

    const save = async () => {
      setBusy(true)
      try {
        const body: { nome?: string; senha?: string; senhaAtual?: string } = {}
        if (nome.trim() && nome.trim() !== userName) body.nome = nome.trim()
        if (novaSenha) {
          body.senha = novaSenha
          body.senhaAtual = senhaAtual
        }
        if (!body.nome && !body.senha) {
          toast("Nada para salvar", { tone: "neg", icon: "alertTriangle" })
          return
        }
        await patchMe(body)
        setSenhaAtual("")
        setNovaSenha("")
        toast("Perfil atualizado")
      } catch (err) {
        toast(err instanceof Error ? err.message : "Erro", { tone: "neg", icon: "alertTriangle" })
      } finally {
        setBusy(false)
      }
    }

    return (
      <div style={{ maxWidth: 420 }}>
        <CrmField label="Nome">
          <FxInput value={nome} onChange={(e) => setNome(e.target.value)} />
        </CrmField>
        <CrmField label="E-mail">
          <FxInput value={userEmail} disabled readOnly style={{ opacity: 0.7 }} />
        </CrmField>
        <div style={{ borderTop: "1px solid var(--border)", margin: "8px 0 16px" }} />
        <CrmField label="Senha atual">
          <FxInput type="password" value={senhaAtual} onChange={(e) => setSenhaAtual(e.target.value)} placeholder="Necessária para trocar a senha" />
        </CrmField>
        <CrmField label="Nova senha">
          <FxInput type="password" value={novaSenha} onChange={(e) => setNovaSenha(e.target.value)} placeholder="Mín. 8 caracteres" />
        </CrmField>
        <button className="btn btn-primary" onClick={save} disabled={busy} style={{ marginTop: 6 }}>
          Salvar alterações
        </button>
      </div>
    )
  }

  // ─────────────────────────── Aparência ───────────────────────────
  function AparenciaSection({ dark, onToggleTheme }: { dark: boolean; onToggleTheme: () => void }) {
    const themes: { id: "light" | "dark"; label: string; icon: CrmIconName }[] = [
      { id: "light", label: "Claro", icon: "sun" },
      { id: "dark", label: "Escuro", icon: "moon" },
    ]
    const cur = dark ? "dark" : "light"
    return (
      <div style={{ maxWidth: 460 }}>
        <FxLabel>Tema</FxLabel>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10, marginTop: 4, maxWidth: 320 }}>
          {themes.map((t) => {
            const on = cur === t.id
            return (
              <button
                key={t.id}
                onClick={() => { if (!on) onToggleTheme(); toast(`Tema: ${t.label}`) }}
                style={{
                  display: "flex", flexDirection: "column", alignItems: "center", gap: 9, padding: "18px 10px", borderRadius: 10, cursor: "pointer",
                  border: `1.5px solid ${on ? "var(--accent)" : "var(--border-strong)"}`, background: on ? "var(--accent-soft)" : "var(--surface)",
                  color: on ? "var(--accent)" : "var(--text-muted)", fontFamily: "var(--font-sans)",
                }}
              >
                <Icon name={t.icon} size={20} />
                <span style={{ fontSize: 12, fontWeight: 500 }}>{t.label}</span>
              </button>
            )
          })}
        </div>
      </div>
    )
  }

  // ─────────────────────────── Notificações (preferências do usuário) ───────────────────────────
  function NotificacoesSection() {
    const [prefs, setPrefsState] = useState<NotifPrefs | null>(null)
    const [regra, setRegra] = useState<NotificacoesConfig>({}) // regra do escritório (admin)
    const [regraBusy, setRegraBusy] = useState(false)
    const [busy, setBusy] = useState(false)
    const [testando, setTestando] = useState(false)

    useEffect(() => {
      let alive = true
      apiSend<NotifPrefs>("/api/notificacoes/preferencias", "GET")
        .then((p) => { if (alive) setPrefsState(p ?? {}) })
        .catch(() => { if (alive) setPrefsState({}) })
      getNotificacoesConfig()
        .then((c) => { if (alive) setRegra(c ?? {}) })
        .catch(() => { /* mantém o default (ligado) */ })
      return () => { alive = false }
    }, [])

    if (!prefs) return <div style={{ fontSize: 12, color: "var(--text-subtle)" }}>Carregando…</div>

    const appOn = (m: Modulo) => prefs.app?.[m] !== false
    const emailOn = (m: Modulo) => prefs.email?.[m] !== false
    const setApp = (m: Modulo, v: boolean) => setPrefsState((p) => ({ ...(p ?? {}), app: { ...(p?.app ?? {}), [m]: v } }))
    const setEmail = (m: Modulo, v: boolean) => setPrefsState((p) => ({ ...(p ?? {}), email: { ...(p?.email ?? {}), [m]: v } }))

    const toggleNavegador = async () => {
      const next = !prefs.navegador
      if (next && typeof Notification !== "undefined" && Notification.permission !== "granted") {
        try {
          const perm = await Notification.requestPermission()
          if (perm !== "granted") {
            toast("Permissão negada pelo navegador", { tone: "neg", icon: "alertTriangle" })
            return
          }
        } catch {
          /* navegador sem suporte */
        }
      }
      setPrefsState((p) => ({ ...(p ?? {}), navegador: next }))
    }

    const relatorioOn = prefs.relatorioDiario !== false // default ligado (opt-out)
    const regraOn = regra.tarefaConcluidaGestores !== false // default ligado (opt-out)
    const conclusoesOn = prefs.tarefasConclusaoEquipe !== false // default ligado (opt-out)
    const gestor = role === "admin" || role === "socio"

    // Regra do escritório: salva na hora (otimista), como a seção Módulos.
    const toggleRegra = async () => {
      const next: NotificacoesConfig = { ...regra, tarefaConcluidaGestores: !regraOn }
      setRegra(next)
      setRegraBusy(true)
      try {
        await putNotificacoesConfig(next)
        toast(next.tarefaConcluidaGestores ? "Sócios serão avisados" : "Aviso aos sócios desligado")
      } catch (e) {
        setRegra(regra)
        toast(e instanceof Error ? e.message : "Erro", { tone: "neg", icon: "alertTriangle" })
      } finally {
        setRegraBusy(false)
      }
    }

    const save = async () => {
      setBusy(true)
      try {
        await apiSend("/api/notificacoes/preferencias", "PATCH", prefs)
        toast("Preferências salvas")
      } catch (e) {
        toast(e instanceof Error ? e.message : "Erro", { tone: "neg", icon: "alertTriangle" })
      } finally {
        setBusy(false)
      }
    }

    const enviarTeste = async () => {
      setTestando(true)
      try {
        await apiSend("/api/notificacoes/relatorio-teste", "POST")
        toast(`Relatório enviado para ${userEmail}`)
      } catch (e) {
        toast(e instanceof Error ? e.message : "Erro", { tone: "neg", icon: "alertTriangle" })
      } finally {
        setTestando(false)
      }
    }

    return (
      <div style={{ maxWidth: 520 }}>
        <SectionSub>Escolha como cada módulo te avisa. O app (toast + sino) e o e-mail (para {userEmail}) já vêm ligados; desative o que não quiser receber.</SectionSub>
        <div className="card" style={{ overflow: "hidden" }}>
          <div style={{ display: "flex", padding: "9px 14px", borderBottom: "1px solid var(--border)", fontSize: 11, fontWeight: 600, letterSpacing: "0.04em", textTransform: "uppercase", color: "var(--text-subtle)" }}>
            <span style={{ flex: 1 }}>Módulo</span>
            <span style={{ width: 64, textAlign: "center" }}>App</span>
            <span style={{ width: 64, textAlign: "center" }}>E-mail</span>
          </div>
          {MODULOS.map((m, i) => (
            <div key={m} style={{ display: "flex", alignItems: "center", padding: "10px 14px", borderTop: i ? "1px solid var(--border)" : "none" }}>
              <span style={{ flex: 1, fontSize: 13, color: "var(--text)" }}>{MODULO_LABEL[m]}</span>
              <span style={{ width: 64, display: "flex", justifyContent: "center" }}>
                <CrmSwitch on={appOn(m)} onChange={() => setApp(m, !appOn(m))} />
              </span>
              <span style={{ width: 64, display: "flex", justifyContent: "center" }}>
                <CrmSwitch on={emailOn(m)} onChange={() => setEmail(m, !emailOn(m))} />
              </span>
            </div>
          ))}
          {gestor && regraOn && (
            <div style={{ display: "flex", alignItems: "center", gap: 12, padding: "10px 14px 10px 30px", borderTop: "1px solid var(--border)", background: "var(--bg-sunken)" }}>
              <CrmSwitch on={conclusoesOn} onChange={() => setPrefsState((p) => ({ ...(p ?? {}), tarefasConclusaoEquipe: !conclusoesOn }))} />
              <div>
                <div style={{ fontSize: 13, color: "var(--text)" }}>Conclusões de tarefas da equipe</div>
                <div style={{ fontSize: 11.5, color: "var(--text-subtle)" }}>Avisa quando outra pessoa conclui uma tarefa, mesmo que você não a tenha criado. Desligar aqui mantém as demais notificações de tarefa.</div>
              </div>
            </div>
          )}
        </div>

        <div style={{ marginTop: 16, display: "flex", flexDirection: "column", gap: 14 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            <CrmSwitch on={!!prefs.navegador} onChange={() => void toggleNavegador()} />
            <div>
              <div style={{ fontSize: 13, color: "var(--text)" }}>Notificações do navegador</div>
              <div style={{ fontSize: 11.5, color: "var(--text-subtle)" }}>Alerta na área de trabalho quando a aba está em segundo plano.</div>
            </div>
          </div>
          <CrmField label="Enviar e-mail só a partir de">
            <select
              className="input"
              value={prefs.emailMinPrioridade ?? "normal"}
              onChange={(e) => setPrefsState((p) => ({ ...(p ?? {}), emailMinPrioridade: e.target.value as "normal" | "alta" | "critica" }))}
              style={{ height: 36, maxWidth: 240 }}
            >
              <option value="normal">Qualquer prioridade</option>
              <option value="alta">Alta ou crítica</option>
              <option value="critica">Apenas crítica</option>
            </select>
          </CrmField>
        </div>

        <div style={{ marginTop: 20, paddingTop: 18, borderTop: "1px solid var(--border)", display: "flex", flexDirection: "column", gap: 12 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            <CrmSwitch on={relatorioOn} onChange={() => setPrefsState((p) => ({ ...(p ?? {}), relatorioDiario: !relatorioOn }))} />
            <div>
              <div style={{ fontSize: 13, color: "var(--text)" }}>Relatório diário de tarefas por e-mail</div>
              <div style={{ fontSize: 11.5, color: "var(--text-subtle)" }}>Resumo das suas tarefas atrasadas e com prazo para o dia. Sócios recebem também as atrasadas da equipe.</div>
            </div>
          </div>
          {relatorioOn && (
            <div style={{ display: "flex", alignItems: "flex-end", gap: 12, flexWrap: "wrap" }}>
              <CrmField label="Enviar às">
                <input
                  type="time"
                  className="input"
                  value={prefs.relatorioHora ?? "08:00"}
                  onChange={(e) => setPrefsState((p) => ({ ...(p ?? {}), relatorioHora: e.target.value || "08:00" }))}
                  style={{ height: 36, maxWidth: 130 }}
                />
              </CrmField>
              <button className="btn" onClick={enviarTeste} disabled={testando} style={{ height: 36 }}>
                {testando ? "Enviando…" : "Enviar agora (teste)"}
              </button>
            </div>
          )}
        </div>

        <button className="btn btn-primary" onClick={save} disabled={busy} style={{ marginTop: 16 }}>
          {busy ? "Salvando…" : "Salvar preferências"}
        </button>

        {role === "admin" && (
          <div style={{ marginTop: 24, paddingTop: 18, borderTop: "1px solid var(--border)" }}>
            <SectionTitle>Regra do escritório</SectionTitle>
            <SectionSub>Vale para todos os sócios. Cada um pode desligar a cópia nas próprias preferências acima.</SectionSub>
            <div className="card" style={{ display: "flex", alignItems: "center", gap: 12, padding: "12px 14px" }}>
              <CrmSwitch on={regraOn} onChange={() => void toggleRegra()} disabled={regraBusy} />
              <div>
                <div style={{ fontSize: 13, color: "var(--text)" }}>Avisar os sócios de toda tarefa concluída</div>
                <div style={{ fontSize: 11.5, color: "var(--text-subtle)" }}>Sócios recebem no app e por e-mail sempre que outra pessoa concluir uma tarefa, independente de quem a criou. Desligado, só quem criou a tarefa é avisado.</div>
              </div>
            </div>
          </div>
        )}
      </div>
    )
  }

  // ─────────────────────────── Debug & simulação (admin) ───────────────────────────
  function DebugSection({ meEmail }: { meEmail: string }) {
    const [users, setUsers] = useState<UserRow[]>([])
    const [destinatario, setDestinatario] = useState("me")
    const [modulo, setModulo] = useState<Modulo>("sistema")
    const [prioridade, setPrioridade] = useState<Prioridade>("normal")
    const [mensagem, setMensagem] = useState("Notificação de teste da LexIA")
    const [link, setLink] = useState("")
    const [enviarEmail, setEnviarEmail] = useState(false)
    const [busy, setBusy] = useState(false)
    const [emailTo, setEmailTo] = useState("")
    const [emailBusy, setEmailBusy] = useState(false)
    const [emailRes, setEmailRes] = useState<EmailTesteResult | null>(null)

    useEffect(() => {
      listUsers().then(setUsers).catch(() => {})
    }, [])

    const testarEmail = async () => {
      setEmailBusy(true)
      setEmailRes(null)
      try {
        setEmailRes(await enviarEmailTeste(emailTo.trim() || undefined))
      } catch (e) {
        setEmailRes({ ok: false, backend: "noop", detalhe: e instanceof Error ? e.message : "Erro" })
      } finally {
        setEmailBusy(false)
      }
    }

    const enviar = async () => {
      if (!mensagem.trim()) {
        toast("Escreva a mensagem", { tone: "neg", icon: "alertTriangle" })
        return
      }
      setBusy(true)
      try {
        await apiSend("/api/notificacoes/simular", "POST", {
          destinatario,
          modulo,
          prioridade,
          mensagem: mensagem.trim(),
          link: link.trim() || undefined,
          enviarEmail,
        })
        toast("Notificação simulada enviada")
      } catch (e) {
        toast(e instanceof Error ? e.message : "Erro", { tone: "neg", icon: "alertTriangle" })
      } finally {
        setBusy(false)
      }
    }

    return (
      <div style={{ maxWidth: 460 }}>
        <SectionSub>Dispara uma notificação REAL (sino + toast + e-mail) para testar o sistema ponta a ponta. Visível só para administradores.</SectionSub>
        <CrmField label="Destinatário">
          <select className="input" value={destinatario} onChange={(e) => setDestinatario(e.target.value)} style={{ height: 36, width: "100%" }}>
            <option value="me">Eu mesmo ({meEmail})</option>
            {users.filter((u) => u.ativo).map((u) => (
              <option key={u.id} value={u.email}>
                {u.nome} ({u.email})
              </option>
            ))}
          </select>
        </CrmField>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
          <CrmField label="Módulo">
            <select className="input" value={modulo} onChange={(e) => setModulo(e.target.value as Modulo)} style={{ height: 36, width: "100%" }}>
              {MODULOS.map((m) => (
                <option key={m} value={m}>
                  {MODULO_LABEL[m]}
                </option>
              ))}
            </select>
          </CrmField>
          <CrmField label="Prioridade">
            <select className="input" value={prioridade} onChange={(e) => setPrioridade(e.target.value as Prioridade)} style={{ height: 36, width: "100%" }}>
              <option value="baixa">Baixa</option>
              <option value="normal">Normal</option>
              <option value="alta">Alta</option>
              <option value="critica">Crítica</option>
            </select>
          </CrmField>
        </div>
        <CrmField label="Mensagem">
          <FxInput value={mensagem} onChange={(e) => setMensagem(e.target.value)} />
        </CrmField>
        <CrmField label="Link (opcional)">
          <FxInput value={link} onChange={(e) => setLink(e.target.value)} placeholder="/tarefas?tarefa=12" />
        </CrmField>
        <div style={{ display: "flex", alignItems: "center", gap: 10, margin: "4px 0 16px" }}>
          <CrmSwitch on={enviarEmail} onChange={() => setEnviarEmail((v) => !v)} />
          <span style={{ fontSize: 13, color: "var(--text)" }}>Enviar também por e-mail</span>
        </div>
        <button className="btn btn-primary" onClick={enviar} disabled={busy}>
          {busy ? "Enviando…" : "Disparar notificação"}
        </button>

        <div style={{ borderTop: "1px solid var(--border)", margin: "22px 0 16px" }} />
        <SectionSub>
          Dispara um e-mail REAL pelo backend configurado (Graph/SMTP) e mostra o erro do provedor aqui — para diagnosticar o canal de e-mail. Em branco = envia para você.
        </SectionSub>
        <CrmField label="Destinatário do teste">
          <FxInput type="email" value={emailTo} onChange={(e) => setEmailTo(e.target.value)} placeholder={`Padrão: ${meEmail}`} />
        </CrmField>
        <button className="btn btn-secondary" onClick={testarEmail} disabled={emailBusy}>
          <Icon name="mail" size={14} />
          {emailBusy ? "Enviando…" : "Enviar e-mail de teste"}
        </button>
        {emailRes && (
          <div
            style={{
              marginTop: 12,
              padding: "10px 12px",
              borderRadius: 8,
              fontSize: 12,
              lineHeight: 1.6,
              border: `1px solid ${emailRes.ok ? "rgba(46,158,91,0.25)" : "rgba(192,73,47,0.25)"}`,
              background: emailRes.ok ? "rgba(46,158,91,0.08)" : "rgba(192,73,47,0.08)",
              color: "var(--text)",
            }}
          >
            <div style={{ fontWeight: 600, color: emailRes.ok ? "var(--fin-pos,#2E9E5B)" : "var(--fin-neg,#C0492F)" }}>
              {emailRes.ok ? "E-mail enviado" : "Falha no envio"} · backend: {emailRes.backend}
            </div>
            {emailRes.ok ? (
              <div style={{ color: "var(--text-muted)" }}>Enviado para {emailRes.to}. Verifique a caixa (e o spam).</div>
            ) : (
              <div style={{ color: "var(--text-muted)", wordBreak: "break-word" }}>{emailRes.detalhe}</div>
            )}
          </div>
        )}
      </div>
    )
  }

  // ─────────────────────────── Usuários & permissões ───────────────────────────
  function UsuariosSection() {
    const [users, setUsers] = useState<UserRow[] | null>(null)
    const [err, setErr] = useState<string | null>(null)
    const [creating, setCreating] = useState(false)
    const [menu, setMenu] = useState<number | null>(null)
    const [excluir, setExcluir] = useState<UserRow | null>(null)

    const load = useCallback(async () => {
      try {
        setUsers(await listUsers())
        setErr(null)
      } catch (e) {
        setErr(e instanceof Error ? e.message : "Erro ao carregar usuários")
      }
    }, [])

    useEffect(() => { void load() }, [load])

    const mutateUser = async (id: number, body: { role?: Role; ativo?: boolean; senha?: string }, msg: string) => {
      try {
        await patchUser(id, body)
        toast(msg)
        await load()
      } catch (e) {
        toast(e instanceof Error ? e.message : "Erro", { tone: "neg", icon: "alertTriangle" })
      } finally {
        setMenu(null)
      }
    }

    const resetSenha = (u: UserRow) => {
      const senha = window.prompt(`Nova senha para ${u.nome}:`)
      if (senha) void mutateUser(u.id, { senha }, "Senha redefinida")
      else setMenu(null)
    }

    const copiarLink = async (link: string | null): Promise<boolean> => {
      if (!link) {
        toast("Defina APP_BASE_URL para gerar o link de acesso", { tone: "neg", icon: "alertTriangle" })
        return false
      }
      try {
        await navigator.clipboard.writeText(link)
      } catch {
        window.prompt("Copie o link de acesso:", link)
      }
      return true
    }

    const reenviar = async (u: UserRow) => {
      try {
        const r = await reenviarConvite(u.id)
        if (r.emailEnviado) toast(`Convite reenviado para ${u.email}`)
        else if (await copiarLink(r.conviteLink)) toast("Link de acesso copiado")
      } catch (e) {
        toast(e instanceof Error ? e.message : "Erro", { tone: "neg", icon: "alertTriangle" })
      } finally {
        setMenu(null)
      }
    }

    const removeUser = async (u: UserRow) => {
      try {
        await deleteUser(u.id)
        toast("Usuário excluído")
        setExcluir(null)
        await load()
      } catch (e) {
        toast(e instanceof Error ? e.message : "Erro", { tone: "neg", icon: "alertTriangle" })
      }
    }

    return (
      <div>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
          <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
            {users ? `${users.length} usuário${users.length === 1 ? "" : "s"}` : "Carregando…"}
          </div>
          <button className="btn btn-primary" onClick={() => setCreating(true)} style={{ height: 32, fontSize: 12 }}>
            <Icon name="userPlus" size={14} />
            Novo usuário
          </button>
        </div>

        {err && <div style={{ fontSize: 12, color: "var(--fin-neg,#C0492F)", marginBottom: 12 }}>{err}</div>}

        <div className="card" style={{ overflow: "visible" }}>
          {(users ?? []).map((u, i) => (
            <div key={u.id} style={{ position: "relative", display: "flex", alignItems: "center", gap: 12, padding: "11px 14px", borderTop: i ? "1px solid var(--border)" : "none" }}>
              <CrmAvatar name={u.nome} size={30} />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 13, fontWeight: 500, color: "var(--text)" }}>{u.nome}</div>
                <div style={{ fontSize: 12, color: "var(--text-subtle)" }}>{u.email}</div>
              </div>
              <CrmBadge tone={ROLE_TONE[u.role]}>{ROLE_LABEL[u.role]}</CrmBadge>
              {u.pendente ? (
                <CrmBadge tone="gold" dot>Convite pendente</CrmBadge>
              ) : (
                <CrmBadge tone={u.ativo ? "pos" : "neg"} dot>{u.ativo ? "Ativo" : "Inativo"}</CrmBadge>
              )}
              <button className="btn btn-ghost" style={{ width: 28, height: 28, padding: 0 }} onClick={() => setMenu(menu === u.id ? null : u.id)}>
                <Icon name="moreHorizontal" size={16} />
              </button>
              {menu === u.id && (
                <>
                  <div onClick={() => setMenu(null)} style={{ position: "fixed", inset: 0, zIndex: 40 }} />
                  <div
                    className={`card ${lexGlassStrong}`}
                    style={{
                      position: "absolute",
                      right: 12,
                      top: 44,
                      zIndex: 50,
                      width: 196,
                      padding: 6,
                      ...glassElevation("0 12px 28px rgba(2,13,37,0.16)"),
                    }}
                  >
                    <UserMenuRow label="Papel" />
                    {(["admin", "socio", "staff"] as Role[]).map((r) => (
                      <button
                        key={r}
                        onClick={() => void mutateUser(u.id, { role: r }, `Papel: ${ROLE_LABEL[r]}`)}
                        style={menuItemStyle(u.role === r)}
                      >
                        <Icon name={u.role === r ? "check" : "circleDot"} size={13} />
                        {ROLE_LABEL[r]}
                      </button>
                    ))}
                    <div style={{ borderTop: "1px solid var(--border)", margin: "5px 0" }} />
                    <button onClick={() => void mutateUser(u.id, { ativo: !u.ativo }, u.ativo ? "Usuário desativado" : "Usuário ativado")} style={menuItemStyle(false)}>
                      <Icon name={u.ativo ? "minusCircle" : "checkCircle"} size={13} />
                      {u.ativo ? "Desativar" : "Ativar"}
                    </button>
                    {u.pendente ? (
                      <button onClick={() => void reenviar(u)} style={menuItemStyle(false)}>
                        <Icon name="mail" size={13} />
                        Reenviar convite
                      </button>
                    ) : (
                      <button onClick={() => resetSenha(u)} style={menuItemStyle(false)}>
                        <Icon name="refreshCw" size={13} />
                        Redefinir senha
                      </button>
                    )}
                    <div style={{ borderTop: "1px solid var(--border)", margin: "5px 0" }} />
                    <button
                      onClick={() => { setMenu(null); setExcluir(u) }}
                      style={{ ...menuItemStyle(false), color: "var(--fin-neg,#C0492F)" }}
                    >
                      <Icon name="trash2" size={13} />
                      Excluir usuário
                    </button>
                  </div>
                </>
              )}
            </div>
          ))}
          {users && users.length === 0 && (
            <div style={{ padding: "20px 14px", fontSize: 12, color: "var(--text-subtle)" }}>Nenhum usuário.</div>
          )}
        </div>

        {creating && <NovoUsuarioModal onClose={() => setCreating(false)} onCreated={() => { setCreating(false); void load() }} />}
        {excluir && <ExcluirUsuarioModal user={excluir} onClose={() => setExcluir(null)} onConfirm={() => removeUser(excluir)} />}
      </div>
    )
  }

  function ExcluirUsuarioModal({ user, onClose, onConfirm }: { user: UserRow; onClose: () => void; onConfirm: () => void | Promise<void> }) {
    const [busy, setBusy] = useState(false)
    const go = async () => {
      setBusy(true)
      try { await onConfirm() } finally { setBusy(false) }
    }
    return (
      <div
        onMouseDown={onClose}
        className="crm-scope"
        style={{ position: "fixed", inset: 0, zIndex: 1300, display: "flex", alignItems: "center", justifyContent: "center", background: "transparent", padding: 24 }}
      >
        <div onMouseDown={(e) => e.stopPropagation()} className={`crm-pop-in ${lexGlass}`} style={{ width: 420, maxWidth: "100%", borderRadius: "var(--r-lg)", ...glassElevation("0 40px 100px rgba(2,13,37,0.42), 0 12px 32px rgba(2,13,37,0.24)") }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "18px 22px 14px", borderBottom: "1px solid var(--border)" }}>
            <div style={{ fontSize: 16, fontWeight: 500, color: "var(--text)", letterSpacing: "-0.02em" }}>Excluir usuário</div>
            <button onClick={onClose} className="btn btn-ghost" style={{ width: 30, height: 30, padding: 0, borderRadius: 8 }}>
              <Icon name="x" size={16} />
            </button>
          </div>
          <div style={{ padding: "20px 22px", fontSize: 13, color: "var(--text-muted)", lineHeight: 1.6 }}>
            Excluir <strong style={{ color: "var(--text)" }}>{user.nome}</strong> ({user.email})? Esta ação é{" "}
            <strong style={{ color: "var(--text)" }}>irreversível</strong>. Tarefas, casos, processos, prazos e eventos atribuídos a esta pessoa permanecem, mas ficam <strong style={{ color: "var(--text)" }}>sem responsável</strong>.
          </div>
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 10, padding: "14px 22px", borderTop: "1px solid var(--border)", background: "color-mix(in srgb, var(--bg-soft) 55%, transparent)" }}>
            <button className="btn btn-secondary" onClick={onClose}>Cancelar</button>
            <button className="btn btn-danger" onClick={go} disabled={busy}>{busy ? "Excluindo…" : "Excluir"}</button>
          </div>
        </div>
      </div>
    )
  }

  function NovoUsuarioModal({ onClose, onCreated }: { onClose: () => void; onCreated: () => void }) {
    const [email, setEmail] = useState("")
    const [nome, setNome] = useState("")
    const [newRole, setNewRole] = useState<Role>("staff")
    const [busy, setBusy] = useState(false)
    const [criado, setCriado] = useState<{ email: string; conviteLink: string | null; emailEnviado: boolean } | null>(null)

    const submit = async () => {
      if (!email.trim() || !nome.trim()) {
        toast("Preencha nome e e-mail", { tone: "neg", icon: "alertTriangle" })
        return
      }
      setBusy(true)
      try {
        const r = await createUser({ email: email.trim(), nome: nome.trim(), role: newRole })
        setCriado({ email: r.email, conviteLink: r.conviteLink, emailEnviado: r.emailEnviado })
        if (r.emailEnviado) toast(`Convite enviado para ${r.email}`)
      } catch (e) {
        toast(e instanceof Error ? e.message : "Erro", { tone: "neg", icon: "alertTriangle" })
      } finally {
        setBusy(false)
      }
    }

    const copiar = async () => {
      const link = criado?.conviteLink
      if (!link) {
        toast("Defina APP_BASE_URL para gerar o link de acesso", { tone: "neg", icon: "alertTriangle" })
        return
      }
      try {
        await navigator.clipboard.writeText(link)
      } catch {
        window.prompt("Copie o link de acesso:", link)
      }
      toast("Link de acesso copiado")
    }

    return (
      <div
        onMouseDown={onClose}
        className="crm-scope"
        style={{ position: "fixed", inset: 0, zIndex: 1300, display: "flex", alignItems: "center", justifyContent: "center", background: "transparent", padding: 24 }}
      >
        <div onMouseDown={(e) => e.stopPropagation()} className={`crm-pop-in ${lexGlass}`} style={{ width: 420, maxWidth: "100%", borderRadius: "var(--r-lg)", ...glassElevation("0 40px 100px rgba(2,13,37,0.42), 0 12px 32px rgba(2,13,37,0.24)") }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "18px 22px 14px", borderBottom: "1px solid var(--border)" }}>
            <div style={{ fontSize: 16, fontWeight: 500, color: "var(--text)", letterSpacing: "-0.02em" }}>Novo usuário</div>
            <button onClick={onClose} className="btn btn-ghost" style={{ width: 30, height: 30, padding: 0, borderRadius: 8 }}>
              <Icon name="x" size={16} />
            </button>
          </div>
          {criado ? (
            <div style={{ padding: "20px 22px", display: "flex", flexDirection: "column", gap: 12 }}>
              <div style={{ fontSize: 13, color: "var(--text-muted)", lineHeight: 1.6 }}>
                {criado.emailEnviado ? (
                  <>Convite enviado para <strong style={{ color: "var(--text)" }}>{criado.email}</strong>. A pessoa define a própria senha pelo link.</>
                ) : (
                  <>Usuário criado. Copie o link de acesso e envie para <strong style={{ color: "var(--text)" }}>{criado.email}</strong> — o e-mail automático não está configurado.</>
                )}
              </div>
              {criado.conviteLink && (
                <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                  <input
                    readOnly
                    value={criado.conviteLink}
                    onFocus={(e) => e.currentTarget.select()}
                    style={{ flex: 1, minWidth: 0, fontSize: 12, padding: "8px 10px", borderRadius: 8, border: "1px solid var(--border-strong)", background: "var(--bg-sunken)", color: "var(--text)", fontFamily: "var(--font-mono)" }}
                  />
                  <button className="btn btn-secondary" onClick={() => void copiar()} style={{ height: 34 }}>
                    <Icon name="copy" size={14} />
                    Copiar
                  </button>
                </div>
              )}
            </div>
          ) : (
            <div style={{ padding: "20px 22px" }}>
              <CrmField label="Nome">
                <FxInput value={nome} onChange={(e) => setNome(e.target.value)} />
              </CrmField>
              <CrmField label="E-mail">
                <FxInput type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
              </CrmField>
              <CrmField label="Papel">
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 8 }}>
                  {(["admin", "socio", "staff"] as Role[]).map((r) => {
                    const on = newRole === r
                    return (
                      <button
                        key={r}
                        onClick={() => setNewRole(r)}
                        style={{
                          padding: "8px 6px", borderRadius: 8, cursor: "pointer", fontSize: 12, fontWeight: 500, fontFamily: "var(--font-sans)",
                          border: `1.5px solid ${on ? "var(--accent)" : "var(--border-strong)"}`, background: on ? "var(--accent-soft)" : "var(--surface)",
                          color: on ? "var(--accent)" : "var(--text-muted)",
                        }}
                      >
                        {ROLE_LABEL[r]}
                      </button>
                    )
                  })}
                </div>
              </CrmField>
            </div>
          )}
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 10, padding: "14px 22px", borderTop: "1px solid var(--border)", background: "color-mix(in srgb, var(--bg-soft) 55%, transparent)" }}>
            {criado ? (
              <button className="btn btn-primary" onClick={onCreated}>Concluir</button>
            ) : (
              <>
                <button className="btn btn-secondary" onClick={onClose}>Cancelar</button>
                <button className="btn btn-primary" onClick={submit} disabled={busy}>{busy ? "Criando…" : "Criar e convidar"}</button>
              </>
            )}
          </div>
        </div>
      </div>
    )
  }

  // ─────────────────────────── Áreas do Direito ───────────────────────────
  function AreasSection() {
    const [areas, setAreas] = useState<AreaComUsoResult[] | null>(null)
    const [err, setErr] = useState<string | null>(null)
    const [editing, setEditing] = useState<AreaComUsoResult | null | "new">(null)
    const [formNome, setFormNome] = useState("")
    const [formCor, setFormCor] = useState("")
    const [saving, setSaving] = useState(false)
    const reloadStore = useAreasStore((s) => s.reload)

    const load = useCallback(async () => {
      try {
        setAreas(await listAreasComUso())
        setErr(null)
      } catch (e) {
        setErr(e instanceof Error ? e.message : "Erro ao carregar áreas")
      }
    }, [])

    useEffect(() => { void load() }, [load])

    const openNew = () => { setFormNome(""); setFormCor(""); setEditing("new") }
    const openEdit = (a: AreaComUsoResult) => { setFormNome(a.nome); setFormCor(a.cor ?? ""); setEditing(a) }
    const cancelEdit = () => setEditing(null)

    const save = async () => {
      const nome = formNome.trim()
      if (!nome) return
      setSaving(true)
      try {
        if (editing === "new") {
          await createAreaAdmin({ nome, cor: formCor || null })
        } else if (editing) {
          await patchAreaAdmin(editing.id, { nome, cor: formCor || null })
        }
        toast(editing === "new" ? "Área criada" : "Área atualizada")
        setEditing(null)
        await load()
        void reloadStore()
      } catch (e) {
        toast(e instanceof Error ? e.message : "Erro", { tone: "neg", icon: "alertTriangle" })
      } finally {
        setSaving(false)
      }
    }

    const del = async (a: AreaComUsoResult) => {
      if (!window.confirm(`Excluir área "${a.nome}"? Casos e leads existentes mantêm o vínculo.`)) return
      try {
        await deleteAreaAdmin(a.id)
        toast("Área excluída")
        await load()
        void reloadStore()
      } catch (e) {
        toast(e instanceof Error ? e.message : "Erro", { tone: "neg", icon: "alertTriangle" })
      }
    }

    const COR_PRESETS = ["#1F3A6E", "#2E7D52", "#7C3AED", "#C0392B", "#B45309", "#0E7490", "#374151"]

    return (
      <div style={{ maxWidth: 600 }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 18 }}>
          <div>
            <SectionTitle>Áreas do Direito</SectionTitle>
            <SectionSub>Taxonomia de áreas compartilhada por Casos, Modelos de tarefas, Leads e Campanhas.</SectionSub>
          </div>
          {!editing && (
            <button className="btn btn-primary" onClick={openNew} style={{ height: 32, fontSize: 12 }}>
              <Icon name="plus" size={13} />Nova área
            </button>
          )}
        </div>

        {err && <div style={{ color: "var(--crit)", fontSize: 12, marginBottom: 12 }}>{err}</div>}

        {editing && (
          <div className="card" style={{ padding: 16, marginBottom: 16, background: "var(--bg-soft)" }}>
            <div style={{ fontSize: 13, fontWeight: 500, marginBottom: 12 }}>{editing === "new" ? "Nova área" : `Editar: ${editing ? editing.nome : ""}`}</div>
            <div style={{ display: "flex", gap: 12, alignItems: "flex-end", flexWrap: "wrap" }}>
              <div style={{ flex: "2 1 180px" }}>
                <FxLabel>Nome</FxLabel>
                <FxInput value={formNome} onChange={(e) => setFormNome(e.target.value)} placeholder="Ex.: Societário & M&A" autoFocus />
              </div>
              <div style={{ flex: "1 1 120px" }}>
                <FxLabel>Cor (hex)</FxLabel>
                <FxInput value={formCor} onChange={(e) => setFormCor(e.target.value)} placeholder="#1F3A6E" maxLength={7} style={{ fontFamily: "var(--font-mono)" }} />
              </div>
            </div>
            <div style={{ display: "flex", gap: 8, marginTop: 10, flexWrap: "wrap" }}>
              {COR_PRESETS.map((c) => (
                <button key={c} onClick={() => setFormCor(c)} title={c} style={{ width: 22, height: 22, borderRadius: 6, background: c, border: formCor === c ? "2px solid var(--accent)" : "2px solid transparent", cursor: "pointer", padding: 0 }} />
              ))}
            </div>
            <div style={{ display: "flex", gap: 10, marginTop: 14 }}>
              <button className="btn btn-ghost" onClick={cancelEdit} disabled={saving} style={{ height: 30, fontSize: 12 }}>Cancelar</button>
              <button className="btn btn-primary" onClick={save} disabled={saving || !formNome.trim()} style={{ height: 30, fontSize: 12 }}>{saving ? "Salvando…" : "Salvar"}</button>
            </div>
          </div>
        )}

        {!areas ? (
          <div style={{ textAlign: "center", padding: "32px 0", color: "var(--text-subtle)", fontSize: 13 }}>Carregando…</div>
        ) : areas.length === 0 ? (
          <div style={{ textAlign: "center", padding: "32px 0", color: "var(--text-subtle)", fontSize: 13 }}>Nenhuma área cadastrada. Crie a primeira.</div>
        ) : (
          <div className="card" style={{ overflow: "hidden" }}>
            {areas.map((a, i) => (
              <div key={a.id} style={{ display: "flex", alignItems: "center", gap: 12, padding: "11px 16px", borderTop: i ? "1px solid var(--border)" : "none" }}>
                <span style={{ width: 10, height: 10, borderRadius: "50%", background: a.cor ?? "var(--text-muted)", flexShrink: 0 }} />
                <span style={{ flex: 1, minWidth: 0 }}>
                  <span style={{ fontSize: 13, fontWeight: 500, color: "var(--text)" }}>{a.nome}</span>
                  <span style={{ fontSize: 11, color: "var(--text-muted)", marginLeft: 8, fontFamily: "var(--font-mono)" }}>{a.chave}</span>
                </span>
                <div style={{ display: "flex", gap: 14, fontSize: 11, color: "var(--text-subtle)" }}>
                  {a.casos > 0 && <span title="Casos">{a.casos}c</span>}
                  {a.leads > 0 && <span title="Leads">{a.leads}l</span>}
                  {a.campanhas > 0 && <span title="Campanhas">{a.campanhas}cam</span>}
                  {a.casos + a.leads + a.campanhas === 0 && <span>sem uso</span>}
                </div>
                {!a.ativo && <CrmBadge tone="neutral">Inativo</CrmBadge>}
                <button className="btn btn-ghost" onClick={() => openEdit(a)} style={{ height: 28, fontSize: 12, padding: "0 10px" }}><Icon name="edit" size={13} /></button>
                <button className="btn btn-ghost" onClick={() => del(a)} style={{ height: 28, fontSize: 12, padding: "0 10px", color: "var(--crit)" }}><Icon name="trash" size={13} /></button>
              </div>
            ))}
          </div>
        )}
      </div>
    )
  }

  // ─────────────────────────── Pipeline comercial (etapas + motivos de perda) ───────────────────────────
  function PipelineSection() {
    const [stages, setStages] = useState<PipelineStage[] | null>(null)
    const [motivos, setMotivos] = useState<MotivoPerda[] | null>(null)
    const [savingStages, setSavingStages] = useState(false)
    const [savingMotivos, setSavingMotivos] = useState(false)
    const reloadStore = usePipelineStore((s) => s.reload)

    useEffect(() => {
      let alive = true
      getPipelineConfig()
        .then((c) => { if (alive) setStages([...c.stages].sort((a, b) => a.ordem - b.ordem)) })
        .catch(() => { if (alive) setStages([]) })
      getMotivosConfig()
        .then((c) => { if (alive) setMotivos(c.motivos) })
        .catch(() => { if (alive) setMotivos([]) })
      return () => { alive = false }
    }, [])

    const slugify = (nome: string, taken: Set<string>): string => {
      const base = nome
        .normalize("NFD").replace(/[̀-ͯ]/g, "")
        .toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "")
      let key = base || `etapa_${Date.now()}`
      if (key === "ganho" || key === "perdido") key = `${key}_2`
      while (taken.has(key)) key = `${key}_2`
      return key
    }

    const addStage = () => {
      if (!stages) return
      const nome = window.prompt("Nome da nova etapa")?.trim()
      if (!nome) return
      const key = slugify(nome, new Set(stages.map((s) => s.key)))
      setStages([...stages, { key, nome, cor: "#7C8AA5", ordem: stages.length }])
    }
    const renameStage = (i: number, nome: string) => setStages((s) => s?.map((x, idx) => (idx === i ? { ...x, nome } : x)) ?? s)
    const recolorStage = (i: number, cor: string) => setStages((s) => s?.map((x, idx) => (idx === i ? { ...x, cor } : x)) ?? s)
    const reprobStage = (i: number, v: string) => {
      const n = v === "" ? null : Math.max(0, Math.min(100, Math.round(Number(v) || 0)))
      setStages((s) => s?.map((x, idx) => (idx === i ? { ...x, probabilidade: n } : x)) ?? s)
    }
    const moveStage = (i: number, dir: -1 | 1) => setStages((s) => {
      if (!s) return s
      const j = i + dir
      if (j < 0 || j >= s.length) return s
      const next = [...s]
      ;[next[i], next[j]] = [next[j], next[i]]
      return next.map((x, idx) => ({ ...x, ordem: idx }))
    })
    const removeStage = (i: number) => {
      if (!stages) return
      if (!window.confirm(`Remover a etapa "${stages[i].nome}"? Oportunidades que já estão nela mantêm a chave (não desaparecem), só some da lista de opções.`)) return
      setStages(stages.filter((_, idx) => idx !== i).map((x, idx) => ({ ...x, ordem: idx })))
    }
    const saveStages = async () => {
      if (!stages) return
      setSavingStages(true)
      try {
        await putPipelineConfig({ stages: stages.map((s, idx) => ({ ...s, ordem: idx })) })
        toast("Pipeline salvo")
        void reloadStore()
      } catch (e) {
        toast(e instanceof Error ? e.message : "Erro", { tone: "neg", icon: "alertTriangle" })
      } finally {
        setSavingStages(false)
      }
    }

    const addMotivo = () => {
      if (!motivos) return
      const nome = window.prompt("Nome do novo motivo")?.trim()
      if (!nome) return
      const key = slugify(nome, new Set(motivos.map((m) => m.key)))
      setMotivos([...motivos, { key, nome }])
    }
    const renameMotivo = (i: number, nome: string) => setMotivos((m) => m?.map((x, idx) => (idx === i ? { ...x, nome } : x)) ?? m)
    const removeMotivo = (i: number) => {
      if (!motivos) return
      setMotivos(motivos.filter((_, idx) => idx !== i))
    }
    const saveMotivos = async () => {
      if (!motivos) return
      setSavingMotivos(true)
      try {
        await putMotivosConfig({ motivos })
        toast("Motivos de perda salvos")
        void reloadStore()
      } catch (e) {
        toast(e instanceof Error ? e.message : "Erro", { tone: "neg", icon: "alertTriangle" })
      } finally {
        setSavingMotivos(false)
      }
    }

    if (!stages || !motivos) return <div style={{ fontSize: 12, color: "var(--text-subtle)" }}>Carregando…</div>

    return (
      <div style={{ maxWidth: 600 }}>
        <SectionTitle>Pipeline comercial</SectionTitle>
        <SectionSub>Etapas abertas do funil de oportunidades — renomeie, reordene, adicione ou remova. A % é a probabilidade de fechamento da etapa (pondera o forecast do funil). “Ganho” e “Perdido” são fixas (carregam honorário/notificação).</SectionSub>
        <div className="card" style={{ overflow: "hidden", marginBottom: 10 }}>
          {stages.map((s, i) => (
            <div key={s.key} style={{ display: "flex", alignItems: "center", gap: 8, padding: "9px 14px", borderTop: i ? "1px solid var(--border)" : "none" }}>
              <input type="color" value={/^#[0-9a-fA-F]{6}$/.test(s.cor ?? "") ? (s.cor as string) : "#7C8AA5"} onChange={(e) => recolorStage(i, e.target.value)} style={{ width: 22, height: 22, padding: 0, border: "none", background: "none", cursor: "pointer", flexShrink: 0 }} />
              <input className="input" value={s.nome} onChange={(e) => renameStage(i, e.target.value)} style={{ height: 30, fontSize: 13, flex: 1 }} />
              <span style={{ fontSize: 11, color: "var(--text-subtle)", fontFamily: "var(--font-mono)", flexShrink: 0 }}>{s.key}</span>
              <div style={{ display: "inline-flex", alignItems: "center", gap: 3, flexShrink: 0 }} title="Probabilidade de fechamento (pondera o forecast)">
                <input className="input" type="number" min={0} max={100} value={s.probabilidade ?? ""} onChange={(e) => reprobStage(i, e.target.value)} placeholder="0" style={{ height: 30, width: 52, fontSize: 12, textAlign: "right", padding: "0 6px" }} />
                <span style={{ fontSize: 11, color: "var(--text-subtle)" }}>%</span>
              </div>
              <button className="btn btn-ghost" onClick={() => moveStage(i, -1)} disabled={i === 0} style={{ height: 26, width: 26, padding: 0, flexShrink: 0 }}><Icon name="chevronUp" size={13} /></button>
              <button className="btn btn-ghost" onClick={() => moveStage(i, 1)} disabled={i === stages.length - 1} style={{ height: 26, width: 26, padding: 0, flexShrink: 0 }}><Icon name="chevronDown" size={13} /></button>
              <button className="btn btn-ghost" onClick={() => removeStage(i)} style={{ height: 26, width: 26, padding: 0, flexShrink: 0, color: "var(--crit)" }}><Icon name="x" size={13} /></button>
            </div>
          ))}
          <div style={{ padding: "8px 14px", borderTop: stages.length ? "1px solid var(--border)" : "none" }}>
            <button className="btn btn-ghost" onClick={addStage} style={{ height: 28, fontSize: 12 }}><Icon name="plus" size={13} />Nova etapa</button>
          </div>
        </div>
        <div style={{ display: "flex", gap: 16, fontSize: 11.5, color: "var(--text-subtle)", marginBottom: 16 }}>
          <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}><span style={{ width: 8, height: 8, borderRadius: "50%", background: "#2E9E5B", display: "inline-block" }} />Ganho (fixa)</span>
          <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}><span style={{ width: 8, height: 8, borderRadius: "50%", background: "#C0492F", display: "inline-block" }} />Perdido (fixa)</span>
        </div>
        <button className="btn btn-primary" onClick={saveStages} disabled={savingStages} style={{ marginBottom: 28 }}>{savingStages ? "Salvando…" : "Salvar pipeline"}</button>

        <SectionTitle>Motivos de perda</SectionTitle>
        <SectionSub>Taxonomia estruturada mostrada ao marcar uma oportunidade como perdida.</SectionSub>
        <div className="card" style={{ overflow: "hidden", marginBottom: 10 }}>
          {motivos.map((m, i) => (
            <div key={m.key} style={{ display: "flex", alignItems: "center", gap: 8, padding: "9px 14px", borderTop: i ? "1px solid var(--border)" : "none" }}>
              <input className="input" value={m.nome} onChange={(e) => renameMotivo(i, e.target.value)} style={{ height: 30, fontSize: 13, flex: 1 }} />
              <button className="btn btn-ghost" onClick={() => removeMotivo(i)} style={{ height: 26, width: 26, padding: 0, flexShrink: 0, color: "var(--crit)" }}><Icon name="x" size={13} /></button>
            </div>
          ))}
          <div style={{ padding: "8px 14px", borderTop: motivos.length ? "1px solid var(--border)" : "none" }}>
            <button className="btn btn-ghost" onClick={addMotivo} style={{ height: 28, fontSize: 12 }}><Icon name="plus" size={13} />Novo motivo</button>
          </div>
        </div>
        <button className="btn btn-primary" onClick={saveMotivos} disabled={savingMotivos}>{savingMotivos ? "Salvando…" : "Salvar motivos"}</button>
      </div>
    )
  }

  // ─────────────────────────── Score de leads (Fit/Engajamento + Follow-up) ───────────────────────────
  const CANAL_TOQUE_LABEL: Record<CanalToque, string> = { ligacao: "Ligação", whatsapp: "WhatsApp", email: "E-mail", reuniao: "Reunião", outro: "Outro" }
  const CANAIS_TOQUE_ALL: CanalToque[] = ["ligacao", "whatsapp", "email", "reuniao", "outro"]
  const CRITERIO_KEY_LABEL: Record<string, string> = {
    potencialFinanceiro: "Potencial financeiro",
    urgenciaNivel: "Urgência / prazo legal",
    poderDecisao: "Poder de decisão",
    jurisdicao: "Jurisdição",
    viabilidade: "Viabilidade do caso",
  }
  const SINAIS_RESERVADOS = new Set(["sem_resposta", "fria", "positiva"])

  function slugifyKey(nome: string, taken: Set<string>): string {
    const base = nome.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "")
    let key = base || `item_${Date.now()}`
    while (taken.has(key)) key = `${key}_2`
    return key
  }

  function OpcaoRow({ o, onLabel, onPontos, onRemove }: { o: OpcaoScore; onLabel: (v: string) => void; onPontos: (v: string) => void; onRemove?: () => void }) {
    return (
      <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "7px 14px" }}>
        <input className="input" value={o.label} onChange={(e) => onLabel(e.target.value)} style={{ height: 28, fontSize: 12.5, flex: 1 }} />
        <span style={{ fontSize: 10.5, color: "var(--text-subtle)", fontFamily: "var(--font-mono)", flexShrink: 0 }}>{o.key}</span>
        <input className="input" type="number" value={o.pontos} onChange={(e) => onPontos(e.target.value)} style={{ height: 28, width: 60, fontSize: 12, textAlign: "right", flexShrink: 0 }} />
        {onRemove ? (
          <button className="btn btn-ghost" onClick={onRemove} style={{ height: 24, width: 24, padding: 0, flexShrink: 0, color: "var(--crit)" }}><Icon name="x" size={12} /></button>
        ) : (
          <span style={{ width: 24, flexShrink: 0 }} />
        )}
      </div>
    )
  }

  function ScoreSection() {
    const [scoring, setScoring] = useState<ScoringConfig | null>(null)
    const [followup, setFollowup] = useState<FollowupConfig | null>(null)
    const [savingScoring, setSavingScoring] = useState(false)
    const [savingFollowup, setSavingFollowup] = useState(false)
    const storedAreas = useAreasStore((s) => s.areas)
    const areaOpts = useMemo(() => toAreaOptions(storedAreas), [storedAreas])
    const reloadScoring = useScoringStore((s) => s.reload)

    useEffect(() => {
      let alive = true
      getScoringConfig().then((c) => { if (alive) setScoring(c) }).catch(() => {})
      getFollowupConfig().then((c) => { if (alive) setFollowup(c) }).catch(() => {})
      return () => { alive = false }
    }, [])

    if (!scoring || !followup) return <div style={{ fontSize: 12, color: "var(--text-subtle)" }}>Carregando…</div>

    const patchCriterio = (key: string, opcoes: OpcaoScore[]) =>
      setScoring((s) => (s ? { ...s, criterios: s.criterios.map((c) => (c.key === key ? { ...c, opcoes } : c)) } : s))
    const addOpcao = (crit: CriterioFit) => {
      const nome = window.prompt(`Nova opção para "${crit.label}"`)?.trim()
      if (!nome) return
      const key = slugifyKey(nome, new Set(crit.opcoes.map((o) => o.key)))
      patchCriterio(crit.key, [...crit.opcoes, { key, label: nome, pontos: 0 }])
    }

    const saveScoring = async () => {
      if (!scoring) return
      setSavingScoring(true)
      try {
        await putScoringConfig(scoring)
        toast("Score de leads salvo")
        void reloadScoring()
      } catch (e) {
        toast(e instanceof Error ? e.message : "Erro", { tone: "neg", icon: "alertTriangle" })
      } finally {
        setSavingScoring(false)
      }
    }

    const fitMax =
      scoring.areaJuridica.pontosPrincipal +
      Math.max(0, ...scoring.origem.map((o) => o.pontos)) +
      scoring.criterios.reduce((a, c) => a + Math.max(0, ...c.opcoes.map((o) => o.pontos)), 0)

    const addCadenciaStep = () => {
      if (!followup) return
      setFollowup({ ...followup, cadencia: [...followup.cadencia, { dia: 0, canais: ["email"], objetivo: "" }] })
    }
    const patchCadenciaStep = (i: number, patch: Partial<ToqueCadencia>) =>
      setFollowup((f) => (f ? { ...f, cadencia: f.cadencia.map((c, idx) => (idx === i ? { ...c, ...patch } : c)) } : f))
    const toggleCanal = (i: number, canal: CanalToque) => {
      if (!followup) return
      const passo = followup.cadencia[i]
      const canais = passo.canais.includes(canal) ? passo.canais.filter((c) => c !== canal) : [...passo.canais, canal]
      if (canais.length === 0) return
      patchCadenciaStep(i, { canais })
    }
    const moveCadenciaStep = (i: number, dir: -1 | 1) => setFollowup((f) => {
      if (!f) return f
      const j = i + dir
      if (j < 0 || j >= f.cadencia.length) return f
      const next = [...f.cadencia]
      ;[next[i], next[j]] = [next[j], next[i]]
      return { ...f, cadencia: next }
    })
    const removeCadenciaStep = (i: number) => setFollowup((f) => (f ? { ...f, cadencia: f.cadencia.filter((_, idx) => idx !== i) } : f))

    const somaPesos = followup.prioridade.pesoFit + followup.prioridade.pesoEng + followup.prioridade.pesoUrg
    const saveFollowup = async () => {
      if (!followup) return
      setSavingFollowup(true)
      try {
        await putFollowupConfig(followup)
        toast("Follow-up salvo")
        void reloadScoring()
      } catch (e) {
        toast(e instanceof Error ? e.message : "Erro", { tone: "neg", icon: "alertTriangle" })
      } finally {
        setSavingFollowup(false)
      }
    }

    return (
      <div style={{ maxWidth: 640 }}>
        <SectionTitle>Score de leads — Fit (perfil)</SectionTitle>
        <SectionSub>
          Pontos somados a partir do perfil do lead — define se ele é qualificado (limiar abaixo). Máximo possível hoje: <strong style={{ color: fitMax === 100 ? "var(--fin-pos,#2E9E5B)" : "var(--accent)" }}>{fitMax}/100</strong>.
        </SectionSub>

        <div className="card" style={{ overflow: "hidden", marginBottom: 12, padding: "12px 14px" }}>
          <div style={{ fontSize: 12, fontWeight: 500, marginBottom: 8 }}>Área jurídica</div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12, marginBottom: 10 }}>
            <div>
              <div style={{ fontSize: 11, color: "var(--text-subtle)", marginBottom: 4 }}>Áreas principais ({scoring.areaJuridica.pontosPrincipal} pts)</div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                {areaOpts.map((a) => {
                  const on = scoring.areaJuridica.principais.includes(a.id)
                  return (
                    <button key={a.id} className={on ? "btn btn-primary" : "btn btn-ghost"} style={{ height: 24, fontSize: 11, padding: "0 8px" }}
                      onClick={() => setScoring((s) => s && ({ ...s, areaJuridica: { ...s.areaJuridica, principais: on ? s.areaJuridica.principais.filter((k) => k !== a.id) : [...s.areaJuridica.principais, a.id], secundarias: s.areaJuridica.secundarias.filter((k) => k !== a.id) } }))}
                    >{a.label}</button>
                  )
                })}
              </div>
            </div>
            <div>
              <div style={{ fontSize: 11, color: "var(--text-subtle)", marginBottom: 4 }}>Áreas secundárias ({scoring.areaJuridica.pontosSecundaria} pts)</div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                {areaOpts.map((a) => {
                  const on = scoring.areaJuridica.secundarias.includes(a.id)
                  return (
                    <button key={a.id} className={on ? "btn btn-primary" : "btn btn-ghost"} style={{ height: 24, fontSize: 11, padding: "0 8px" }}
                      onClick={() => setScoring((s) => s && ({ ...s, areaJuridica: { ...s.areaJuridica, secundarias: on ? s.areaJuridica.secundarias.filter((k) => k !== a.id) : [...s.areaJuridica.secundarias, a.id], principais: s.areaJuridica.principais.filter((k) => k !== a.id) } }))}
                    >{a.label}</button>
                  )
                })}
              </div>
            </div>
          </div>
          <div style={{ display: "flex", gap: 14, fontSize: 11.5, color: "var(--text-subtle)" }}>
            {(["pontosPrincipal", "pontosSecundaria", "pontosFora"] as const).map((k) => (
              <label key={k} style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                {k === "pontosPrincipal" ? "Principal" : k === "pontosSecundaria" ? "Secundária" : "Fora"}
                <input className="input" type="number" value={scoring.areaJuridica[k]} onChange={(e) => setScoring((s) => s && ({ ...s, areaJuridica: { ...s.areaJuridica, [k]: Math.max(0, Number(e.target.value) || 0) } }))} style={{ height: 26, width: 52, fontSize: 12 }} />
              </label>
            ))}
          </div>
        </div>

        <div className="card" style={{ overflow: "hidden", marginBottom: 12 }}>
          <div style={{ fontSize: 12, fontWeight: 500, padding: "10px 14px 4px" }}>Origem do lead</div>
          {scoring.origem.map((o, i) => (
            <OpcaoRow key={o.key} o={o}
              onLabel={(v) => setScoring((s) => s && ({ ...s, origem: s.origem.map((x, idx) => (idx === i ? { ...x, label: v } : x)) }))}
              onPontos={(v) => setScoring((s) => s && ({ ...s, origem: s.origem.map((x, idx) => (idx === i ? { ...x, pontos: Number(v) || 0 } : x)) }))}
            />
          ))}
        </div>

        {scoring.criterios.map((crit) => (
          <div key={crit.key} className="card" style={{ overflow: "hidden", marginBottom: 12 }}>
            <div style={{ fontSize: 12, fontWeight: 500, padding: "10px 14px 4px" }}>{CRITERIO_KEY_LABEL[crit.key] ?? crit.label}</div>
            {crit.opcoes.map((o, i) => (
              <OpcaoRow key={o.key} o={o}
                onLabel={(v) => patchCriterio(crit.key, crit.opcoes.map((x, idx) => (idx === i ? { ...x, label: v } : x)))}
                onPontos={(v) => patchCriterio(crit.key, crit.opcoes.map((x, idx) => (idx === i ? { ...x, pontos: Number(v) || 0 } : x)))}
                onRemove={crit.opcoes.length > 1 ? () => patchCriterio(crit.key, crit.opcoes.filter((_, idx) => idx !== i)) : undefined}
              />
            ))}
            <div style={{ padding: "6px 14px", borderTop: "1px solid var(--border)" }}>
              <button className="btn btn-ghost" onClick={() => addOpcao(crit)} style={{ height: 26, fontSize: 11.5 }}><Icon name="plus" size={12} />Nova opção</button>
            </div>
          </div>
        ))}

        <SectionTitle style={{ marginTop: 8 }}>Score de leads — Engajamento (sinais)</SectionTitle>
        <SectionSub>Pontos acumulados a cada evento registrado na timeline do lead (clampado 0–100). Os 3 marcados “automático” vêm da classificação do toque, nunca marcados à mão.</SectionSub>
        <div className="card" style={{ overflow: "hidden", marginBottom: 16 }}>
          {scoring.sinais.map((o, i) => (
            <div key={o.key} style={{ display: "flex", alignItems: "center", gap: 8, padding: "7px 14px", borderTop: i ? "1px solid var(--border)" : "none" }}>
              <input className="input" value={o.label} onChange={(e) => setScoring((s) => s && ({ ...s, sinais: s.sinais.map((x, idx) => (idx === i ? { ...x, label: e.target.value } : x)) }))} style={{ height: 28, fontSize: 12.5, flex: 1 }} />
              {SINAIS_RESERVADOS.has(o.key) && <CrmBadge tone="gold">automático</CrmBadge>}
              <span style={{ fontSize: 10.5, color: "var(--text-subtle)", fontFamily: "var(--font-mono)", flexShrink: 0 }}>{o.key}</span>
              <input className="input" type="number" value={o.pontos} onChange={(e) => setScoring((s) => s && ({ ...s, sinais: s.sinais.map((x, idx) => (idx === i ? { ...x, pontos: Number(e.target.value) || 0 } : x)) }))} style={{ height: 28, width: 60, fontSize: 12, textAlign: "right", flexShrink: 0 }} />
              {!SINAIS_RESERVADOS.has(o.key) ? (
                <button className="btn btn-ghost" onClick={() => setScoring((s) => s && ({ ...s, sinais: s.sinais.filter((_, idx) => idx !== i) }))} style={{ height: 24, width: 24, padding: 0, flexShrink: 0, color: "var(--crit)" }}><Icon name="x" size={12} /></button>
              ) : (
                <span style={{ width: 24, flexShrink: 0 }} />
              )}
            </div>
          ))}
          <div style={{ padding: "6px 14px", borderTop: "1px solid var(--border)" }}>
            <button
              className="btn btn-ghost"
              onClick={() => {
                const nome = window.prompt("Novo sinal de engajamento")?.trim()
                if (!nome) return
                const key = slugifyKey(nome, new Set(scoring.sinais.map((s) => s.key)))
                setScoring((s) => s && ({ ...s, sinais: [...s.sinais, { key, label: nome, pontos: 0 }] }))
              }}
              style={{ height: 26, fontSize: 11.5 }}
            ><Icon name="plus" size={12} />Novo sinal</button>
          </div>
        </div>

        <SectionTitle>Limiares de qualificação</SectionTitle>
        <SectionSub>Fit ≥ limiar → lead qualificado. Engajamento ≥ limiar → lead “quente”. Juntos formam a matriz Quente/Morno/Frio/Desqualificado.</SectionSub>
        <div style={{ display: "flex", gap: 20, marginBottom: 20 }}>
          <label style={{ fontSize: 12, display: "flex", alignItems: "center", gap: 8 }}>
            Fit qualificado ≥
            <input className="input" type="number" min={0} max={100} value={scoring.limiares.fitQualificado} onChange={(e) => setScoring((s) => s && ({ ...s, limiares: { ...s.limiares, fitQualificado: Math.max(0, Math.min(100, Number(e.target.value) || 0)) } }))} style={{ height: 30, width: 64, fontSize: 12.5 }} />
          </label>
          <label style={{ fontSize: 12, display: "flex", alignItems: "center", gap: 8 }}>
            Engajamento quente ≥
            <input className="input" type="number" min={0} max={100} value={scoring.limiares.engajamentoQuente} onChange={(e) => setScoring((s) => s && ({ ...s, limiares: { ...s.limiares, engajamentoQuente: Math.max(0, Math.min(100, Number(e.target.value) || 0)) } }))} style={{ height: 30, width: 64, fontSize: 12.5 }} />
          </label>
        </div>
        <button className="btn btn-primary" onClick={saveScoring} disabled={savingScoring} style={{ marginBottom: 32 }}>{savingScoring ? "Salvando…" : "Salvar score"}</button>

        <SectionTitle>Follow-up — cadência progressiva</SectionTitle>
        <SectionSub>Toques sugeridos automaticamente a partir da entrada do lead. Dia = quantos dias após a entrada (ou o toque anterior, ao registrar).</SectionSub>
        <div className="card" style={{ overflow: "hidden", marginBottom: 12 }}>
          {followup.cadencia.map((c, i) => (
            <div key={i} style={{ display: "flex", alignItems: "center", gap: 8, padding: "9px 14px", borderTop: i ? "1px solid var(--border)" : "none", flexWrap: "wrap" }}>
              <span style={{ fontSize: 11, color: "var(--text-subtle)", width: 20, flexShrink: 0 }}>#{i + 1}</span>
              <label style={{ display: "inline-flex", alignItems: "center", gap: 4, fontSize: 11.5, flexShrink: 0 }}>
                Dia
                <input className="input" type="number" min={0} value={c.dia} onChange={(e) => patchCadenciaStep(i, { dia: Math.max(0, Number(e.target.value) || 0) })} style={{ height: 26, width: 48, fontSize: 12 }} />
              </label>
              <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                {CANAIS_TOQUE_ALL.map((canal) => (
                  <button key={canal} className={c.canais.includes(canal) ? "btn btn-primary" : "btn btn-ghost"} style={{ height: 24, fontSize: 10.5, padding: "0 7px" }} onClick={() => toggleCanal(i, canal)}>{CANAL_TOQUE_LABEL[canal]}</button>
                ))}
              </div>
              <input className="input" value={c.objetivo ?? ""} onChange={(e) => patchCadenciaStep(i, { objetivo: e.target.value })} placeholder="Objetivo do toque" style={{ height: 26, fontSize: 12, flex: 1, minWidth: 140 }} />
              <button className="btn btn-ghost" onClick={() => moveCadenciaStep(i, -1)} disabled={i === 0} style={{ height: 24, width: 24, padding: 0, flexShrink: 0 }}><Icon name="chevronUp" size={12} /></button>
              <button className="btn btn-ghost" onClick={() => moveCadenciaStep(i, 1)} disabled={i === followup.cadencia.length - 1} style={{ height: 24, width: 24, padding: 0, flexShrink: 0 }}><Icon name="chevronDown" size={12} /></button>
              <button className="btn btn-ghost" onClick={() => removeCadenciaStep(i)} style={{ height: 24, width: 24, padding: 0, flexShrink: 0, color: "var(--crit)" }}><Icon name="x" size={12} /></button>
            </div>
          ))}
          <div style={{ padding: "8px 14px", borderTop: followup.cadencia.length ? "1px solid var(--border)" : "none" }}>
            <button className="btn btn-ghost" onClick={addCadenciaStep} style={{ height: 28, fontSize: 12 }}><Icon name="plus" size={13} />Novo toque</button>
          </div>
        </div>

        <SectionTitle>Follow-up — prioridade e regras de perda</SectionTitle>
        <SectionSub>
          Prioridade = Fit×peso + Engajamento×peso + Urgência×peso (pesos devem somar 100 — soma atual: <strong style={{ color: somaPesos === 100 ? "var(--fin-pos,#2E9E5B)" : "var(--crit)" }}>{somaPesos}</strong>).
        </SectionSub>
        <div style={{ display: "flex", gap: 14, marginBottom: 14, flexWrap: "wrap" }}>
          {(["pesoFit", "pesoEng", "pesoUrg"] as const).map((k) => (
            <label key={k} style={{ fontSize: 12, display: "flex", alignItems: "center", gap: 6 }}>
              {k === "pesoFit" ? "Peso Fit" : k === "pesoEng" ? "Peso Engajamento" : "Peso Urgência"}
              <input className="input" type="number" min={0} max={100} value={followup.prioridade[k]} onChange={(e) => setFollowup((f) => f && ({ ...f, prioridade: { ...f.prioridade, [k]: Math.max(0, Math.min(100, Number(e.target.value) || 0)) } }))} style={{ height: 28, width: 56, fontSize: 12 }} />
            </label>
          ))}
          <label style={{ fontSize: 12, display: "flex", alignItems: "center", gap: 6 }}>
            Horizonte da urgência (dias)
            <input className="input" type="number" min={1} max={30} value={followup.urgenciaHorizonteDias} onChange={(e) => setFollowup((f) => f && ({ ...f, urgenciaHorizonteDias: Math.max(1, Number(e.target.value) || 1) }))} style={{ height: 28, width: 56, fontSize: 12 }} />
          </label>
        </div>
        <div style={{ display: "flex", gap: 14, marginBottom: 20, flexWrap: "wrap" }}>
          <label style={{ fontSize: 12, display: "flex", alignItems: "center", gap: 6 }}>
            &quot;Sem resposta&quot; consecutivas → Perdido
            <input className="input" type="number" min={1} value={followup.regrasPerda.semRespostaConsecutivas} onChange={(e) => setFollowup((f) => f && ({ ...f, regrasPerda: { ...f.regrasPerda, semRespostaConsecutivas: Math.max(1, Number(e.target.value) || 1) } }))} style={{ height: 28, width: 56, fontSize: 12 }} />
          </label>
          <label style={{ fontSize: 12, display: "flex", alignItems: "center", gap: 6 }}>
            &quot;Frias&quot; acumuladas → Perdido
            <input className="input" type="number" min={1} value={followup.regrasPerda.friasAcumuladas} onChange={(e) => setFollowup((f) => f && ({ ...f, regrasPerda: { ...f.regrasPerda, friasAcumuladas: Math.max(1, Number(e.target.value) || 1) } }))} style={{ height: 28, width: 56, fontSize: 12 }} />
          </label>
        </div>
        <button className="btn btn-primary" onClick={saveFollowup} disabled={savingFollowup || somaPesos !== 100}>{savingFollowup ? "Salvando…" : "Salvar follow-up"}</button>
      </div>
    )
  }

  // ─────────────────────────── Captação & conversões (Google Ads offline) ───────────────────────────
  const EVENTOS_CANONICOS = [
    { key: "formulario_enviado", label: "Formulário enviado" },
    { key: "lead_qualificado", label: "Lead qualificado" },
    { key: "reuniao_realizada", label: "Reunião realizada" },
    { key: "contrato_assinado", label: "Contrato assinado" },
  ] as const
  const ATIVIDADE_TIPOS = ["ligacao", "email", "reuniao", "whatsapp", "nota", "outro"]
  const ATIVIDADE_RESULTADOS = [
    { key: "sem_resposta", label: "Sem resposta" },
    { key: "fria", label: "Fria" },
    { key: "positiva", label: "Positiva" },
  ]

  function CaptacaoSection() {
    const [funil, setFunil] = useState<FunilConfig | null>(null)
    const [valores, setValores] = useState<ValoresConfig | null>(null)
    const [stages, setStages] = useState<PipelineStage[]>([])
    const [feedConfigurado, setFeedConfigurado] = useState<boolean | null>(null)
    const [savingFunil, setSavingFunil] = useState(false)
    const [savingValores, setSavingValores] = useState(false)
    const [previewLeadId, setPreviewLeadId] = useState("")
    const [previewEvento, setPreviewEvento] = useState<(typeof EVENTOS_CANONICOS)[number]["key"]>("lead_qualificado")
    const [previewResultado, setPreviewResultado] = useState<{ cents: number; motivo: string } | null>(null)
    const [previewLoading, setPreviewLoading] = useState(false)
    const [valorEvento, setValorEvento] = useState<(typeof EVENTOS_CANONICOS)[number]["key"]>("lead_qualificado")

    useEffect(() => {
      let alive = true
      Promise.all([getCaptacaoFunilConfig(), getCaptacaoValoresConfig(), getPipelineConfig(), getFeedStatus()])
        .then(([f, v, p, fs]) => { if (alive) { setFunil(f); setValores(v); setStages(p.stages); setFeedConfigurado(fs.configurado) } })
        .catch((e) => { if (alive) toast(e instanceof Error ? e.message : "Erro", { tone: "neg", icon: "alertTriangle" }) })
      return () => { alive = false }
    }, [])

    if (!funil || !valores) return <div style={{ fontSize: 12, color: "var(--text-subtle)" }}>Carregando…</div>

    const feedBase = typeof window !== "undefined" ? window.location.origin : ""

    const saveFunil = async () => {
      setSavingFunil(true)
      try {
        await putCaptacaoFunilConfig(funil)
        toast("Mapeamento do funil salvo")
      } catch (e) {
        toast(e instanceof Error ? e.message : "Erro", { tone: "neg", icon: "alertTriangle" })
      } finally {
        setSavingFunil(false)
      }
    }
    const toggleEtapaQualificada = (key: string) =>
      setFunil((f) => f && {
        ...f,
        etapasQualificado: f.etapasQualificado.includes(key)
          ? f.etapasQualificado.filter((k) => k !== key)
          : [...f.etapasQualificado, key],
      })
    const etapasValidas = new Set(stages.map((s) => s.key))
    const orfas = funil.etapasQualificado.filter((e) => !etapasValidas.has(e))

    const saveValores = async () => {
      setSavingValores(true)
      try {
        await putCaptacaoValoresConfig(valores)
        toast("Regras de valor salvas")
      } catch (e) {
        toast(e instanceof Error ? e.message : "Erro", { tone: "neg", icon: "alertTriangle" })
      } finally {
        setSavingValores(false)
      }
    }
    const regraAtual = valores.porEvento[valorEvento] ?? { modo: "fixo" as const, fixoCents: 0, porArea: {}, fitFaixas: [] }
    const patchRegra = (patch: Partial<typeof regraAtual>) =>
      setValores((v) => v && { ...v, porEvento: { ...v.porEvento, [valorEvento]: { ...regraAtual, ...patch } } })

    const doPreview = async () => {
      const id = Number(previewLeadId)
      if (!Number.isInteger(id) || id <= 0) return
      setPreviewLoading(true)
      setPreviewResultado(null)
      try {
        setPreviewResultado(await getValorPreview(id, previewEvento))
      } catch (e) {
        toast(e instanceof Error ? e.message : "Erro", { tone: "neg", icon: "alertTriangle" })
      } finally {
        setPreviewLoading(false)
      }
    }

    return (
      <div style={{ maxWidth: 640 }}>
        <SectionTitle>Feed para o Google Ads</SectionTitle>
        <SectionSub>O Google Ads LÊ estes 2 endereços por HTTPS, uma vez por dia (agendado no próprio Google Ads — nenhuma credencial do Google entra aqui). Protegidos por usuário/senha (HTTP Basic Auth) definidos em <code style={{ fontFamily: "var(--font-mono)" }}>GADS_FEED_USER</code>/<code style={{ fontFamily: "var(--font-mono)" }}>GADS_FEED_PASS</code> no .env do servidor.</SectionSub>
        <div className="card" style={{ padding: "14px", marginBottom: 10, display: "flex", flexDirection: "column", gap: 10 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12.5 }}>
            {feedConfigurado === null ? null : feedConfigurado ? (
              <span style={{ display: "inline-flex", alignItems: "center", gap: 6, color: "var(--ok)" }}><Icon name="checkCircle" size={13} />Credenciais configuradas</span>
            ) : (
              <span style={{ display: "inline-flex", alignItems: "center", gap: 6, color: "var(--warn)" }}><Icon name="alertTriangle" size={13} />GADS_FEED_USER/GADS_FEED_PASS não configuradas — os feeds respondem 404</span>
            )}
          </div>
          {(["conversions", "adjustments"] as const).map((nome) => (
            <div key={nome} style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <input readOnly value={`${feedBase}/feeds/google-ads/${nome}.csv`} onFocus={(e) => e.currentTarget.select()} className="input" style={{ flex: 1, fontFamily: "var(--font-mono)", fontSize: 11.5, height: 32 }} />
              <a className="btn btn-secondary" href={`/api/captacao/feed-preview/${nome}.csv`} target="_blank" rel="noreferrer" style={{ height: 32, fontSize: 12 }}>Ver agora</a>
            </div>
          ))}
          <div style={{ fontSize: 11.5, color: "var(--text-subtle)" }}>“Ver agora” usa sua sessão (não a senha do feed) só para conferir o conteúdo — é exatamente o que o Google recebe.</div>
        </div>

        <SectionTitle>Mapeamento do funil</SectionTitle>
        <SectionSub>Quais etapas do pipeline contam como qualificado — “Ganho” já é fixa (contrato assinado).</SectionSub>
        <div className="card" style={{ padding: "10px 14px", marginBottom: 8, display: "flex", flexWrap: "wrap", gap: 10 }}>
          {stages.map((s) => (
            <label key={s.key} style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12.5, color: "var(--text)" }}>
              <input type="checkbox" checked={funil.etapasQualificado.includes(s.key)} onChange={() => toggleEtapaQualificada(s.key)} />
              {s.nome}
            </label>
          ))}
        </div>
        {orfas.length > 0 && (
          <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12, color: "var(--warn)", padding: "8px 12px", background: "var(--warn-soft)", borderRadius: "var(--r-sm)", marginBottom: 10 }}>
            <Icon name="alertTriangle" size={13} />
            <span style={{ flex: 1 }}>{orfas.length === 1 ? "1 etapa mapeada não existe mais no pipeline" : `${orfas.length} etapas mapeadas não existem mais no pipeline`}: {orfas.join(", ")}</span>
            <button className="btn btn-ghost" onClick={() => setFunil({ ...funil, etapasQualificado: funil.etapasQualificado.filter((e) => !orfas.includes(e)) })} style={{ height: 24, fontSize: 11 }}>Remover do mapeamento</button>
          </div>
        )}
        <SectionSub>O que conta como “reunião realizada” (tipo de atividade + resultado registrado)</SectionSub>
        <div className="card" style={{ padding: "10px 14px", marginBottom: 10, display: "flex", flexDirection: "column", gap: 10 }}>
          <div>
            <div style={{ fontSize: 11.5, color: "var(--text-subtle)", marginBottom: 6 }}>Tipo de atividade</div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
              {ATIVIDADE_TIPOS.map((t) => (
                <label key={t} style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12.5 }}>
                  <input type="checkbox" checked={funil.reuniao.tipos.includes(t)} onChange={() => setFunil((f) => f && { ...f, reuniao: { ...f.reuniao, tipos: f.reuniao.tipos.includes(t) ? f.reuniao.tipos.filter((x) => x !== t) : [...f.reuniao.tipos, t] } })} />
                  {t}
                </label>
              ))}
            </div>
          </div>
          <div>
            <div style={{ fontSize: 11.5, color: "var(--text-subtle)", marginBottom: 6 }}>Resultado</div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
              {ATIVIDADE_RESULTADOS.map((r) => (
                <label key={r.key} style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12.5 }}>
                  <input type="checkbox" checked={funil.reuniao.resultados.includes(r.key)} onChange={() => setFunil((f) => f && { ...f, reuniao: { ...f.reuniao, resultados: f.reuniao.resultados.includes(r.key) ? f.reuniao.resultados.filter((x) => x !== r.key) : [...f.reuniao.resultados, r.key] } })} />
                  {r.label}
                </label>
              ))}
            </div>
          </div>
        </div>
        <button className="btn btn-primary" onClick={saveFunil} disabled={savingFunil} style={{ marginBottom: 28 }}>{savingFunil ? "Salvando…" : "Salvar mapeamento"}</button>

        <SectionTitle>Regras de valor</SectionTitle>
        <SectionSub>Valor enviado ao Google para cada evento — fixo, por faixa de Fit score, ou o valor real do contrato (só faz sentido em “Contrato assinado”).</SectionSub>
        <div style={{ marginBottom: 8 }}>
          <FxSelect
            value={valorEvento}
            onChange={(e) => setValorEvento(e.target.value as (typeof EVENTOS_CANONICOS)[number]["key"])}
            options={EVENTOS_CANONICOS.map((e) => ({ value: e.key, label: e.label }))}
          />
        </div>
        <div className="card" style={{ padding: "12px 14px", marginBottom: 10, display: "flex", flexDirection: "column", gap: 12 }}>
          <FxSegmented
            value={regraAtual.modo}
            onChange={(v) => patchRegra({ modo: v as "fixo" | "fit" | "real" })}
            options={[{ value: "fixo", label: "Fixo" }, { value: "fit", label: "Fit score" }, { value: "real", label: "Valor real" }]}
          />
          {regraAtual.modo === "fixo" && (
            <>
              <CrmField label="Valor fixo padrão (R$)">
                <FxInput type="number" min={0} step="0.01" value={((regraAtual.fixoCents ?? 0) / 100).toFixed(2)} onChange={(e) => patchRegra({ fixoCents: Math.round((Number(e.target.value) || 0) * 100) })} style={{ width: 140 }} />
              </CrmField>
              <div>
                <div style={{ fontSize: 11.5, color: "var(--text-subtle)", marginBottom: 6 }}>Override por área (opcional — tem precedência sobre o fixo)</div>
                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  {toAreaOptions(useAreasStore.getState().areas).map((a) => (
                    <div key={a.id} style={{ display: "flex", alignItems: "center", gap: 8 }}>
                      <span style={{ fontSize: 12.5, color: "var(--text)", width: 160 }}>{a.label}</span>
                      <FxInput type="number" min={0} step="0.01" value={regraAtual.porArea?.[a.id] != null ? (regraAtual.porArea[a.id] / 100).toFixed(2) : ""} placeholder="—"
                        onChange={(e) => {
                          const v = e.target.value
                          const porArea = { ...(regraAtual.porArea ?? {}) }
                          if (!v) delete porArea[a.id]
                          else porArea[a.id] = Math.round((Number(v) || 0) * 100)
                          patchRegra({ porArea })
                        }}
                        style={{ width: 120, height: 28, fontSize: 12 }}
                      />
                    </div>
                  ))}
                </div>
              </div>
            </>
          )}
          {regraAtual.modo === "fit" && (
            <div>
              <div style={{ fontSize: 11.5, color: "var(--text-subtle)", marginBottom: 6 }}>Faixas de Fit score (a maior faixa que o lead atingir vence)</div>
              {(regraAtual.fitFaixas ?? []).map((f, i) => (
                <div key={i} style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6 }}>
                  <span style={{ fontSize: 12, color: "var(--text-subtle)" }}>Fit ≥</span>
                  <input className="input" type="number" min={0} max={100} value={f.min} onChange={(e) => patchRegra({ fitFaixas: (regraAtual.fitFaixas ?? []).map((x, idx) => (idx === i ? { ...x, min: Number(e.target.value) || 0 } : x)) })} style={{ width: 60, height: 28, fontSize: 12 }} />
                  <span style={{ fontSize: 12, color: "var(--text-subtle)" }}>→ R$</span>
                  <input className="input" type="number" min={0} step="0.01" value={(f.cents / 100).toFixed(2)} onChange={(e) => patchRegra({ fitFaixas: (regraAtual.fitFaixas ?? []).map((x, idx) => (idx === i ? { ...x, cents: Math.round((Number(e.target.value) || 0) * 100) } : x)) })} style={{ width: 100, height: 28, fontSize: 12 }} />
                  <button className="btn btn-ghost" onClick={() => patchRegra({ fitFaixas: (regraAtual.fitFaixas ?? []).filter((_, idx) => idx !== i) })} style={{ height: 24, width: 24, padding: 0, color: "var(--crit)" }}><Icon name="x" size={12} /></button>
                </div>
              ))}
              <button className="btn btn-ghost" onClick={() => patchRegra({ fitFaixas: [...(regraAtual.fitFaixas ?? []), { min: 50, cents: 0 }] })} style={{ height: 26, fontSize: 12 }}><Icon name="plus" size={12} />Nova faixa</button>
            </div>
          )}
          {regraAtual.modo === "real" && (
            <div style={{ fontSize: 12, color: "var(--text-muted)" }}>Usa o valor do lançamento vinculado ao lead quando ele é convertido — sem valor vinculado, o evento sai com R$ 0.</div>
          )}
        </div>
        <button className="btn btn-primary" onClick={saveValores} disabled={savingValores} style={{ marginBottom: 28 }}>{savingValores ? "Salvando…" : "Salvar regras de valor"}</button>

        <SectionTitle>Pré-visualização</SectionTitle>
        <SectionSub>Dado um lead real (pelo ID), qual valor seria enviado e por quê.</SectionSub>
        <div className="card" style={{ padding: "12px 14px", display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <input className="input" type="number" placeholder="ID do lead" value={previewLeadId} onChange={(e) => setPreviewLeadId(e.target.value)} style={{ width: 110, height: 32 }} />
          <select className="input" value={previewEvento} onChange={(e) => setPreviewEvento(e.target.value as (typeof EVENTOS_CANONICOS)[number]["key"])} style={{ height: 32, fontSize: 12.5 }}>
            {EVENTOS_CANONICOS.map((e) => <option key={e.key} value={e.key}>{e.label}</option>)}
          </select>
          <button className="btn btn-secondary" onClick={doPreview} disabled={previewLoading || !previewLeadId} style={{ height: 32, fontSize: 12 }}>{previewLoading ? "…" : "Pré-visualizar"}</button>
          {previewResultado && (
            <span style={{ fontSize: 12.5, color: "var(--text)" }}>→ <strong>R$ {(previewResultado.cents / 100).toFixed(2)}</strong> — {previewResultado.motivo}</span>
          )}
        </div>
      </div>
    )
  }

  // ─────────────────────────── Landing pages (captação) ───────────────────────────
  function LandingPagesSection() {
    const [rows, setRows] = useState<LandingPageRow[] | null>(null)
    const [menu, setMenu] = useState<number | null>(null)
    const [editing, setEditing] = useState<LandingPageRow | null | "new">(null)
    const [snippetFor, setSnippetFor] = useState<LandingPageRow | null>(null)
    const [rotated, setRotated] = useState<{ row: LandingPageRow; chave: string } | null>(null)

    const load = useCallback(async () => {
      try { setRows(await listLandingPages()) } catch (e) { toast(e instanceof Error ? e.message : "Erro", { tone: "neg", icon: "alertTriangle" }) }
    }, [])
    useEffect(() => { void load() }, [load])

    const toggleAtivo = async (r: LandingPageRow) => {
      setMenu(null)
      try {
        if (r.ativo) await revokeLandingPage(r.id)
        else await updateLandingPage(r.id, { nome: r.nome, dominios: r.dominios, campanhaPadraoId: r.campanhaPadraoId, areaPadrao: r.areaPadrao, responsavelPadraoUserId: r.responsavelPadraoUserId, consentimentoVersao: r.consentimentoVersao, ativo: true })
        toast(r.ativo ? "Landing page revogada" : "Landing page reativada")
        await load()
      } catch (e) {
        toast(e instanceof Error ? e.message : "Erro", { tone: "neg", icon: "alertTriangle" })
      }
    }

    const rotate = async (r: LandingPageRow) => {
      setMenu(null)
      try {
        const res = await rotateLandingPageKey(r.id)
        setRotated(res)
        toast("Chave rotacionada — a antiga parou de funcionar")
        await load()
      } catch (e) {
        toast(e instanceof Error ? e.message : "Erro", { tone: "neg", icon: "alertTriangle" })
      }
    }

    return (
      <div>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
          <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
            {rows ? `${rows.length} landing page${rows.length === 1 ? "" : "s"}` : "Carregando…"}
          </div>
          <button className="btn btn-primary" onClick={() => setEditing("new")} style={{ height: 32, fontSize: 12 }}>
            <Icon name="plus" size={14} />
            Nova landing page
          </button>
        </div>

        {rows && rows.length === 0 && <CrmEmpty icon="globe" title="Nenhuma landing page" sub="Cadastre uma para gerar a chave de API e o snippet de captação." />}

        <div className="card" style={{ overflow: "visible" }}>
          {(rows ?? []).map((r, i) => (
            <div key={r.id} style={{ position: "relative", display: "flex", alignItems: "center", gap: 12, padding: "11px 14px", borderTop: i ? "1px solid var(--border)" : "none" }}>
              <Icon name="globe" size={16} style={{ color: "var(--text-muted)", flexShrink: 0 }} />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 13, fontWeight: 500, color: "var(--text)" }}>{r.nome}</div>
                <div style={{ fontSize: 12, color: "var(--text-subtle)" }}>
                  {r.dominios.join(", ")} · <span style={{ fontFamily: "var(--font-mono)" }}>{r.chavePrefixo}…</span>
                  {r.campanhaPadraoNome && <> · {r.campanhaPadraoNome}</>}
                </div>
              </div>
              <CrmBadge tone={r.ativo ? "pos" : "neg"} dot>{r.ativo ? "Ativa" : "Revogada"}</CrmBadge>
              <button className="btn btn-ghost" style={{ width: 28, height: 28, padding: 0 }} onClick={() => setMenu(menu === r.id ? null : r.id)}>
                <Icon name="moreHorizontal" size={16} />
              </button>
              {menu === r.id && (
                <>
                  <div onClick={() => setMenu(null)} style={{ position: "fixed", inset: 0, zIndex: 40 }} />
                  <div className={`card ${lexGlassStrong}`} style={{ position: "absolute", right: 12, top: 44, zIndex: 50, width: 200, padding: 6, ...glassElevation("0 12px 28px rgba(2,13,37,0.16)") }}>
                    <button onClick={() => { setMenu(null); setEditing(r) }} style={menuItemStyle(false)}>
                      <Icon name="edit" size={13} />Editar
                    </button>
                    <button onClick={() => { setMenu(null); setSnippetFor(r) }} style={menuItemStyle(false)}>
                      <Icon name="braces" size={13} />Ver snippet
                    </button>
                    <button onClick={() => void rotate(r)} style={menuItemStyle(false)}>
                      <Icon name="refreshCw" size={13} />Rotacionar chave
                    </button>
                    <div style={{ borderTop: "1px solid var(--border)", margin: "5px 0" }} />
                    <button onClick={() => void toggleAtivo(r)} style={{ ...menuItemStyle(false), color: r.ativo ? "var(--crit)" : undefined }}>
                      <Icon name={r.ativo ? "minusCircle" : "checkCircle"} size={13} />{r.ativo ? "Revogar" : "Reativar"}
                    </button>
                  </div>
                </>
              )}
            </div>
          ))}
        </div>

        {editing && <LandingPageModal edit={editing === "new" ? null : editing} onClose={() => setEditing(null)} onSaved={load} />}
        {snippetFor && <SnippetModal lp={snippetFor} onClose={() => setSnippetFor(null)} />}
        {rotated && <ChaveReveladaModal titulo="Chave rotacionada" chave={rotated.chave} onClose={() => setRotated(null)} />}
      </div>
    )
  }

  /** Card copiável de chave em claro — mostrada UMA vez só (criação ou rotação). */
  function ChaveReveladaModal({ titulo, chave, onClose }: { titulo: string; chave: string; onClose: () => void }) {
    const copiar = async () => {
      try { await navigator.clipboard.writeText(chave) } catch { window.prompt("Copie a chave:", chave) }
      toast("Chave copiada")
    }
    return (
      <div onMouseDown={onClose} className="crm-scope" style={{ position: "fixed", inset: 0, zIndex: 1300, display: "flex", alignItems: "center", justifyContent: "center", background: "transparent", padding: 24 }}>
        <div onMouseDown={(e) => e.stopPropagation()} className={`crm-pop-in ${lexGlass}`} style={{ width: 460, maxWidth: "100%", borderRadius: "var(--r-lg)", ...glassElevation("0 40px 100px rgba(2,13,37,0.42), 0 12px 32px rgba(2,13,37,0.24)") }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "18px 22px 14px", borderBottom: "1px solid var(--border)" }}>
            <div style={{ fontSize: 16, fontWeight: 500, color: "var(--text)", letterSpacing: "-0.02em" }}>{titulo}</div>
            <button onClick={onClose} className="btn btn-ghost" style={{ width: 30, height: 30, padding: 0, borderRadius: 8 }}><Icon name="x" size={16} /></button>
          </div>
          <div style={{ padding: "20px 22px", display: "flex", flexDirection: "column", gap: 12 }}>
            <div style={{ fontSize: 13, color: "var(--text-muted)", lineHeight: 1.6 }}>
              Esta chave <strong style={{ color: "var(--text)" }}>não será exibida de novo</strong>. Copie e cole no snippet da landing page agora.
            </div>
            <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
              <input readOnly value={chave} onFocus={(e) => e.currentTarget.select()} style={{ flex: 1, minWidth: 0, fontSize: 12, padding: "8px 10px", borderRadius: 8, border: "1px solid var(--border-strong)", background: "var(--bg-sunken)", color: "var(--text)", fontFamily: "var(--font-mono)" }} />
              <button className="btn btn-secondary" onClick={() => void copiar()} style={{ height: 34 }}><Icon name="copy" size={14} />Copiar</button>
            </div>
          </div>
        </div>
      </div>
    )
  }

  function LandingPageModal({ edit, onClose, onSaved }: { edit: LandingPageRow | null; onClose: () => void; onSaved: () => Promise<void> }) {
    const [nome, setNome] = useState(edit?.nome ?? "")
    const [dominios, setDominios] = useState(edit?.dominios.join("\n") ?? "")
    const [campanhaId, setCampanhaId] = useState<string | null>(edit?.campanhaPadraoId ? String(edit.campanhaPadraoId) : null)
    const [areaPadrao, setAreaPadrao] = useState<string | null>(edit?.areaPadrao ?? null)
    const [responsavelId, setResponsavelId] = useState<string | null>(edit?.responsavelPadraoUserId ? String(edit.responsavelPadraoUserId) : null)
    const [consentimentoVersao, setConsentimentoVersao] = useState(edit?.consentimentoVersao ?? "")
    const [busy, setBusy] = useState(false)
    const [criada, setCriada] = useState<{ chave: string } | null>(null)
    const [campanhas, setCampanhas] = useState<CampanhaOption[]>([])
    const [usuarios, setUsuarios] = useState<UserRow[]>([])
    const areaOpts = toAreaOptions(useAreasStore((s) => s.areas))

    useEffect(() => {
      void getCampanhaOptions().then(setCampanhas).catch(() => {})
      void listUsers().then(setUsuarios).catch(() => {})
    }, [])

    const submit = async () => {
      const doms = dominios.split(/[\n,]/).map((d) => d.trim()).filter(Boolean)
      if (!nome.trim() || !doms.length) {
        toast("Preencha nome e ao menos um domínio", { tone: "neg", icon: "alertTriangle" })
        return
      }
      setBusy(true)
      try {
        const body: LandingPageInput = {
          nome: nome.trim(),
          dominios: doms,
          campanhaPadraoId: campanhaId ? Number(campanhaId) : null,
          areaPadrao,
          responsavelPadraoUserId: responsavelId ? Number(responsavelId) : null,
          consentimentoVersao: consentimentoVersao.trim() || null,
        }
        if (edit) {
          await updateLandingPage(edit.id, body)
          toast("Landing page atualizada")
          await onSaved()
          onClose()
        } else {
          const r = await createLandingPage(body)
          setCriada({ chave: r.chave })
          toast("Landing page criada")
          await onSaved()
        }
      } catch (e) {
        toast(e instanceof Error ? e.message : "Erro", { tone: "neg", icon: "alertTriangle" })
      } finally {
        setBusy(false)
      }
    }

    if (criada) return <ChaveReveladaModal titulo="Landing page criada" chave={criada.chave} onClose={onClose} />

    return (
      <div onMouseDown={onClose} className="crm-scope" style={{ position: "fixed", inset: 0, zIndex: 1300, display: "flex", alignItems: "center", justifyContent: "center", background: "transparent", padding: 24 }}>
        <div onMouseDown={(e) => e.stopPropagation()} className={`crm-pop-in ${lexGlass}`} style={{ width: 480, maxWidth: "100%", maxHeight: "85vh", overflowY: "auto", borderRadius: "var(--r-lg)", ...glassElevation("0 40px 100px rgba(2,13,37,0.42), 0 12px 32px rgba(2,13,37,0.24)") }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "18px 22px 14px", borderBottom: "1px solid var(--border)" }}>
            <div style={{ fontSize: 16, fontWeight: 500, color: "var(--text)", letterSpacing: "-0.02em" }}>{edit ? "Editar landing page" : "Nova landing page"}</div>
            <button onClick={onClose} className="btn btn-ghost" style={{ width: 30, height: 30, padding: 0, borderRadius: 8 }}><Icon name="x" size={16} /></button>
          </div>
          <div style={{ padding: "20px 22px", display: "flex", flexDirection: "column", gap: 14 }}>
            <CrmField label="Nome"><FxInput value={nome} onChange={(e) => setNome(e.target.value)} placeholder="Ex.: Inventário" /></CrmField>
            <CrmField label="Domínios autorizados (um por linha)">
              <textarea className="textarea" value={dominios} onChange={(e) => setDominios(e.target.value)} placeholder={"inventario.ncm.adv.br\nwww.inventario.ncm.adv.br"} rows={3} style={{ fontFamily: "var(--font-mono)", fontSize: 12 }} />
            </CrmField>
            <CrmField label="Campanha padrão (opcional)">
              <Combobox
                value={campanhaId}
                onChange={setCampanhaId}
                options={campanhas.map((c) => ({ value: String(c.id), label: c.nome }))}
                placeholder="Sem campanha padrão"
              />
            </CrmField>
            <CrmField label="Área padrão (opcional)">
              <Combobox value={areaPadrao} onChange={setAreaPadrao} options={areaOpts.map((a) => ({ value: a.id, label: a.label }))} placeholder="Sem área padrão" />
            </CrmField>
            <CrmField label="Responsável padrão (opcional)">
              <Combobox value={responsavelId} onChange={setResponsavelId} options={usuarios.map((u) => ({ value: String(u.id), label: u.nome }))} placeholder="Notifica os gestores" />
            </CrmField>
            <CrmField label="Versão do texto de consentimento">
              <FxInput value={consentimentoVersao} onChange={(e) => setConsentimentoVersao(e.target.value)} placeholder="v1" />
              <div style={{ fontSize: 11, color: "var(--text-subtle)", marginTop: 4 }}>Ex.: v1 — usada na LP para versionar o texto aceito.</div>
            </CrmField>
          </div>
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 10, padding: "14px 22px", borderTop: "1px solid var(--border)", background: "color-mix(in srgb, var(--bg-soft) 55%, transparent)" }}>
            <button className="btn btn-secondary" onClick={onClose}>Cancelar</button>
            <button className="btn btn-primary" onClick={submit} disabled={busy}>{busy ? "Salvando…" : edit ? "Salvar" : "Criar"}</button>
          </div>
        </div>
      </div>
    )
  }

  function SnippetModal({ lp, onClose }: { lp: LandingPageRow; onClose: () => void }) {
    const [copiado, setCopiado] = useState(false)
    const endpoint = typeof window !== "undefined" ? `${window.location.origin}/api/captacao/lead` : "/api/captacao/lead"
    const snippet = `<script>
(function () {
  var ENDPOINT = ${JSON.stringify(endpoint)};
  var LP_KEY = "SUA_CHAVE_AQUI"; // gere em Configurações → Landing pages → "${lp.nome}" → ⋯ → Rotacionar chave
  // 1) captura atribuição na entrada (a pessoa pode navegar antes de preencher — nunca lê da URL no submit)
  function qs(n) { return new URLSearchParams(location.search).get(n); }
  var atrib = JSON.parse(sessionStorage.getItem("ncm_atrib") || "null");
  if (!atrib) {
    atrib = {
      gclid: qs("gclid"), wbraid: qs("wbraid"), gbraid: qs("gbraid"),
      utm: { source: qs("utm_source"), medium: qs("utm_medium"), campaign: qs("utm_campaign"), term: qs("utm_term"), content: qs("utm_content") },
      matchtype: qs("matchtype"), device: qs("device"), network: qs("network"),
      landingPage: location.href, referrer: document.referrer || null,
      cliqueEm: new Date().toISOString(),
    };
    sessionStorage.setItem("ncm_atrib", JSON.stringify(atrib));
  }
  window.NCM_CAPTACAO = {
    // chame no submit do formulário (o script de 4 campos da LP já existente)
    enviar: function (dados) {
      var payload = {
        contato: { nome: dados.nome, telefone: dados.telefone, email: dados.email || null },
        triagem: dados.triagem || {},
        atribuicao: atrib,
        consentimento: { aceito: true, versao: ${JSON.stringify(lp.consentimentoVersao ?? "v1")}, em: new Date().toISOString() },
        site: dados.site || "", // honeypot
      };
      return fetch(ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Lexia-Lp-Key": LP_KEY, "Idempotency-Key": (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random()) },
        body: JSON.stringify(payload),
      })
        .then(function (r) { return r.json(); })
        .then(function (r) { return r.protocolo || null; })
        .catch(function () { return null; }); // 3) se falhar, o chamador ainda abre o WhatsApp
    },
  };
})();
</script>`

    const copiar = async () => {
      try { await navigator.clipboard.writeText(snippet) } catch { /* fallback: seleção manual no textarea */ }
      setCopiado(true)
      setTimeout(() => setCopiado(false), 2000)
    }

    return (
      <div onMouseDown={onClose} className="crm-scope" style={{ position: "fixed", inset: 0, zIndex: 1300, display: "flex", alignItems: "center", justifyContent: "center", background: "transparent", padding: 24 }}>
        <div onMouseDown={(e) => e.stopPropagation()} className={`crm-pop-in ${lexGlass}`} style={{ width: 640, maxWidth: "100%", maxHeight: "85vh", display: "flex", flexDirection: "column", borderRadius: "var(--r-lg)", ...glassElevation("0 40px 100px rgba(2,13,37,0.42), 0 12px 32px rgba(2,13,37,0.24)") }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "18px 22px 14px", borderBottom: "1px solid var(--border)" }}>
            <div style={{ fontSize: 16, fontWeight: 500, color: "var(--text)", letterSpacing: "-0.02em" }}>Snippet — {lp.nome}</div>
            <button onClick={onClose} className="btn btn-ghost" style={{ width: 30, height: 30, padding: 0, borderRadius: 8 }}><Icon name="x" size={16} /></button>
          </div>
          <div style={{ padding: "16px 22px 8px", fontSize: 12, color: "var(--text-muted)" }}>
            Cole antes do `&lt;/body&gt;`; troque <code style={{ fontFamily: "var(--font-mono)" }}>SUA_CHAVE_AQUI</code> pela chave gerada (⋯ → Rotacionar chave), e chame <code style={{ fontFamily: "var(--font-mono)" }}>NCM_CAPTACAO.enviar(dados)</code> no submit do formulário existente — <strong>depois</strong> abra o WhatsApp com o protocolo devolvido.
          </div>
          <textarea readOnly value={snippet} onFocus={(e) => e.currentTarget.select()} style={{ flex: 1, minHeight: 280, margin: "8px 22px", fontFamily: "var(--font-mono)", fontSize: 11.5, padding: 12, borderRadius: 8, border: "1px solid var(--border-strong)", background: "var(--bg-sunken)", color: "var(--text)", resize: "vertical" }} />
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 10, padding: "14px 22px", borderTop: "1px solid var(--border)", background: "color-mix(in srgb, var(--bg-soft) 55%, transparent)" }}>
            <button className="btn btn-secondary" onClick={onClose}>Fechar</button>
            <button className="btn btn-primary" onClick={() => void copiar()}><Icon name="copy" size={14} />{copiado ? "Copiado!" : "Copiar snippet"}</button>
          </div>
        </div>
      </div>
    )
  }

  // ─────────────────────────── Financeiro (lightweight) ───────────────────────────
  function FinanceiroSection() {
    return (
      <div style={{ maxWidth: 520 }}>
        <div className="card" style={{ padding: 16, marginBottom: 16, display: "flex", alignItems: "center", gap: 14 }}>
          <div style={{ width: 40, height: 40, borderRadius: 10, background: "var(--accent-soft)", color: "var(--accent)", display: "flex", alignItems: "center", justifyContent: "center" }}>
            <Icon name="wallet" size={18} />
          </div>
          <div style={{ flex: 1 }}>
            <div style={{ fontSize: 14, fontWeight: 500, color: "var(--text)" }}>Custos fixos & contas</div>
            <div style={{ fontSize: 12, color: "var(--text-subtle)", marginTop: 2 }}>
              Custos fixos, pró-labore e contas (que alimentam o DRE e o ponto de equilíbrio) são geridos no módulo Financeiro.
            </div>
          </div>
          <a href="/financeiro" className="btn btn-secondary" style={{ height: 32, textDecoration: "none", whiteSpace: "nowrap" }}>
            <Icon name="externalLink" size={14} />
            Abrir Financeiro
          </a>
        </div>
        <div style={{ fontSize: 12, color: "var(--text-muted)", lineHeight: 1.6 }}>
          A aba <strong style={{ color: "var(--text)" }}>Custos &amp; DRE</strong> permite cadastrar custos fixos e pró-labore; a aba{" "}
          <strong style={{ color: "var(--text)" }}>Contas &amp; Balanço</strong> gerencia as contas e o acerto entre sócios.
        </div>
      </div>
    )
  }

  // ─────────────────────────── Consumo (IA) ───────────────────────────
  function ConsumoSection() {
    const [periodo, setPeriodo] = useState<ConsumoPeriodo>("mes")
    const [data, setData] = useState<ConsumoData | null>(null)
    const [interno, setInterno] = useState<ConsumoInterno | null>(null)
    const [loading, setLoading] = useState(true)
    const [refreshing, setRefreshing] = useState(false)
    const [err, setErr] = useState<string | null>(null)
    const [orcInput, setOrcInput] = useState("")
    const [brlInput, setBrlInput] = useState("")
    const [autoDown, setAutoDown] = useState(false)
    const [limiarInput, setLimiarInput] = useState("90")
    const [savingOrc, setSavingOrc] = useState(false)
    const synced = useRef(false)

    const load = useCallback(async (p: ConsumoPeriodo, force = false) => {
      if (force) setRefreshing(true)
      else setLoading(true)
      try {
        // Internal ledger is self-sourced (never throws-disconnected); the Admin
        // Cost API may be unconfigured — tolerate its absence independently.
        const [d, i] = await Promise.all([getConsumo(p, force), getConsumoInterno(p).catch(() => null)])
        setData(d)
        setInterno(i)
        setErr(null)
        if (!synced.current) {
          setOrcInput(d.orcamento.orcamentoUsd != null ? String(d.orcamento.orcamentoUsd) : "")
          setBrlInput(d.orcamento.brlRate != null ? String(d.orcamento.brlRate) : "")
          setAutoDown(d.orcamento.autoDowngrade)
          setLimiarInput(String(d.orcamento.limiarPct ?? 90))
          synced.current = true
        }
      } catch (e) {
        setErr(e instanceof Error ? e.message : "Erro ao carregar consumo")
      } finally {
        setLoading(false)
        setRefreshing(false)
      }
    }, [])

    useEffect(() => { void load(periodo) }, [periodo, load])

    const saveOrc = async () => {
      const orcamentoUsd = orcInput.trim() === "" ? null : Number(orcInput.replace(",", "."))
      const brlRate = brlInput.trim() === "" ? null : Number(brlInput.replace(",", "."))
      const limiarPct = Math.min(100, Math.max(50, Math.round(Number(limiarInput.replace(",", ".")) || 90)))
      if (orcamentoUsd != null && (!Number.isFinite(orcamentoUsd) || orcamentoUsd < 0)) {
        toast("Orçamento inválido", { tone: "neg", icon: "alertTriangle" }); return
      }
      if (brlRate != null && (!Number.isFinite(brlRate) || brlRate <= 0)) {
        toast("Cotação inválida", { tone: "neg", icon: "alertTriangle" }); return
      }
      setSavingOrc(true)
      try {
        await putOrcamentoConsumo({ orcamentoUsd, brlRate, autoDowngrade: autoDown, limiarPct })
        toast("Orçamento salvo")
        await load(periodo, false)
      } catch (e) {
        toast(e instanceof Error ? e.message : "Erro", { tone: "neg", icon: "alertTriangle" })
      } finally {
        setSavingOrc(false)
      }
    }

    const usd = (n: number) =>
      n > 0 && n < 0.01 ? `US$ ${n.toFixed(4)}` : new Intl.NumberFormat("pt-BR", { style: "currency", currency: "USD" }).format(n)
    const brl = (n: number, rate: number | null) => (rate ? crmMoney(Math.round(n * rate * 100)) : null)
    const fmtAtualizado = (iso: string) => { const t = crmTime(iso); return t ? `${crmDate(iso)} ${t}` : crmDate(iso) }
    const track = "var(--bg-soft)"

    const periodos: { id: ConsumoPeriodo; label: string }[] = [
      { id: "mes", label: "Este mês" },
      { id: "30d", label: "Últimos 30 dias" },
      { id: "mes_passado", label: "Mês passado" },
    ]

    return (
      <div style={{ maxWidth: 560 }}>
        {/* period selector + refresh */}
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, marginBottom: 14, flexWrap: "wrap" }}>
          <div style={{ display: "inline-flex", gap: 2, background: "var(--bg-soft)", border: "1px solid var(--border)", borderRadius: 8, padding: 2 }}>
            {periodos.map((p) => {
              const on = periodo === p.id
              return (
                <button
                  key={p.id}
                  onClick={() => setPeriodo(p.id)}
                  style={{
                    height: 28, padding: "0 12px", borderRadius: 6, border: "none", cursor: "pointer",
                    background: on ? "var(--surface)" : "transparent", color: on ? "var(--accent)" : "var(--text-muted)",
                    fontSize: 12, fontWeight: 500, fontFamily: "var(--font-sans)",
                    boxShadow: on ? "0 1px 2px rgba(2,13,37,0.08)" : "none",
                  }}
                >
                  {p.label}
                </button>
              )
            })}
          </div>
          <button className="btn btn-secondary" onClick={() => void load(periodo, true)} disabled={refreshing} style={{ height: 32, fontSize: 12 }}>
            <Icon name="refreshCw" size={14} />
            {refreshing ? "Atualizando…" : "Atualizar"}
          </button>
        </div>

        {err && <div style={{ fontSize: 12, color: "var(--fin-neg,#C0492F)", marginBottom: 12 }}>{err}</div>}
        {loading && !data && <div style={{ fontSize: 12, color: "var(--text-subtle)" }}>Carregando…</div>}

        {/* PRIMARY: real-time internal ledger — reflects reality NOW, per feature. */}
        {interno && (
          <div className="card" style={{ padding: 16, marginBottom: 16 }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
              <SectionTitle style={{ marginBottom: 0 }}>Em tempo real (estimado)</SectionTitle>
              <span style={{ fontSize: 10, color: "var(--text-subtle)", textTransform: "uppercase", letterSpacing: "0.06em" }}>
                {interno.chamadas} chamada{interno.chamadas === 1 ? "" : "s"}
              </span>
            </div>
            <div style={{ fontSize: 25, fontWeight: 500, color: "var(--text)", fontVariantNumeric: "tabular-nums", letterSpacing: "-0.02em", marginTop: 6 }}>
              {usd(interno.totalUsd)}
            </div>
            {brl(interno.totalUsd, data?.orcamento.brlRate ?? null) && (
              <div style={{ fontSize: 12, color: "var(--text-muted)", fontVariantNumeric: "tabular-nums" }}>≈ {brl(interno.totalUsd, data?.orcamento.brlRate ?? null)}</div>
            )}

            {interno.porRecurso.length > 0 && (
              <div style={{ marginTop: 14 }}>
                <div style={{ fontSize: 11, color: "var(--text-subtle)", textTransform: "uppercase", letterSpacing: "0.06em", marginBottom: 8 }}>Por recurso</div>
                {(() => {
                  const max = Math.max(...interno.porRecurso.map((m) => m.usd), 0.000001)
                  return interno.porRecurso.map((m) => (
                    <div key={m.rotulo} style={{ marginBottom: 8 }}>
                      <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12, marginBottom: 4 }}>
                        <span style={{ color: "var(--text)" }}>{m.rotulo}</span>
                        <span style={{ color: "var(--text-muted)", fontVariantNumeric: "tabular-nums" }}>{usd(m.usd)}</span>
                      </div>
                      <div style={{ height: 6, borderRadius: 999, background: track, overflow: "hidden" }}>
                        <div style={{ height: "100%", width: `${(m.usd / max) * 100}%`, background: "var(--accent-strong)", borderRadius: 999 }} />
                      </div>
                    </div>
                  ))
                })()}
              </div>
            )}

            {interno.porModelo.length > 0 && (
              <div style={{ marginTop: 12, display: "flex", flexWrap: "wrap", gap: 8 }}>
                {interno.porModelo.map((m) => (
                  <span key={m.rotulo} style={{ fontSize: 11, color: "var(--text-muted)", background: "var(--bg-soft)", border: "1px solid var(--border)", borderRadius: 6, padding: "2px 8px", fontVariantNumeric: "tabular-nums" }}>
                    {m.rotulo.replace("claude-", "")} · {usd(m.usd)}
                  </span>
                ))}
              </div>
            )}

            {interno.chamadas === 0 && (
              <div style={{ fontSize: 12, color: "var(--text-subtle)", marginTop: 6 }}>Nenhuma chamada à IA registrada no período.</div>
            )}
            <div style={{ fontSize: 11, color: "var(--text-subtle)", marginTop: 12, lineHeight: 1.6 }}>
              Estimativa local da LexIA — todas as chamadas, na hora, com preço por modelo · atualizado {fmtAtualizado(interno.atualizadoISO)}
            </div>
          </div>
        )}

        {data && (
          <>
            {!data.conectado ? (
              <div className="card" style={{ padding: 16, marginBottom: 16, display: "flex", gap: 14 }}>
                <div style={{ width: 40, height: 40, borderRadius: 10, background: "var(--accent-soft)", color: "var(--accent)", display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
                  <Icon name="zap" size={18} />
                </div>
                <div style={{ flex: 1 }}>
                  <div style={{ fontSize: 14, fontWeight: 500, color: "var(--text)" }}>Relatório de custo não conectado</div>
                  <div style={{ fontSize: 12, color: "var(--text-subtle)", marginTop: 4, lineHeight: 1.6 }}>
                    {data.aviso}
                    <br />
                    Gere uma <strong style={{ color: "var(--text)" }}>Admin API key</strong> (sk-ant-admin…) no Console da Anthropic e defina <code>ANTHROPIC_ADMIN_KEY</code> no servidor. Requer conta de organização (não funciona em conta individual).
                  </div>
                </div>
              </div>
            ) : (
              <>
                <SectionTitle style={{ marginBottom: 8 }}>Faturado pela Anthropic (com atraso)</SectionTitle>
                {/* total + budget */}
                <div className="card" style={{ padding: 16, marginBottom: 16 }}>
                  <div style={{ fontSize: 11, color: "var(--text-subtle)", textTransform: "uppercase", letterSpacing: "0.06em" }}>Gasto no período</div>
                  <div style={{ fontSize: 25, fontWeight: 500, color: "var(--text)", fontVariantNumeric: "tabular-nums", letterSpacing: "-0.02em", marginTop: 2 }}>{usd(data.totalUsd)}</div>
                  {brl(data.totalUsd, data.orcamento.brlRate) && (
                    <div style={{ fontSize: 12, color: "var(--text-muted)", fontVariantNumeric: "tabular-nums" }}>≈ {brl(data.totalUsd, data.orcamento.brlRate)}</div>
                  )}
                  {data.orcamento.orcamentoUsd != null && data.orcamento.orcamentoUsd > 0 && (() => {
                    const pct = Math.min(1, data.totalUsd / data.orcamento.orcamentoUsd)
                    const over = data.totalUsd > data.orcamento.orcamentoUsd
                    const warn = pct >= 0.8
                    const color = over ? "var(--fin-neg,#C0492F)" : warn ? "var(--warn,#B7791F)" : "var(--accent-strong)"
                    const restante = data.orcamento.orcamentoUsd - data.totalUsd
                    return (
                      <div style={{ marginTop: 14 }}>
                        <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12, color: "var(--text-muted)", marginBottom: 6, fontVariantNumeric: "tabular-nums" }}>
                          <span>{Math.round(pct * 100)}% de {usd(data.orcamento.orcamentoUsd)}</span>
                          <span style={{ color: over ? color : "var(--text-muted)" }}>{over ? `${usd(-restante)} acima` : `${usd(restante)} restante`}</span>
                        </div>
                        <div style={{ height: 8, borderRadius: 999, background: track, overflow: "hidden" }}>
                          <div style={{ height: "100%", width: `${pct * 100}%`, background: color, borderRadius: 999, transition: "width .3s" }} />
                        </div>
                        {warn && (
                          <div style={{ fontSize: 11, color, marginTop: 6, display: "flex", alignItems: "center", gap: 5 }}>
                            <Icon name="alertTriangle" size={12} />
                            {over ? "Orçamento do mês ultrapassado." : "Você já usou mais de 80% do orçamento."}
                          </div>
                        )}
                      </div>
                    )
                  })()}
                </div>

                {/* by model */}
                {data.porModelo.length > 0 && (
                  <div className="card" style={{ padding: 16, marginBottom: 16 }}>
                    <SectionTitle style={{ marginBottom: 12 }}>Por modelo</SectionTitle>
                    {(() => {
                      const max = Math.max(...data.porModelo.map((m) => m.usd), 0.000001)
                      return data.porModelo.map((m) => (
                        <div key={m.rotulo} style={{ marginBottom: 10 }}>
                          <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12, marginBottom: 4 }}>
                            <span style={{ color: "var(--text)" }}>{m.rotulo}</span>
                            <span style={{ color: "var(--text-muted)", fontVariantNumeric: "tabular-nums" }}>{usd(m.usd)}</span>
                          </div>
                          <div style={{ height: 6, borderRadius: 999, background: track, overflow: "hidden" }}>
                            <div style={{ height: "100%", width: `${(m.usd / max) * 100}%`, background: "var(--accent)", borderRadius: 999 }} />
                          </div>
                        </div>
                      ))
                    })()}
                  </div>
                )}

                {/* daily trend */}
                {data.porDia.length > 0 && (
                  <div className="card" style={{ padding: 16, marginBottom: 16 }}>
                    <SectionTitle style={{ marginBottom: 12 }}>Por dia</SectionTitle>
                    {(() => {
                      const max = Math.max(...data.porDia.map((d) => d.usd), 0.000001)
                      return (
                        <div style={{ display: "flex", alignItems: "flex-end", gap: 3, height: 80 }}>
                          {data.porDia.map((d) => (
                            <div key={d.dia} title={`${d.dia} · ${usd(d.usd)}`} style={{ flex: 1, minWidth: 2, display: "flex", flexDirection: "column", justifyContent: "flex-end", height: "100%" }}>
                              <div style={{ height: `${Math.max(2, (d.usd / max) * 100)}%`, background: "var(--accent)", borderRadius: 2, opacity: 0.85 }} />
                            </div>
                          ))}
                        </div>
                      )
                    })()}
                    <div style={{ display: "flex", justifyContent: "space-between", fontSize: 10, color: "var(--text-subtle)", marginTop: 6, fontVariantNumeric: "tabular-nums" }}>
                      <span>{data.porDia[0]?.dia.slice(5)}</span>
                      <span>{data.porDia[data.porDia.length - 1]?.dia.slice(5)}</span>
                    </div>
                  </div>
                )}

                {data.porModelo.length === 0 && (
                  <div style={{ fontSize: 12, color: "var(--text-subtle)", marginBottom: 16 }}>Nenhum gasto registrado no período.</div>
                )}

                <div style={{ fontSize: 11, color: "var(--text-subtle)", marginBottom: 16, lineHeight: 1.6 }}>
                  Fonte oficial de cobrança da organização (todas as chaves), em US$ · atualiza com atraso de horas e em fuso UTC — concilia o estimado acima · atualizado {fmtAtualizado(data.atualizadoISO)}
                </div>
              </>
            )}

            {/* budget editor — available even before connecting */}
            <div className="card" style={{ padding: 16 }}>
              <SectionTitle style={{ marginBottom: 4 }}>Orçamento mensal</SectionTitle>
              <SectionSub>A Anthropic não expõe saldo de créditos; informe seu limite para ver “consumido X de Y”.</SectionSub>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
                <CrmField label="Orçamento (US$/mês)">
                  <FxInput value={orcInput} onChange={(e) => setOrcInput(e.target.value)} placeholder="ex.: 100" inputMode="decimal" />
                </CrmField>
                <CrmField label="Cotação US$→R$ (opcional)">
                  <FxInput value={brlInput} onChange={(e) => setBrlInput(e.target.value)} placeholder="ex.: 5,40" inputMode="decimal" />
                </CrmField>
              </div>

              <label style={{ display: "flex", alignItems: "flex-start", gap: 8, marginTop: 6, fontSize: 13, color: "var(--text)", cursor: "pointer", lineHeight: 1.5 }}>
                <input type="checkbox" checked={autoDown} onChange={(e) => setAutoDown(e.target.checked)} style={{ marginTop: 2, accentColor: "var(--accent)" }} />
                <span>
                  Modo econômico automático
                  <span style={{ display: "block", fontSize: 11, color: "var(--text-subtle)" }}>
                    Ao se aproximar do limite, a LexIA responde com Sonnet no lugar do Opus (evita estourar o saldo).
                  </span>
                </span>
              </label>
              {autoDown && (
                <div style={{ maxWidth: 260, marginTop: 10 }}>
                  <CrmField label="Acionar a partir de (% do orçamento)">
                    <FxInput value={limiarInput} onChange={(e) => setLimiarInput(e.target.value)} placeholder="90" inputMode="numeric" />
                  </CrmField>
                </div>
              )}

              <button className="btn btn-primary" onClick={saveOrc} disabled={savingOrc} style={{ marginTop: 4 }}>
                {savingOrc ? "Salvando…" : "Salvar orçamento"}
              </button>
            </div>
          </>
        )}
      </div>
    )
  }

  // ─────────────────────────── Escritório & documentos ───────────────────────────
  function EscritorioSection() {
    const [cfg, setCfg] = useState<EscritorioConfig | null>(null)
    const [busy, setBusy] = useState(false)

    useEffect(() => {
      let alive = true
      getEscritorio()
        .then((c) => { if (alive) setCfg(c ?? {}) })
        .catch((e) => { if (alive) { setCfg({}); toast(e instanceof Error ? e.message : "Erro", { tone: "neg", icon: "alertTriangle" }) } })
      return () => { alive = false }
    }, [])

    const field = (k: keyof EscritorioConfig) => cfg?.[k] ?? ""
    const set = (k: keyof EscritorioConfig, v: string) => setCfg((c) => ({ ...(c ?? {}), [k]: v }))

    const save = async () => {
      if (!cfg) return
      setBusy(true)
      try {
        await putEscritorio(cfg)
        toast("Dados do escritório salvos")
      } catch (e) {
        toast(e instanceof Error ? e.message : "Erro", { tone: "neg", icon: "alertTriangle" })
      } finally {
        setBusy(false)
      }
    }

    if (!cfg) return <div style={{ fontSize: 12, color: "var(--text-subtle)" }}>Carregando…</div>

    return (
      <div style={{ maxWidth: 460 }}>
        <CrmField label="Razão social">
          <FxInput value={field("razaoSocial")} onChange={(e) => set("razaoSocial", e.target.value)} placeholder="Moraes & Prado Advogados Associados" />
        </CrmField>
        <CrmField label="CNPJ">
          <FxInput value={field("cnpj")} onChange={(e) => set("cnpj", e.target.value)} />
        </CrmField>
        <CrmField label="OAB">
          <FxInput value={field("oab")} onChange={(e) => set("oab", e.target.value)} />
        </CrmField>
        <CrmField label="Endereço">
          <FxInput value={field("endereco")} onChange={(e) => set("endereco", e.target.value)} />
        </CrmField>
        <CrmField label="Telefone">
          <FxInput value={field("telefone")} onChange={(e) => set("telefone", e.target.value)} />
        </CrmField>
        <CrmField label="E-mail">
          <FxInput type="email" value={field("email")} onChange={(e) => set("email", e.target.value)} />
        </CrmField>
        <CrmField label="Dados bancários (documentos)">
          <FxInput value={field("bancoInfo")} onChange={(e) => set("bancoInfo", e.target.value)} placeholder="Itaú · Ag. 0182 · CC 45821-0" />
        </CrmField>
        <button className="btn btn-primary" onClick={save} disabled={busy} style={{ marginTop: 6 }}>Salvar</button>
      </div>
    )
  }

  // ─────────────────────────── Módulos (kill-switches temporários) ───────────────────────────
  // ─────────────────────────── WhatsApp (conexão pessoal) ───────────────────────────
  function WhatsappSection() {
    const [estado, setEstado] = useState<SessaoView | null>(null)
    // null = carregando; "off" = módulo não configurado no ambiente (404).
    const [situacao, setSituacao] = useState<"carregando" | "off" | "ok" | "erro">("carregando")

    useEffect(() => {
      let alive = true
      getWhatsappStatus()
        .then((v) => {
          if (!alive) return
          setEstado(v)
          setSituacao("ok")
        })
        .catch((e) => {
          if (!alive) return
          // 404 não é falha: é o módulo desligado por omissão (sem WHATSAPP_AUTH_KEY).
          setSituacao(e instanceof ApiError && e.status === 404 ? "off" : "erro")
        })
      return () => {
        alive = false
      }
    }, [])

    const rotulo: Record<WhatsappStatus, string> = {
      desconectado: "Desconectado",
      aguardando_qr: "Aguardando leitura do código",
      conectado: "Conectado",
      reconectando: "Reconectando sozinho",
      erro: "Com problema",
      deslogado: "Desconectado no celular",
    }

    return (
      <div style={{ maxWidth: 560 }}>
        <SectionSub>
          Conecte o seu WhatsApp para que a LexIA e o Claude possam organizar pendências a partir das conversas que
          você escolher. A conexão é pessoal: cada pessoa liga o próprio aparelho e ninguém vê o WhatsApp de outro.
        </SectionSub>
        <div className="card" style={{ overflow: "hidden" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 12, padding: "12px 14px" }}>
            <Icon name="messageCircle" size={16} style={{ color: "var(--text-muted)" }} />
            <div style={{ flex: 1 }}>
              <div style={{ fontSize: 13, fontWeight: 500, color: "var(--text)" }}>Meu WhatsApp</div>
              <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
                {situacao === "carregando" && "Verificando…"}
                {situacao === "off" && "O módulo ainda não foi configurado neste ambiente."}
                {situacao === "erro" && "Não foi possível verificar o estado da conexão."}
                {situacao === "ok" && estado && (
                  <>
                    {rotulo[estado.status]}
                    {estado.numero ? " · " + estado.numero : ""}
                    {!estado.workerOnline && " · serviço de conexão fora do ar"}
                  </>
                )}
              </div>
            </div>
            {situacao !== "off" && (
              <a
                href="/whatsapp/conectar"
                className="btn"
                style={{ fontSize: 12, textDecoration: "none", whiteSpace: "nowrap" }}
              >
                Abrir
              </a>
            )}
          </div>
        </div>
        {role === "admin" && situacao !== "off" && (
          <div className="card" style={{ overflow: "hidden", marginTop: 12 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 12, padding: "12px 14px" }}>
              <Icon name="messageCircle" size={16} style={{ color: "var(--text-muted)" }} />
              <div style={{ flex: 1 }}>
                <div style={{ fontSize: 13, fontWeight: 500, color: "var(--text)" }}>Rotina do Claude</div>
                <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
                  Quando as mensagens recebidas viram um lote e abrem uma sessão (só administrador).
                </div>
              </div>
              <a href="/whatsapp/automacao" className="btn" style={{ fontSize: 12, textDecoration: "none", whiteSpace: "nowrap" }}>
                Configurar
              </a>
            </div>
          </div>
        )}
        <SectionSub>
          O endereço direto é <code style={{ fontFamily: "var(--font-mono)" }}>/whatsapp/conectar</code> — é ele que
          se manda para quem vai ligar o conector do Claude.
        </SectionSub>
      </div>
    )
  }

  function ModulosSection() {
    const [cfg, setCfg] = useState<ModulosConfig | null>(null)
    const [busy, setBusy] = useState(false)
    const reloadStore = useModulosStore((s) => s.reload)

    useEffect(() => {
      let alive = true
      getModulosConfig()
        .then((c) => { if (alive) setCfg(c ?? {}) })
        .catch((e) => { if (alive) { setCfg({}); toast(e instanceof Error ? e.message : "Erro", { tone: "neg", icon: "alertTriangle" }) } })
      return () => { alive = false }
    }, [])

    if (!cfg) return <div style={{ fontSize: 12, color: "var(--text-subtle)" }}>Carregando…</div>

    const processosOn = cfg.processos !== false

    const save = async (next: ModulosConfig) => {
      setBusy(true)
      try {
        await putModulosConfig(next)
        await reloadStore()
        toast(processosOn ? "Módulo desativado" : "Módulo reativado")
      } catch (e) {
        setCfg(cfg) // reverte em caso de erro
        toast(e instanceof Error ? e.message : "Erro", { tone: "neg", icon: "alertTriangle" })
      } finally {
        setBusy(false)
      }
    }

    const toggle = () => {
      const next = { ...cfg, processos: !processosOn }
      setCfg(next)
      void save(next)
    }

    return (
      <div style={{ maxWidth: 520 }}>
        <SectionSub>Desative temporariamente um módulo: ele some do menu e das telas, e a LexIA deixa de agir sobre ele — reative quando quiser, sem precisar mexer no código.</SectionSub>
        <div className="card" style={{ overflow: "hidden" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 12, padding: "12px 14px" }}>
            <Icon name="scale" size={16} style={{ color: "var(--text-muted)" }} />
            <div style={{ flex: 1 }}>
              <div style={{ fontSize: 13, fontWeight: 500, color: "var(--text)" }}>Processos</div>
              <div style={{ fontSize: 12, color: "var(--text-muted)" }}>Oculta o menu Processos (prazos, andamentos, publicações, captura CNJ), bloqueia essas telas e impede a LexIA de agir sobre processos. Os Casos continuam disponíveis.</div>
            </div>
            <CrmSwitch on={processosOn} onChange={toggle} disabled={busy} />
          </div>
        </div>
      </div>
    )
  }

  // ─────────────────────────── Importação & integrações ───────────────────────────
  function ImportacaoSection() {
    const [info, setInfo] = useState<ImportacaoInfo | null>(null)
    const [err, setErr] = useState<string | null>(null)

    useEffect(() => {
      let alive = true
      getImportacao()
        .then((i) => { if (alive) setInfo(i) })
        .catch((e) => { if (alive) setErr(e instanceof Error ? e.message : "Erro ao carregar status") })
      return () => { alive = false }
    }, [])

    if (err) return <div style={{ fontSize: 12, color: "var(--fin-neg,#C0492F)" }}>{err}</div>
    if (!info) return <div style={{ fontSize: 12, color: "var(--text-subtle)" }}>Carregando…</div>

    const fmtDate = (iso: string | null) => (iso ? crmDate(iso) : "—")
    const r = info.resumo
    const cards = [
      {
        t: "Backup Astrea",
        s: `Última reimportação: ${fmtDate(info.ultimaReimportacaoAstrea)} · ${r.clientes} clientes, ${r.casos} casos`,
        ic: "refreshCw" as CrmIconName,
      },
      {
        t: "Leads · CSV Genions",
        s: `Última importação: ${fmtDate(info.ultimaImportacaoLeads)}`,
        ic: "upload" as CrmIconName,
      },
    ]

    return (
      <div style={{ maxWidth: 520, display: "flex", flexDirection: "column", gap: 14 }}>
        {cards.map((x, i) => (
          <div key={i} className="card" style={{ padding: 16, display: "flex", alignItems: "center", gap: 14 }}>
            <div style={{ width: 40, height: 40, borderRadius: 10, background: "var(--accent-soft)", color: "var(--accent)", display: "flex", alignItems: "center", justifyContent: "center" }}>
              <Icon name={x.ic} size={18} />
            </div>
            <div style={{ flex: 1 }}>
              <div style={{ fontSize: 14, fontWeight: 500, color: "var(--text)" }}>{x.t}</div>
              <div style={{ fontSize: 12, color: "var(--text-subtle)", marginTop: 2 }}>{x.s}</div>
            </div>
          </div>
        ))}
        <div className="card" style={{ padding: 16 }}>
          <SectionTitle style={{ marginBottom: 10 }}>Resumo importado</SectionTitle>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 12 }}>
            {([
              ["Contatos", r.clientes],
              ["Casos", r.casos],
              ["Honorários", r.honorarios],
              ["Lançamentos", r.lancamentos],
              ["Contas", r.contas],
              ["Anomalias", r.anomalias],
            ] as [string, number][]).map(([label, val]) => (
              <div key={label}>
                <div style={{ fontSize: 20, fontWeight: 500, color: "var(--text)", fontVariantNumeric: "tabular-nums", letterSpacing: "-0.02em" }}>{val}</div>
                <div style={{ fontSize: 11, color: "var(--text-subtle)" }}>{label}</div>
              </div>
            ))}
          </div>
        </div>
      </div>
    )
  }

  // ─────────────────────────── LGPD & Auditoria ───────────────────────────
  function LgpdSection({ onClose, onAnonimizar }: { onClose: () => void; onAnonimizar: () => void }) {
    const [rows, setRows] = useState<AuditRow[] | null>(null)
    const [q, setQ] = useState("")
    const [err, setErr] = useState<string | null>(null)
    const debounce = useRef<ReturnType<typeof setTimeout> | null>(null)

    const load = useCallback(async (query: string) => {
      try {
        setRows(await getAudit(query.trim() || undefined))
        setErr(null)
      } catch (e) {
        setErr(e instanceof Error ? e.message : "Erro ao carregar auditoria")
      }
    }, [])

    useEffect(() => { void load("") }, [load])

    const onSearch = (v: string) => {
      setQ(v)
      if (debounce.current) clearTimeout(debounce.current)
      debounce.current = setTimeout(() => void load(v), 260)
    }

    const fmtTs = (iso: string) => {
      const t = crmTime(iso)
      return t ? `${crmDate(iso)} ${t}` : crmDate(iso)
    }

    return (
      <div>
        <div className="card" style={{ padding: 16, marginBottom: 18, display: "flex", alignItems: "center", gap: 14 }}>
          <div style={{ width: 40, height: 40, borderRadius: 10, background: "rgba(192,73,47,0.12)", color: "var(--fin-neg,#C0492F)", display: "flex", alignItems: "center", justifyContent: "center" }}>
            <Icon name="alertTriangle" size={18} />
          </div>
          <div style={{ flex: 1 }}>
            <div style={{ fontSize: 14, fontWeight: 500, color: "var(--text)" }}>Anonimização de cliente (LGPD)</div>
            <div style={{ fontSize: 12, color: "var(--text-subtle)", marginTop: 2 }}>Apaga dados pessoais mantendo o histórico financeiro. Ação irreversível.</div>
          </div>
          <button className="btn btn-secondary" onClick={() => { onClose(); onAnonimizar() }} style={{ height: 32 }}>Selecionar cliente</button>
        </div>

        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, marginBottom: 10 }}>
          <SectionTitle style={{ marginBottom: 0 }}>Trilha de auditoria</SectionTitle>
          <div style={{ position: "relative", width: 220 }}>
            <div style={{ position: "absolute", left: 11, top: "50%", transform: "translateY(-50%)", color: "var(--text-subtle)" }}>
              <Icon name="search" size={14} />
            </div>
            <input
              className="input"
              value={q}
              onChange={(e) => onSearch(e.target.value)}
              placeholder="Filtrar por e-mail, ação…"
              style={{ height: 34, fontSize: 12, paddingLeft: 32, background: "var(--surface)" }}
            />
          </div>
        </div>

        {err && <div style={{ fontSize: 12, color: "var(--fin-neg,#C0492F)", marginBottom: 10 }}>{err}</div>}

        <div className="card" style={{ overflow: "hidden" }}>
          {(rows ?? []).map((a, i) => (
            <div key={a.id} style={{ display: "flex", alignItems: "center", gap: 12, padding: "10px 14px", borderTop: i ? "1px solid var(--border)" : "none" }}>
              <div style={{ fontSize: 12, color: "var(--text-subtle)", width: 96, flexShrink: 0, fontVariantNumeric: "tabular-nums" }}>{fmtTs(a.ts)}</div>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 12, color: "var(--text)" }}>
                  <strong style={{ fontWeight: 500 }}>{a.actorEmail}</strong> · {a.action}
                </div>
                <div style={{ fontSize: 11, color: "var(--text-subtle)" }}>
                  {a.entity ?? "—"}{a.entityId ? ` · ${a.entityId}` : ""}
                </div>
              </div>
            </div>
          ))}
          {rows && rows.length === 0 && (
            <div style={{ padding: "20px 14px", fontSize: 12, color: "var(--text-subtle)" }}>Nenhum registro de auditoria.</div>
          )}
          {!rows && <div style={{ padding: "20px 14px", fontSize: 12, color: "var(--text-subtle)" }}>Carregando…</div>}
        </div>
      </div>
    )
  }
}

// ─────────────────────────── menu helpers ───────────────────────────
function UserMenuRow({ label }: { label: string }) {
  return <div style={{ fontSize: 11, fontWeight: 500, letterSpacing: "0.08em", textTransform: "uppercase", color: "var(--text-subtle)", padding: "6px 10px 3px" }}>{label}</div>
}
function menuItemStyle(active: boolean): React.CSSProperties {
  return {
    display: "flex", alignItems: "center", gap: 9, width: "100%", padding: "7px 10px", borderRadius: 6, border: "none", cursor: "pointer", textAlign: "left",
    background: active ? "var(--accent-soft)" : "transparent", color: active ? "var(--accent)" : "var(--text)",
    fontSize: 12, fontWeight: 500, fontFamily: "var(--font-sans)",
  }
}
