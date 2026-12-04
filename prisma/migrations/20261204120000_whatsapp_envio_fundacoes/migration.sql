-- WhatsApp com disparo, rascunhos e envio — FASE 0 (fundações).
--
-- ADITIVA: 5 tabelas novas e 2 colunas em WhatsappMensagem. Nada existente é
-- alterado ou removido, e a coluna `origem` nasce 'historico' em TODA linha
-- antiga — nenhuma mensagem já gravada dispara a rotina retroativamente.
--
--  • WhatsappMensagem.origem  : aovivo | historico (gravada pela ingestão)
--  • WhatsappMensagem.envioId : cópia de algo que o Lexia enviou
--  • WhatsappDisparo / WhatsappRascunho / WhatsappEnvio
--  • BaixaAutomatica (hashArquivo UNICO) / FavorecidoEscritorio
-- Ver docs/whatsapp-envio-plano.md.
-- AlterTable
ALTER TABLE "WhatsappMensagem" ADD COLUMN     "envioId" INTEGER,
ADD COLUMN     "origem" TEXT NOT NULL DEFAULT 'historico';

-- CreateTable
CREATE TABLE "WhatsappDisparo" (
    "id" SERIAL NOT NULL,
    "userId" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pendente',
    "mensagemIds" TEXT NOT NULL DEFAULT '[]',
    "chatIds" TEXT NOT NULL DEFAULT '[]',
    "sessionId" TEXT,
    "sessionUrl" TEXT,
    "resumo" TEXT,
    "erro" TEXT,
    "criadoEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "disparadoEm" TIMESTAMP(3),
    "iniciadoEm" TIMESTAMP(3),
    "concluidoEm" TIMESTAMP(3),

    CONSTRAINT "WhatsappDisparo_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WhatsappRascunho" (
    "id" SERIAL NOT NULL,
    "userId" INTEGER NOT NULL,
    "chatId" INTEGER NOT NULL,
    "baloes" TEXT NOT NULL,
    "arquivos" TEXT NOT NULL DEFAULT '[]',
    "responderA" TEXT,
    "motivo" TEXT NOT NULL,
    "mensagemIdsOrigem" TEXT NOT NULL DEFAULT '[]',
    "disparoId" INTEGER,
    "status" TEXT NOT NULL DEFAULT 'aguardando',
    "criadoEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "enviadoEm" TIMESTAMP(3),
    "erro" TEXT,

    CONSTRAINT "WhatsappRascunho_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WhatsappEnvio" (
    "id" SERIAL NOT NULL,
    "userId" INTEGER NOT NULL,
    "chatId" INTEGER NOT NULL,
    "rascunhoId" INTEGER,
    "disparoId" INTEGER,
    "tipo" TEXT NOT NULL,
    "modelo" TEXT,
    "status" TEXT NOT NULL DEFAULT 'pendente',
    "baloes" TEXT NOT NULL,
    "arquivos" TEXT NOT NULL DEFAULT '[]',
    "waMessageIds" TEXT NOT NULL DEFAULT '[]',
    "criadoEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "enviadoEm" TIMESTAMP(3),
    "erro" TEXT,

    CONSTRAINT "WhatsappEnvio_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BaixaAutomatica" (
    "id" SERIAL NOT NULL,
    "lancamentoId" INTEGER NOT NULL,
    "comprovanteMensagemId" INTEGER,
    "hashArquivo" TEXT NOT NULL,
    "valorCentsLido" INTEGER NOT NULL,
    "dataPagamentoLida" TIMESTAMP(3) NOT NULL,
    "favorecidoLido" TEXT NOT NULL,
    "contaId" INTEGER NOT NULL,
    "disparoId" INTEGER,
    "criadoEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "desfeitaEm" TIMESTAMP(3),

    CONSTRAINT "BaixaAutomatica_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FavorecidoEscritorio" (
    "id" SERIAL NOT NULL,
    "nome" TEXT NOT NULL,
    "documento" TEXT NOT NULL,
    "chavePix" TEXT,
    "contaId" INTEGER NOT NULL,
    "ativo" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "FavorecidoEscritorio_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "WhatsappDisparo_userId_status_idx" ON "WhatsappDisparo"("userId", "status");

-- CreateIndex
CREATE INDEX "WhatsappDisparo_userId_criadoEm_idx" ON "WhatsappDisparo"("userId", "criadoEm");

-- CreateIndex
CREATE INDEX "WhatsappRascunho_userId_status_idx" ON "WhatsappRascunho"("userId", "status");

-- CreateIndex
CREATE INDEX "WhatsappRascunho_chatId_status_idx" ON "WhatsappRascunho"("chatId", "status");

-- CreateIndex
CREATE INDEX "WhatsappEnvio_userId_status_idx" ON "WhatsappEnvio"("userId", "status");

-- CreateIndex
CREATE INDEX "WhatsappEnvio_chatId_criadoEm_idx" ON "WhatsappEnvio"("chatId", "criadoEm");

-- CreateIndex
CREATE UNIQUE INDEX "BaixaAutomatica_hashArquivo_key" ON "BaixaAutomatica"("hashArquivo");

-- CreateIndex
CREATE INDEX "BaixaAutomatica_lancamentoId_idx" ON "BaixaAutomatica"("lancamentoId");

-- CreateIndex
CREATE INDEX "FavorecidoEscritorio_documento_idx" ON "FavorecidoEscritorio"("documento");

-- CreateIndex
CREATE INDEX "WhatsappMensagem_envioId_idx" ON "WhatsappMensagem"("envioId");

-- AddForeignKey
ALTER TABLE "WhatsappMensagem" ADD CONSTRAINT "WhatsappMensagem_envioId_fkey" FOREIGN KEY ("envioId") REFERENCES "WhatsappEnvio"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WhatsappDisparo" ADD CONSTRAINT "WhatsappDisparo_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WhatsappRascunho" ADD CONSTRAINT "WhatsappRascunho_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WhatsappRascunho" ADD CONSTRAINT "WhatsappRascunho_chatId_fkey" FOREIGN KEY ("chatId") REFERENCES "WhatsappChat"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WhatsappRascunho" ADD CONSTRAINT "WhatsappRascunho_disparoId_fkey" FOREIGN KEY ("disparoId") REFERENCES "WhatsappDisparo"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WhatsappEnvio" ADD CONSTRAINT "WhatsappEnvio_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WhatsappEnvio" ADD CONSTRAINT "WhatsappEnvio_chatId_fkey" FOREIGN KEY ("chatId") REFERENCES "WhatsappChat"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WhatsappEnvio" ADD CONSTRAINT "WhatsappEnvio_rascunhoId_fkey" FOREIGN KEY ("rascunhoId") REFERENCES "WhatsappRascunho"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WhatsappEnvio" ADD CONSTRAINT "WhatsappEnvio_disparoId_fkey" FOREIGN KEY ("disparoId") REFERENCES "WhatsappDisparo"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BaixaAutomatica" ADD CONSTRAINT "BaixaAutomatica_lancamentoId_fkey" FOREIGN KEY ("lancamentoId") REFERENCES "Lancamento"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BaixaAutomatica" ADD CONSTRAINT "BaixaAutomatica_contaId_fkey" FOREIGN KEY ("contaId") REFERENCES "Conta"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BaixaAutomatica" ADD CONSTRAINT "BaixaAutomatica_disparoId_fkey" FOREIGN KEY ("disparoId") REFERENCES "WhatsappDisparo"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FavorecidoEscritorio" ADD CONSTRAINT "FavorecidoEscritorio_contaId_fkey" FOREIGN KEY ("contaId") REFERENCES "Conta"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

