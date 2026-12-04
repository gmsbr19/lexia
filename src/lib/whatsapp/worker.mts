// WhatsApp — o WORKER. Um processo Node contínuo, FORA do app web, que mantém
// uma conexão Baileys por usuário. Entrada: `npm run whatsapp:worker`
// (scripts/whatsapp-worker.mts). SERVER ONLY.
//
// POR QUE é um processo separado: cada sessão é um WebSocket permanente com o
// WhatsApp. Isso não cabe num app request-driven (o Next encerra o trabalho
// quando a resposta sai) nem em serverless.
//
// POR QUE este arquivo é `.mts` e não `.ts`: o Baileys 7 é ESM-only e carrega
// WASM (`whatsapp-rust-bridge`), cujo package.json só declara a condição
// `import`. Importado de um módulo CJS — que é o que um `.ts` é neste pacote —
// a resolução falha com ERR_PACKAGE_PATH_NOT_EXPORTED (medido). Então todo
// arquivo que toca o Baileys é `.mts`; o resto do módulo fica em `.ts` normal e
// é compartilhado com o app web.
//
// INSTÂNCIA ÚNICA: duas conexões da mesma sessão se derrubam mutuamente, então o
// worker toma um `pg_advisory_lock` ao subir e SAI se não conseguir.
import makeWASocket, {
  Browsers,
  BufferJSON,
  downloadMediaMessage,
  fetchLatestBaileysVersion,
  generateMessageIDV2,
  fetchLatestWaWebVersion,
  initAuthCreds,
  jidNormalizedUser,
  makeCacheableSignalKeyStore,
  proto,
  type AuthenticationCreds,
  type Chat,
  type Contact,
  type SignalDataSet,
  type SignalDataTypeMap,
  type SignalKeyStore,
  type WAMessage,
  type WASocket,
} from "@whiskeysockets/baileys"
import { Client } from "pg"
import pino from "pino"
import { prisma } from "../db"
import { HISTORICO_FILA_INTERVALO_MS, MENSAGENS_HISTORICO, SYNC, decidirFechamento, decidirSubstituicao, motivoDaQueda, sessaoPareada, limiteDoHistorico, decidirRetomada, motivoRecusa, ehDifusao, ehGrupo, ehLid, jidParaNumero, lerComando, normalizarTelefone, podePedirHistorico, truncarErro } from "./core"
import { verificarDisparos } from "./disparador"
import { cifrar, contextoAuth, decifrar, lerChaveAuth } from "./cripto"
import {
  carregarChats,
  faxinaRetencao,
  gravarMensagem,
  limparIndiceTelefones,
  registrarAncora,
  salvarChat,
  salvarMidia,
  type ChatCache,
  type ChatEntrada,
} from "./ingestao"
import {
  ENVIO_ARQUIVO_MAX_MS,
  ENVIO_BALAO_MAX_MS,
  concluirEnvio,
  envioDaCopia,
  falharEnvio,
  lerConfigAutomacao,
  marcarCopia,
  proximoEnvio,
  reservarEnvio,
  superarRascunhos,
  vencerEnviosAntigos,
  type EnvioParaEnviar,
} from "./envio"
import { atrasoEntreBaloes, cabeEnviar } from "./rascunho-core"
import { carregarArquivo, type ArquivoPronto } from "./arquivos"
import {
  MIDIA_MAX_BYTES,
  autorDaMensagem,
  classificarMensagem,
  dataDaMensagem,
  ehMinha,
  lerChaveAncora,
  montarChaveAncora,
  nomeDeArquivo,
  paraNumero,
  type MensagemWa,
  type OrigemMensagem,
} from "./mensagens-core"
import {
  INGESTAO_JOB_MAX_MS,
  LACUNA_ESPERA_RECONEXAO_MS,
  LACUNA_MENSAGENS,
  MIDIA_DOWNLOAD_MAX_MS,
  avaliarRodada,
  comPrazo,
  inicioDaQueda,
  podePreencher,
  type Intervalo,
} from "./lacunas-core"
import {
  abrirLacunas,
  abrirQueda,
  apagarAuth,
  baterPontoWorker,
  falhaAoAbrir,
  fecharQueda,
  marcarEmDia,
  mudarStatus,
  publicarEvento,
  registrarErro,
  registrarEventoConexao,
  salvarSessao,
  sessoesParaRestaurar,
  ultimaBatidaWorker,
  usuarioAtivo,
} from "./sessoes"
import { CANAL_COMANDO, CHATS_CACHE_TTL_MS, LOCK_WORKER, WORKER_HEARTBEAT_MS, type WhatsappComando } from "./tipos"

// Logger do Baileys: `warn`, e NUNCA conteúdo de mensagem (o módulo guarda
// comunicação sob sigilo profissional — log não é lugar para isso).
const waLogger = pino({ level: process.env.WHATSAPP_LOG_LEVEL ?? "warn", base: undefined })
/** Log do próprio worker (contagens e ids, nunca texto de mensagem). */
const log = pino({ level: process.env.LOG_LEVEL ?? "info", base: undefined }).child({ mod: "whatsapp-worker" })

let chaveCripto: Buffer

/**
 * Versão do WA Web anunciada na conexão. Se ficar velha, o WhatsApp recusa com
 * 405 ANTES de emitir o QR. Fonte primária = o próprio web.whatsapp.com
 * (`fetchLatestWaWebVersion`); o `fetchLatestBaileysVersion` (arquivo do repo do
 * Baileys) é só reserva — em dez/2026 ele falhava no parse e caía na versão
 * embutida no pacote, já recusada. Cache de 6 h (o WA sobe versão com frequência
 * e o worker fica no ar por semanas) e invalidado em todo 405.
 */
type Versao = [number, number, number]
const VERSAO_TTL_MS = 6 * 60 * 60 * 1000
let versaoCache: { em: number; v: Promise<Versao | undefined> } | null = null
async function buscarVersao(): Promise<Versao | undefined> {
  try {
    const r = await fetchLatestWaWebVersion()
    if (r.isLatest) return r.version as Versao
  } catch {
    /* cai na reserva */
  }
  try {
    const r = await fetchLatestBaileysVersion()
    if (r.isLatest) return r.version as Versao
  } catch {
    /* cai no default do pacote */
  }
  log.warn("versão do WhatsApp Web indisponível — usando a embutida no Baileys (pode ser recusada com 405)")
  return undefined
}
function versaoWa(): Promise<Versao | undefined> {
  if (!versaoCache || Date.now() - versaoCache.em > VERSAO_TTL_MS) {
    versaoCache = { em: Date.now(), v: buscarVersao() }
  }
  return versaoCache.v
}
function esquecerVersao(): void {
  versaoCache = null
}

// ── Auth state no Postgres ───────────────────────────────────────────────────
// Mesmo contrato do `useMultiFileAuthState` do upstream (creds + keys.get/set,
// serializados com BufferJSON), trocando arquivos por linhas CIFRADAS.

type AuthPg = { creds: AuthenticationCreds; keys: SignalKeyStore; saveCreds: () => Promise<void> }

// NOTA: chama-se `authStatePostgres` e não `usePostgresAuthState` (o nome do
// equivalente no upstream) porque o prefixo `use` faz a regra
// react-hooks/rules-of-hooks do eslint tratá-la como um hook de React.
async function authStatePostgres(userId: number): Promise<AuthPg> {
  const ler = async (chave: string): Promise<unknown | null> => {
    const row = await prisma.whatsappAuth.findUnique({
      where: { userId_chave: { userId, chave } },
      select: { valor: true },
    })
    if (!row) return null
    try {
      return JSON.parse(decifrar(row.valor, chaveCripto, contextoAuth(userId, chave)), BufferJSON.reviver)
    } catch (e) {
      // Chave de cifragem trocada, linha adulterada ou movida de lugar: trata
      // como ausente. Consequência explícita — a sessão pede QR de novo, em vez
      // de o Baileys receber chave corrompida e falhar de forma obscura.
      log.warn({ userId, chave, err: truncarErro(e) }, "auth state ilegível — será tratado como ausente")
      return null
    }
  }

  const lerVarios = async (chaves: string[]): Promise<Map<string, unknown>> => {
    const rows = await prisma.whatsappAuth.findMany({
      where: { userId, chave: { in: chaves } },
      select: { chave: true, valor: true },
    })
    const out = new Map<string, unknown>()
    for (const r of rows) {
      try {
        out.set(r.chave, JSON.parse(decifrar(r.valor, chaveCripto, contextoAuth(userId, r.chave)), BufferJSON.reviver))
      } catch {
        /* ilegível → ausente (ver acima) */
      }
    }
    return out
  }

  const gravar = async (chave: string, valor: unknown): Promise<void> => {
    const blob = cifrar(JSON.stringify(valor, BufferJSON.replacer), chaveCripto, contextoAuth(userId, chave))
    await prisma.whatsappAuth.upsert({
      where: { userId_chave: { userId, chave } },
      update: { valor: blob },
      create: { userId, chave, valor: blob },
    })
  }

  const remover = async (chave: string): Promise<void> => {
    await prisma.whatsappAuth.deleteMany({ where: { userId, chave } })
  }

  const creds = ((await ler("creds")) as AuthenticationCreds | null) ?? initAuthCreds()

  const keys: SignalKeyStore = {
    get: async <T extends keyof SignalDataTypeMap>(tipo: T, ids: string[]) => {
      const chaves = ids.map((id) => tipo + "-" + id)
      const lidos = await lerVarios(chaves)
      const data: { [id: string]: SignalDataTypeMap[T] } = {}
      for (const id of ids) {
        let valor = lidos.get(tipo + "-" + id)
        if (tipo === "app-state-sync-key" && valor) {
          valor = proto.Message.AppStateSyncKeyData.fromObject(valor as Record<string, unknown>)
        }
        if (valor !== undefined && valor !== null) data[id] = valor as SignalDataTypeMap[T]
      }
      return data
    },
    set: async (data: SignalDataSet) => {
      const tarefas: Promise<void>[] = []
      for (const categoria in data) {
        const bloco = data[categoria as keyof SignalDataSet] as Record<string, unknown> | undefined
        if (!bloco) continue
        for (const id in bloco) {
          const valor = bloco[id]
          const chave = categoria + "-" + id
          tarefas.push(valor ? gravar(chave, valor) : remover(chave))
        }
      }
      await Promise.all(tarefas)
    },
  }

  return { creds, keys, saveCreds: () => gravar("creds", creds) }
}

