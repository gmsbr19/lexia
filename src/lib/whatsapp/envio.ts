// Fila de envio — a metade que fala com o banco. SERVER ONLY, sem Baileys:
// quem fala com o socket é o worker (.mts), que chama estas funções.
//
// O app grava `WhatsappEnvio` com status `pendente` e toca o worker; o worker
// drena a fila (também ao conectar, então um toque perdido não perde o envio).
// Estados: pendente → enviando → enviado | falhou | incerto.
//  • falhou  : nada saiu (ou saiu parte e deu erro) — o rascunho volta a
//              `aguardando` SÓ se nada saiu; senão vira `falhou` (reenviar
//              duplicaria o que já foi).
//  • incerto : estourou o prazo sem resposta. NUNCA volta sozinho — pode ter
//              saído, e reenviar mandaria em dobro.
import { prisma } from "@/lib/db"
import { lerAutomacao, AUTOMACAO_KEY, type AutomacaoConfig } from "./automacao-core"
import { lerLista } from "./rascunho-core"
import { lerArquivos, type ArquivoRef } from "./arquivos-core"

/** Envio `pendente` há mais que isto (worker fora do ar) não sai mais: o contexto já mudou. */
export const ENVIO_PENDENTE_MAX_MS = 5 * 60 * 1000
/** Prazo de UM balão: sem resposta do WhatsApp, o envio vira `incerto`. */
export const ENVIO_BALAO_MAX_MS = 45_000
/** Prazo de UM arquivo (o upload para o WhatsApp é mais lento que um texto). */
export const ENVIO_ARQUIVO_MAX_MS = 120_000

export type EnvioParaEnviar = {
  id: number
  userId: number
  chatId: number
  jid: string
  rascunhoId: number | null
  baloes: string[]
  /** Saem DEPOIS dos balões; os bytes são lidos pelo worker antes de o primeiro balão sair. */
  arquivos: ArquivoRef[]
  /** msg a citar na PRIMEIRA bolha (já resolvida para o formato da chave do WhatsApp). */
  citacao: { msgId: string; deMim: boolean; participante: string | null; texto: string | null } | null
}

export async function lerConfigAutomacao(): Promise<AutomacaoConfig> {
  const row = await prisma.appSetting.findUnique({ where: { key: AUTOMACAO_KEY } })
  if (!row) return lerAutomacao(null)
  try {
    return lerAutomacao(JSON.parse(row.value))
  } catch {
    return lerAutomacao(null)
  }
}

/** Próximo envio pendente deste usuário, mais antigo primeiro. */
export async function proximoEnvio(userId: number): Promise<EnvioParaEnviar | null> {
  const e = await prisma.whatsappEnvio.findFirst({
    where: { userId, status: "pendente" },
    orderBy: { id: "asc" },
    select: {
      id: true,
      userId: true,
      chatId: true,
      rascunhoId: true,
      baloes: true,
      arquivos: true,
      chat: { select: { jid: true } },
      rascunho: { select: { responderA: true } },
    },
  })
  if (!e) return null
  let citacao: EnvioParaEnviar["citacao"] = null
  const alvo = e.rascunho?.responderA
  if (alvo) {
    const m = await prisma.whatsappMensagem.findFirst({
      where: { chatId: e.chatId, userId, msgId: alvo },
      select: { msgId: true, deMim: true, autorJid: true, texto: true },
    })
    if (m) citacao = { msgId: m.msgId, deMim: m.deMim, participante: m.autorJid, texto: m.texto }
  }
  return { id: e.id, userId: e.userId, chatId: e.chatId, jid: e.chat.jid, rascunhoId: e.rascunhoId, baloes: lerLista(e.baloes), arquivos: lerArquivos(e.arquivos), citacao }
}

/** Reserva o envio (pendente → enviando). false = outro drenador já o pegou. */
export async function reservarEnvio(envioId: number): Promise<boolean> {
  const r = await prisma.whatsappEnvio.updateMany({ where: { id: envioId, status: "pendente" }, data: { status: "enviando" } })
  return r.count === 1
}

