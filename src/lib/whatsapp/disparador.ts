// DISPARADOR (fase 2): liga o detector puro ao banco e à API da rotina.
// SERVER ONLY, sem Baileys — roda no WORKER (único processo contínuo), na batida
// do heartbeat. Spec: docs/whatsapp-envio-plano.md (fase 2).
import { prisma } from "@/lib/db"
import { env } from "@/lib/env"
import { log } from "@/lib/log"
import { feriadosNacionais } from "@/lib/processos/feriados"
import { AUTOMACAO_KEY, lerAutomacao, type AutomacaoConfig } from "./automacao-core"
import {
  JANELA_PENDENTES_H,
  PENDENTE_PRESO_MIN,
  decidirDisparo,
  disparoOcupa,
  disparosNaUltimaHora,
  textoDoMotivo,
  type Decisao,
  type DisparoRecente,
  type MotivoEspera,
} from "./detector-core"
import { disparoExpirou } from "./disparo-core"
import { dispararRotina } from "./rotina-api"

const H = 3_600_000

/** Lê a config direto do AppSetting: o worker não pode importar settings.ts (puxa o grafo do financeiro). */
async function getAutomacaoConfig(): Promise<AutomacaoConfig> {
  const row = await prisma.appSetting.findUnique({ where: { key: AUTOMACAO_KEY } })
  let cru: unknown = null
  try {
    cru = row ? JSON.parse(row.value) : null
  } catch {
    /* blob estragado = padrão seguro (nada dispara) */
  }
  return lerAutomacao(cru)
}

function lerIds(json: string): number[] {
  try {
    const v: unknown = JSON.parse(json)
    return Array.isArray(v) ? v.filter((n): n is number => Number.isInteger(n)) : []
  } catch {
    return []
  }
}

async function feriadosDe(agora: Date): Promise<Set<string>> {
  const ano = agora.getUTCFullYear()
  const set = new Set([...feriadosNacionais(ano - 1), ...feriadosNacionais(ano), ...feriadosNacionais(ano + 1)])
  const rows = await prisma.feriado.findMany({ where: { abrangencia: "nacional" }, select: { data: true } })
  for (const r of rows) set.add(r.data.toISOString().slice(0, 10))
  return set
}

/**
 * Varre os disparos que ficaram presos: `pendente` há mais que o razoável (a
 * chamada à API morreu no meio — pode ter aberto sessão) vira `incerto`, e o que
 * ocupa a vez além do prazo vira `expirado`, soltando o próximo.
 */
export async function varrerDisparosPresos(userId: number, expiraMin: number, agora: Date): Promise<void> {
  await prisma.whatsappDisparo.updateMany({
    where: { userId, status: "pendente", criadoEm: { lt: new Date(agora.getTime() - PENDENTE_PRESO_MIN * 60_000) } },
    data: { status: "incerto", erro: "A chamada à API foi interrompida antes de uma resposta.", disparadoEm: agora },
  })
  const ativos = await prisma.whatsappDisparo.findMany({
    where: { userId, status: { in: ["disparado", "em_andamento", "incerto"] } },
    select: { id: true, status: true, criadoEm: true, disparadoEm: true },
  })
  for (const d of ativos) {
    if (!disparoExpirou(d.disparadoEm ?? d.criadoEm, agora, expiraMin)) continue
    // Condicional ao estado lido: uma conclusão que chegou agora não é sobrescrita.
    await prisma.whatsappDisparo.updateMany({ where: { id: d.id, status: d.status }, data: { status: "expirado" } })
    log.warn({ disparoId: d.id }, "disparo do WhatsApp expirou sem conclusão — liberando o próximo")
  }
}

/** Reúne o que o detector precisa e decide (sem disparar). */
export async function avaliarDisparo(agora: Date): Promise<{ userId: number | null; decisao: Decisao }> {
  const config = await getAutomacaoConfig()
  const userId = config.userId
  if (userId == null) return { userId: null, decisao: decidirDisparo({ config, agora, pendentes: [], respostaEm: new Map(), disparos: [], feriados: new Set() }) }

  const desde = new Date(agora.getTime() - JANELA_PENDENTES_H * H)
  const recentes = await prisma.whatsappDisparo.findMany({
    where: { userId, criadoEm: { gte: new Date(agora.getTime() - 48 * H) } },
    select: { status: true, criadoEm: true, disparadoEm: true, mensagemIds: true },
  })
  // Já cobertas por um disparo (qualquer estado menos `falhou`, que não abriu sessão).
  const cobertas = new Set<number>()
  for (const d of recentes) if (d.status !== "falhou") for (const id of lerIds(d.mensagemIds)) cobertas.add(id)

  const candidatas = await prisma.whatsappMensagem.findMany({
    where: {
      userId,
      deMim: false,
      origem: "aovivo",
      createdAt: { gte: desde },
      chat: { monitorar: true },
    },
    select: { id: true, chatId: true, enviadaEm: true },
    orderBy: { id: "asc" },
    take: 5_000,
  })
  const pendentes = candidatas.filter((m) => !cobertas.has(m.id))

  const respostaEm = new Map<number, Date>()
  if (pendentes.length) {
    const respostas = await prisma.whatsappMensagem.groupBy({
      by: ["chatId"],
      where: { userId, deMim: true, envioId: null, chatId: { in: [...new Set(pendentes.map((m) => m.chatId))] } },
      _max: { enviadaEm: true },
    })
    for (const r of respostas) if (r._max.enviadaEm) respostaEm.set(r.chatId, r._max.enviadaEm)
  }

  const disparos: DisparoRecente[] = recentes.map((d) => ({ status: d.status, criadoEm: d.criadoEm, disparadoEm: d.disparadoEm }))
  const decisao = decidirDisparo({ config, agora, pendentes, respostaEm, disparos, feriados: await feriadosDe(agora) })
  return { userId, decisao }
}

