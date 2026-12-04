import { NextResponse } from "next/server"
import { guardRequest } from "@/lib/auth/session"
import { parseId, type RouteCtx } from "@/lib/finance/api"
import { ROLES_FINANCEIRO } from "@/lib/users/types"
import { baixaDoLancamento } from "@/lib/whatsapp/automatico"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/** GET — a baixa automática mais recente do lançamento (null se nunca houve). Só gestão financeira. */
export async function GET(_req: Request, ctx: RouteCtx) {
  const denied = await guardRequest(ROLES_FINANCEIRO)
  if (denied) return denied
  const { id } = await ctx.params
  return NextResponse.json({ baixa: await baixaDoLancamento(parseId(id)) })
}
