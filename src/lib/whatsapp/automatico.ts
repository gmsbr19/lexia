// Envio e baixa AUTOMÁTICOS (fase 4) — a metade que fala com o banco. SERVER ONLY.
// As regras moram em ./automatico-core (puro, testado); aqui só se carrega o
// contexto, se aplica a regra e se grava. Briefing: Peça 3.
//
// Garantias que o servidor impõe (não o prompt):
//  • só vale para uma mensagem que de fato compôs o disparo em andamento;
//  • regra que falha NÃO é erro: o envio vira rascunho e a baixa devolve o motivo;
//  • uma automática por conversa a cada 24 h e um comprovante (hash) por baixa, sob lock.
import { createHash } from "node:crypto"
import { Prisma } from "@prisma/client"
import { prisma } from "@/lib/db"
import { UserError } from "@/lib/errors"
import { feriadosNacionais } from "@/lib/processos/feriados"
import { lerConfigAutomacao } from "./envio"
import { getSessaoView } from "./sessoes"
import { criarRascunho, publicarEEsperarEnvio, type ResultadoEnvio } from "./rascunhos"
import { lerIds } from "./rascunho-core"
import {
  JANELA_AUTOMATICO_MS,
  MODELOS_AUTOMATICOS,
  acharFavorecido,
  avaliarBaixa,
  avaliarRecebido,
  textoModelo,
  type EntradaConversa,
  type ModeloAutomatico,
} from "./automatico-core"

/** Namespaces do advisory lock (7331–7333 já são de outros módulos). */
const LOCK_AUTOMATICO_CHAT = 7_334
const LOCK_BAIXA_LANCAMENTO = 7_335

async function feriadosDe(agora: Date): Promise<Set<string>> {
  const ano = agora.getUTCFullYear()
  const set = new Set([...feriadosNacionais(ano - 1), ...feriadosNacionais(ano), ...feriadosNacionais(ano + 1)])
  const rows = await prisma.feriado.findMany({ where: { abrangencia: "nacional" }, select: { data: true } })
  for (const r of rows) set.add(r.data.toISOString().slice(0, 10))
  return set
}

type Contexto = {
  chat: { id: number; grupo: boolean; vinculo: string | null; clienteId: number | null; clienteNome: string | null }
  gatilho: { id: number; deMim: boolean; tipo: string; midiaMime: string | null }
  conversa: EntradaConversa
}

/** Carrega a conversa e o gatilho e confere que a mensagem pertence ao disparo em andamento. */
async function carregarContexto(userId: number, chatId: number, gatilhoMensagemId: number, disparoId: number): Promise<Contexto> {
  const chat = await prisma.whatsappChat.findFirst({
    where: { id: chatId, userId },
    select: { id: true, grupo: true, vinculo: true, clienteId: true, cliente: { select: { nome: true } } },
  })
  if (!chat) throw new UserError("Conversa não encontrada")
  const g = await prisma.whatsappMensagem.findFirst({
    where: { id: gatilhoMensagemId, chatId, userId },
    select: { id: true, deMim: true, tipo: true, midiaMime: true, enviadaEm: true },
  })
  if (!g) throw new UserError("Mensagem-gatilho não encontrada nesta conversa")
  const d = await prisma.whatsappDisparo.findFirst({ where: { id: disparoId, userId }, select: { status: true, mensagemIds: true } })
  if (!d) throw new UserError("Disparo não encontrado")
  if (d.status !== "em_andamento") throw new UserError("Este disparo não está em andamento: chame `whatsapp_lote` antes.")
  if (!lerIds(d.mensagemIds).includes(g.id)) {
    throw new UserError("Esta mensagem não faz parte do disparo: o automático só vale para a mensagem que abriu o lote.")
  }
  // "O Thiago já respondeu" = deMim sem envioId depois do gatilho (as cópias do que o Lexia enviou não contam).
  const resp = await prisma.whatsappMensagem.findFirst({
    where: { chatId, userId, deMim: true, envioId: null, enviadaEm: { gt: g.enviadaEm } },
    select: { id: true },
  })
  return {
    chat: { id: chat.id, grupo: chat.grupo, vinculo: chat.vinculo, clienteId: chat.clienteId, clienteNome: chat.cliente?.nome ?? null },
    gatilho: { id: g.id, deMim: g.deMim, tipo: g.tipo, midiaMime: g.midiaMime },
    conversa: {
      chat: { grupo: chat.grupo, vinculo: chat.vinculo, clienteId: chat.clienteId },
      gatilho: { deMim: g.deMim, tipo: g.tipo, midiaMime: g.midiaMime },
      respondeuDepois: resp !== null,
    },
  }
}

