// Rascunhos de resposta e aprovação por link — a metade que fala com o banco.
// SERVER ONLY. Núcleo puro em ./rascunho-core e ./disparo-core.
//
// PLANO B (docs/whatsapp-envio-plano.md, decisão 8): a sessão da rotina cria o
// rascunho e recebe um link de uso único; o envio só acontece quando o DONO,
// logado, aprova na página. Nenhuma função daqui é chamada por uma ferramenta
// MCP para ENVIAR: `aprovarEnvio` só é chamada pela rota da página, que
// resolve o usuário da SESSÃO.
//
// Toda função recebe o `userId` e filtra por ele; um id de outro usuário
// responde "não encontrado", nunca "sem permissão".
import { prisma } from "@/lib/db"
import { UserError } from "@/lib/errors"
import { publicarComando, getSessaoView } from "./sessoes"
import { iniciarLote, concluirLote } from "./disparo-core"
import { resolverEntradas } from "./arquivos"
import {
  arquivosIguais,
  descreverArquivo,
  lerArquivos,
  serializarArquivos,
  tipoDeEnvio,
  type ArquivoEntrada,
  type ArquivoRef,
} from "./arquivos-core"
import {
  TOKEN_VALIDADE_MS,
  foiSuperado,
  gerarTokenAprovacao,
  baloesIguais,
  hashToken,
  lerIds,
  lerLista,
  normalizarBaloes,
  problemaDoRascunho,
  textoDoProblema,
  tokenPlausivel,
  tokenUtil,
} from "./rascunho-core"

const NAO_ENCONTRADO = "Rascunho não encontrado"

export type RascunhoView = {
  id: number
  chatId: number
  conversa: { nome: string | null; telefone: string | null; grupo: boolean; cliente: string | null; vinculo: string | null }
  baloes: string[]
  arquivos: ArquivoView[]
  responderA: { mensagemId: number; texto: string | null; autor: string | null } | null
  motivo: string
  status: string
  criadoEm: Date
  expiraEm: Date
  erro: string | null
}

/** Arquivo como a tela o mostra: sem itemId/eTag (são do servidor). */
export type ArquivoView = { nome: string; mime: string; tamanho: number; origem: ArquivoRef["origem"]; envioComo: "imagem" | "documento"; resumo: string }

export function paraArquivoView(a: ArquivoRef): ArquivoView {
  return { nome: a.nome, mime: a.mime, tamanho: a.tamanho, origem: a.origem, envioComo: tipoDeEnvio(a.mime, a.tamanho), resumo: descreverArquivo(a) }
}

const SELECT_RASCUNHO = {
  id: true,
  userId: true,
  chatId: true,
  baloes: true,
  arquivos: true,
  responderA: true,
  motivo: true,
  status: true,
  criadoEm: true,
  erro: true,
  tokenExpiraEm: true,
  tokenUsadoEm: true,
  disparoId: true,
  chat: { select: { nome: true, telefone: true, jid: true, grupo: true, vinculo: true, cliente: { select: { nome: true } } } },
} as const

type RascunhoRow = {
  id: number
  userId: number
  chatId: number
  baloes: string
  arquivos: string
  responderA: string | null
  motivo: string
  status: string
  criadoEm: Date
  erro: string | null
  tokenExpiraEm: Date | null
  tokenUsadoEm: Date | null
  disparoId: number | null
  chat: {
    nome: string | null
    telefone: string | null
    jid: string
    grupo: boolean
    vinculo: string | null
    cliente: { nome: string } | null
  }
}

async function paraView(r: RascunhoRow): Promise<RascunhoView> {
  let responderA: RascunhoView["responderA"] = null
  if (r.responderA) {
    const m = await prisma.whatsappMensagem.findFirst({
      where: { chatId: r.chatId, userId: r.userId, msgId: r.responderA },
      select: { id: true, texto: true, autorNome: true, deMim: true },
    })
    if (m) responderA = { mensagemId: m.id, texto: m.texto, autor: m.deMim ? "eu" : m.autorNome }
  }
  return {
    id: r.id,
    chatId: r.chatId,
    conversa: {
      nome: r.chat.nome,
      telefone: r.chat.telefone,
      grupo: r.chat.grupo,
      cliente: r.chat.cliente?.nome ?? null,
      vinculo: r.chat.vinculo,
    },
    baloes: lerLista(r.baloes),
    arquivos: lerArquivos(r.arquivos).map(paraArquivoView),
    responderA,
    motivo: r.motivo,
    status: r.status,
    criadoEm: r.criadoEm,
    expiraEm: r.tokenExpiraEm ?? new Date(r.criadoEm.getTime() + TOKEN_VALIDADE_MS),
    erro: r.erro,
  }
}

