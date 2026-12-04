-- Token de aprovacao do rascunho (plano B) e quem aprovou o envio.
-- ADITIVA: 3 colunas nullable em WhatsappRascunho, 1 em WhatsappEnvio.
-- So o HASH do token e guardado; uso unico; 24 h.
-- AlterTable
ALTER TABLE "WhatsappRascunho" ADD COLUMN     "tokenExpiraEm" TIMESTAMP(3),
ADD COLUMN     "tokenHash" TEXT,
ADD COLUMN     "tokenUsadoEm" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "WhatsappEnvio" ADD COLUMN     "aprovadoPor" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "WhatsappRascunho_tokenHash_key" ON "WhatsappRascunho"("tokenHash");

