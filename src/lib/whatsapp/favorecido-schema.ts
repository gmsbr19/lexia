import { z } from "zod"

// Entrada de um favorecido do escritório (cliente e rotas usam o mesmo schema).
export const favorecidoSchema = z
  .object({
    nome: z.string().trim().min(3).max(120),
    documento: z.string().max(30).refine((v) => v.replace(/\D/g, "").length === 0 || [11, 14].includes(v.replace(/\D/g, "").length), "CPF (11) ou CNPJ (14 dígitos)"),
    chavePix: z.string().trim().max(120).nullish(),
    contaId: z.number().int().positive(),
    ativo: z.boolean().optional(),
  })
  .strict()