// ── Criar / editar / descartar (chamadas pela sessão da rotina) ─────────────

export type NovoRascunho = {
  chatId: number
  baloes: unknown
  /** Arquivos a mandar depois dos balões (OneDrive ou anexo de mensagem). */
  arquivos?: ArquivoEntrada[]
  /** `WhatsappMensagem.id` da mensagem a citar na primeira bolha. */
  responderAMensagemId?: number | null
  motivo: string
  mensagemIdsOrigem?: number[]
  disparoId?: number | null
}

/** Cria o rascunho e o link. NADA é enviado. O token só existe nesta resposta. */
export async function criarRascunho(
  userId: number,
  entrada: NovoRascunho,
  agora = new Date(),
): Promise<{ rascunho: RascunhoView; token: string }> {
  const entradas = entrada.arquivos ?? []
  const b = normalizarBaloes(entrada.baloes, { semTexto: entradas.length > 0 })
  if (!b.ok) throw new UserError(b.erro)
  const motivo = entrada.motivo.trim()
  if (!motivo) throw new UserError("Diga o motivo do rascunho (o que o contato pediu e por que esta resposta).")

  const chat = await prisma.whatsappChat.findFirst({ where: { id: entrada.chatId, userId }, select: { id: true, monitorar: true } })
  if (!chat) throw new UserError("Conversa não encontrada")

  let responderA: string | null = null
  if (entrada.responderAMensagemId) {
    const m = await prisma.whatsappMensagem.findFirst({
      where: { id: entrada.responderAMensagemId, chatId: chat.id, userId },
      select: { msgId: true },
    })
    if (!m) throw new UserError("`responderA` não é uma mensagem desta conversa.")
    responderA = m.msgId
  }

  if (entrada.disparoId) {
    const d = await prisma.whatsappDisparo.findFirst({ where: { id: entrada.disparoId, userId }, select: { status: true } })
    if (!d) throw new UserError("Disparo não encontrado")
    if (d.status !== "em_andamento") {
      throw new UserError("Este disparo não está em andamento: chame `whatsapp_lote` antes de criar rascunhos.")
    }
  }

  const arquivos = await resolverEntradas(userId, entradas)

  const { token, hash } = gerarTokenAprovacao()
  const r = await prisma.whatsappRascunho.create({
    data: {
      userId,
      chatId: chat.id,
      baloes: JSON.stringify(b.baloes),
      arquivos: serializarArquivos(arquivos),
      responderA,
      motivo: motivo.slice(0, 1_000),
      mensagemIdsOrigem: JSON.stringify((entrada.mensagemIdsOrigem ?? []).slice(0, 200)),
      disparoId: entrada.disparoId ?? null,
      criadoEm: agora,
      tokenHash: hash,
      tokenExpiraEm: new Date(agora.getTime() + TOKEN_VALIDADE_MS),
    },
    select: SELECT_RASCUNHO,
  })
  return { rascunho: await paraView(r), token }
}

async function meuRascunho(userId: number, id: number): Promise<RascunhoRow> {
  const r = await prisma.whatsappRascunho.findFirst({ where: { id, userId }, select: SELECT_RASCUNHO })
  if (!r) throw new UserError(NAO_ENCONTRADO)
  return r
}

function exigirAguardando(r: RascunhoRow, agora: Date): void {
  const p = problemaDoRascunho(r, agora)
  if (p) throw new UserError(textoDoProblema(r.status, p))
}

