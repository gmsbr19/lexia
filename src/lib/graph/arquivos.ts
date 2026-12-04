// OneDrive/SharePoint pelo Microsoft Graph — só LEITURA de arquivo, para o envio de
// WhatsApp (docs/whatsapp-envio-plano.md, fase 3). SERVER ONLY.
//
// Credenciais: o app registration do e-mail (GRAPH_*) ou o do OneDrive (ONEDRIVE_*),
// com permissão de APLICAÇÃO `Files.Read.All` (ou `Sites.Selected` com o drive
// concedido). Drive: `WHATSAPP_ARQUIVOS_DRIVE_ID` (a biblioteca "NCM Advogados -
// Documentos"), senão `ONEDRIVE_DRIVE_ID`.
//
// O rascunho guarda `itemId` + `eTag`; os bytes são baixados NA HORA DO ENVIO e o
// envio é recusado se o `eTag` mudou ou o arquivo sumiu.
import { env } from "@/lib/env"
import { UserError } from "@/lib/errors"
import { eTagIgual, LIMITE_DOCUMENTO_BYTES, mimePorNome, normalizarCaminho, problemaDeTamanho } from "@/lib/whatsapp/arquivos-core"
import { getGraphToken } from "./token"

const GRAPH = "https://graph.microsoft.com/v1.0"
/** Prazo de cada chamada ao Graph (o download grande tem o seu). */
const PRAZO_META_MS = 20_000
const PRAZO_DOWNLOAD_MS = 90_000

export type ItemGraph = { itemId: string; eTag: string; nome: string; mime: string; tamanho: number }

function config(): { creds: { tenantId: string; clientId: string; clientSecret: string }; driveId: string } | null {
  const tenantId = env.GRAPH_TENANT_ID ?? env.ONEDRIVE_TENANT_ID
  const clientId = env.GRAPH_CLIENT_ID ?? env.ONEDRIVE_CLIENT_ID
  const clientSecret = env.GRAPH_CLIENT_SECRET ?? env.ONEDRIVE_CLIENT_SECRET
  const driveId = env.WHATSAPP_ARQUIVOS_DRIVE_ID ?? env.ONEDRIVE_DRIVE_ID
  if (!tenantId || !clientId || !clientSecret || !driveId) return null
  return { creds: { tenantId, clientId, clientSecret }, driveId }
}

export function arquivosGraphConfigurado(): boolean {
  return config() !== null
}

function exigirConfig() {
  const c = config()
  if (!c) {
    throw new UserError(
      "Arquivos do OneDrive não estão configurados (faltam as credenciais do Graph ou o id da biblioteca). " +
        "Avise o administrador, ou reencaminhe um anexo de mensagem.",
    )
  }
  return c
}

async function chamar(url: string, token: string, prazoMs: number): Promise<Response> {
  const ctl = new AbortController()
  const t = setTimeout(() => ctl.abort(), prazoMs)
  try {
    return await fetch(url, { headers: { Authorization: `Bearer ${token}` }, signal: ctl.signal })
  } catch {
    throw new UserError(ctl.signal.aborted ? "O OneDrive demorou demais para responder." : "Não foi possível falar com o OneDrive.")
  } finally {
    clearTimeout(t)
  }
}

type DriveItemJson = {
  id?: string
  name?: string
  size?: number
  eTag?: string
  file?: { mimeType?: string }
  folder?: unknown
}

function paraItem(j: DriveItemJson): ItemGraph {
  if (j.folder) throw new UserError("Isto é uma pasta, não um arquivo.")
  if (!j.id || !j.name || !j.eTag || !j.file) throw new UserError("O OneDrive devolveu um item que não é um arquivo.")
  return {
    itemId: j.id,
    eTag: j.eTag,
    nome: j.name,
    mime: j.file.mimeType && j.file.mimeType !== "application/octet-stream" ? j.file.mimeType : mimePorNome(j.name),
    tamanho: j.size ?? 0,
  }
}

async function lerItem(url: string, token: string): Promise<ItemGraph> {
  const res = await chamar(`${url}${url.includes("?") ? "&" : "?"}$select=id,name,size,eTag,file,folder`, token, PRAZO_META_MS)
  if (res.status === 404) throw new UserError("Arquivo não encontrado no OneDrive (mudou de lugar ou foi apagado).")
  if (res.status === 401 || res.status === 403) {
    throw new UserError("Sem permissão para ler este arquivo no OneDrive (confira a permissão Files.Read.All do app).")
  }
  if (!res.ok) throw new UserError(`O OneDrive recusou a consulta (${res.status}).`)
  return paraItem((await res.json()) as DriveItemJson)
}

/** Resolve um item pelo id ou pelo caminho relativo à biblioteca. Confere o limite de tamanho. */
export async function resolverArquivo(ref: { itemId: string } | { caminho: string }): Promise<ItemGraph> {
  const { creds, driveId } = exigirConfig()
  // Valida a entrada ANTES de falar com a rede.
  const base = `${GRAPH}/drives/${encodeURIComponent(driveId)}`
  let url: string
  if ("itemId" in ref) {
    if (!/^[A-Za-z0-9!_-]{5,200}$/.test(ref.itemId)) throw new UserError("Id de arquivo do OneDrive inválido.")
    url = `${base}/items/${encodeURIComponent(ref.itemId)}`
  } else {
    const c = normalizarCaminho(ref.caminho)
    if (!c.ok) throw new UserError(c.erro)
    url = `${base}/root:/${c.caminho.split("/").map(encodeURIComponent).join("/")}`
  }
  const token = await getGraphToken(creds).catch(() => {
    throw new UserError("Não foi possível autenticar no OneDrive.")
  })
  const item = await lerItem(url, token)
  const p = problemaDeTamanho(item.nome, item.tamanho)
  if (p) throw new UserError(p)
  return item
}

/**
 * Baixa o arquivo para enviar. Recusa se o `eTag` mudou (o arquivo foi alterado
 * depois do rascunho) ou se sumiu. Roda no worker, na hora do envio.
 */
export async function baixarArquivo(itemId: string, eTagEsperado: string): Promise<{ bytes: Buffer; item: ItemGraph }> {
  const { creds, driveId } = exigirConfig()
  const token = await getGraphToken(creds).catch(() => {
    throw new UserError("Não foi possível autenticar no OneDrive.")
  })
  const url =`${GRAPH}/drives/${encodeURIComponent(driveId)}/items/${encodeURIComponent(itemId)}`
  const item = await lerItem(url, token)
  if (!eTagIgual(eTagEsperado, item.eTag)) {
    throw new UserError(`O arquivo "${item.nome}" foi alterado no OneDrive depois do rascunho. Crie um novo rascunho com a versão atual.`)
  }
  const p = problemaDeTamanho(item.nome, item.tamanho)
  if (p) throw new UserError(p)

  const res = await chamar(`${url}/content`, token, PRAZO_DOWNLOAD_MS)
  if (res.status === 404) throw new UserError(`O arquivo "${item.nome}" sumiu do OneDrive.`)
  if (!res.ok) throw new UserError(`Não foi possível baixar "${item.nome}" do OneDrive (${res.status}).`)
  const bytes = Buffer.from(await res.arrayBuffer())
  // O tamanho declarado pode estar defasado: confere o que veio de fato.
  if (bytes.length > LIMITE_DOCUMENTO_BYTES) throw new UserError(problemaDeTamanho(item.nome, bytes.length) ?? "Arquivo grande demais.")
  if (bytes.length === 0) throw new UserError(`O arquivo "${item.nome}" veio vazio do OneDrive.`)
  return { bytes, item }
}
