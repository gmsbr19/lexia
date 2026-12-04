import { parseId, runMutation, type RouteCtx } from "@/lib/finance/api"
import { ROLES_FINANCEIRO } from "@/lib/users/types"
import { desfazerBaixa } from "@/lib/whatsapp/automatico"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/** POST — desfaz a baixa automática (volta o lançamento para em aberto). */
export async function POST(_req: Request, ctx: RouteCtx) {
  const { id } = await ctx.params
  return runMutation(() => desfazerBaixa(parseId(id)), {
    action: "lancamento.desfazer-baixa-automatica",
    entity: "Lancamento",
    entityId: id,
    roles: ROLES_FINANCEIRO,
  })
}
