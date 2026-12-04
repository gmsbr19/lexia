import { parseId, readJson, runMutation, type RouteCtx } from "@/lib/finance/api"
import { parseBody } from "@/lib/validation"
import { atualizarFavorecido, excluirFavorecido } from "@/lib/whatsapp/automatico"
import { favorecidoSchema } from "@/lib/whatsapp/favorecido-schema"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export async function PATCH(req: Request, ctx: RouteCtx) {
  const { id } = await ctx.params
  const body = await readJson(req)
  return runMutation(() => atualizarFavorecido(parseId(id), parseBody(favorecidoSchema.partial(), body)), {
    action: "whatsapp.favorecido.editar",
    entity: "FavorecidoEscritorio",
    entityId: id,
    payload: body,
    roles: ["admin"],
  })
}

export async function DELETE(_req: Request, ctx: RouteCtx) {
  const { id } = await ctx.params
  return runMutation(() => excluirFavorecido(parseId(id)), {
    action: "whatsapp.favorecido.excluir",
    entity: "FavorecidoEscritorio",
    entityId: id,
    roles: ["admin"],
  })
}
