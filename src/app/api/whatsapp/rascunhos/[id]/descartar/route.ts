// POST /api/whatsapp/rascunhos/[id]/descartar — descarta um rascunho aguardando
// pela tela da conversa. O dono vem da SESSÃO; rascunho alheio = "não encontrado".
import { parseId, runMutation } from "@/lib/finance/api"
import { moduloDesligado, userIdDaSessao } from "@/lib/whatsapp/acesso"
import { descartarRascunho } from "@/lib/whatsapp/rascunhos"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export async function POST(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const off = moduloDesligado()
  if (off) return off
  const { id } = await ctx.params
  return runMutation(
    async () => descartarRascunho(await userIdDaSessao(), parseId(id)),
    { action: "whatsapp.descartar-rascunho", entity: "WhatsappRascunho", entityId: id },
  )
}
