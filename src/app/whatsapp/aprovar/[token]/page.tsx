// /whatsapp/aprovar/[token] — o Thiago vê exatamente o que sairia e decide.
// Atrás do login (o gate do proxy manda para /login e volta); o rascunho é do
// usuário da SESSÃO — link de outro usuário se comporta como link inexistente.
import { redirect } from "next/navigation"
import { AuthError } from "@/lib/auth/session"
import { AprovarApp } from "@/components/whatsapp/AprovarApp"
import { userIdDaSessao } from "@/lib/whatsapp/acesso"
import { consultarAprovacao, type RascunhoView } from "@/lib/whatsapp/rascunhos"
import { getSessaoView, whatsappHabilitado } from "@/lib/whatsapp/sessoes"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export default async function Page({ params }: { params: Promise<{ token: string }> }) {
  if (!whatsappHabilitado()) redirect("/whatsapp/conectar")
  const { token } = await params
  let userId: number
  try {
    userId = await userIdDaSessao()
  } catch (e) {
    if (e instanceof AuthError) redirect("/login")
    throw e
  }
  const [c, sessao] = await Promise.all([consultarAprovacao(userId, token), getSessaoView(userId)])
  const conectado = sessao.status === "conectado" && sessao.workerOnline
  return (
    <AprovarApp
      token={token}
      conectado={conectado}
      consulta={
        c.ok
          ? { ok: true, rascunho: serializar(c.rascunho) }
          : { ok: false, motivo: c.motivo, rascunho: c.rascunho ? serializar(c.rascunho) : null }
      }
    />
  )
}

function serializar(r: RascunhoView) {
  return { ...r, criadoEm: r.criadoEm.toISOString(), expiraEm: r.expiraEm.toISOString() }
}
