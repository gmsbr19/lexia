import { afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import {
  ARQUIVOS_MAX,
  LIMITE_DOCUMENTO_BYTES,
  LIMITE_IMAGEM_BYTES,
  arquivosIguais,
  chaveArquivo,
  eTagIgual,
  lerArquivos,
  mimePorNome,
  nomeSeguro,
  normalizarCaminho,
  problemaDeTamanho,
  serializarArquivos,
  tipoDeEnvio,
  type ArquivoRef,
} from "@/lib/whatsapp/arquivos-core"
import { baloesIguais, normalizarBaloes } from "@/lib/whatsapp/rascunho-core"

const OD: ArquivoRef = { origem: "onedrive", itemId: "01ABCDEF", eTag: '"{E1},2"', nome: "RG.pdf", mime: "application/pdf", tamanho: 1000 }
const MSG: ArquivoRef = { origem: "mensagem", mensagemId: 7, nome: "foto.jpg", mime: "image/jpeg", tamanho: 2000 }

describe("tipo e limites", () => {
  it("imagem comum sai como imagem; grande, PDF e desconhecido saem como documento", () => {
    expect(tipoDeEnvio("image/jpeg", 1000)).toBe("imagem")
    expect(tipoDeEnvio("image/png", LIMITE_IMAGEM_BYTES)).toBe("imagem")
    expect(tipoDeEnvio("image/png", LIMITE_IMAGEM_BYTES + 1)).toBe("documento")
    expect(tipoDeEnvio("image/gif", 10)).toBe("documento")
    expect(tipoDeEnvio("application/pdf", 10)).toBe("documento")
  })
  it("recusa vazio e acima do teto, com o nome no erro", () => {
    expect(problemaDeTamanho("a.pdf", 0)).toMatch(/vazio/)
    expect(problemaDeTamanho("a.pdf", LIMITE_DOCUMENTO_BYTES + 1)).toMatch(/a\.pdf.*limite/)
    expect(problemaDeTamanho("a.pdf", LIMITE_DOCUMENTO_BYTES)).toBeNull()
  })
  it("mime pela extensão", () => {
    expect(mimePorNome("x.PDF")).toBe("application/pdf")
    expect(mimePorNome("x.xyz")).toBe("application/octet-stream")
  })
})

describe("nome e caminho", () => {
  it("nomeSeguro tira caminho e controle e garante extensão", () => {
    expect(nomeSeguro("C:\\pasta\\Contrato final.pdf")).toBe("Contrato final.pdf")
    expect(nomeSeguro("../../etc/passwd")).toBe("passwd.bin")
    expect(nomeSeguro("sem-ext", "application/pdf")).toBe("sem-ext.pdf")
    expect(nomeSeguro("", "image/png")).toBe("arquivo.png")
  })
  it("normalizarCaminho recusa .. e vazio e limpa barras", () => {
    expect(normalizarCaminho("/Clientes//João/RG.pdf")).toEqual({ ok: true, caminho: "Clientes/João/RG.pdf" })
    expect(normalizarCaminho("Clientes\\João\\RG.pdf")).toEqual({ ok: true, caminho: "Clientes/João/RG.pdf" })
    expect(normalizarCaminho("a/../b").ok).toBe(false)
    expect(normalizarCaminho("  /  ").ok).toBe(false)
  })
  it("eTag", () => {
    expect(eTagIgual("a", "a")).toBe(true)
    expect(eTagIgual("a", "b")).toBe(false)
    expect(eTagIgual("a", undefined)).toBe(false)
  })
})

describe("persistência", () => {
  it("ida e volta", () => {
    expect(lerArquivos(serializarArquivos([OD, MSG]))).toEqual([OD, MSG])
  })
  it("descarta lixo e itens malformados sem derrubar", () => {
    expect(lerArquivos("não é json")).toEqual([])
    expect(lerArquivos(null)).toEqual([])
    expect(lerArquivos('{"a":1}')).toEqual([])
    expect(lerArquivos(JSON.stringify([{ origem: "onedrive", itemId: "x" }, { origem: "zip", nome: "a", mime: "b", tamanho: 1 }, null, OD]))).toEqual([OD])
    expect(lerArquivos(JSON.stringify([{ ...MSG, mensagemId: -1 }, { ...MSG, mensagemId: 1.5 }]))).toEqual([])
  })
  it("chave não depende do eTag", () => {
    expect(chaveArquivo(OD)).toBe(chaveArquivo({ itemId: "01ABCDEF" }))
    expect(chaveArquivo(MSG)).toBe("mensagem:7")
  })
})

describe("conferência no envio", () => {
  it("arquivosIguais exige mesma lista, ordem e ids", () => {
    expect(arquivosIguais([OD, MSG], [{ itemId: "01ABCDEF" }, { mensagemId: 7 }])).toBe(true)
    expect(arquivosIguais([OD, MSG], [{ mensagemId: 7 }, { itemId: "01ABCDEF" }])).toBe(false)
    expect(arquivosIguais([OD], [{ itemId: "OUTRO" }])).toBe(false)
    expect(arquivosIguais([OD], [])).toBe(false)
    expect(arquivosIguais([OD], undefined)).toBe(false)
    expect(arquivosIguais([], undefined)).toBe(true)
    expect(arquivosIguais([], [])).toBe(true)
    expect(arquivosIguais([OD], "x")).toBe(false)
    // caminho não vale: o rascunho guarda o id
    expect(arquivosIguais([OD], [{ caminho: "RG.pdf" }])).toBe(false)
  })
  it("só arquivo: balões vazios valem com semTexto, e baloesIguais aceita []", () => {
    expect(normalizarBaloes([]).ok).toBe(false)
    expect(normalizarBaloes([], { semTexto: true })).toEqual({ ok: true, baloes: [] })
    expect(baloesIguais([], [])).toBe(true)
    expect(baloesIguais(["oi"], [])).toBe(false)
    expect(baloesIguais([], ["oi"])).toBe(false)
  })
  it("o teto de arquivos é 5", () => {
    expect(ARQUIVOS_MAX).toBe(5)
  })
})

// ── Cliente do Graph (fetch simulado) ───────────────────────────────────────

let resolverArquivo: typeof import("@/lib/graph/arquivos").resolverArquivo
let baixarArquivo: typeof import("@/lib/graph/arquivos").baixarArquivo
let resetToken: typeof import("@/lib/graph/token")._resetGraphTokenCache

function res(status: number, body: unknown = {}, bytes?: Buffer): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
    arrayBuffer: async () => (bytes ?? Buffer.alloc(0)).buffer.slice((bytes ?? Buffer.alloc(0)).byteOffset, (bytes ?? Buffer.alloc(0)).byteOffset + (bytes ?? Buffer.alloc(0)).length),
  } as unknown as Response
}
const tokenOk = () => res(200, { access_token: "tok", expires_in: 3600 })
const item = (over: Record<string, unknown> = {}) => ({
  id: "01ABCDEF",
  name: "RG.pdf",
  size: 5,
  eTag: '"{E1},2"',
  file: { mimeType: "application/pdf" },
  ...over,
})