// ── "Recebido!" ─────────────────────────────────────────────────────────────

export type ResultadoAutomatico =
  | { virouRascunho: false; envio: ResultadoEnvio }
  | { virouRascunho: true; regra: string; motivo: string; rascunhoId: number; token: string; baloes: string[] }

/** Conta como "já saiu uma automática": tudo menos o que falhou sem enviar nada. */
const ENVIO_VALE = ["pendente", "enviando", "enviado", "incerto"]

async function ultimoAutomatico(chatId: number): Promise<Date | null> {
  const e = await prisma.whatsappEnvio.findFirst({
    where: { chatId, tipo: "automatico", status: { in: ENVIO_VALE } },
    orderBy: { criadoEm: "desc" },
    select: { criadoEm: true },
  })
  return e?.criadoEm ?? null
}

export async function enviarAutomatico(
  userId: number,
  entrada: { chatId: number; modelo: string; gatilhoMensagemId: number; disparoId: number },
  agora = new Date(),
): Promise<ResultadoAutomatico> {
  if (!(MODELOS_AUTOMATICOS as readonly string[]).includes(entrada.modelo)) {
    throw new UserError(`Modelo desconhecido. Disponíveis: ${MODELOS_AUTOMATICOS.join(", ")}.`)
  }
  const modelo = entrada.modelo as ModeloAutomatico
  const [cfg, ctx] = await Promise.all([lerConfigAutomacao(), carregarContexto(userId, entrada.chatId, entrada.gatilhoMensagemId, entrada.disparoId)])
  const baloes = textoModelo(modelo, ctx.chat.clienteNome)

  const virarRascunho = async (regra: string, motivo: string): Promise<ResultadoAutomatico> => {
    const { rascunho, token } = await criarRascunho(userId, {
      chatId: ctx.chat.id,
      baloes,
      motivo: `Resposta automática não saiu (${motivo}) — confirme antes de enviar.`,
      mensagemIdsOrigem: [ctx.gatilho.id],
      disparoId: entrada.disparoId,
    })
    return { virouRascunho: true, regra, motivo, rascunhoId: rascunho.id, token, baloes }
  }

  const avaliar = async () =>
    avaliarRecebido({
      ...ctx.conversa,
      config: cfg,
      agora,
      feriados: await feriadosDe(agora),
      ultimoAutomaticoEm: await ultimoAutomatico(ctx.chat.id),
    })

  const r = await avaliar()
  if (!r.ok) return virarRascunho(r.regra, r.motivo)

  const sessao = await getSessaoView(userId)
  if (sessao.status !== "conectado" || !sessao.workerOnline) {
    throw new UserError("O WhatsApp não está conectado agora. Avise o usuário; não tente de novo em seguida.")
  }

  // Trava por conversa: duas chamadas juntas não mandam duas mensagens na janela de 24 h.
  const envioId = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${LOCK_AUTOMATICO_CHAT}::int, ${ctx.chat.id}::int)`
    const ult = await tx.whatsappEnvio.findFirst({
      where: { chatId: ctx.chat.id, tipo: "automatico", status: { in: ENVIO_VALE }, criadoEm: { gt: new Date(agora.getTime() - JANELA_AUTOMATICO_MS) } },
      select: { id: true },
    })
    if (ult) return null
    const e = await tx.whatsappEnvio.create({
      data: {
        userId,
        chatId: ctx.chat.id,
        disparoId: entrada.disparoId,
        tipo: "automatico",
        modelo,
        baloes: JSON.stringify(baloes),
        arquivos: "[]",
      },
      select: { id: true },
    })
    return e.id
  })
  if (envioId == null) return virarRascunho("limite_24h", "Já saiu uma mensagem automática nesta conversa nas últimas 24 horas.")
  return { virouRascunho: false, envio: await publicarEEsperarEnvio(userId, envioId) }
}

// ── Baixa ───────────────────────────────────────────────────────────────────

export type ResultadoBaixa =
  | { baixou: true; baixaId: number; lancamentoId: number; contaId: number; contaNome: string | null; valorCents: number }
  | { baixou: false; regra: string; motivo: string }

function hashDoComprovante(base64: string): string {
  return createHash("sha256").update(Buffer.from(base64, "base64")).digest("hex")
}

export async function baixaAutomatica(
  userId: number,
  entrada: {
    lancamentoId: number
    comprovanteMensagemId: number
    valorCentsLido: number
    dataPagamentoLida: string
    favorecidoLido: string
    disparoId: number
  },
  agora = new Date(),
): Promise<ResultadoBaixa> {
  const msg = await prisma.whatsappMensagem.findFirst({ where: { id: entrada.comprovanteMensagemId, userId }, select: { chatId: true } })
  if (!msg) throw new UserError("Mensagem do comprovante não encontrada")
  const [cfg, ctx] = await Promise.all([
    lerConfigAutomacao(),
    carregarContexto(userId, msg.chatId, entrada.comprovanteMensagemId, entrada.disparoId),
  ])
  const l = await prisma.lancamento.findUnique({
    where: { id: entrada.lancamentoId },
    select: { tipo: true, status: true, clienteId: true, valorCents: true, isAnomalia: true },
  })
  const emAberto =
    l && ctx.chat.clienteId != null
      ? await prisma.lancamento.count({
          where: { tipo: "entrada", status: "aberto", isAnomalia: false, clienteId: ctx.chat.clienteId, valorCents: l.valorCents },
        })
      : 0
  const lista = await prisma.favorecidoEscritorio.findMany({ where: { ativo: true } })
  const favorecido = acharFavorecido(entrada.favorecidoLido, lista)
  const midia = await prisma.whatsappMidia.findUnique({ where: { mensagemId: ctx.gatilho.id }, select: { dados: true } })
  const hash = midia ? hashDoComprovante(midia.dados) : null
  const usado = hash ? (await prisma.baixaAutomatica.findUnique({ where: { hashArquivo: hash }, select: { id: true } })) !== null : false

  const r = avaliarBaixa({
    ...ctx.conversa,
    config: cfg,
    agora,
    lancamento: l,
    emAbertoMesmoValor: emAberto,
    valorCentsLido: entrada.valorCentsLido,
    dataPagamentoLida: entrada.dataPagamentoLida,
    favorecido,
    hashJaUsado: usado,
    temBytes: hash !== null,
  })
  if (!r.ok) return { baixou: false, regra: r.regra, motivo: r.motivo }
  // avaliarBaixa só passa com favorecido achado e hash calculado.
  if (!favorecido.ok || !hash || !l) return { baixou: false, regra: "interno", motivo: "Estado inconsistente." }

  try {
    return await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${LOCK_BAIXA_LANCAMENTO}::int, ${entrada.lancamentoId}::int)`
      // Reconferência sob o lock: outra baixa pode ter fechado o lançamento agora.
      const upd = await tx.lancamento.updateMany({
        where: { id: entrada.lancamentoId, status: "aberto", tipo: "entrada", clienteId: ctx.chat.clienteId },
        data: { status: "feito", dataPagamento: new Date(entrada.dataPagamentoLida + "T12:00:00Z"), contaId: favorecido.favorecido.contaId },
      })
      if (upd.count !== 1) return { baixou: false as const, regra: "lancamento", motivo: "O lançamento não está mais em aberto." }
      const b = await tx.baixaAutomatica.create({
        data: {
          lancamentoId: entrada.lancamentoId,
          comprovanteMensagemId: ctx.gatilho.id,
          hashArquivo: hash,
          valorCentsLido: entrada.valorCentsLido,
          dataPagamentoLida: new Date(entrada.dataPagamentoLida + "T12:00:00Z"),
          favorecidoLido: entrada.favorecidoLido.trim().slice(0, 200),
          contaId: favorecido.favorecido.contaId,
          disparoId: entrada.disparoId,
        },
        select: { id: true },
      })
      const conta = await tx.conta.findUnique({ where: { id: favorecido.favorecido.contaId }, select: { nome: true } })
      return {
        baixou: true as const,
        baixaId: b.id,
        lancamentoId: entrada.lancamentoId,
        contaId: favorecido.favorecido.contaId,
        contaNome: conta?.nome ?? null,
        valorCents: l.valorCents,
      }
    })
  } catch (e) {
    // Hash único: o mesmo comprovante chegou por duas sessões ao mesmo tempo.
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
      return { baixou: false, regra: "hash", motivo: "Este comprovante já foi usado em outra baixa." }
    }
    throw e
  }
}