/** O que um lote de mensagens trouxe para UMA conversa monitorada. */
type StatsChat = {
  recebidas: number
  novas: number
  maisAntiga: { em: Date; id: string; deMim: boolean; participante: string | null } | null
}

// ── Uma sessão (um usuário) ──────────────────────────────────────────────────

class Sessao {
  readonly userId: number
  private sock: WASocket | null = null
  private tentativa = 0
  /** 440 seguidos (ver `decidirSubstituicao`) e quando a conexão atual abriu. */
  private substituicoes = 0
  private abertaEm: number | null = null
  /** true enquanto um desconectar/deslogar deliberado está em curso. */
  private encerrando = false
  private timerReconexao: ReturnType<typeof setTimeout> | null = null
  /** Último QR emitido, para reemitir quando a página abre no meio da espera. */
  private ultimoQr: string | null = null
  /** true quando ESTE socket já pôs um QR ou código de pareamento na tela.
   *  Distingue "o código expirou" de "o WhatsApp recusou antes do QR". */
  private codigoMostrado = false
  /** Número a parear, quando o usuário escolheu o caminho do código. */
  private pareamentoPendente: string | null = null
  /** true depois de pedir o código: para de publicar QR, que não serve mais. */
  private modoPareamento = false
  /** As creds VIVAS do socket atual. Lidas na hora (e não copiadas para um
   *  booleano na abertura) porque `registered` vira true DURANTE o pareamento:
   *  um retrato tirado na abertura diria "nunca pareada" justamente no close do
   *  515, que é o passo que conclui a leitura do QR. */
  private creds: AuthenticationCreds | null = null
  /** Fila das gravações de creds. O reinício do 515 precisa ESPERAR por ela:
   *  reabrir o socket com a credencial pela metade faz o WhatsApp responder 401
   *  e a sessão ser jogada fora no meio do pareamento. */
  private gravacao: Promise<void> = Promise.resolve()
  private abrindo = false
  /** Cache jid → {id, monitorar}. Sem ele, cada mensagem recebida custaria uma
   *  consulta só para descobrir se o chat é monitorado. Invalidado pelo comando
   *  `recarregar` (quando o usuário mexe no interruptor) e por TTL. */
  /** Uma drenagem por sessão: duas em paralelo dobrariam a cadência de pedidos. */
  private drenando = false
  /** Drenagem da fila de envio em curso (uma por sessão). */
  private enviando = false
  /** msgId → envioId dos balões que ESTA sessão acabou de mandar, antes de a cópia chegar pela ingestão. */
  private idsEnviados = new Map<string, number>()
  private chats: Map<string, ChatCache> | null = null
  private chatsEm = 0
  /** Toda a ingestão é SERIALIZADA nesta fila. Dois eventos sobre o mesmo jid
   *  novo chegando juntos veriam ambos "não existe" e um bateria na unicidade;
   *  e uma sessão de WhatsApp não tem volume que justifique concorrência. */
  private fila: Promise<void> = Promise.resolve()
  /** Trabalhos na fila de ingestão (enfileirados e ainda não terminados). */
  private pendentes = 0
  /** A última vez que a fila esteve VAZIA: até aqui tudo o que chegou foi gravado. */
  private emDiaEm = new Date()
  /** Downloads de mídia: fila PRÓPRIA, fora da ingestão (ver `agendarMidia`). */
  private filaMidia: Promise<void> = Promise.resolve()
  /** Lacunas com pedido ao aparelho em voo, por chatId. */
  private lacunasEmCurso = new Map<
    number,
    { lacuna: Intervalo; ancoraEm: Date; rodada: number; pedidoEm: number }
  >()
  /** Tentativas de preencher a lacuna de cada conversa (teto, para não insistir para sempre). */
  private tentativasLacuna = new Map<number, number>()
  private preenchendo = false
  private timerLacunas: ReturnType<typeof setTimeout> | null = null

  constructor(userId: number) {
    this.userId = userId
  }

  private get registrada(): boolean {
    return sessaoPareada(this.creds)
  }

  /** Reemite o que a página precisa ver agora (sem reabrir a conexão). */
  reemitir(): void {
    if (this.ultimoQr && !this.modoPareamento) {
      void publicarEvento({ tipo: "qr", userId: this.userId, qr: this.ultimoQr })
    }
  }

  get aberta(): boolean {
    return !!this.sock
  }

  async iniciar(pareamento?: string): Promise<void> {
    if (pareamento) this.pareamentoPendente = pareamento
    if (this.abrindo) return
    if (this.sock) {
      // Já há socket: se o usuário pediu pareamento agora, derruba e reabre (o
      // código só pode ser pedido numa conexão ainda não registrada).
      if (!pareamento) {
        this.reemitir()
        return
      }
      await this.fecharSocket()
    }
    if (!(await usuarioAtivo(this.userId))) {
      log.warn({ userId: this.userId }, "usuário desativado — conexão recusada")
      await mudarStatus(this.userId, "deslogado", { numero: null, conectadoEm: null, pareamento: null })
      await apagarAuth(this.userId)
      return
    }
    this.abrindo = true
    this.encerrando = false
    this.cancelarReconexao()
    try {
      await this.abrir()
    } catch (e) {
      log.error({ userId: this.userId, err: truncarErro(e) }, "falha ao abrir a sessão")
      await falhaAoAbrir(this.userId, e)
      // Conta a tentativa: sem isso, uma falha persistente (banco fora, por
      // exemplo) reabriria de segundo em segundo, sem backoff nenhum.
      this.tentativa++
      this.agendarReconexao()
    } finally {
      this.abrindo = false
    }
  }