beforeAll(async () => {
  process.env.GRAPH_TENANT_ID = "tenant-1"
  process.env.GRAPH_CLIENT_ID = "client-1"
  process.env.GRAPH_CLIENT_SECRET = "secret-1"
  process.env.WHATSAPP_ARQUIVOS_DRIVE_ID = "drive-1"
  ;({ resolverArquivo, baixarArquivo } = await import("@/lib/graph/arquivos"))
  ;({ _resetGraphTokenCache: resetToken } = await import("@/lib/graph/token"))
})

afterEach(() => {
  vi.unstubAllGlobals()
  resetToken()
})

describe("Graph · resolverArquivo", () => {
  it("por caminho: monta a URL codificada na biblioteca certa e devolve eTag/tamanho/mime", async () => {
    const f = vi.fn().mockResolvedValueOnce(tokenOk()).mockResolvedValueOnce(res(200, item()))
    vi.stubGlobal("fetch", f)
    const r = await resolverArquivo({ caminho: "/Clientes/João Silva/RG.pdf" })
    expect(r).toEqual({ itemId: "01ABCDEF", eTag: '"{E1},2"', nome: "RG.pdf", mime: "application/pdf", tamanho: 5 })
    const url = f.mock.calls[1]![0] as string
    expect(url).toContain("/drives/drive-1/root:/Clientes/Jo%C3%A3o%20Silva/RG.pdf")
    expect((f.mock.calls[1]![1] as RequestInit).headers).toMatchObject({ Authorization: "Bearer tok" })
  })
  it("recusa caminho com .. antes de qualquer chamada de rede", async () => {
    const f = vi.fn()
    vi.stubGlobal("fetch", f)
    await expect(resolverArquivo({ caminho: "a/../b.pdf" })).rejects.toThrow(/\.\./)
    expect(f).not.toHaveBeenCalled()
  })
  it("recusa id com formato estranho", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(tokenOk()))
    await expect(resolverArquivo({ itemId: "../../x" })).rejects.toThrow(/inválido/)
  })
  it("404 → mensagem clara; pasta → recusa; acima do teto → recusa", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(tokenOk()).mockResolvedValueOnce(res(404)))
    await expect(resolverArquivo({ itemId: "01ABCDEF" })).rejects.toThrow(/não encontrado/)
    resetToken()
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(tokenOk()).mockResolvedValueOnce(res(200, { id: "01ABCDEF", name: "P", folder: {} })))
    await expect(resolverArquivo({ itemId: "01ABCDEF" })).rejects.toThrow(/pasta/)
    resetToken()
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(tokenOk()).mockResolvedValueOnce(res(200, item({ size: LIMITE_DOCUMENTO_BYTES + 1 }))))
    await expect(resolverArquivo({ itemId: "01ABCDEF" })).rejects.toThrow(/limite/)
  })
  it("mime genérico cai na extensão do nome", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValueOnce(tokenOk()).mockResolvedValueOnce(res(200, item({ name: "foto.png", file: { mimeType: "application/octet-stream" } }))),
    )
    expect((await resolverArquivo({ itemId: "01ABCDEF" })).mime).toBe("image/png")
  })
})

