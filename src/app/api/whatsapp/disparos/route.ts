// Disparos de WhatsApp — só ADMIN. POST cria um disparo À MÃO para testar o ciclo
// (whatsapp_lote → rascunhos → concluir_lote) antes do detector da fase 2; GET
// lista os últimos. Sempre do usuário da SESSÃO.
import { NextResponse } from "next/server"
import { z } from "zod"
import { guardRequest } from "@/lib/auth/session"
import { readJson, runMutation } from "@/lib/finance/api"
import { parseBody } from "@/lib/validation"
import { moduloDesligado, userIdDaSessao } from "@/lib/whatsapp/acesso"
import { criarDisparoManual, listarDisparos } from "@/lib/whatsapp/disparos"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const schema = z
  .object({
    chatIds: z.array(z.number().int().positive()).min(1).max(20),
    mensagemIds: z.array(z.number().int().positive()).max(200).optional(),
  })
  .strict()

export async function GET() {
  const off = moduloDesligado()
  if (off) return off
  const denied = await guardRequest(["admin"])
  if (denied) return denied
  return NextResponse.json(await listarDisparos(await userIdDaSessao()))
}

export async function POST(req: Request) {
  const off = moduloDesligado()
  if (off) return off
  const body = await readJson(req)
  return runMutation(async () => criarDisparoManual(await userIdDaSessao(), parseBody(schema, body)), {
    action: "whatsapp.disparo-manual",
    entity: "WhatsappDisparo",
    payload: body,
    roles: ["admin"],
  })
}