  private async abrir(): Promise<void> {
    // Nunca reabre por cima de uma gravação de creds em curso (ver `gravacao`).
    await this.gravacao
    const { creds, keys, saveCreds } = await authStatePostgres(this.userId)
    this.creds = creds
    this.codigoMostrado = false
    const versao = await versaoWa()

    const sock = makeWASocket({
      auth: { creds, keys: makeCacheableSignalKeyStore(keys, waLogger) },
      logger: waLogger,
      version: versao,
      // Nome que aparece em WhatsApp › Aparelhos conectados.
      browser: Browsers.ubuntu("Lexia"),
      // CRÍTICO: com `true` o celular do advogado PARA de receber notificações
      // (o WhatsApp passa a considerar este cliente o ativo).
      markOnlineOnConnect: false,
      // Puxa TODO o histórico que o aparelho tiver no pareamento. O volume NÃO
      // vira banco: a ingestão grava só conteúdo de conversa MONITORADA e,
      // dentro dela, só a última semana (limiteDoHistorico) — do resto fica
      // apenas a âncora, que é o que deixa "Anteriores" alcançar esse passado
      // depois, sob demanda. É o sync completo que dá âncora para TODA conversa
      // de uma vez; o que ele custa é processamento no pareamento, uma vez.
      syncFullHistory: true,
      // Sobrescrito porque o PADRÃO do Baileys 7 é
      // `({syncType}) => syncType !== FULL`: com `syncFullHistory: true` o
      // aparelho manda FULL e o padrão DESCARTARIA tudo — o sync completo seria
      // ligado no papel e não traria nada. `() => true` é seguro; o perigoso é
      // o `() => false` que estava aqui na fase 2, que faz o Baileys avisar em
      // letras maiúsculas que isso impede os mapeamentos iniciais de LID (dos
      // quais a fase 3 depende) e causa erro de sessão.
      shouldSyncHistoryMessage: () => true,
      // Status/stories e newsletters nem são decifrados.
      shouldIgnoreJid: (jid) => jid === "status@broadcast" || jid.endsWith("@newsletter"),
      // Somente leitura: nada é enviado, então não há mensagem para reenviar.
      getMessage: async () => undefined,
    })
    this.sock = sock

    sock.ev.on("creds.update", () => {
      // Enfileirado, não disparado e esquecido: a reabertura do 515 espera por
      // esta promessa, senão leria do banco uma credencial incompleta.
      this.gravacao = this.gravacao
        .then(() => saveCreds())
        .catch((e) => log.error({ userId: this.userId, err: truncarErro(e) }, "falha ao salvar creds"))
    })

    // Os handlers só valem para o socket ATUAL. Um socket que acabou de ser
    // substituído (reabertura, troca para pareamento) ainda emite o próprio
    // `close`; sem esta guarda, esse evento tardio seria lido como queda e
    // agendaria uma reconexão por cima da conexão nova.
    sock.ev.on("connection.update", (u) => {
      if (this.sock !== sock) return
      void this.aoAtualizar(u).catch((e) =>
        log.error({ userId: this.userId, err: truncarErro(e) }, "falha ao tratar connection.update"),
      )
    })

    // ── Ingestão (fase 3) ──────────────────────────────────────────────────
    // `readMessages` NUNCA é chamado em lugar nenhum: o contato não pode receber
    // confirmação de leitura por causa do Lexia. Ler aqui não marca nada lá.
    //
    // Os quatro primeiros eventos são METADADO de conversa — mantido para TODAS
    // as conversas, porque é o que deixa o usuário escolher na página. Só
    // `messages.upsert`/`messaging-history.set` gravam conteúdo, e só de chat
    // monitorado.
    sock.ev.on("chats.upsert", (chats) => this.enfileirar("chats", () => this.aoChats(chats)))
    sock.ev.on("chats.update", (chats) => this.enfileirar("chats", () => this.aoChats(chats)))
    sock.ev.on("contacts.upsert", (cs) => this.enfileirar("contatos", () => this.aoContatos(cs)))
    sock.ev.on("contacts.update", (cs) => this.enfileirar("contatos", () => this.aoContatos(cs)))
    sock.ev.on("messaging-history.set", (h) =>
      this.enfileirar("historico", async () => {
        await this.aoChats(h.chats ?? [])
        await this.aoContatos(h.contacts ?? [])
        // A janela é escolha do usuário (página de conexão). Lida por trecho:
        // são poucos trechos, e assim trocar o número não espera reconexão.
        const sessao = await prisma.whatsappSessao.findUnique({
          where: { userId: this.userId },
          select: { historicoDias: true },
        })
        const stats = await this.aoMensagens(
          h.messages ?? [],
          limiteDoHistorico(h.syncType, new Date(), sessao?.historicoDias),
          "historico",
        )
        // Resposta a um pedido NOSSO (histórico ou lacuna): registra o
        // resultado e decide se a lacuna fechou.
        if (h.syncType === SYNC.onDemand) await this.aoRespostaSobDemanda(stats)
      }),
    )
    // Mensagem que acabou de chegar não tem janela: é o presente. Ela também
    // pode ser o ponto de partida que faltava para preencher uma lacuna.
    sock.ev.on("messages.upsert", (u) => {
      this.enfileirar("mensagens", async () => {
        await this.aoMensagens(u.messages ?? [], null, "aovivo")
      })
      this.agendarLacunas(10_000)
    })
  }

  // ── Ingestão ───────────────────────────────────────────────────────────────

  /**
   * Põe um trabalho na fila de ingestão.
   *
   * O que já foi RECEBIDO é gravado mesmo que o socket que o recebeu tenha sido
   * trocado no meio do caminho. Até 02/12/2026 a fila descartava esses
   * trabalhos (a guarda `this.sock === sock` na execução) — o WhatsApp já tinha
   * recebido o "entregue" deste aparelho, então ele não reenvia: era perda
   * definitiva. E cada trabalho tem PRAZO: um passo pendurado não pode mais
   * parar a gravação de todas as conversas.
   */
  private enfileirar(rotulo: string, fn: () => Promise<void>): void {
    this.pendentes++
    const recebidoEm = new Date()
    this.fila = this.fila
      .then(() => comPrazo(fn(), INGESTAO_JOB_MAX_MS, `ingestão (${rotulo})`))
      .catch(async (e) => {
        log.error({ userId: this.userId, rotulo, err: truncarErro(e) }, "falha na ingestão")
        // Mensagens ao vivo que não chegaram ao banco: o WhatsApp não reenvia
        // (já recebeu o "entregue"), então o intervalo vira lacuna e o
        // preenchimento as busca no aparelho.
        if (rotulo === "mensagens") {
          await abrirLacunas(this.userId, new Date(recebidoEm.getTime() - 60_000), new Date()).catch(() => {})
          this.agendarLacunas(10_000)
        }
      })
      .finally(() => {
        this.pendentes--
        if (this.pendentes === 0) this.emDiaEm = new Date()
      })
  }

  /** Até quando a gravação está em dia, AGORA (fila vazia = até agora). */
  private emDiaAgora(): Date {
    return this.pendentes === 0 ? new Date() : this.emDiaEm
  }

  /** Batida do heartbeat: grava o "em dia" desta sessão quando ela está de pé. */
  async batida(): Promise<void> {
    if (!this.sock) return
    await marcarEmDia(this.userId, this.emDiaAgora())
    if (this.pendentes > 0 && Date.now() - this.emDiaEm.getTime() > INGESTAO_JOB_MAX_MS) {
      log.warn({ userId: this.userId, pendentes: this.pendentes }, "fila de ingestão atrasada")
    }
  }

  /**
   * Identidade da conversa. Duas normalizações que evitam DUAS linhas para a
   * mesma pessoa: tira o `:device` do jid e resolve LID → número pelo
   * mapeamento do Baileys. É para isto que o `shouldSyncHistoryMessage` não foi
   * sobrescrito — sem os mapeamentos iniciais, o mesmo contato apareceria uma
   * vez como `@lid` e outra como `@s.whatsapp.net`.
   */
  private async identidade(jidCru: string): Promise<string> {
    const jid = jidNormalizedUser(jidCru) || jidCru
    if (!ehLid(jid)) return jid
    try {
      const pn = await this.sock?.signalRepository?.lidMapping?.getPNForLID(jid)
      if (pn) return jidNormalizedUser(pn) || jid
    } catch {
      /* sem mapeamento: a conversa fica sem telefone e o usuário vincula à mão */
    }
    return jid
  }

  /**
   * O jid, quando é de conversa que vale guardar; `null` para status, lista de
   * transmissão, canal, bot e valor ausente. Devolve o jid (em vez de um
   * booleano) para o chamador ficar com o tipo estreitado sem repetir checagem.
   */
  private aproveitavel(jid: string | null | undefined): string | null {
    if (!jid || jid === "status@broadcast" || ehDifusao(jid)) return null
    return jid
  }

  private async chatsDoUsuario(): Promise<Map<string, ChatCache>> {
    if (!this.chats || Date.now() - this.chatsEm > CHATS_CACHE_TTL_MS) {
      this.chats = await carregarChats(this.userId)
      this.chatsEm = Date.now()
    }
    return this.chats
  }

  /** O usuário mexeu no interruptor de alguma conversa: o cache morreu. */
  recarregar(): void {
    this.chats = null
    this.chatsEm = 0
  }

  /** Grava o metadado e mantém o cache em dia. `criar: false` só ATUALIZA. */
  private async registrarChat(entrada: ChatEntrada, criar: boolean): Promise<ChatCache | null> {
    const cache = await salvarChat(this.userId, entrada, { criar })
    if (cache) (await this.chatsDoUsuario()).set(entrada.jid, cache)
    return cache
  }

  private async aoChats(chats: Partial<Chat>[]): Promise<void> {
    for (const c of chats) {
      const jidCru = this.aproveitavel(c.id)
      if (!jidCru) continue
      const jid = this.aproveitavel(await this.identidade(jidCru))
      if (!jid) continue
      const ts = paraNumero(c.conversationTimestamp as never)
      await this.registrarChat(
        {
          jid,
          nome: typeof c.name === "string" ? c.name : null,
          telefone: normalizarTelefone(jidParaNumero(jid)),
          grupo: ehGrupo(jid),
          ultimaMensagemEm: ts ? new Date(ts * 1000) : null,
        },
        true,
      )
    }
  }

  /**
   * Contatos são a AGENDA inteira do aparelho, não as conversas — então aqui só
   * se ATUALIZA o que já existe. Criar uma linha por contato encheria a página
   * de gente que nunca trocou uma mensagem com o escritório.
   */
  private async aoContatos(contatos: Partial<Contact>[]): Promise<void> {
    for (const c of contatos) {
      const jidCru = this.aproveitavel(c.id)
      if (!jidCru) continue
      const jid = this.aproveitavel(await this.identidade(jidCru))
      if (!jid || ehGrupo(jid)) continue
      const telefone =
        normalizarTelefone(c.phoneNumber ? (jidParaNumero(c.phoneNumber) ?? c.phoneNumber) : null) ??
        normalizarTelefone(jidParaNumero(jid))
      await this.registrarChat(
        { jid, nome: c.name ?? c.notify ?? c.verifiedName ?? null, telefone, grupo: false },
        false,
      )
    }
  }

