// GET /api/whatsapp/disparador — foto do disparador de lotes DO USUÁRIO LOGADO:
// fila, teto por hora, sessão em andamento e rascunhos aguardando aprovação.
// Leitura (sem runMutation/auditoria); o userId sai da sessão.
import { NextResponse } from "next/server"
import { AuthError, guardRequest } from "@/lib/auth/session"
import { moduloDesligado, userIdDaSessao } from "@/lib/whatsapp/acesso"
import { statusDisparador } from "@/lib/whatsapp/disparador"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export async function GET() {
  const off = moduloDesligado()
  if (off) return off
  const denied = await guardRequest()
  if (denied) return denied
  try {
    return NextResponse.json(await statusDisparador(await userIdDaSessao()))
  } catch (e) {
    if (e instanceof AuthError) return NextResponse.json({ error: "Não autenticado" }, { status: 401 })
    throw e
  }
}
