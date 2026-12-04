// POST /api/whatsapp/aprovar/[token] — o clique da página de aprovação.
//   { "acao": "enviar", "baloes"?: string[] }  → envia (com a edição, se houver)
//   { "acao": "descartar" }                    → descarta o rascunho
//
// PLANO B: este é o ÚNICO caminho que põe texto na rua, e exige a SESSÃO do dono
// do rascunho. O token só identifica o rascunho — quem autoriza é o login. Link
// de outro usuário responde como link inexistente.
import { requireUser } from "@/lib/auth/session"
import { UserError } from "@/lib/errors"
import { readJson, runMutation } from "@/lib/finance/api"
import { moduloDesligado, userIdDaSessao } from "@/lib/whatsapp/acesso"
import { aprovarEnvio, descartarPorToken } from "@/lib/whatsapp/rascunhos"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export async function POST(req: Request, ctx: { params: Promise<{ token: string }> }) {
  const off = moduloDesligado()
  if (off) return off
  const { token } = await ctx.params
  const body = await readJson(req)
  const acao = body.acao
  if (acao !== "enviar" && acao !== "descartar") {
    return runMutation(async () => {
      throw new UserError("Ação inválida.")
    })
  }
  return runMutation(
    async () => {
      const user = await requireUser()
      const userId = await userIdDaSessao()
      if (acao === "descartar") return { acao, ...(await descartarPorToken(userId, token)) }
      const r = await aprovarEnvio(userId, user.email, token, body.baloes)
      return { acao, ...r }
    },
    {
      // Sem o token (é uma credencial): a auditoria guarda só a ação e se houve edição.
      action: acao === "enviar" ? "whatsapp.aprovar-envio" : "whatsapp.descartar-rascunho",
      entity: "WhatsappRascunho",
      payload: { acao, editado: body.baloes !== undefined },
    },
  )
}
