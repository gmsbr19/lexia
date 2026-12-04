# Plano — WhatsApp com disparo, rascunhos e envio

Complementa o briefing de 04/12/2026 ([whatsapp-envio-briefing.md](whatsapp-envio-briefing.md)).
O briefing é a especificação de produto e de segurança e continua valendo. Este
documento registra o que a conferência contra o código mudou e a ordem de
implementação.

## Decisões que a conferência com o código exige

1. **Escopo por usuário.** O módulo de WhatsApp é multiusuário. O detector olha só
   o usuário configurado como dono da rotina (`whatsapp.automacao.userId`); sem
   isso, mensagem de um colega dispararia a rotina do Thiago. Toda ferramenta nova
   confere que o disparo/rascunho pertence ao `userId` da chamada OAuth.
2. **Origem da mensagem.** O worker ignora o `type` do `messages.upsert` e não
   grava de onde a mensagem veio. Nova coluna `WhatsappMensagem.origem`
   (`aovivo` | `historico`), gravada na ingestão: `messages.upsert` → `aovivo`;
   `messaging-history.set` (pareamento, ON_DEMAND, lacuna) → `historico`. Não
   usar data: mensagem reentregue pelo servidor depois de uma queda é nova e
   dispara.
3. **O que o Lexia envia volta como `deMim`.** Nova coluna
   `WhatsappMensagem.envioId` (FK `WhatsappEnvio`). "O Thiago já respondeu" e
   "rascunho superado" consideram só mensagens `deMim` com `envioId` nulo. O worker
   guarda em memória os ids que acabou de enviar antes da cópia chegar, para não
   haver corrida com a gravação do envio.
4. **Envio por fila no banco.** Só o worker tem o socket, e o canal app→worker
   (NOTIFY) dispara e esquece. O app grava `WhatsappEnvio` com status `pendente`,
   publica um toque e espera com prazo (como o `aguardar` de
   `whatsapp_sincronizar`). O worker drena a fila também na conexão, então um
   toque perdido não perde o envio. Envio que estoura o prazo vira `incerto`, nunca
   volta sozinho para `aguardando` (evita duplicata).
5. **Detector e disparador moram no worker**, o único processo contínuo
   (verificação no ciclo do heartbeat). `ROUTINE_FIRE_URL`/`ROUTINE_FIRE_TOKEN` vão
   também para o serviço do worker no EasyPanel.
6. **Não existe "atividade no lançamento".** A baixa automática fica registrada em
   `BaixaAutomatica` + `AuditLog`, e a tela do lançamento lê essa linha.
   Vocabulário do código: receita = `tipo='entrada'`; em aberto = `status='aberto'`;
   baixa = `status='feito'` + `dataPagamento` + `contaId`; `isAnomalia` fica de fora.
7. **Expediente** = dias úteis no horário configurado, descontando a tabela
   `Feriado` que já existe.
8. **Aprovação no chat é verificada ANTES de construir o envio** (Fase 0). O
   servidor não consegue provar aprovação humana; se a rotina não respeitar
   "pedir aprovação", o desenho vira o plano B (link assinado de uso único).
9. **Ordem dentro da sessão:** `whatsapp_concluir_lote` vem ANTES dos cartões de
   aprovação. Senão o lote fica `em_andamento` até o Thiago aprovar e o prazo de
   30 min solta o próximo lote por cima.
10. **Estados do disparo:** `pendente → disparado → em_andamento → concluido`, mais
    `falhou`, `incerto` e `expirado` (30 min sem conclusão). `concluir_lote` num
    disparo `expirado` grava o resumo mas não libera o próximo de novo.
11. **Hash do comprovante** depende dos bytes em `WhatsappMidia` (≤10 MB, 30 dias,
    download pode falhar). Sem bytes, sem baixa automática.

Pontos menores:
- OneDrive: o rascunho guarda `itemId` + `eTag`; o envio baixa pelo Graph e recusa
  se o `eTag` mudou. Exige permissão de aplicação `Files.Read.All` ou
  `Sites.Selected` e o drive da biblioteca "NCM Advogados - Documentos" (hoje só
  existe `ONEDRIVE_DRIVE_ID`).