describe("Graph · baixarArquivo", () => {
  it("baixa quando o eTag é o do rascunho", async () => {
    const f = vi
      .fn()
      .mockResolvedValueOnce(tokenOk())
      .mockResolvedValueOnce(res(200, item()))
      .mockResolvedValueOnce(res(200, {}, Buffer.from("12345")))
    vi.stubGlobal("fetch", f)
    const r = await baixarArquivo("01ABCDEF", '"{E1},2"')
    expect(r.bytes.toString()).toBe("12345")
    expect(f.mock.calls[2]![0]).toMatch(/\/items\/01ABCDEF\/content$/)
  })
  it("recusa e NÃO baixa se o eTag mudou", async () => {
    const f = vi.fn().mockResolvedValueOnce(tokenOk()).mockResolvedValueOnce(res(200, item({ eTag: '"{E2},3"' })))
    vi.stubGlobal("fetch", f)
    await expect(baixarArquivo("01ABCDEF", '"{E1},2"')).rejects.toThrow(/alterado/)
    expect(f).toHaveBeenCalledTimes(2)
  })
  it("arquivo que sumiu entre o rascunho e o envio", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(tokenOk()).mockResolvedValueOnce(res(404)))
    await expect(baixarArquivo("01ABCDEF", "x")).rejects.toThrow(/não encontrado|sumiu/)
  })
  it("corpo vazio é erro", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValueOnce(tokenOk()).mockResolvedValueOnce(res(200, item())).mockResolvedValueOnce(res(200, {}, Buffer.alloc(0))),
    )
    await expect(baixarArquivo("01ABCDEF", '"{E1},2"')).rejects.toThrow(/vazio/)
  })
})
