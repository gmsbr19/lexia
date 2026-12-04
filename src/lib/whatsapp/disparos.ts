// Disparos criados À MÃO (teste da fase 1, antes de existir o detector da fase 2).
// SERVER ONLY. O disparo nasce `disparado` — como se a API da rotina já o
// tivesse aceitado — para a sessão poder assumi-lo com `whatsapp_lote`.
import { prisma } from "@/lib/db"
import { UserError } from "@/lib/errors"

/** Quantas mensagens recebidas de cada conversa entram quando o admin não escolhe. */
const PADRAO_POR_CONVERSA = 5

export async function criarDisparoManual(
  userId: number,
  entrada: { chatIds: number[]; mensagemIds?: number[] },
  agora = new Date(),
): Promise<{ disparoId: number; texto: string; chats: number; mensagens: number }> {
  const chatIds = [...new Set(entrada.chatIds)]
  if (!chatIds.length) throw new UserError("Informe ao menos uma conversa.")
  const chats = await prisma.whatsappChat.findMany({ where: { userId, id: { in: chatIds } }, select: { id: true } })
  if (chats.length !== chatIds.length) throw new UserError("Conversa não encontrada")

  let mensagemIds: number[]
  if (entrada.mensagemIds?.length) {
    const ms = await prisma.whatsappMensagem.findMany({
      where: { userId, chatId: { in: chatIds }, id: { in: entrada.mensagemIds } },
      select: { id: true },
    })
    if (ms.length !== new Set(entrada.mensagemIds).size) throw new UserError("Mensagem não encontrada nessas conversas.")
    mensagemIds = ms.map((m) => m.id)
  } else {
    mensagemIds = []
    for (const chatId of chatIds) {
      const ms = await prisma.whatsappMensagem.findMany({
        where: { userId, chatId, deMim: false },
        orderBy: [{ enviadaEm: "desc" }, { id: "desc" }],
        take: PADRAO_POR_CONVERSA,
        select: { id: true },
      })
      mensagemIds.push(...ms.map((m) => m.id))
    }
  }
  if (!mensagemIds.length) throw new UserError("Essas conversas não têm mensagens recebidas gravadas.")

  const d = await prisma.whatsappDisparo.create({
    data: {
      userId,
      status: "disparado",
      mensagemIds: JSON.stringify(mensagemIds),
      chatIds: JSON.stringify(chatIds),
      criadoEm: agora,
      disparadoEm: agora,
    },
    select: { id: true },
  })
  return { disparoId: d.id, texto: `disparoId=${d.id}`, chats: chatIds.length, mensagens: mensagemIds.length }
}

export async function listarDisparos(userId: number) {
  return prisma.whatsappDisparo.findMany({
    where: { userId },
    orderBy: { id: "desc" },
    take: 20,
    select: { id: true, status: true, sessionUrl: true, resumo: true, criadoEm: true, disparadoEm: true, concluidoEm: true, erro: true },
  })
}
