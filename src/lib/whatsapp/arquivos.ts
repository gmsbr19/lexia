// Arquivos de rascunho/envio — a metade que fala com o banco e com o Graph. SERVER ONLY.
// Núcleo puro em ./arquivos-core. Toda consulta filtra por `userId`.
import { prisma } from "@/lib/db"
import { UserError } from "@/lib/errors"
import { baixarArquivo, resolverArquivo } from "@/lib/graph/arquivos"
import {
  ARQUIVOS_MAX,
  chaveArquivo,
  nomeSeguro,
  problemaDeTamanho,
  tipoDeEnvio,
  type ArquivoEntrada,
  type ArquivoRef,
  type TipoEnvio,
} from "./arquivos-core"

/**
 * Transforma o que a ferramenta pediu em referências guardáveis: o OneDrive devolve
 * `eTag`/tamanho/mime (guardados para a conferência no envio) e o anexo de mensagem
 * só vale se os bytes ainda estão guardados.
 */
export async function resolverEntradas(userId: number, entradas: ArquivoEntrada[]): Promise<ArquivoRef[]> {
  if (entradas.length > ARQUIVOS_MAX) throw new UserError(`No máximo ${ARQUIVOS_MAX} arquivos por rascunho.`)
  const vistos = new Set<string>()
  const refs: ArquivoRef[] = []
  for (const e of entradas) {
    let ref: ArquivoRef
    if ("mensagemId" in e) {
      const m = await prisma.whatsappMensagem.findFirst({
        where: { id: e.mensagemId, userId },
        select: {
          id: true,
          msgId: true,
          tipo: true,
          midiaMime: true,
          midiaNome: true,
          midiaTamanho: true,
          midia: { select: { tamanho: true } },
        },
      })
      if (!m) throw new UserError("Mensagem não encontrada")
      if (!m.midia) {
        throw new UserError(
          "O anexo desta mensagem não está guardado (passou de 30 dias, ou era maior que 10 MB, ou o download falhou). " +
            "Não dá para reencaminhar; peça o arquivo ao contato ou use o OneDrive.",
        )
      }
      const mime = m.midiaMime ?? "application/octet-stream"
      const nome = nomeSeguro(m.midiaNome ?? `${m.tipo}-${m.msgId.slice(0, 12)}`, mime)
      const p = problemaDeTamanho(nome, m.midia.tamanho)
      if (p) throw new UserError(p)
      ref = { origem: "mensagem", mensagemId: m.id, nome, mime, tamanho: m.midia.tamanho }
    } else {
      const item = await resolverArquivo(e)
      ref = {
        origem: "onedrive",
        itemId: item.itemId,
        eTag: item.eTag,
        nome: nomeSeguro(item.nome, item.mime),
        mime: item.mime,
        tamanho: item.tamanho,
      }
    }
    const k = chaveArquivo(ref)
    if (vistos.has(k)) throw new UserError(`O arquivo "${ref.nome}" foi pedido duas vezes.`)
    vistos.add(k)
    refs.push(ref)
  }
  return refs
}

export type ArquivoPronto = { bytes: Buffer; nome: string; mime: string; tipo: TipoEnvio }

/**
 * Lê os bytes na hora do envio (worker). Qualquer falha — arquivo alterado, sumido,
 * anexo expirado — lança com mensagem pt-BR; quem chama faz isto ANTES de mandar o
 * primeiro balão, para que nada saia pela metade.
 */
export async function carregarArquivo(userId: number, ref: ArquivoRef): Promise<ArquivoPronto> {
  if (ref.origem === "onedrive") {
    const { bytes, item } = await baixarArquivo(ref.itemId, ref.eTag)
    return { bytes, nome: ref.nome, mime: item.mime, tipo: tipoDeEnvio(item.mime, bytes.length) }
  }
  const m = await prisma.whatsappMidia.findFirst({
    where: { mensagemId: ref.mensagemId, userId },
    select: { dados: true },
  })
  if (!m) throw new UserError(`O anexo "${ref.nome}" não está mais guardado e não dá para reencaminhar.`)
  const bytes = Buffer.from(m.dados, "base64")
  const p = problemaDeTamanho(ref.nome, bytes.length)
  if (p) throw new UserError(p)
  return { bytes, nome: ref.nome, mime: ref.mime, tipo: tipoDeEnvio(ref.mime, bytes.length) }
}