/** Ajusta um rascunho aguardando. O link continua o mesmo (e válido). */
export async function editarRascunho(
  userId: number,
  id: number,
  patch: { baloes?: unknown; arquivos?: ArquivoEntrada[]; responderAMensagemId?: number | null; motivo?: string },
  agora = new Date(),
): Promise<RascunhoView> {
  const r = await meuRascunho(userId, id)
  exigirAguardando(r, agora)
  const data: { baloes?: string; arquivos?: string; responderA?: string | null; motivo?: string } = {}
  // Troca de arquivos = lista nova inteira ([] tira todos). O que fica precisa ter texto OU arquivo.
  let arquivosFinal = lerArquivos(r.arquivos)
  if (patch.arquivos !== undefined) {
    arquivosFinal = await resolverEntradas(userId, patch.arquivos)
    data.arquivos = serializarArquivos(arquivosFinal)
  }
  if (patch.baloes !== undefined) {
    const b = normalizarBaloes(patch.baloes, { semTexto: arquivosFinal.length > 0 })
    if (!b.ok) throw new UserError(b.erro)
    data.baloes = JSON.stringify(b.baloes)
  } else if (patch.arquivos !== undefined && arquivosFinal.length === 0 && lerLista(r.baloes).length === 0) {
    throw new UserError("O rascunho ficaria sem texto e sem arquivo.")
  }
  if (patch.responderAMensagemId !== undefined) {
    if (patch.responderAMensagemId === null) data.responderA = null
    else {
      const m = await prisma.whatsappMensagem.findFirst({
        where: { id: patch.responderAMensagemId, chatId: r.chatId, userId },
        select: { msgId: true },
      })
      if (!m) throw new UserError("`responderA` não é uma mensagem desta conversa.")
      data.responderA = m.msgId
    }
  }
  if (patch.motivo !== undefined) {
    const m = patch.motivo.trim()
    if (!m) throw new UserError("O motivo não pode ficar vazio.")
    data.motivo = m.slice(0, 1_000)
  }
  if (!Object.keys(data).length) throw new UserError("Nada para alterar.")
  const upd = await prisma.whatsappRascunho.update({ where: { id }, data, select: SELECT_RASCUNHO })
  return paraView(upd)
}

/** Descarta um rascunho aguardando e invalida o link. */
export async function descartarRascunho(userId: number, id: number, motivo?: string): Promise<{ id: number }> {
  await meuRascunho(userId, id)
  const r = await prisma.whatsappRascunho.updateMany({
    where: { id, userId, status: "aguardando" },
    data: { status: "descartado", tokenUsadoEm: new Date(), ...(motivo ? { erro: motivo.slice(0, 500) } : {}) },
  })
  if (r.count !== 1) throw new UserError("Este rascunho não está mais aguardando.")
  return { id }
}

// ── Lote (disparo) ──────────────────────────────────────────────────────────

/** `whatsapp_lote`: assume o disparo. A SEGUNDA sessão para o mesmo disparo é recusada. */
export async function assumirDisparo(userId: number, disparoId: number, agora = new Date()) {
  const d = await prisma.whatsappDisparo.findFirst({ where: { id: disparoId, userId } })
  if (!d) throw new UserError("Disparo não encontrado")
  const pode = iniciarLote(d.status)
  if (!pode.ok) throw new UserError(pode.motivo)
  // Reivindicação atômica: duas sessões chegando juntas — só uma vence.
  const r = await prisma.whatsappDisparo.updateMany({
    where: { id: disparoId, userId, status: { in: ["disparado", "incerto"] } },
    data: { status: "em_andamento", iniciadoEm: agora },
  })
  if (r.count !== 1) throw new UserError("Este disparo já está em andamento em outra sessão. Não repita: encerre esta sessão.")
  return { ...d, mensagemIds: lerIds(d.mensagemIds), chatIds: lerIds(d.chatIds) }
}

/** `whatsapp_concluir_lote`: fecha o disparo e grava o resumo. */
export async function concluirDisparo(userId: number, disparoId: number, resumo: string, agora = new Date()) {
  const d = await prisma.whatsappDisparo.findFirst({ where: { id: disparoId, userId }, select: { status: true } })
  if (!d) throw new UserError("Disparo não encontrado")
  const pode = concluirLote(d.status)
  if (!pode.ok) throw new UserError(pode.motivo)
  await prisma.whatsappDisparo.update({
    where: { id: disparoId },
    data: {
      resumo: resumo.trim().slice(0, 4_000),
      concluidoEm: agora,
      // Expirado mantém o estado: o próximo já foi liberado quando expirou.
      ...(pode.liberaProximo ? { status: "concluido" } : {}),
    },
  })
  return { disparoId, liberouProximo: pode.liberaProximo }
}

// ── Página de aprovação (chamadas com a SESSÃO do dono) ─────────────────────

export type ConsultaAprovacao =
  | { ok: true; rascunho: RascunhoView }
  | { ok: false; motivo: string; rascunho?: RascunhoView }

/**
 * Carrega o rascunho do link. Confere token, dono, estado e prazo, e marca
 * `superado` na hora se o usuário já respondeu a conversa. Não consome o token.
 */
export async function consultarAprovacao(userId: number, token: string, agora = new Date()): Promise<ConsultaAprovacao> {
  if (!tokenPlausivel(token)) return { ok: false, motivo: "Link inválido." }
  const r = await prisma.whatsappRascunho.findUnique({ where: { tokenHash: hashToken(token) }, select: SELECT_RASCUNHO })
  // Link de outro usuário = mesma resposta de link inexistente.
  if (!r || r.userId !== userId) return { ok: false, motivo: "Link inválido." }
  const view = await paraView(r)
  const p = problemaDoRascunho(r, agora)
  if (p) return { ok: false, motivo: textoDoProblema(r.status, p), rascunho: view }
  if (!tokenUtil(r, agora)) return { ok: false, motivo: "Este link já foi usado ou venceu.", rascunho: view }
  if (await superarSeRespondeu(r)) {
    return { ok: false, motivo: textoDoProblema("superado", "nao_aguardando"), rascunho: { ...view, status: "superado" } }
  }
  return { ok: true, rascunho: view }
}