  private async aoMensagens(
    msgs: WAMessage[],
    limite: Date | null,
    origem: OrigemMensagem,
  ): Promise<Map<number, StatsChat>> {
    // Âncora por conversa, acumulada e gravada UMA vez no fim: um trecho do
    // histórico traz milhares de mensagens, e escrever a cada uma seria uma
    // consulta por mensagem só para andar um passo para trás.
    const ancoras = new Map<number, { chave: string; quando: Date }>()
    // Por conversa: quantas vieram, quantas eram novas e a mais antiga. É o que
    // diz se a resposta a um pedido sob demanda cobriu a lacuna.
    const stats = new Map<number, StatsChat>()
    const contar = (chatId: number, quando: Date, key: WAMessage["key"] | undefined, nova: boolean) => {
      const s = stats.get(chatId) ?? { recebidas: 0, novas: 0, maisAntiga: null }
      s.recebidas++
      if (nova) s.novas++
      const id = typeof key?.id === "string" ? key.id : null
      if (id && (!s.maisAntiga || quando < s.maisAntiga.em)) {
        s.maisAntiga = { em: quando, id, deMim: ehMinha(key ?? null), participante: autorDaMensagem(key ?? null) }
      }
      stats.set(chatId, s)
    }
    for (const msg of msgs) {
      const jidCru = this.aproveitavel(msg.key?.remoteJid)
      if (!jidCru) continue
      const jid = this.aproveitavel(await this.identidade(jidCru))
      if (!jid) continue

      const classificada = classificarMensagem(msg as MensagemWa)
      const grupo = ehGrupo(jid)
      const minha = ehMinha(msg.key ?? null)
      const quando = dataDaMensagem(msg.messageTimestamp as never, new Date())

      // A âncora é guardada mesmo em conversa NÃO monitorada (nada do conteúdo
      // é) — é ela que permite pedir o passado depois de marcar a conversa. Só
      // de mensagem de verdade: reação, protocolo e metadado não servem de
      // ponto de partida para o `fetchMessageHistory`.
      const marcarAncora = (chatId: number) => {
        if (!classificada) return
        const chave = montarChaveAncora(msg.key ?? null)
        const atual = ancoras.get(chatId)
        if (chave && (!atual || quando < atual.quando)) ancoras.set(chatId, { chave, quando })
      }

      // Fora da janela do sync: nem toca no banco. Só a âncora anda para trás,
      // e usando o chat que já está em memória — é isto que faz o despejo do
      // pareamento custar uma busca em mapa por mensagem, e não uma consulta.
      if (limite && quando < limite) {
        const conhecido = (await this.chatsDoUsuario()).get(jid)
        if (conhecido) marcarAncora(conhecido.id)
        continue
      }

      // Metadado da conversa SEMPRE, mesmo de mensagem ignorada: a conversa
      // existe e acabou de subir na lista. O pushName só serve de nome em
      // conversa 1:1 que não é minha — em grupo ele é de quem escreveu.
      const cache = await this.registrarChat(
        {
          jid,
          nome: !grupo && !minha ? (msg.pushName ?? null) : null,
          telefone: normalizarTelefone(jidParaNumero(jid)),
          grupo,
          ultimaMensagemEm: quando,
        },
        true,
      )

      if (cache) marcarAncora(cache.id)

      if (!cache?.monitorar) continue
      if (!classificada) {
        // Conta mesmo assim: a resposta sob demanda traz reações e afins, e o
        // "veio menos do que pedi" precisa olhar o lote inteiro.
        contar(cache.id, quando, msg.key, false)
        continue
      }

      const msgId = typeof msg.key?.id === "string" ? msg.key.id : null
      if (!msgId) continue

      const mensagemId = await gravarMensagem(this.userId, {
        chatId: cache.id,
        msgId,
        deMim: minha,
        autorJid: grupo ? autorDaMensagem(msg.key ?? null) : null,
        autorNome: grupo ? (msg.pushName ?? null) : null,
        tipo: classificada.tipo,
        texto: classificada.texto,
        midiaMime: classificada.midia?.mime ?? null,
        midiaNome: classificada.midia
          ? nomeDeArquivo({
              nome: classificada.midia.nome,
              mime: classificada.midia.mime,
              tipo: classificada.tipo,
              msgId,
            })
          : null,
        midiaTamanho: classificada.midia?.tamanho ?? null,
        enviadaEm: quando,
        origem,
      })
      contar(cache.id, quando, msg.key, !!mensagemId)
      // Mensagem MINHA: ou é a cópia de um balão que o Lexia mandou (fica marcada
      // com o envioId, e NÃO conta como "o Thiago respondeu"), ou é dele mesmo —
      // e então os rascunhos que esperavam nesta conversa ficam superados.
      if (mensagemId && minha) {
        const envioId = this.idsEnviados.get(msgId) ?? (await envioDaCopia(cache.id, msgId))
        if (envioId) await marcarCopia(mensagemId, envioId)
        else {
          const n = await superarRascunhos(this.userId, cache.id, quando)
          if (n) log.info({ userId: this.userId, chatId: cache.id, rascunhos: n }, "rascunho superado por resposta do usuário")
        }
      }
      // null = já estava gravada (reenvio, ou o mesmo conteúdo chegando pelo
      // histórico E pelo notify): não baixa a mídia de novo.
      if (!mensagemId) continue

      if (classificada.midia) this.agendarMidia(msg, mensagemId, classificada.midia.tamanho)
    }

    for (const [chatId, a] of ancoras) await registrarAncora(this.userId, chatId, a.chave, a.quando)
    return stats
  }

  /**
   * O download vai para uma fila PRÓPRIA, fora da ingestão, e com prazo. Era
   * aqui que a gravação inteira travava: arquivo expirado no CDN → o Baileys
   * pede ao celular que reenvie → espera a resposta SEM prazo. Com o download
   * dentro da fila de ingestão, nenhuma mensagem de nenhuma conversa era mais
   * gravada até a conexão cair (02/12/2026, das 16:11 em diante).
   */
  private agendarMidia(msg: WAMessage, mensagemId: number, tamanho: number | null): void {
    const sock = this.sock
    this.filaMidia = this.filaMidia
      .then(() => comPrazo(this.baixarMidia(msg, mensagemId, tamanho, sock), MIDIA_DOWNLOAD_MAX_MS, "download de mídia"))
      .catch((e) => log.warn({ userId: this.userId, mensagemId, err: truncarErro(e) }, "mídia não baixada"))
  }

  /**
   * Pede ao WhatsApp as mensagens anteriores à âncora desta conversa. A
   * resposta NÃO volta aqui: ela chega como `messaging-history.set` (tipo
   * ON_DEMAND) e passa pela ingestão normal, que grava só se a conversa estiver
   * monitorada e move a âncora mais para trás — então pedir de novo caminha.
   *
   * Isto ENVIA algo: um pedido de operação para o próprio aparelho do usuário
   * (o Baileys manda `historySyncOnDemandRequest` para a conta dele). Nada vai
   * para o contato, e segue valendo que o Lexia nunca manda mensagem nem marca
   * conversa como lida.
   */
  async pedirHistorico(chatId: number): Promise<void> {
    const sock = this.sock
    if (!sock) return
    const chat = await prisma.whatsappChat.findFirst({
      where: { id: chatId, userId: this.userId },
      select: { jid: true, ancoraChave: true, ancoraEm: true },
    })
    const ancora = lerChaveAncora(chat?.ancoraChave)
    if (!chat || !ancora || !chat.ancoraEm) {
      log.warn({ userId: this.userId, chatId }, "histórico pedido sem âncora — nada a fazer")
      return
    }
    await this.pedirAnteriores(chatId, chat.jid, ancora, chat.ancoraEm, MENSAGENS_HISTORICO)
    log.info({ userId: this.userId, chatId, ate: chat.ancoraEm.toISOString() }, "histórico pedido ao WhatsApp")
  }

  /** O pedido em si ("as N anteriores a esta mensagem"), registrando quando saiu. */
  private async pedirAnteriores(
    chatId: number,
    jid: string,
    ancora: { id: string; deMim: boolean; participante: string | null },
    em: Date,
    quantas: number,
  ): Promise<void> {
    const sock = this.sock
    if (!sock) throw new Error("sem conexão")
    await sock.fetchMessageHistory(
      quantas,
      {
        remoteJid: jid,
        id: ancora.id,
        fromMe: ancora.deMim,
        ...(ancora.participante ? { participant: ancora.participante } : {}),
      },
      em.getTime(),
    )
    await prisma.whatsappChat.updateMany({
      where: { id: chatId, userId: this.userId },
      data: { historicoPedidoEm: new Date() },
    })
  }

  // ── Lacunas ────────────────────────────────────────────────────────────────

  /** Agenda uma passada de preenchimento (debounce: rajada de mensagens = uma passada). */
  agendarLacunas(esperaMs: number): void {
    if (this.timerLacunas) return
    this.timerLacunas = setTimeout(() => {
      this.timerLacunas = null
      void this.preencherLacunas().catch((e) =>
        log.warn({ userId: this.userId, err: truncarErro(e) }, "preenchimento de lacunas falhou"),
      )
    }, esperaMs)
  }

