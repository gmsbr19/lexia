import { NextResponse } from "next/server"
import { guardRequest } from "@/lib/auth/session"
import { readJson, runMutation } from "@/lib/finance/api"
import { getAutomacaoConfig, setAutomacaoConfig } from "@/lib/settings"
import { automacaoEscritaSchema } from "@/lib/whatsapp/automacao-core"
import { parseBody } from "@/lib/validation"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

// Configuração do disparo/envio de WhatsApp: só administrador. As chaves de
// envio e de baixa automáticos nascem DESLIGADAS e só o admin as liga.

/** GET /api/whatsapp/automacao */
export async function GET() {
  const denied = await guardRequest(["admin"])
  if (denied) return denied
  return NextResponse.json(await getAutomacaoConfig())
}

/** PUT /api/whatsapp/automacao — substitui a configuração inteira. */
export async function PUT(req: Request) {
  const body = await readJson(req)
  return runMutation(() => setAutomacaoConfig(parseBody(automacaoEscritaSchema, body)), {
    action: "whatsapp.automacao",
    entity: "AppSetting",
    entityId: "whatsapp.automacao",
    payload: body,
    roles: ["admin"],
  })
}