async function superarSeRespondeu(r: RascunhoRow): Promise<boolean> {
  const recentes = await prisma.whatsappMensagem.findMany({
    where: { chatId: r.chatId, userId: r.userId, deMim: true, envioId: null, enviadaEm: { gt: r.criadoEm } },
    select: { deMim: true, envioId: true, enviadaEm: true },
    take: 1,
  })
  if (!foiSuperado(r.criadoEm, recentes)) return false
  await prisma.whatsappRascunho.updateMany({ where: { id: r.id, status: "aguardando" }, data: { status: "superado" } })
  return true
}

export type ResultadoEnvio =
  | { estado: "enviado" | "enviando" | "incerto" | "falhou"; envioId: number; erro?: string }

const ESPERA_ENVIO_MS = 20_000

/**
 * O clique em "Enviar" / "Editar e enviar". Consome o token, grava o envio
 * `pendente`, toca o worker e espera um pouco pelo resultado.
 *
 * `baloes` (opcional) é a edição feita na página; vale como o texto final.
 */
export async function aprovarEnvio(
  userId: number,
  email: string,
  token: string,
  baloes?: unknown,
  agora = new Date(),
): Promise<ResultadoEnvio> {
  const c = await consultarAprovacao(userId, token, agora)
  if (!c.ok) throw new UserError(c.motivo)
  const r = c.rascunho

  let final = r.baloes
  if (baloes !== undefined) {
    const b = normalizarBaloes(baloes, { semTexto: r.arquivos.length > 0 })
    if (!b.ok) throw new UserError(b.erro)
    final = b.baloes
  }

  // Sem conexão não gasta o link: o usuário volta e tenta de novo.
  const sessao = await getSessaoView(userId)
  if (sessao.status !== "conectado" || !sessao.workerOnline) {
    throw new UserError("O WhatsApp não está conectado agora. Conecte em /whatsapp/conectar e tente de novo — o link continua valendo.")
  }

  // Uso único, atômico: dois cliques juntos — só um envia.
  const claim = await prisma.whatsappRascunho.updateMany({
    where: { id: r.id, userId, status: "aguardando", tokenUsadoEm: null, tokenHash: hashToken(token) },
    data: { tokenUsadoEm: agora, baloes: JSON.stringify(final) },
  })
  if (claim.count !== 1) throw new UserError("Este link já foi usado.")

  return enfileirarEEsperar(userId, r.id, r.chatId, final, email)
}

/** Arquivos guardados no rascunho (o envio usa estes, nunca o que a tela repete). */
async function arquivosDoRascunho(rascunhoId: number): Promise<string> {
  return (await prisma.whatsappRascunho.findUnique({ where: { id: rascunhoId }, select: { arquivos: true } }))?.arquivos ?? "[]"
}

/** Grava o envio `pendente`, toca o worker e espera um pouco pelo resultado. */
async function enfileirarEEsperar(
  userId: number,
  rascunhoId: number,
  chatId: number,
  final: string[],
  aprovadoPor: string,
): Promise<ResultadoEnvio> {
  const disparoId = (await prisma.whatsappRascunho.findUnique({ where: { id: rascunhoId }, select: { disparoId: true } }))?.disparoId ?? null
  const envio = await prisma.whatsappEnvio.create({
    data: {
      userId,
      chatId,
      rascunhoId,
      disparoId,
      tipo: "aprovado",
      baloes: JSON.stringify(final),
      arquivos: await arquivosDoRascunho(rascunhoId),
      aprovadoPor,
    },
    select: { id: true },
  })
  return publicarEEsperarEnvio(userId, envio.id)
}

/** Toca o worker e espera um pouco pelo resultado de um envio já gravado `pendente`. */
export async function publicarEEsperarEnvio(userId: number, envioId: number): Promise<ResultadoEnvio> {
  await publicarComando({ tipo: "enviar", userId })

  const ate = Date.now() + ESPERA_ENVIO_MS
  while (Date.now() < ate) {
    await new Promise((res) => setTimeout(res, 500))
    const e = await prisma.whatsappEnvio.findUnique({ where: { id: envioId }, select: { status: true, erro: true } })
    if (!e) break
    if (e.status === "enviado") return { estado: "enviado", envioId }
    if (e.status === "falhou" || e.status === "incerto") {
      return { estado: e.status, envioId, ...(e.erro ? { erro: e.erro } : {}) }
    }
  }
  return { estado: "enviando", envioId }
}