  /**
   * "Sincronizar" pedido pelo app: abre a lacuna desde a última mensagem gravada
   * (o que pode faltar no FIM da conversa) e tenta preencher já.
   */
  async sincronizar(chatId: number): Promise<void> {
    const ultima = await prisma.whatsappMensagem.findFirst({
      where: { userId: this.userId, chatId },
      orderBy: [{ enviadaEm: "desc" }, { id: "desc" }],
      select: { enviadaEm: true },
    })
    const de = ultima?.enviadaEm ?? new Date(Date.now() - 24 * 60 * 60 * 1000)
    await abrirLacunas(this.userId, de, new Date(), chatId)
    this.tentativasLacuna.delete(chatId)
    this.lacunasEmCurso.delete(chatId)
    await this.preencherLacunas()
  }

  /**
   * Uma passada: para cada conversa monitorada com lacuna aberta, pede ao
   * aparelho as mensagens anteriores à mais NOVA que temos — desde que ela seja
   * posterior ao início da lacuna (senão o pedido só devolveria o que já está
   * gravado; aí espera chegar mensagem nova, que dispara outra passada).
   * Um pedido por vez, com intervalo, como a fila de histórico.
   */
  private async preencherLacunas(): Promise<void> {
    if (this.preenchendo || !this.sock) return
    this.preenchendo = true
    try {
      const agora = Date.now()
      for (const [id, e] of this.lacunasEmCurso) {
        // Pedido sem resposta há 2 min: o aparelho não respondeu; libera.
        if (agora - e.pedidoEm > 2 * 60_000) this.lacunasEmCurso.delete(id)
      }
      const chats = await prisma.whatsappChat.findMany({
        where: { userId: this.userId, monitorar: true, lacunaDe: { not: null } },
        select: { id: true, jid: true, lacunaDe: true, lacunaAte: true },
      })
      let primeiro = true
      for (const c of chats) {
        if (!this.sock) return
        if (!c.lacunaDe || !c.lacunaAte || this.lacunasEmCurso.has(c.id)) continue
        const tentativas = this.tentativasLacuna.get(c.id) ?? 0
        if (tentativas >= 3) continue
        const nova = await prisma.whatsappMensagem.findFirst({
          where: { userId: this.userId, chatId: c.id },
          orderBy: [{ enviadaEm: "desc" }, { id: "desc" }],
          select: { msgId: true, deMim: true, autorJid: true, enviadaEm: true },
        })
        if (!nova || !podePreencher(c.lacunaDe, nova.enviadaEm)) continue
        if (!primeiro) await new Promise((res) => setTimeout(res, HISTORICO_FILA_INTERVALO_MS))
        primeiro = false
        this.tentativasLacuna.set(c.id, tentativas + 1)
        this.lacunasEmCurso.set(c.id, {
          lacuna: { de: c.lacunaDe, ate: c.lacunaAte },
          ancoraEm: nova.enviadaEm,
          rodada: 1,
          pedidoEm: Date.now(),
        })
        try {
          await this.pedirAnteriores(
            c.id,
            c.jid,
            { id: nova.msgId, deMim: nova.deMim, participante: nova.autorJid },
            nova.enviadaEm,
            LACUNA_MENSAGENS,
          )
          log.info({ userId: this.userId, chatId: c.id }, "lacuna: pedido enviado ao aparelho")
        } catch (e) {
          this.lacunasEmCurso.delete(c.id)
          log.warn({ userId: this.userId, chatId: c.id, err: truncarErro(e) }, "lacuna: pedido falhou")
          return
        }
      }
    } finally {
      this.preenchendo = false
    }
  }

  /**
   * Chegou a resposta de um pedido sob demanda. Registra o resultado na conversa
   * (é o que o MCP acompanha) e, se havia lacuna em voo, decide: fecha, encolhe,
   * pede mais para trás ou desiste.
   */
  private async aoRespostaSobDemanda(stats: Map<number, StatsChat>): Promise<void> {
    for (const [chatId, s] of stats) {
      await prisma.whatsappChat.updateMany({
        where: { id: chatId, userId: this.userId },
        data: { historicoRespostaEm: new Date(), historicoNovas: s.novas },
      })
      const emCurso = this.lacunasEmCurso.get(chatId)
      if (!emCurso) continue
      const r = avaliarRodada({
        lacuna: emCurso.lacuna,
        ancoraEm: emCurso.ancoraEm,
        maisAntigaRecebida: s.maisAntiga?.em ?? null,
        recebidas: s.recebidas,
        pedidas: LACUNA_MENSAGENS,
        rodada: emCurso.rodada,
      })
      if (r.acao === "continuar" && s.maisAntiga) {
        const chat = await prisma.whatsappChat.findFirst({ where: { id: chatId, userId: this.userId }, select: { jid: true } })
        if (chat) {
          emCurso.rodada++
          emCurso.pedidoEm = Date.now()
          try {
            await this.pedirAnteriores(chatId, chat.jid, s.maisAntiga, s.maisAntiga.em, LACUNA_MENSAGENS)
            continue
          } catch (e) {
            log.warn({ userId: this.userId, chatId, err: truncarErro(e) }, "lacuna: nova rodada falhou")
          }
        }
      }
      this.lacunasEmCurso.delete(chatId)
      if (r.acao === "fechar") {
        this.tentativasLacuna.delete(chatId)
        await prisma.whatsappChat.updateMany({
          where: { id: chatId, userId: this.userId },
          data: { lacunaDe: null, lacunaAte: null },
        })
        log.info({ userId: this.userId, chatId, novas: s.novas }, "lacuna preenchida")
      } else if (r.acao === "encolher") {
        this.tentativasLacuna.delete(chatId)
        await prisma.whatsappChat.updateMany({
          where: { id: chatId, userId: this.userId },
          data: { lacunaDe: r.lacuna.de, lacunaAte: r.lacuna.ate },
        })
      }
    }
  }

  /**
   * Drena a fila de histórico desta sessão: UMA conversa por vez, com intervalo
   * entre elas. É o que faz marcar dezenas de conversas não virar uma rajada de
   * pedidos ao aparelho do usuário.
   *
   * A fila está no banco, então ela sobrevive a restart e a queda de conexão —
   * o que não foi pedido continua lá e é drenado na próxima conexão. Por isso o
   * laço pára assim que o socket some, em vez de insistir.
   *
   * Cada conversa SAI da fila antes do pedido: se o pedido falhar, ela não fica
   * presa num laço de tentativas, e o botão "Anteriores" continua à mão. Por
   * isso também a conversa desmarcada no meio do caminho é só retirada — sem o
   * pedido, cujo resultado a ingestão descartaria, e sem deixar a tela dizendo
   * "buscando" para sempre.
   */
  async drenarFilaHistorico(): Promise<void> {
    if (this.drenando) return
    this.drenando = true
    try {
      while (this.sock) {
        const chat = await prisma.whatsappChat.findFirst({
          where: { userId: this.userId, historicoFila: { not: null } },
          // Mesma ordem em que o app enfileira: conversa com mensagem mais
          // recente primeiro, que é por onde o passado costuma importar.
          orderBy: [{ ultimaMensagemEm: { sort: "desc", nulls: "last" } }, { id: "asc" }],
          select: { id: true, monitorar: true, ancoraChave: true, ancoraEm: true },
        })
        if (!chat) return
        await prisma.whatsappChat.updateMany({
          where: { id: chat.id, userId: this.userId },
          data: { historicoFila: null },
        })
        const vale = podePedirHistorico({
          monitorar: chat.monitorar,
          temAncora: !!chat.ancoraChave && !!chat.ancoraEm,
        })
        if (!vale) continue
        try {
          await this.pedirHistorico(chat.id)
        } catch (e) {
          // Socket ruim no meio da fila: pára e deixa o resto para a próxima
          // conexão, em vez de esvaziar a fila com pedidos que não saem.
          log.warn({ userId: this.userId, chatId: chat.id, err: truncarErro(e) }, "fila de histórico interrompida")
          return
        }
        await new Promise((res) => setTimeout(res, HISTORICO_FILA_INTERVALO_MS))
      }
    } finally {
      this.drenando = false
    }
  }

  /**
   * Drena a fila de envio (`WhatsappEnvio` pendente), um por vez, em ordem.
   * Chamada ao conectar e a cada toque `enviar`. Cada balão respeita o limite
   * por minuto (global e por conversa) e sai com 1–2 s de intervalo; só o
   * primeiro cita a mensagem original.
   */
  async drenarEnvios(): Promise<void> {
    if (this.enviando) return
    this.enviando = true
    try {
      await vencerEnviosAntigos(this.userId)
      while (this.sock) {
        const envio = await proximoEnvio(this.userId)
        if (!envio) return
        if (!(await reservarEnvio(envio.id))) continue
        await this.enviarUm(envio)
      }
    } finally {
      this.enviando = false
    }
  }