let verificando = false

/**
 * Uma verificação: expira o que ficou preso, decide e, se for o caso, cria o
 * disparo (`pendente`) e chama a rotina. Reentrância bloqueada: a chamada à API
 * pode demorar mais que uma batida do heartbeat.
 */
export async function verificarDisparos(agora = new Date()): Promise<Decisao | null> {
  if (verificando) return null
  verificando = true
  try {
    const config = await getAutomacaoConfig()
    if (config.userId != null) await varrerDisparosPresos(config.userId, config.expiraDisparoMin, agora)
    const { userId, decisao } = await avaliarDisparo(agora)
    if (userId == null || decisao.acao !== "disparar") return decisao

    const url = env.ROUTINE_FIRE_URL
    const token = env.ROUTINE_FIRE_TOKEN
    if (!url || !token) {
      log.warn("ROUTINE_FIRE_URL/ROUTINE_FIRE_TOKEN ausentes — o lote do WhatsApp não foi disparado")
      return { acao: "esperar", motivo: "rotina_nao_configurada", fila: decisao.fila }
    }

    // Reivindica o lote ANTES da chamada: se o worker cair no meio, o disparo
    // fica `pendente` (varrido para `incerto`) e as mensagens não voltam à fila.
    const d = await prisma.whatsappDisparo.create({
      data: {
        userId,
        status: "pendente",
        mensagemIds: JSON.stringify(decisao.mensagemIds),
        chatIds: JSON.stringify(decisao.chatIds),
        criadoEm: agora,
      },
      select: { id: true },
    })
    const r = await dispararRotina({
      url,
      token,
      texto: `disparoId=${d.id}`,
      versao: env.ROUTINE_FIRE_VERSION,
      beta: env.ROUTINE_FIRE_BETA ?? "experimental-cc-routine-2026-04-01",
    })
    const quando = new Date()
    if (r.tipo === "aceito") {
      await prisma.whatsappDisparo.update({
        where: { id: d.id },
        data: { status: "disparado", disparadoEm: quando, sessionId: r.sessionId, sessionUrl: r.sessionUrl },
      })
      log.info({ disparoId: d.id, conversas: decisao.chatIds.length, mensagens: decisao.mensagemIds.length }, "lote do WhatsApp disparado")
    } else if (r.tipo === "incerto") {
      await prisma.whatsappDisparo.update({
        where: { id: d.id },
        data: { status: "incerto", disparadoEm: quando, erro: r.motivo },
      })
      log.warn({ disparoId: d.id }, "disparo do WhatsApp incerto (sem resposta da API; sem retry)")
    } else {
      await prisma.whatsappDisparo.update({ where: { id: d.id }, data: { status: "falhou", erro: r.motivo } })
      log.error({ disparoId: d.id, status: r.status }, "disparo do WhatsApp falhou")
    }
    return decisao
  } finally {
    verificando = false
  }
}

// ── Avisos para a tela ──────────────────────────────────────────────────────

export interface StatusDisparador {
  configurado: boolean // há dono da rotina
  fila: { mensagens: number; conversas: number }
  espera: { motivo: MotivoEspera; texto: string } | null
  tetoHora: { usados: number; teto: number; atingido: boolean }
  aguardandoAprovacao: number
  ultimo: { id: number; status: string; sessionUrl: string | null; criadoEm: string; erro: string | null } | null
  sessaoAtiva: { id: number; sessionUrl: string | null } | null
}

/** Foto do disparador para o usuário da sessão (só faz sentido para o dono da rotina). */
export async function statusDisparador(userId: number, agora = new Date()): Promise<StatusDisparador> {
  const config = await getAutomacaoConfig()
  const dono = config.userId === userId
  const [aguardandoAprovacao, recentes] = await Promise.all([
    prisma.whatsappRascunho.count({ where: { userId, status: "aguardando", criadoEm: { gte: new Date(agora.getTime() - 24 * H) } } }),
    prisma.whatsappDisparo.findMany({
      where: { userId, criadoEm: { gte: new Date(agora.getTime() - 48 * H) } },
      orderBy: { id: "desc" },
      select: { id: true, status: true, sessionUrl: true, criadoEm: true, disparadoEm: true, erro: true },
    }),
  ])
  const base = {
    configurado: dono,
    aguardandoAprovacao,
  }
  const ultimo = recentes[0]
    ? { id: recentes[0].id, status: recentes[0].status, sessionUrl: recentes[0].sessionUrl, criadoEm: recentes[0].criadoEm.toISOString(), erro: recentes[0].erro }
    : null
  const ativo = recentes.find((d) => disparoOcupa(d, agora, config.expiraDisparoMin))
  const sessaoAtiva = ativo ? { id: ativo.id, sessionUrl: ativo.sessionUrl } : null
  if (!dono) {
    return { ...base, fila: { mensagens: 0, conversas: 0 }, espera: null, tetoHora: { usados: 0, teto: config.tetoDisparosHora, atingido: false }, ultimo, sessaoAtiva }
  }
  const { decisao } = await avaliarDisparo(agora)
  const usados = disparosNaUltimaHora(recentes, agora)
  return {
    ...base,
    fila: decisao.fila,
    espera: decisao.acao === "esperar" ? { motivo: decisao.motivo, texto: textoDoMotivo(decisao.motivo) } : null,
    tetoHora: { usados, teto: config.tetoDisparosHora, atingido: usados >= config.tetoDisparosHora },
    ultimo,
    sessaoAtiva,
  }
}