- Citação em grupo usa `autorJid`, que já é gravado.
- Limite de envios por minuto (global e por conversa): mandar mensagem aumenta o
  risco de banimento de uma conexão não oficial.
- `sql_consultar` já bloqueia tabelas `Whatsapp*`; `BaixaAutomatica` e
  `FavorecidoEscritorio` ficam legíveis (dado financeiro, como `Lancamento`).

## Fases

### Fase 0 — Verificação e fundações
- [ ] Teste da rotina: criar uma rotina de teste com uma ferramenta MCP de
      aprovação obrigatória. Conferir os cabeçalhos do disparo, se a sessão para no
      cartão e se o celular é avisado. Decidir plano A ou B.
- [ ] `AppSetting` `whatsapp.automacao` (Zod): usuário da rotina, espera e teto do
      lote, expediente, teto diário, teto de valor, chaves de envio automático e de
      baixa automática (desligadas por padrão).
- [ ] Migração aditiva única: `WhatsappMensagem.origem` + `envioId`;
      `WhatsappDisparo`, `WhatsappRascunho`, `WhatsappEnvio`, `BaixaAutomatica`
      (hash único), `FavorecidoEscritorio`.
- [ ] Worker grava `origem` na ingestão.

### Fase 1 — Rascunho e envio aprovado (só texto)
- [ ] Núcleo puro do rascunho: estados, validade de 24 h, igualdade dos campos com
      o rascunho salvo, regra de superado. Testes.
- [ ] Worker: fila de envio (balões com 1–2 s, citação), cópia marcada com
      `envioId`, rascunho superado ao ingerir `deMim` com `envioId` nulo.
- [ ] MCP (fábrica escopada por usuário em `lib/mcp/whatsapp.ts`):
      `whatsapp_lote`, `whatsapp_concluir_lote`, `whatsapp_rascunho_criar`,
      `whatsapp_rascunho_editar`, `whatsapp_rascunho_descartar`,
      `whatsapp_enviar`. Auditoria com origem.
- [ ] Tela da conversa: rascunhos pendentes e histórico com selo "Claude".
- [ ] Rota de administrador para criar um disparo à mão (teste).

### Fase 2 — Detector, disparador e rotina
- [ ] Núcleo puro do detector com tabela de casos: conversa pronta, teto do lote,
      expediente e feriado, duplicidade, "o Thiago já respondeu", um disparo por
      vez, 30 min, teto diário.
- [ ] Verificação periódica no worker + cliente da API da rotina (repete só em 429
      ou 5xx; prazo estourado → `incerto`).
- [ ] Avisos no Lexia: teto diário atingido e contador "aguardando aprovação" com o
      `sessionUrl`.
- [ ] Tela de configurações (parte 1).
- [ ] Criar a rotina e o prompt (com `concluir_lote` antes das aprovações).

### Fase 3 — Arquivos
- [ ] `lib/graph/arquivos.ts`: resolver caminho → item, guardar `eTag`, baixar na
      hora do envio.
- [ ] Envio como documento ou imagem, com os limites do WhatsApp e erro claro.
- [ ] Reencaminhar anexo de mensagem gravada (bytes de `WhatsappMidia`).

### Fase 4 — Automático
- [ ] Núcleo puro das regras do "recebido" e da baixa, testado com os casos reais
      do briefing.
- [ ] `whatsapp_enviar_automatico` (modelo fixo; nome do cadastro do cliente).
- [ ] `financeiro_baixa_automatica` (transação com trava; baixa +
      `BaixaAutomatica` juntos) e `financeiro_desfazer_baixa`.
- [ ] Cadastro de favorecidos, chaves de ligar, "Desfazer baixa" na tela do
      lançamento.
- [ ] Ligar só depois de 1–2 semanas com a rotina rodando apenas em rascunho.
