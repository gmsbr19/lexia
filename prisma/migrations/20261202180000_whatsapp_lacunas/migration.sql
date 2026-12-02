-- AlterTable
ALTER TABLE "WhatsappSessao" ADD COLUMN     "desconectadoEm" TIMESTAMP(3),
ADD COLUMN     "quedaMotivo" TEXT,
ADD COLUMN     "quedas" TEXT,
ADD COLUMN     "sincronizadoEm" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "WhatsappChat" ADD COLUMN     "historicoNovas" INTEGER,
ADD COLUMN     "historicoPedidoEm" TIMESTAMP(3),
ADD COLUMN     "historicoRespostaEm" TIMESTAMP(3),
ADD COLUMN     "lacunaAte" TIMESTAMP(3),
ADD COLUMN     "lacunaDe" TIMESTAMP(3);