  private async enviarUm(envio: EnvioParaEnviar): Promise<void> {
    const sock = this.sock
    if (!sock) {
      await falharEnvio(envio.id, "O WhatsApp não está conectado.", { incerto: false, waIds: [] })
      return
    }
    const cfg = await lerConfigAutomacao()
    const lim = { porMinuto: cfg.tetoEnviosPorMinuto, porMinutoConversa: cfg.tetoEnviosPorMinutoConversa }
    const waIds: string[] = []
    // Arquivos PRIMEIRO: baixa/confere tudo antes de mandar o primeiro balão. Arquivo
    // alterado, sumido ou grande demais recusa o envio INTEIRO, sem nada ter saído.
    const prontos: ArquivoPronto[] = []
    try {
      for (const ref of envio.arquivos) prontos.push(await carregarArquivo(this.userId, ref))
    } catch (e) {
      const msg = truncarErro(e)
      log.warn({ userId: this.userId, envioId: envio.id, err: msg }, "envio recusado: arquivo indisponível")
      await falharEnvio(envio.id, msg, { incerto: false, waIds: [] }).catch((e2) =>
        log.error({ userId: this.userId, envioId: envio.id, err: truncarErro(e2) }, "não foi possível registrar a falha do envio"),
      )
      return
    }
    type Parte = { texto: string } | { arquivo: ArquivoPronto }
    const partes: Parte[] = [...envio.baloes.map((texto): Parte => ({ texto })), ...prontos.map((arquivo): Parte => ({ arquivo }))]
    try {
      for (let i = 0; i < partes.length; i++) {
        if (this.sock !== sock) throw new Error("A conexão do WhatsApp caiu durante o envio.")
        // Limite de envio: espera a vez em vez de falhar.
        for (;;) {
          const agora = Date.now()
          const g = enviosRecentes.map((e) => e.t)
          const c = enviosRecentes.filter((e) => e.chatId === envio.chatId).map((e) => e.t)
          const v = cabeEnviar(g, c, agora, lim)
          if (v.ok) break
          await new Promise((res) => setTimeout(res, Math.min(v.esperaMs, 60_000)))
        }
        const id = generateMessageIDV2(sock.user?.id)
        // Registrado ANTES de enviar: a cópia pode chegar pela ingestão antes de o
        // sendMessage devolver, e sem isto contaria como resposta do usuário.
        this.idsEnviados.set(id, envio.id)
        const citada =
          i === 0 && envio.citacao
            ? ({
                key: {
                  remoteJid: envio.jid,
                  id: envio.citacao.msgId,
                  fromMe: envio.citacao.deMim,
                  participant: envio.citacao.participante ?? undefined,
                },
                message: { conversation: envio.citacao.texto ?? "" },
              } as WAMessage)
            : undefined
        const parte = partes[i]!
        const conteudo =
          "texto" in parte
            ? { text: parte.texto }
            : parte.arquivo.tipo === "imagem"
              ? { image: parte.arquivo.bytes, mimetype: parte.arquivo.mime }
              : { document: parte.arquivo.bytes, mimetype: parte.arquivo.mime, fileName: parte.arquivo.nome }
        await comPrazo(
          sock.sendMessage(envio.jid, conteudo, { messageId: id, ...(citada ? { quoted: citada } : {}) }),
          "texto" in parte ? ENVIO_BALAO_MAX_MS : ENVIO_ARQUIVO_MAX_MS,
          "arquivo" in parte ? "envio de arquivo" : "envio de mensagem",
        )
        waIds.push(id)
        enviosRecentes.push({ t: Date.now(), chatId: envio.chatId })
        while (enviosRecentes.length > 200) enviosRecentes.shift()
        if (i < partes.length - 1) await new Promise((res) => setTimeout(res, atrasoEntreBaloes(Math.random())))
      }
      await concluirEnvio(envio.id, envio.chatId, waIds)
      log.info({ userId: this.userId, envioId: envio.id, baloes: envio.baloes.length, arquivos: prontos.length }, "envio concluído")
    } catch (e) {
      const msg = truncarErro(e)
      // Estourou o prazo: pode ter saído. NUNCA volta sozinho (reenviar duplicaria).
      const incerto = /prazo|timeout|excedeu/i.test(msg)
      log.warn({ userId: this.userId, envioId: envio.id, enviados: waIds.length, err: msg }, "envio falhou")
      await falharEnvio(envio.id, msg, { incerto, waIds }).catch((e2) =>
        log.error({ userId: this.userId, envioId: envio.id, err: truncarErro(e2) }, "não foi possível registrar a falha do envio"),
      )
    } finally {
      // A cópia já foi (ou será) marcada pelo banco; o mapa só cobre a janela de corrida.
      setTimeout(() => {
        for (const [k, v] of this.idsEnviados) if (v === envio.id) this.idsEnviados.delete(k)
      }, 120_000).unref()
    }
  }

  /**
   * Baixa e guarda os bytes. O arquivo no CDN do WhatsApp é CIFRADO com chaves
   * que vivem na própria mensagem, e a URL expira — então é agora ou nunca:
   * ninguém (nem o Claude depois, pelo MCP) consegue baixar isto mais tarde.
   * Por isso a falha é só logada: a mensagem já está gravada com o metadado.
   */
  private async baixarMidia(
    msg: WAMessage,
    mensagemId: number,
    tamanho: number | null,
    sock: WASocket | null,
  ): Promise<void> {
    if (tamanho && tamanho > MIDIA_MAX_BYTES) {
      log.info({ userId: this.userId, mensagemId, tamanho }, "mídia acima do teto — só o metadado foi guardado")
      return
    }
    try {
      // Sem socket (trocado no caminho) tenta o download direto; só o pedido de
      // reenvio ao celular é que precisa dele.
      const bytes = await downloadMediaMessage(
        msg,
        "buffer",
        {},
        sock ? { logger: waLogger, reuploadRequest: sock.updateMediaMessage } : undefined,
      )
      if (!(await salvarMidia(this.userId, mensagemId, bytes))) {
        log.info({ userId: this.userId, mensagemId, bytes: bytes.length }, "mídia não guardada (acima do teto)")
      }
    } catch (e) {
      log.warn({ userId: this.userId, mensagemId, err: truncarErro(e) }, "falha ao baixar mídia")
    }
  }