/** Envios pendentes velhos demais: não saem mais; o rascunho volta a aguardar. */
export async function vencerEnviosAntigos(userId: number, agora = new Date()): Promise<number> {
  const limite = new Date(agora.getTime() - ENVIO_PENDENTE_MAX_MS)
  const velhos = await prisma.whatsappEnvio.findMany({
    where: { userId, status: "pendente", criadoEm: { lt: limite } },
    select: { id: true },
  })
  for (const v of velhos) {
    await falharEnvio(v.id, "O WhatsApp estava indisponível e o envio expirou. Peça um novo envio.", {
      incerto: false,
      waIds: [],
    })
  }
  return velhos.length
}

/** Tudo certo: grava o envio, fecha o rascunho e marca as cópias já gravadas. */
export async function concluirEnvio(envioId: number, chatId: number, waIds: string[]): Promise<void> {
  const agora = new Date()
  await prisma.$transaction(async (tx) => {
    const e = await tx.whatsappEnvio.update({
      where: { id: envioId },
      data: { status: "enviado", enviadoEm: agora, waMessageIds: JSON.stringify(waIds), erro: null },
      select: { rascunhoId: true },
    })
    if (e.rascunhoId) {
      await tx.whatsappRascunho.updateMany({
        where: { id: e.rascunhoId },
        data: { status: "enviado", enviadoEm: agora, erro: null },
      })
    }
    // A cópia pode já ter chegado pela ingestão (sem envioId, se o id ainda não
    // estava registrado): marca agora, para ela nunca contar como "o Thiago respondeu".
    if (waIds.length) {
      await tx.whatsappMensagem.updateMany({ where: { chatId, msgId: { in: waIds } }, data: { envioId } })
    }
  })
}

/**
 * Falha ou incerteza. `waIds` = balões que já saíram. Só com NADA enviado e erro
 * conhecido o rascunho volta a `aguardando` e o link volta a valer (sem reenvio
 * automático: quem decide é o Thiago, no mesmo link).
 */
export async function falharEnvio(
  envioId: number,
  erro: string,
  opts: { incerto: boolean; waIds: string[] },
): Promise<void> {
  const nadaSaiu = opts.waIds.length === 0 && !opts.incerto
  await prisma.$transaction(async (tx) => {
    const e = await tx.whatsappEnvio.update({
      where: { id: envioId },
      data: {
        status: opts.incerto ? "incerto" : "falhou",
        erro: erro.slice(0, 500),
        waMessageIds: JSON.stringify(opts.waIds),
        enviadoEm: opts.waIds.length ? new Date() : null,
      },
      select: { rascunhoId: true, chatId: true },
    })
    if (e.rascunhoId) {
      await tx.whatsappRascunho.updateMany({
        where: { id: e.rascunhoId },
        data: nadaSaiu
          ? { status: "aguardando", erro: erro.slice(0, 500), tokenUsadoEm: null }
          : { status: "falhou", erro: erro.slice(0, 500) },
      })
    }
    if (opts.waIds.length) {
      await tx.whatsappMensagem.updateMany({
        where: { chatId: e.chatId, msgId: { in: opts.waIds } },
        data: { envioId },
      })
    }
  })
}

/** A mensagem (já gravada ou chegando) é a cópia de algo que o Lexia enviou? */
export async function envioDaCopia(chatId: number, msgId: string): Promise<number | null> {
  const e = await prisma.whatsappEnvio.findFirst({
    where: { chatId, waMessageIds: { contains: msgId } },
    select: { id: true, waMessageIds: true },
  })
  return e && lerLista(e.waMessageIds).includes(msgId) ? e.id : null
}

/** Marca a mensagem gravada como cópia de um envio do Lexia. */
export async function marcarCopia(mensagemId: number, envioId: number): Promise<void> {
  await prisma.whatsappMensagem.updateMany({ where: { id: mensagemId }, data: { envioId } })
}

/**
 * O usuário escreveu na conversa depois que havia rascunhos aguardando: eles não
 * saem mais. Só rascunhos criados ANTES da mensagem.
 */
export async function superarRascunhos(userId: number, chatId: number, enviadaEm: Date): Promise<number> {
  const r = await prisma.whatsappRascunho.updateMany({
    where: { userId, chatId, status: "aguardando", criadoEm: { lt: enviadaEm } },
    data: { status: "superado" },
  })
  return r.count
}
