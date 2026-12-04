// Configuração do disparo/rascunho/envio de WhatsApp (AppSetting `whatsapp.automacao`).
// PURO: sem prisma/env/relógio, para o worker, o app e os testes importarem igual.
// Briefing: docs/whatsapp-envio-briefing.md · plano: docs/whatsapp-envio-plano.md.
import { z } from "zod"

export const AUTOMACAO_KEY = "whatsapp.automacao"

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use HH:MM")

export const automacaoSchema = z
  .object({
    /**
     * Dono da rotina. O detector olha SÓ este usuário: o módulo é multiusuário e,
     * sem isto, a mensagem de um colega dispararia a rotina do Thiago. null =
     * nada dispara.
     */
    userId: z.number().int().positive().nullable().default(null),

    // Lote: uma conversa fica pronta após `esperaMin` sem mensagem nova; o lote
    // fecha `tetoLoteMin` após a primeira mensagem mesmo que ela continue ativa.
    esperaMin: z.number().int().min(1).max(60).default(3),
    tetoLoteMin: z.number().int().min(1).max(240).default(15),
    // Disparo sem conclusão há mais que isto vira `expirado` e solta o próximo.
    expiraDisparoMin: z.number().int().min(5).max(240).default(30),

    // Expediente: dias úteis (descontados os feriados da tabela Feriado) nesta
    // janela. Fora dela o lote acumula e dispara no início do próximo.
    expediente: z
      .object({
        inicio: hhmm.default("08:00"),
        fim: hhmm.default("19:00"),
        // 0 = domingo … 6 = sábado
        dias: z.array(z.number().int().min(0).max(6)).max(7).default([1, 2, 3, 4, 5]),
      })
      .default({ inicio: "08:00", fim: "19:00", dias: [1, 2, 3, 4, 5] }),

    // Teto de disparos (sessões) POR HORA. A API da rotina limita a 30/h por
    // rotina e 100/h na conta; o teto padrão fica abaixo disso.
    tetoDisparosHora: z.number().int().min(1).max(30).default(20),

    // Baixa automática: valor máximo, em centavos. 0 = nenhum valor passa.
    tetoValorBaixaCents: z.number().int().min(0).default(0),

    // Limite de envios (global e por conversa): mandar mensagem aumenta o risco
    // de banimento de uma conexão não oficial.
    tetoEnviosPorMinuto: z.number().int().min(1).max(60).default(6),
    tetoEnviosPorMinutoConversa: z.number().int().min(1).max(30).default(3),

    // Chaves SEPARADAS e DESLIGADAS por padrão. Só ligam depois de 1–2 semanas
    // com a rotina rodando apenas em rascunho.
    envioAutomaticoLigado: z.boolean().default(false),
    baixaAutomaticaLigada: z.boolean().default(false),
  })
  .strict()

export type AutomacaoConfig = z.infer<typeof automacaoSchema>

/** Config de fábrica: tudo desligado, nenhum usuário. */
export const DEFAULT_AUTOMACAO: AutomacaoConfig = automacaoSchema.parse({})

/**
 * Lê um valor cru do AppSetting. Ausente, inválido ou de versão antiga volta ao
 * padrão em vez de lançar: um blob estragado não pode derrubar o worker, e o
 * padrão é o lado seguro (nada dispara, nada automático).
 */
export function lerAutomacao(cru: unknown): AutomacaoConfig {
  const r = automacaoSchema.safeParse(cru ?? {})
  return r.success ? r.data : DEFAULT_AUTOMACAO
}

/** O expediente é válido quando o início é anterior ao fim e há ao menos um dia. */
export function expedienteValido(e: AutomacaoConfig["expediente"]): boolean {
  return e.inicio < e.fim && e.dias.length > 0
}

/** Entrada de escrita: além do schema, confere o expediente. */
export const automacaoEscritaSchema = automacaoSchema.refine((c) => expedienteValido(c.expediente), {
  message: "O expediente precisa começar antes de terminar e ter ao menos um dia.",
  path: ["expediente"],
})