  private async aoAtualizar(u: {
    connection?: string
    qr?: string
    lastDisconnect?: { error?: unknown; date: Date }
  }): Promise<void> {
    if (u.qr) await this.aoReceberQr(u.qr)

    if (u.connection === "open") {
      this.tentativa = 0
      this.abertaEm = Date.now()
      this.ultimoQr = null
      this.modoPareamento = false
      this.pareamentoPendente = null
      const numero = jidParaNumero(this.sock?.user?.id)
      await salvarSessao(this.userId, {
        status: "conectado",
        numero,
        conectadoEm: new Date(),
        ultimoErro: null,
        pareamento: null,
      })
      await publicarEvento({ tipo: "conectado", userId: this.userId, numero })
      log.info({ userId: this.userId }, "sessão conectada")
      // Havia queda aberta: ela vira LACUNA das conversas monitoradas. O
      // preenchimento espera um pouco — o servidor ainda entrega o que ficou
      // pendente durante a queda, e essas mensagens servem de ponto de partida.
      const queda = await fecharQueda(this.userId, new Date())
      if (queda) log.info({ userId: this.userId, de: queda.de.toISOString() }, "queda encerrada")
      void registrarEventoConexao(
        this.userId,
        "conectada",
        queda
          ? {
              aposQueda: {
                de: queda.de.toISOString(),
                duracaoS: Math.round((queda.ate.getTime() - queda.de.getTime()) / 1000),
                ...(queda.motivo ? { motivo: queda.motivo } : {}),
              },
            }
          : {},
      )
      this.agendarLacunas(LACUNA_ESPERA_RECONEXAO_MS)
      // O que ficou na fila (restart do worker, queda de conexão, ou conversas
      // marcadas com o celular desconectado) é drenado agora.
      void this.drenarFilaHistorico().catch((e) =>
        log.warn({ userId: this.userId, err: truncarErro(e) }, "fila de histórico falhou"),
      )
      void this.drenarEnvios().catch((e) =>
        log.warn({ userId: this.userId, err: truncarErro(e) }, "fila de envio falhou"),
      )
      return
    }

    if (u.connection === "close") {
      if (this.encerrando) return // desconexão que NÓS pedimos
      const erro = u.lastDisconnect?.error as { output?: { statusCode?: number }; message?: string } | undefined
      const codigo = erro?.output?.statusCode
      const d = decidirFechamento(codigo, this.tentativa)
      const ficouAbertaMs = this.abertaEm != null ? Date.now() - this.abertaEm : null
      this.abertaEm = null
      // Toda queda fica no log com o código — é o que permite descobrir POR QUE
      // a conexão cai (rede, servidor do WhatsApp, outra instância…).
      log.warn(
        { userId: this.userId, codigo, acao: d.acao, ficouAbertaMin: ficouAbertaMs != null ? Math.round(ficouAbertaMs / 60_000) : null, erro: truncarErro(erro?.message ?? "") },
        "conexão do WhatsApp caiu",
      )
      void registrarEventoConexao(this.userId, "queda", {
        codigo: codigo ?? null,
        motivo: motivoDaQueda(d.motivo, codigo, erro?.message),
        acao: d.acao,
        ficouAbertaMin: ficouAbertaMs != null ? Math.round(ficouAbertaMs / 60_000) : null,
      })
      // Sessão registrada que caiu: abre a queda. O início é o mais antigo
      // entre "agora" e a última vez que a fila esteve vazia — se ela já vinha
      // travada, o que chegou desde então também pode não ter sido gravado.
      if (d.acao !== "deslogar" && this.registrada) {
        await abrirQueda(
          this.userId,
          inicioDaQueda(new Date(), this.pendentes > 0 ? this.emDiaEm : null),
          motivoDaQueda(d.motivo, codigo, erro?.message),
        )
      }
      await this.fecharSocket()
      this.cancelarReconexao()
      if (d.acao === "deslogar") {
        log.warn({ userId: this.userId, codigo }, "sessão deslogada pelo WhatsApp — credenciais apagadas")
        await apagarAuth(this.userId)
        await salvarSessao(this.userId, {
          status: "deslogado",
          numero: null,
          conectadoEm: null,
          pareamento: null,
          ultimoErro: d.motivo,
        })
        await publicarEvento({ tipo: "deslogado", userId: this.userId })
        void registrarEventoConexao(this.userId, "sessao_encerrada", { codigo: codigo ?? null, acao: d.acao, pareada: this.registrada })
        sessoes.delete(this.userId)
        return
      }
      if (d.acao === "parar") {
        // 440 nem sempre é outra instância: tenta de novo, com espera longa, e
        // só desiste depois de algumas seguidas (aí há mesmo uma disputa).
        const sub = decidirSubstituicao(this.substituicoes, ficouAbertaMs)
        this.substituicoes = sub.contagem
        if (sub.acao === "reconectar") {
          log.warn({ userId: this.userId, codigo, vez: sub.contagem, esperaS: sub.esperaMs / 1000 }, "sessão substituída — tentando de novo")
          await mudarStatus(this.userId, "reconectando", { ultimoErro: d.motivo })
          this.agendarReconexao(sub.esperaMs)
          return
        }
        log.warn({ userId: this.userId, codigo }, "outra instância assumiu a sessão repetidas vezes — parando")
        await salvarSessao(this.userId, { status: "erro", ultimoErro: d.motivo, pareamento: null })
        await publicarEvento({ tipo: "erro", userId: this.userId, mensagem: d.motivo })
        void registrarEventoConexao(this.userId, "sessao_encerrada", { codigo: codigo ?? null, acao: d.acao, pareada: this.registrada })
        sessoes.delete(this.userId)
        return
      }
      if (codigo === 405) esquecerVersao() // a próxima tentativa busca a versão de novo
      const retomada = decidirRetomada(codigo, this.registrada, this.codigoMostrado)
      if (retomada === "recusada") {
        log.warn({ userId: this.userId, codigo }, "WhatsApp recusou a conexão antes do QR — sessão encerrada")
        const mensagem = motivoRecusa(codigo)
        await salvarSessao(this.userId, { status: "erro", pareamento: null, ultimoErro: mensagem })
        await publicarEvento({ tipo: "erro", userId: this.userId, mensagem })
        void registrarEventoConexao(this.userId, "sessao_encerrada", { codigo: codigo ?? null, acao: d.acao, pareada: this.registrada })
        sessoes.delete(this.userId)
        return
      }
      if (retomada === "expirou") {
        log.warn({ userId: this.userId, codigo }, "código expirou sem ser lido — sessão encerrada")
        await salvarSessao(this.userId, {
          status: "desconectado",
          pareamento: null,
          ultimoErro: "O tempo para ler o código terminou — clique em Conectar para gerar outro",
        })
        await publicarEvento({ tipo: "status", userId: this.userId, status: "desconectado" })
        void registrarEventoConexao(this.userId, "sessao_encerrada", { codigo: codigo ?? null, acao: d.acao, pareada: this.registrada })
        sessoes.delete(this.userId)
        return
      }
      if (retomada === "reinicio") {
        // Pareamento concluindo: a tela NÃO pode piscar "Com problema" aqui.
        // Reabre na hora — `abrir()` espera a gravação das creds novas.
        log.info({ userId: this.userId }, "reinício pedido pelo WhatsApp — reabrindo a sessão")
        await salvarSessao(this.userId, { status: "aguardando_qr", ultimoErro: null })
        this.agendarReconexao(0)
        return
      }
      this.tentativa++
      // Queda comum de sessão pareada: volta sozinha. "reconectando", não
      // "erro" — "erro" faz a tela (e o Claude) pedirem ação ao usuário.
      await mudarStatus(this.userId, "reconectando", { ultimoErro: d.motivo })
      this.agendarReconexao(d.esperaMs)
    }
  }

  private async aoReceberQr(qr: string): Promise<void> {
    // O primeiro QR é também o sinal de que o socket está pronto para pedir o
    // código de pareamento (a conexão existe e ainda não está registrada).
    if (this.pareamentoPendente && !this.modoPareamento) {
      const numero = this.pareamentoPendente
      this.modoPareamento = true
      try {
        const codigo = await this.sock!.requestPairingCode(numero)
        this.codigoMostrado = true
        await salvarSessao(this.userId, { status: "aguardando_qr", pareamento: codigo, ultimoErro: null })
        await publicarEvento({ tipo: "pareamento", userId: this.userId, codigo })
        log.info({ userId: this.userId }, "código de pareamento emitido")
      } catch (e) {
        this.modoPareamento = false
        this.pareamentoPendente = null
        log.warn({ userId: this.userId, err: truncarErro(e) }, "falha ao pedir código de pareamento")
        await registrarErro(this.userId, "Não foi possível gerar o código de pareamento — tente o QR")
      }
      return
    }
    if (this.modoPareamento) return // o código já está na tela; QR só confundiria
    this.ultimoQr = qr
    this.codigoMostrado = true
    await salvarSessao(this.userId, { status: "aguardando_qr", pareamento: null, ultimoErro: null })
    await publicarEvento({ tipo: "qr", userId: this.userId, qr })
  }

  /** "Desconectar" do usuário: logout de verdade + credenciais apagadas. */
  async desconectar(): Promise<void> {
    this.encerrando = true
    this.cancelarReconexao()
    const sock = this.sock
    this.sock = null
    if (sock) {
      // `logout` avisa o WhatsApp (o aparelho sai de "Aparelhos conectados").
      await sock.logout().catch((e) => log.warn({ userId: this.userId, err: truncarErro(e) }, "logout falhou"))
      await sock.end(undefined).catch(() => {})
    }
    await apagarAuth(this.userId)
    await salvarSessao(this.userId, {
      status: "deslogado",
      numero: null,
      conectadoEm: null,
      pareamento: null,
      ultimoErro: null,
    })
    await publicarEvento({ tipo: "deslogado", userId: this.userId })
    sessoes.delete(this.userId)
    log.info({ userId: this.userId }, "sessão desconectada a pedido do usuário")
  }

  /** Fecha o socket sem tocar em credenciais (queda de rede, reabertura). */
  private async fecharSocket(): Promise<void> {
    const sock = this.sock
    this.sock = null
    if (sock) await sock.end(undefined).catch(() => {})
  }

  /** Desliga para o processo encerrar, deixando o status como "conectado" para
   *  a próxima subida restaurar a sessão sem novo QR. */
  async encerrarParaDesligar(sinal = "desligamento"): Promise<void> {
    this.encerrando = true
    this.cancelarReconexao()
    if (this.timerLacunas) clearTimeout(this.timerLacunas)
    // O tempo fora do ar (deploy, restart) também é queda: o que chegar até a
    // próxima subida vira lacuna. A fila ainda tenta terminar o que tem.
    if (this.sock && this.registrada) {
      await abrirQueda(this.userId, this.emDiaAgora(), `Serviço do WhatsApp reiniciado (${sinal} — deploy/restart)`).catch(() => {})
    }
    await comPrazo(this.fila, 10_000, "esvaziar a fila").catch(() => {})
    await this.fecharSocket()
  }

  private agendarReconexao(esperaMs?: number): void {
    if (this.timerReconexao || this.encerrando) return
    const espera = esperaMs ?? decidirFechamento(undefined, this.tentativa).esperaMs
    this.timerReconexao = setTimeout(() => {
      this.timerReconexao = null
      void this.iniciar()
    }, espera)
  }

  private cancelarReconexao(): void {
    if (this.timerReconexao) {
      clearTimeout(this.timerReconexao)
      this.timerReconexao = null
    }
  }
}

/** Instantes dos últimos envios (todas as sessões): base do limite por minuto. */
const enviosRecentes: { t: number; chatId: number }[] = []

const sessoes = new Map<number, Sessao>()

function sessaoDe(userId: number): Sessao {
  let s = sessoes.get(userId)
  if (!s) {
    s = new Sessao(userId)
    sessoes.set(userId, s)
  }
  return s
}

