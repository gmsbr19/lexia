// Arquivos de um rascunho/envio — núcleo PURO (sem prisma/env/rede/relógio).
// Fase 3 de docs/whatsapp-envio-plano.md.
//
// Um arquivo tem DUAS origens:
//  • onedrive : item da biblioteca do escritório (Microsoft Graph). O rascunho guarda
//               `itemId` + `eTag`; os bytes só são baixados NA HORA DO ENVIO, e o envio
//               é recusado se o `eTag` mudou (o arquivo foi alterado depois do rascunho).
//  • mensagem : anexo de uma mensagem já gravada (reencaminhar), lido de WhatsappMidia.
import { extensaoDeMime } from "./mensagens-core"

export const ARQUIVOS_MAX = 5
/** Imagem acima disto sai como documento (o WhatsApp comprime/recusa imagem grande). */
export const LIMITE_IMAGEM_BYTES = 16 * 1024 * 1024
/**
 * Teto por arquivo. O WhatsApp aceita mais, mas o envio carrega o arquivo INTEIRO
 * em memória no worker, que é um processo só — o teto protege o processo.
 */
export const LIMITE_DOCUMENTO_BYTES = 64 * 1024 * 1024

export type ArquivoRef =
  | { origem: "onedrive"; itemId: string; eTag: string; nome: string; mime: string; tamanho: number }
  | { origem: "mensagem"; mensagemId: number; nome: string; mime: string; tamanho: number }

/** Como o arquivo é pedido pela ferramenta: ainda sem `eTag`/tamanho (isso vem do Graph/banco). */
export type ArquivoEntrada = { itemId: string } | { caminho: string } | { mensagemId: number }

export type TipoEnvio = "imagem" | "documento"

const IMAGENS = new Set(["image/jpeg", "image/png", "image/webp"])

const MIME_POR_EXT: Record<string, string> = {
  pdf: "application/pdf",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  gif: "image/gif",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ppt: "application/vnd.ms-powerpoint",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  txt: "text/plain",
  csv: "text/csv",
  zip: "application/zip",
  mp4: "video/mp4",
  mp3: "audio/mpeg",
}

export function mimePorNome(nome: string): string {
  const ext = /\.([a-z0-9]{1,8})$/i.exec(nome)?.[1]?.toLowerCase()
  return (ext && MIME_POR_EXT[ext]) || "application/octet-stream"
}

/** Nome apresentável ao contato: sem caminho nem separador (o contato o vê). */
export function nomeSeguro(nome: string, mime?: string): string {
  const base = (nome.split(/[\\/]/).pop() ?? "")
    .replace(/[\u0000-\u001f<>:"|?*]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120)
  if (base && /\.[a-z0-9]{1,8}$/i.test(base)) return base
  return (base || "arquivo") + "." + extensaoDeMime(mime)
}

/** Imagem sai como imagem (até o limite); todo o resto, documento com o nome original. */
export function tipoDeEnvio(mime: string, tamanho: number): TipoEnvio {
  return IMAGENS.has(mime.toLowerCase()) && tamanho <= LIMITE_IMAGEM_BYTES ? "imagem" : "documento"
}

function mb(bytes: number): string {
  return (bytes / (1024 * 1024)).toFixed(1).replace(".", ",") + " MB"
}

/** Erro claro quando o arquivo não pode ir, ou null. */
export function problemaDeTamanho(nome: string, tamanho: number): string | null {
  if (!Number.isFinite(tamanho) || tamanho <= 0) return `O arquivo "${nome}" está vazio.`
  if (tamanho > LIMITE_DOCUMENTO_BYTES) {
    return `O arquivo "${nome}" tem ${mb(tamanho)} e passa do limite de ${mb(LIMITE_DOCUMENTO_BYTES)} por envio.`
  }
  return null
}

/** Caminho relativo à biblioteca: sem barra inicial, sem `..`, sem segmento vazio. */
export function normalizarCaminho(caminho: string): { ok: true; caminho: string } | { ok: false; erro: string } {
  const segs = caminho
    .replace(/\\/g, "/")
    .split("/")
    .map((s) => s.trim())
    .filter(Boolean)
  if (segs.length === 0) return { ok: false, erro: "Caminho do arquivo vazio." }
  if (segs.some((s) => s === "." || s === "..")) return { ok: false, erro: "O caminho não pode conter . ou .." }
  if (segs.some((s) => /[\u0000-\u001f]/.test(s))) return { ok: false, erro: "Caminho com caracteres inválidos." }
  return { ok: true, caminho: segs.join("/") }
}

/** O `eTag` do arquivo continua o mesmo do rascunho? */
export function eTagIgual(esperado: string, atual: string | null | undefined): boolean {
  return !!atual && esperado === atual
}

// ── Persistência (JSON no banco) ────────────────────────────────────────────

/** Lê o JSON gravado; lixo e itens malformados são descartados, nunca viram envio. */
export function lerArquivos(json: string | null | undefined): ArquivoRef[] {
  let v: unknown
  try {
    v = JSON.parse(json ?? "[]")
  } catch {
    return []
  }
  if (!Array.isArray(v)) return []
  const out: ArquivoRef[] = []
  for (const x of v) {
    if (!x || typeof x !== "object") continue
    const o = x as Record<string, unknown>
    const base = typeof o.nome === "string" && typeof o.mime === "string" && Number.isFinite(o.tamanho)
    if (!base) continue
    const nome = o.nome as string
    const mime = o.mime as string
    const tamanho = o.tamanho as number
    if (o.origem === "onedrive" && typeof o.itemId === "string" && typeof o.eTag === "string") {
      out.push({ origem: "onedrive", itemId: o.itemId, eTag: o.eTag, nome, mime, tamanho })
    } else if (o.origem === "mensagem" && Number.isInteger(o.mensagemId) && (o.mensagemId as number) > 0) {
      out.push({ origem: "mensagem", mensagemId: o.mensagemId as number, nome, mime, tamanho })
    }
  }
  return out
}

export function serializarArquivos(refs: ArquivoRef[]): string {
  return JSON.stringify(refs)
}

/** Identidade do arquivo SEM o `eTag` (o `eTag` é estado do arquivo, não escolha de quem pede). */
export function chaveArquivo(a: ArquivoRef | ArquivoEntrada): string {
  if ("mensagemId" in a) return "mensagem:" + a.mensagemId
  if ("itemId" in a) return "onedrive:" + a.itemId
  return "caminho:" + a.caminho.toLowerCase()
}

/**
 * Os arquivos repetidos na chamada de envio são os do rascunho salvo (mesma ordem)?
 * `recebidos` pode vir como `itemId`/`mensagemId`; `caminho` não vale aqui porque o
 * rascunho guarda o id, não o caminho.
 */
export function arquivosIguais(salvos: ArquivoRef[], recebidos: unknown): boolean {
  const lista = recebidos === undefined ? [] : recebidos
  if (!Array.isArray(lista) || lista.length !== salvos.length) return false
  return lista.every((r, i) => {
    if (!r || typeof r !== "object") return false
    const o = r as Record<string, unknown>
    const s = salvos[i]!
    if (s.origem === "onedrive") return o.itemId === s.itemId
    return o.mensagemId === s.mensagemId
  })
}

/** Resumo legível para o cartão do chat e a página de aprovação. */
export function descreverArquivo(a: ArquivoRef): string {
  const tipo = tipoDeEnvio(a.mime, a.tamanho) === "imagem" ? "imagem" : "documento"
  return `${a.nome} (${tipo}, ${mb(a.tamanho)}, ${a.origem === "onedrive" ? "OneDrive" : "anexo de mensagem"})`
}
