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
8. **Aprovação: PLANO B (decidido em 04/12 após o teste da rotina).** A sessão da
   rotina NÃO parou em nenhuma ferramenta (quem_sou_eu, criar_tarefa e
   concluir_tarefa rodaram direto), então "pedir aprovação" não é barreira.
   **Revisão (04/12, a pedido do Thiago): a aprovação é NA CONVERSA com a sessão da rotina**, não na página.
   A sessão mostra a sugestão no chat, espera o "pode enviar" e só então chama `whatsapp_enviar` (de volta ao
   endpoint da rotina). O servidor NÃO prova aprovação humana; ele limita o estrago: texto IDÊNTICO ao rascunho
   salvo (edição = `whatsapp_rascunho_editar` antes), só na conversa do rascunho, rascunho aguardando/<24 h/não
   superado, lote já concluído, uma vez por rascunho, limite por minuto. A página de link fica como alternativa.
   Consequências do teste:
   - `whatsapp_enviar` e `financeiro_desfazer_baixa` NÃO entram no MCP.
   - `whatsapp_rascunho_criar` devolve `linkAprovacao` = `/whatsapp/aprovar/{token}`.
     Token aleatório, de uso único, válido por 24 h, guardado só como hash. A
     página exige o login do dono, mostra destinatário, balões e arquivos como
     vão sair, e tem Enviar / Editar e enviar / Descartar. O envio só acontece no
     clique, com as mesmas recusas (superado, vencido, já enviado, arquivo
     alterado). "Desfazer baixa" e baixa sugerida seguem o mesmo modelo.
   - **Endpoint MCP próprio da rotina** (`/api/mcp-automacao`, token fixo
     `LEXIA_MCP_AUTOMACAO_TOKEN`, roda como o `userId` de `whatsapp.automacao`):
     só leitura, whatsapp_lote, whatsapp_concluir_lote, whatsapp_rascunho_*,
     whatsapp_enviar_automatico, financeiro_baixa_automatica,
     whatsapp_marcar_tratadas, criar_tarefa, concluir_tarefa e anotar_cliente.
     A rotina de verdade usa só ele (o conector LexIA inteiro executaria
     pagar_lancamento/excluir_* sem perguntar).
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
- [x] Teste da rotina (04/12): a sessão não para em aprovação → plano B (ver
      decisão 8). A rotina de teste do chat não aceita gatilho de API; a de
      verdade será criada em claude.ai/code/routines pelo Thiago.
- [x] `AppSetting` `whatsapp.automacao` (Zod): usuário da rotina, espera e teto do
      lote, expediente, teto diário, teto de valor, chaves de envio automático e de
      baixa automática (desligadas por padrão).
- [x] Migração aditiva única: `WhatsappMensagem.origem` + `envioId`;
      `WhatsappDisparo`, `WhatsappRascunho`, `WhatsappEnvio`, `BaixaAutomatica`
      (hash único), `FavorecidoEscritorio`.
- [x] Worker grava `origem` na ingestão.

### Fase 1 — Rascunho e envio aprovado (só texto)
- [x] Núcleo puro do rascunho: estados, validade de 24 h, igualdade dos campos com
      o rascunho salvo, regra de superado. Testes.
- [x] Worker: fila de envio (balões com 1–2 s, citação), cópia marcada com
      `envioId`, rascunho superado ao ingerir `deMim` com `envioId` nulo.
- [x] MCP (fábrica escopada por usuário em `lib/mcp/whatsapp.ts`):
      `whatsapp_lote`, `whatsapp_concluir_lote`, `whatsapp_rascunho_criar`
      (devolve `linkAprovacao`), `whatsapp_rascunho_editar`,
      `whatsapp_rascunho_descartar`. SEM `whatsapp_enviar`. Auditoria com origem.
- [x] Endpoint MCP `/api/mcp-automacao` (perfil da rotina, ver decisão 8).
- [x] Página `/whatsapp/aprovar/{token}` + rotas de enviar/editar/descartar.
- [x] Tela da conversa: rascunhos pendentes e histórico com selo "Claude".
- [x] Rota de administrador para criar um disparo à mão (teste).

### Fase 2 — Detector, disparador e rotina
- [x] Núcleo puro do detector com tabela de casos: conversa pronta, teto do lote,
      expediente e feriado, duplicidade, "o Thiago já respondeu", um disparo por
      vez, 30 min, teto diário.
- [x] Verificação periódica no worker + cliente da API da rotina
      (`POST https://api.anthropic.com/v1/claude_code/routines/{trig_…}/fire`,
      `Authorization: Bearer`, `anthropic-version: 2026-10-21`, corpo
      `{"text":"disparoId=N"}`; resposta traz `claude_code_session_id/_url`).
      Repete só em 429 (respeitando Retry-After) ou 5xx; prazo estourado →
      `incerto`; 400/401/403/404 → `falhou`. Limites da API: 30 disparos/h por
      rotina e 100/h na conta — o teto do disparador é POR HORA (não diário).
- [x] Avisos no Lexia: teto diário atingido e contador "aguardando aprovação" com o
      `sessionUrl`.
- [x] Tela de configurações (parte 1): `/whatsapp/automacao` (admin), link em Configurações → WhatsApp.
- [ ] Criar a rotina (passo a passo e prompt em docs/whatsapp-rotina-prompt.md)
- [ ] (ver acima) Criar a rotina e o prompt (com `concluir_lote` antes das aprovações).

### Fase 3 — Arquivos
- [x] `lib/graph/arquivos.ts`: resolver caminho → item, guardar `eTag`, baixar na
      hora do envio.
- [x] Envio como documento ou imagem, com os limites do WhatsApp e erro claro.
- [x] Reencaminhar anexo de mensagem gravada (bytes de `WhatsappMidia`).

### Fase 4 — Automático
- [x] Núcleo puro das regras do "recebido" e da baixa, testado (`automatico-core.ts`).
- [x] `whatsapp_enviar_automatico` (modelo fixo; nome do cadastro do cliente; regra que falha vira rascunho).
- [x] `financeiro_baixa_automatica` (transação com trava; baixa + `BaixaAutomatica` juntos). "Desfazer baixa" só na tela (plano B: não existe no MCP).
- [x] Cadastro de favorecidos, chaves de ligar e teto em /whatsapp/automacao; "Desfazer baixa" no modal do lançamento.
- [ ] Ligar só depois de 1–2 semanas com a rotina rodando apenas em rascunho.