async function tratarComando(cmd: WhatsappComando): Promise<void> {
  switch (cmd.tipo) {
    case "iniciar":
      await sessaoDe(cmd.userId).iniciar()
      return
    case "pareamento":
      await sessaoDe(cmd.userId).iniciar(cmd.numero)
      return
    case "recarregar": {
      // Interruptor "Monitorar" mexido na página, ou cadastro de cliente
      // alterado: derruba os caches para a próxima mensagem já ver o estado
      // novo (o índice de telefones é global; o de chats, por sessão).
      limparIndiceTelefones()
      sessoes.get(cmd.userId)?.recarregar()
      return
    }
    case "historico":
      await sessoes.get(cmd.userId)?.pedirHistorico(cmd.chatId)
      return
    case "sincronizar":
      await sessoes.get(cmd.userId)?.sincronizar(cmd.chatId)
      return
    case "enviar":
      // Não espera: o envio leva segundos (balões com intervalo) e o listener de
      // comandos não pode ficar preso nele.
      void sessoes
        .get(cmd.userId)
        ?.drenarEnvios()
        .catch((e) => log.warn({ userId: cmd.userId, err: truncarErro(e) }, "fila de envio falhou"))
      return
    case "historico-fila":
      // Não é esperado: a drenagem leva minutos (um pedido a cada
      // HISTORICO_FILA_INTERVALO_MS) e o listener de comandos não pode ficar
      // preso nela. Quem acompanha o progresso é a página, pela coluna.
      void sessoes
        .get(cmd.userId)
        ?.drenarFilaHistorico()
        .catch((e) => log.warn({ userId: cmd.userId, err: truncarErro(e) }, "fila de histórico falhou"))
      return
    case "desconectar": {
      const s = sessoes.get(cmd.userId)
      if (s) {
        await s.desconectar()
        return
      }
      // Sem sessão viva no processo: ainda assim revoga o que está no banco.
      await apagarAuth(cmd.userId)
      await mudarStatus(cmd.userId, "deslogado", { numero: null, conectadoEm: null, pareamento: null })
      return
    }
  }
}

// ── Supervisor do processo ───────────────────────────────────────────────────

/** Tenta o lock de instância única por até ~60 s (um container antigo pode
 *  estar saindo). Sem conseguir, SAI: duas instâncias se derrubariam. */
async function tomarLock(client: Client): Promise<boolean> {
  for (let i = 0; i < 12; i++) {
    const r = await client.query<{ ok: boolean }>("SELECT pg_try_advisory_lock($1) AS ok", [LOCK_WORKER])
    if (r.rows[0]?.ok) return true
    log.warn({ tentativa: i + 1 }, "outra instância do worker detém o lock — aguardando")
    await new Promise((res) => setTimeout(res, 5_000))
  }
  return false
}

export async function iniciarWorker(): Promise<void> {
  // Declarado ANTES dos handlers que o leem: um `end` da conexão durante um dos
  // `await` abaixo cairia em TDZ se a declaração viesse depois.
  let desligando = false
  const chave = lerChaveAuth(process.env.WHATSAPP_AUTH_KEY)
  if (!chave) {
    log.error("WHATSAPP_AUTH_KEY não definida — o worker não sobe (sem ela não há como cifrar o auth state)")
    process.exit(1)
  }
  chaveCripto = chave

  // UMA conexão dedicada faz as duas coisas que precisam de sessão própria: o
  // advisory lock (que só vale enquanto a sessão existe) e o LISTEN.
  const client = new Client({ connectionString: process.env.DATABASE_URL, application_name: "lexia-whatsapp-worker" })
  await client.connect()

  if (!(await tomarLock(client))) {
    log.error("não foi possível obter o lock de instância única — saindo")
    await client.end().catch(() => {})
    process.exit(1)
  }

  // Se esta conexão cair, o lock é LIBERADO e outra instância pode assumir
  // enquanto esta ainda segura os WebSockets. Sair é a única resposta correta
  // (o supervisor — EasyPanel/systemd — sobe de novo e o lock é retomado).
  client.on("error", (e) => {
    log.error({ err: truncarErro(e) }, "conexão de controle caiu — saindo para não duplicar a instância")
    process.exit(1)
  })
  client.on("end", () => {
    if (!desligando) {
      log.error("conexão de controle encerrada — saindo")
      process.exit(1)
    }
  })

  client.on("notification", (msg) => {
    if (msg.channel !== CANAL_COMANDO || !msg.payload) return
    const cmd = lerComando(msg.payload)
    if (!cmd) return
    void tratarComando(cmd).catch((e) =>
      log.error({ userId: cmd.userId, tipo: cmd.tipo, err: truncarErro(e) }, "comando falhou"),
    )
  })
  await client.query("LISTEN " + CANAL_COMANDO)

  // Faxina de retenção pendurada no heartbeat: este é o único processo contínuo
  // do Lexia, então não vale um cron novo só para isto. A primeira roda já na
  // subida (faxinaEm = 0), que é também o caminho pelo qual ela acontece numa
  // instalação que fique dias no ar sem reiniciar.
  let faxinaEm = 0
  const FAXINA_MS = 24 * 60 * 60 * 1000
  // A batida do worker ANTERIOR, lida antes da primeira batida deste: se ele
  // morreu sem desligar direito, é até ali que se sabe que estava de pé.
  const batidaAnterior = await ultimaBatidaWorker().catch(() => null)
  const bater = async () => {
    await baterPontoWorker().catch((e) => log.warn({ err: truncarErro(e) }, "heartbeat falhou"))
    for (const s of sessoes.values()) {
      await s.batida().catch((e) => log.warn({ userId: s.userId, err: truncarErro(e) }, "batida da sessão falhou"))
    }
    // Detector de lote (fase 2): decide e, se for o caso, abre a sessão da rotina.
    await verificarDisparos().catch((e) => log.warn({ err: truncarErro(e) }, "verificação de disparos falhou"))
    if (Date.now() - faxinaEm < FAXINA_MS) return
    faxinaEm = Date.now()
    await faxinaRetencao().catch((e) => log.warn({ err: truncarErro(e) }, "faxina de retenção falhou"))
  }
  await bater()
  const timerHeartbeat = setInterval(() => void bater(), WORKER_HEARTBEAT_MS)

  // Restaura as sessões que estavam de pé: o aceite da fase 2 é reiniciar o
  // worker SEM precisar de novo QR (as credenciais estão no banco).
  const pendentes = await sessoesParaRestaurar()
  log.info({ sessoes: pendentes.length }, "worker no ar — restaurando sessões")
  void registrarEventoConexao(null, "servico_iniciado", { sessoesRestauradas: pendentes.length })
  for (const userId of pendentes) {
    // Processo anterior caiu sem desligar (crash, kill): a queda começou no
    // menor entre a última batida dele e o último "em dia" da sessão. Se ele
    // desligou direito, a queda já está aberta e `abrirQueda` não mexe nela.
    const s = await prisma.whatsappSessao.findUnique({ where: { userId }, select: { sincronizadoEm: true } })
    const candidatos = [batidaAnterior, s?.sincronizadoEm ?? null].filter((d): d is Date => !!d)
    const de = candidatos.length ? new Date(Math.min(...candidatos.map((d) => d.getTime()))) : new Date()
    await abrirQueda(userId, de, "Serviço do WhatsApp parou sem desligar direito (crash, falta de memória, kill ou deploy sem aviso) — veja o log do container").catch((e) => log.warn({ userId, err: truncarErro(e) }, "falha ao registrar a queda"))
    await sessaoDe(userId)
      .iniciar()
      .catch((e) => log.error({ userId, err: truncarErro(e) }, "falha ao restaurar sessão"))
  }

  const desligar = async (sinal: string) => {
    if (desligando) return
    desligando = true
    log.info({ sinal }, "encerrando worker")
    clearInterval(timerHeartbeat)
    await Promise.all([...sessoes.values()].map((s) => s.encerrarParaDesligar(sinal).catch(() => {})))
    await registrarEventoConexao(null, "servico_parado", { sinal })
    await client.end().catch(() => {})
    await prisma.$disconnect().catch(() => {})
    process.exit(0)
  }
  process.on("SIGINT", () => void desligar("SIGINT"))
  process.on("SIGTERM", () => void desligar("SIGTERM"))

  // Erro não tratado: antes o processo morria e a próxima subida só sabia dizer
  // "caiu sem desligar". Agora o motivo fica registrado (queda de cada sessão +
  // evento do serviço) ANTES de sair com código 1 — o reinício automático do
  // container sobe de novo e restaura as sessões.
  process.on("uncaughtException", (e) => {
    log.fatal({ err: truncarErro(e) }, "erro não tratado — encerrando o worker")
    if (desligando) return
    desligando = true
    const motivo = "Serviço do WhatsApp caiu por erro: " + truncarErro(e).slice(0, 140)
    void comPrazo(
      Promise.all([
        registrarEventoConexao(null, "servico_erro", { erro: truncarErro(e), fatal: true }),
        ...[...sessoes.keys()].map((id) => abrirQueda(id, new Date(), motivo).catch(() => {})),
      ]),
      5_000,
      "registrar o erro",
    )
      .catch(() => {})
      .finally(() => process.exit(1))
  })
  // Promessa rejeitada sem tratamento (comum em bibliotecas de socket): sem
  // este handler o Node DERRUBA o processo. Registra (no máximo 1 por minuto,
  // para não inundar o AuditLog) e segue — a conexão tem o próprio caminho de
  // queda/reconexão se de fato morreu.
  let ultimaRejeicao = 0
  process.on("unhandledRejection", (motivo) => {
    log.error({ err: truncarErro(motivo) }, "promessa rejeitada sem tratamento")
    if (Date.now() - ultimaRejeicao < 60_000) return
    ultimaRejeicao = Date.now()
    void registrarEventoConexao(null, "servico_erro", { erro: truncarErro(motivo), fatal: false })
  })
}