// ── Para a tela do lançamento ───────────────────────────────────────────────

export type BaixaView = {
  id: number
  criadoEm: string
  dataPagamento: string
  valorCents: number
  favorecidoLido: string
  contaNome: string | null
  disparoId: number | null
  desfeitaEm: string | null
}

/** A baixa automática mais recente do lançamento (ou null). */
export async function baixaDoLancamento(lancamentoId: number): Promise<BaixaView | null> {
  const b = await prisma.baixaAutomatica.findFirst({
    where: { lancamentoId },
    orderBy: { id: "desc" },
    select: {
      id: true,
      criadoEm: true,
      dataPagamentoLida: true,
      valorCentsLido: true,
      favorecidoLido: true,
      disparoId: true,
      desfeitaEm: true,
      conta: { select: { nome: true } },
    },
  })
  if (!b) return null
  return {
    id: b.id,
    criadoEm: b.criadoEm.toISOString(),
    dataPagamento: b.dataPagamentoLida.toISOString().slice(0, 10),
    valorCents: b.valorCentsLido,
    favorecidoLido: b.favorecidoLido,
    contaNome: b.conta.nome,
    disparoId: b.disparoId,
    desfeitaEm: b.desfeitaEm?.toISOString() ?? null,
  }
}

/**
 * "Desfazer baixa": volta o lançamento para em aberto e marca a baixa como desfeita.
 * Só pela tela (gestão financeira): a rotina NÃO tem esta ferramenta. O hash continua
 * gasto, então o mesmo comprovante não baixa de novo sozinho.
 */
