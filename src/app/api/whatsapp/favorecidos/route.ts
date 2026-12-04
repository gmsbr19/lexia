import { NextResponse } from "next/server"
import { guardRequest } from "@/lib/auth/session"
import { readJson, runMutation } from "@/lib/finance/api"
import { parseBody } from "@/lib/validation"
import { favorecidoSchema } from "@/lib/whatsapp/favorecido-schema"
import { criarFavorecido, listarFavorecidos } from "@/lib/whatsapp/automatico"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

// Favorecidos do escritório (quem recebe honorários) para a baixa automática: só administrador.

export async function GET() {
  const denied = await guardRequest(["admin"])
  if (denied) return denied
  return NextResponse.json(await listarFavorecidos())
}

export async function POST(req: Request) {
  const body = await readJson(req)
  return runMutation(() => criarFavorecido(parseBody(favorecidoSchema, body)), {
    action: "whatsapp.favorecido.criar",
    entity: "FavorecidoEscritorio",
    payload: body,
    roles: ["admin"],
  })
}