/** Marca de quem aprovou quando a aprovação foi dada na conversa com o Claude. */
export const APROVADO_NO_CHAT = "claude-chat"

/**
 * Aprovação NA CONVERSA com o Claude (sessão da rotina). O usuário diz "aprovo" no chat e a
 * sessão chama `whatsapp_enviar`. O servidor NÃO consegue provar que foi uma pessoa quem aprovou —
 * a aprovação é garantida pela instrução da rotina, não por código. O que o servidor impõe, para
 * limitar o estrago de uma sessão induzida por texto de terceiros:
 *  • só texto IDÊNTICO ao rascunho salvo, e só na conversa do rascunho (edição = `whatsapp_rascunho_editar`
 *    antes, para o texto final ficar registrado);
 *  • rascunho aguardando, com menos de 24 h e não superado;
 *  • o lote do rascunho já concluído (`whatsapp_concluir_lote` antes de enviar);
 *  • uma vez por rascunho; WhatsApp conectado; limite por minuto no worker.
 */
export async function enviarRascunhoNoChat(
  userId: number,
  entrada: { rascunhoId: number; chatId: number; baloes: unknown; arquivos?: unknown },
  agora = new Date(),
): Promise<ResultadoEnvio> {
  const r = await meuRascunho(userId, entrada.rascunhoId)
  if (r.chatId !== entrada.chatId) throw new UserError("`chatId` não é o da conversa deste rascunho.")
  exigirAguardando(r, agora)
  if (await superarSeRespondeu(r)) throw new UserError(textoDoProblema("superado", "nao_aguardando"))
  const salvos = lerLista(r.baloes)
  if (!baloesIguais(salvos, entrada.baloes)) {
    throw new UserError("Os balões não são idênticos ao rascunho salvo. Se o usuário pediu mudança, use `whatsapp_rascunho_editar` e envie o texto final.")
  }
  if (!arquivosIguais(lerArquivos(r.arquivos), entrada.arquivos)) {
    throw new UserError("Os arquivos não são idênticos aos do rascunho salvo (repita `itemId`/`mensagemId` na mesma ordem). Para mudar, use `whatsapp_rascunho_editar`.")
  }
  if (r.disparoId) {
    const d = await prisma.whatsappDisparo.findUnique({ where: { id: r.disparoId }, select: { status: true } })
    if (d?.status === "em_andamento" || d?.status === "disparado") {
      throw new UserError("Conclua o lote com `whatsapp_concluir_lote` antes de enviar: primeiro mostre as sugestões ao usuário e espere a aprovação dele no chat.")
    }
  }
  const sessao = await getSessaoView(userId)
  if (sessao.status !== "conectado" || !sessao.workerOnline) {
    throw new UserError("O WhatsApp não está conectado agora. Avise o usuário; não tente de novo em seguida.")
  }
  const claim = await prisma.whatsappRascunho.updateMany({
    where: { id: r.id, userId, status: "aguardando", tokenUsadoEm: null },
    data: { tokenUsadoEm: agora },
  })
  if (claim.count !== 1) throw new UserError("Este rascunho já foi usado.")
  return enfileirarEEsperar(userId, r.id, r.chatId, salvos, APROVADO_NO_CHAT)
}

/** "Descartar" na página. */
export async function descartarPorToken(userId: number, token: string): Promise<{ id: number }> {
  if (!tokenPlausivel(token)) throw new UserError("Link inválido.")
  const r = await prisma.whatsappRascunho.findUnique({ where: { tokenHash: hashToken(token) }, select: { id: true, userId: true } })
  if (!r || r.userId !== userId) throw new UserError("Link inválido.")
  return descartarRascunho(userId, r.id)
}

// ── Para a tela da conversa ─────────────────────────────────────────────────

/** Rascunhos aguardando desta conversa (o link não é recuperável: só o hash existe). */
export async function rascunhosDaConversa(userId: number, chatId: number): Promise<RascunhoView[]> {
  const rows = await prisma.whatsappRascunho.findMany({
    where: { userId, chatId, status: "aguardando" },
    orderBy: { id: "desc" },
    take: 20,
    select: SELECT_RASCUNHO,
  })
  const agora = new Date()
  return Promise.all(rows.filter((r) => !problemaDoRascunho(r, agora)).map(paraView))
}