export async function desfazerBaixa(lancamentoId: number, agora = new Date()): Promise<{ baixaId: number }> {
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${LOCK_BAIXA_LANCAMENTO}::int, ${lancamentoId}::int)`
    const b = await tx.baixaAutomatica.findFirst({ where: { lancamentoId, desfeitaEm: null }, orderBy: { id: "desc" }, select: { id: true } })
    if (!b) throw new UserError("Este lançamento não tem baixa automática a desfazer.")
    await tx.baixaAutomatica.update({ where: { id: b.id }, data: { desfeitaEm: agora } })
    await tx.lancamento.updateMany({ where: { id: lancamentoId, status: "feito" }, data: { status: "aberto", dataPagamento: null } })
    return { baixaId: b.id }
  })
}

// ── Favorecidos ─────────────────────────────────────────────────────────────

export type FavorecidoView = { id: number; nome: string; documento: string; chavePix: string | null; contaId: number; contaNome: string | null; ativo: boolean }

export async function listarFavorecidos(): Promise<FavorecidoView[]> {
  const rows = await prisma.favorecidoEscritorio.findMany({ orderBy: [{ ativo: "desc" }, { nome: "asc" }], include: { conta: { select: { nome: true } } } })
  return rows.map((f) => ({ id: f.id, nome: f.nome, documento: f.documento, chavePix: f.chavePix, contaId: f.contaId, contaNome: f.conta.nome, ativo: f.ativo }))
}

export type FavorecidoEntrada = { nome: string; documento: string; chavePix?: string | null; contaId: number; ativo?: boolean }

async function conferirConta(contaId: number): Promise<void> {
  const c = await prisma.conta.findUnique({ where: { id: contaId }, select: { ativo: true } })
  if (!c || !c.ativo) throw new UserError("Conta não encontrada ou inativa.")
}

const soDigitos = (s: string) => s.replace(/\D/g, "")

export async function criarFavorecido(e: FavorecidoEntrada): Promise<{ id: number }> {
  await conferirConta(e.contaId)
  const f = await prisma.favorecidoEscritorio.create({
    data: { nome: e.nome.trim(), documento: soDigitos(e.documento), chavePix: e.chavePix?.trim() || null, contaId: e.contaId, ativo: e.ativo ?? true },
    select: { id: true },
  })
  return f
}

export async function atualizarFavorecido(id: number, e: Partial<FavorecidoEntrada>): Promise<{ id: number }> {
  if (e.contaId !== undefined) await conferirConta(e.contaId)
  const existe = await prisma.favorecidoEscritorio.findUnique({ where: { id }, select: { id: true } })
  if (!existe) throw new UserError("Favorecido não encontrado")
  await prisma.favorecidoEscritorio.update({
    where: { id },
    data: {
      ...(e.nome !== undefined ? { nome: e.nome.trim() } : {}),
      ...(e.documento !== undefined ? { documento: soDigitos(e.documento) } : {}),
      ...(e.chavePix !== undefined ? { chavePix: e.chavePix?.trim() || null } : {}),
      ...(e.contaId !== undefined ? { contaId: e.contaId } : {}),
      ...(e.ativo !== undefined ? { ativo: e.ativo } : {}),
    },
  })
  return { id }
}

export async function excluirFavorecido(id: number): Promise<{ id: number }> {
  const r = await prisma.favorecidoEscritorio.deleteMany({ where: { id } })
  if (r.count !== 1) throw new UserError("Favorecido não encontrado")
  return { id }
}
