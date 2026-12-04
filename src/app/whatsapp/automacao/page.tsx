// /whatsapp/automacao — configuração do disparo de lotes para a rotina do Claude.
// SÓ ADMIN (as rotas de escrita também exigem): a página redireciona os demais.
import { redirect } from "next/navigation"
import { auth } from "@/lib/auth"
import { AutomacaoApp } from "@/components/whatsapp/AutomacaoApp"
import { getAutomacaoConfig } from "@/lib/settings"
import { getContaOptions } from "@/lib/finance/queries"
import { listarFavorecidos } from "@/lib/whatsapp/automatico"
import { getUsuariosAtivos } from "@/lib/users/queries"
import { whatsappHabilitado } from "@/lib/whatsapp/sessoes"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export default async function Page() {
  const session = await auth()
  if (session?.user?.role !== "admin") redirect("/")
  if (!whatsappHabilitado()) redirect("/whatsapp/conectar")
  const [config, usuarios, favorecidos, contas] = await Promise.all([
    getAutomacaoConfig(),
    getUsuariosAtivos(),
    listarFavorecidos(),
    getContaOptions(),
  ])
  return <AutomacaoApp inicial={config} usuarios={usuarios.map((u) => ({ id: u.id, nome: u.nome }))} favorecidos={favorecidos} contas={contas} />
}
