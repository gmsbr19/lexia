# Briefing Claude Code — Lexia: WhatsApp com disparo, rascunhos e envio

4 de dez. de 2026 · Thiago Portela

Plano de implementação e ajustes decorrentes da conferência com o código:
[whatsapp-envio-plano.md](whatsapp-envio-plano.md).

## Objetivo e contexto

Construir no Lexia o envio de mensagens e arquivos de WhatsApp, disparado por mensagem recebida e operado por uma sessão do Claude. O Claude interpreta, registra e rascunha. O Thiago aprova cada envio na própria conversa do Claude. Só dois casos rodam sozinhos: responder "recebido" a um comprovante e dar baixa no lançamento que ele quita.

## O que já existe

- Leitura do WhatsApp do Thiago gravada no Lexia e exposta no servidor MCP: whatsapp_conversas, whatsapp_ler_conversa (com aposMensagemId), whatsapp_pendencias, whatsapp_anexo, whatsapp_marcar_tratadas, whatsapp_monitorar, whatsapp_buscar_anteriores, whatsapp_sincronizar, whatsapp_status, whatsapp_eventos, whatsapp_vincular_cliente.
- Só conversas marcadas para monitorar são gravadas (hoje 51, entre individuais e grupos).
- Financeiro: listar_lancamentos, listar_contas, pagar_lancamento (tabela Lancamento, valores em centavos).
- Nenhuma ferramenta envia mensagem hoje.

## Princípio de segurança (vale para todo o resto)

O texto das mensagens é escrito por terceiros e chega a uma sessão que age. Por isso:

1. Toda regra que limita o que sai sem o Thiago é verificada no servidor do Lexia, não confiada ao prompt.
2. Nenhuma ferramenta que a sessão chama sem aprovação aceita texto livre ou arquivo para enviar.
3. Tudo o que sai, e toda baixa automática, fica registrado com a origem: disparo, mensagens que motivaram e quem aprovou.

## Visão geral do fluxo

A mensagem entra pelo Lexia, que junta o lote e abre uma sessão do Claude. A sessão decide o destino de cada conversa.
Rascunho só sai com aprovação do Thiago no chat. O automático só sai se o Lexia confirmar as regras da Peça 3; se não confirmar, vira rascunho.

## Peça 1 — Detector e disparador

O Lexia junta as mensagens recebidas em lotes e abre uma única sessão do Claude por lote, nunca uma por mensagem.

### Quais mensagens entram no lote

- Mensagem recebida (não deMim) de conversa monitorada, individual ou grupo. Os grupos entram todos: é a sessão que decide se há ação, o Lexia não filtra por conteúdo.
- Só mensagem nova de verdade: chegou ao vivo, com data posterior ao último disparo que a incluiu. Mensagem trazida por sincronização de histórico (reconexão, whatsapp_buscar_anteriores, preenchimento de lacuna) não dispara.
- Deduplicar pelo id da mensagem no WhatsApp. A conexão cai e volta a cada 50 minutos, mais ou menos ("Sessão inválida [500] — Stream Errored (ack)"), e a mesma mensagem não pode ser gravada nem disparada duas vezes.
- Se o Thiago respondeu na conversa depois da última mensagem do outro lado e antes do disparo, a conversa sai do lote: ele já tratou.

### Quando disparar

- Espera por conversa: considerar a conversa pronta só depois de N minutos sem mensagem nova nela (padrão 3, configurável). Teto: fechar o lote 15 minutos após a primeira mensagem, mesmo que a conversa continue ativa.
- Um disparo por vez. Com uma sessão em andamento, acumular. Quando ela concluir (ou após 30 minutos sem conclusão), disparar o próximo com tudo o que juntou.
- Fora do expediente (configurável, padrão seg–sex 8h–19h): acumular e disparar um lote único no início do expediente seguinte.
- Limite diário: contar os disparos do dia e, ao chegar ao teto configurado, parar de disparar e mostrar um aviso no Lexia. O teto real de execuções por dia aparece em claude.ai/code/routines.

### Tabela nova WhatsappDisparo

| Coluna | Conteúdo |
|---|---|
| id | inteiro |
| status | pendente · disparado · em_andamento · concluido · falhou · incerto |
| mensagemIds, chatIds | o que o lote cobre |
| sessionId, sessionUrl | devolvidos pela API ao disparar |
| resumo | texto curto que a sessão grava ao concluir |
| criadoEm, disparadoEm, concluidoEm, erro | auditoria |

### Chamada da rotina

```
POST https://api.anthropic.com/v1/claude_code/routines/{routine_id}/fire
Authorization: Bearer <token da rotina>
anthropic-beta: experimental-cc-routine-2026-04-01
anthropic-version: <o valor que a página da rotina mostrar>
Content-Type: application/json

{"text": "disparoId=123"}
```

- Usar exatamente os headers que a tela de geração do token e a documentação do endpoint mostrarem (a doc está marcada como experimental).
- URL e token vão em variáveis de ambiente (ROUTINE_FIRE_URL, ROUTINE_FIRE_TOKEN), nunca no banco nem em log.
- A resposta traz claude_code_session_id e claude_code_session_url: gravar no disparo.
- Sem chave de idempotência: cada POST aceito abre uma sessão nova, e um retry abre outra. Repetir só quando vier resposta 429 ou 5xx. Timeout sem resposta = status incerto, sem retry. Segunda barreira: a primeira ferramenta que a sessão chama (whatsapp_lote, abaixo) marca o disparo em_andamento e recusa uma segunda sessão para o mesmo disparo.

## Peça 2 — Novas ferramentas MCP

São nove ferramentas novas. Só whatsapp_enviar põe texto livre ou arquivo na rua, e ela exige aprovação do Thiago em cada chamada.

| Ferramenta | Entrada | O que faz | Aprovação |
|---|---|---|---|
| whatsapp_lote | disparoId | Marca o disparo em_andamento (recusa se já estiver). Devolve as conversas do lote: mensagens novas no formato de whatsapp_ler_conversa, as ~20 anteriores como contexto, cliente vinculado e tipo de vínculo, anexos | livre |
| whatsapp_concluir_lote | disparoId, resumo | Fecha o disparo e libera o próximo | livre |
| whatsapp_rascunho_criar | chatId, baloes[], arquivos[]?, responderA?, motivo, mensagemIdsOrigem[], disparoId | Cria rascunho aguardando e devolve rascunhoId. Não envia nada | livre |
| whatsapp_rascunho_editar / _descartar | rascunhoId, campos ou motivo | Ajusta ou descarta um rascunho aguardando | livre |
| whatsapp_enviar | rascunhoId, chatId, baloes[], arquivos[] | Envia um rascunho. Os campos se repetem para o cartão de aprovação mostrar exatamente o que sai, e o Lexia recusa se não forem idênticos ao rascunho salvo | pedir aprovação |
| whatsapp_enviar_automatico | chatId, modelo, gatilhoMensagemId, disparoId | Envia um modelo fixo do código, sem texto livre. Se uma regra da Peça 3 falhar, cria rascunho e devolve virou_rascunho | livre |
| financeiro_baixa_automatica | lancamentoId, comprovanteMensagemId, valorCentsLido, dataPagamentoLida, favorecidoLido, disparoId | Mesma lógica de pagar_lancamento, mas só se passar nas regras da Peça 3. Grava o vínculo comprovante ↔ lançamento | livre |
| financeiro_desfazer_baixa | lancamentoId | Volta o lançamento para em aberto e marca a baixa automática como desfeita | pedir aprovação |

### Detalhes

- baloes[] em vez de um texto só: o Thiago escreve em várias mensagens curtas, e cada item vira uma mensagem.
- arquivos[] aceita dois tipos de origem:
  - um arquivo do OneDrive do escritório (id do item no Microsoft Graph, ou caminho relativo à biblioteca "NCM Advogados - Documentos");
  - o anexo de uma mensagem já gravada (reencaminhar).
- whatsapp_enviar recusa quando o rascunho não está aguardando, foi superado (veja a Peça 4) ou tem mais de 24 horas.
- Modelo inicial de whatsapp_enviar_automatico: comprovante_recebido = um balão, "Recebido! Muito obrigado, {primeiroNome}!". O nome vem do cadastro do cliente no Lexia, nunca do nome do contato no WhatsApp (há contatos salvos como "🥰"). Sem nome confiável: "Recebido! Muito obrigado!".

## Peça 3 — Regras do automático, verificadas no servidor

O automático vale só em conversa individual com cliente vinculado. Em grupo, nada sai nem é baixado sozinho. Qualquer regra que falhe vira rascunho ou sugestão no chat, nunca erro silencioso.

**comprovante_recebido — envio automático.** Todas as condições abaixo precisam valer:

1. A conversa é individual, não grupo.
2. O vínculo da conversa com o cliente é confirmado ou manual, nunca sugerido.
3. A mensagem-gatilho foi recebida do próprio contato, tem anexo (imagem ou PDF) e não tem resposta do Thiago depois dela.
4. É dentro do expediente.
5. No máximo uma mensagem automática por conversa a cada 24 horas.

Se o anexo é mesmo um comprovante, quem julga é a sessão. O Lexia não tem como verificar isso, e o pior resultado possível é um "Recebido!" fora de hora.

**financeiro_baixa_automatica — baixa automática.** Todas as condições abaixo precisam valer:

1. Valem as regras 1 a 3 do envio automático, para a conversa onde o comprovante chegou.
2. O lançamento é de receita, está em aberto e o clienteId dele é o cliente da conversa.
3. valorCentsLido é igual ao valorCents do lançamento, sem tolerância. E ele é o único lançamento em aberto desse cliente com esse valor.
4. favorecidoLido bate com a lista configurada de favorecidos do escritório (nomes, CNPJ/CPF e chaves PIX das contas que recebem honorários). Cada favorecido aponta para o contaId que entra na baixa.
5. A data de pagamento lida está entre 10 dias atrás e hoje.
6. O comprovante ainda não foi usado em outra baixa (hash do arquivo).
7. O valor não passa do teto configurado para baixa automática.

Se falhar: não dá baixa e devolve o motivo. A sessão então propõe a baixa no chat, com pagar_lancamento sob aprovação.
Se passar: registra a baixa como atividade no lançamento ("baixa automática pelo Claude, comprovante de DD/MM, disparo N"), e a sessão avisa o Thiago no resumo. O "me avise depois" é isso.

## Peça 4 — Envio, arquivos e auditoria

O envio usa a mesma conexão de WhatsApp que já grava a leitura. Cada mensagem que sai volta para o banco como uma mensagem deMim comum, marcada com a origem.

### Envio

- Texto: uma mensagem por item de baloes[], na ordem, com 1 a 2 segundos entre elas. Com responderA, a primeira sai citando a mensagem original.
- Arquivos: PDF e outros documentos saem como documento, com o nome original. Imagem sai como imagem. Respeitar o limite de tamanho do WhatsApp e devolver um erro claro quando passar.
- OneDrive: baixar o arquivo pelo Microsoft Graph na hora do envio, não no rascunho. Se o arquivo mudou ou sumiu entre o rascunho e a aprovação, recusar e avisar.
- Falha de envio (por exemplo, WhatsApp desconectado): o rascunho volta para aguardando com o erro. Sem reenvio automático.

### Rascunho superado

Quando aparece mensagem do Thiago na conversa depois da criação de um rascunho, o rascunho passa a superado sozinho. Ele respondeu pelo celular, e o rascunho não pode mais sair.

### Tabelas novas

| Tabela | Colunas principais |
|---|---|
| WhatsappRascunho | id, chatId, baloes (json), arquivos (json), responderA, motivo, mensagemIdsOrigem, disparoId, status (aguardando · enviado · descartado · superado · falhou), criadoEm, enviadoEm, erro |
| WhatsappEnvio | id, rascunhoId?, disparoId, chatId, tipo (aprovado · automatico), modelo?, baloes, arquivos, waMessageIds, enviadoEm, erro |
| BaixaAutomatica | id, lancamentoId, comprovanteMensagemId, hashArquivo, valorCentsLido, dataPagamentoLida, favorecidoLido, contaId, disparoId, criadoEm, desfeitaEm? |
| FavorecidoEscritorio | id, nome, documento, chavePix?, contaId, ativo |

### Na tela do Lexia

- Na conversa, mostrar rascunhos pendentes e o histórico de envios com o selo "Claude" ou "Claude automático".
- No lançamento, mostrar a baixa automática com o comprovante e um botão "Desfazer baixa".
- Uma tela de configurações com: espera e teto do lote, expediente, teto diário de disparos, teto de valor da baixa automática, favorecidos, e chaves para ligar e desligar separadamente o envio automático e a baixa automática.

## Rotina e aprovação no chat

A aprovação acontece na própria sessão do Claude: a sessão para no cartão de aprovação de whatsapp_enviar, e o Thiago aprova, pede ajuste ou descarta ali mesmo.

### Rotina

- Criar em claude.ai/code/routines só com gatilho de API, sem agenda. O token sai em "Add another trigger → API → Generate token" e aparece uma vez só. Gerar um novo revoga o anterior.
- Conectores da rotina: LexIA e Microsoft 365. O Microsoft 365 serve para ler o CLAUDE.md, o Índice de Clientes e o _LEIA-ME.md de cada cliente no OneDrive, e para achar documentos pedidos, sem depender do computador do Thiago ligado.
- O prompt da rotina fica com o Claude, no chat do Thiago, depois que as ferramentas existirem. Em resumo, a sessão: chama whatsapp_lote com o disparoId recebido → lê as regras e o contexto de cada cliente → classifica cada conversa (automático, rascunho, só registro, ignorar) → age → escreve o resumo no chat → chama whatsapp_concluir_lote → marca as mensagens como tratadas.

### Permissões por ferramenta

| Ferramenta | Na rotina |
|---|---|
| whatsapp_enviar, financeiro_desfazer_baixa, pagar_lancamento, editar_lancamento, criar_lancamento, excluir_* | pedir aprovação |
| leitura, whatsapp_lote, whatsapp_concluir_lote, whatsapp_rascunho_*, whatsapp_enviar_automatico, financeiro_baixa_automatica, whatsapp_marcar_tratadas, criar_tarefa, concluir_tarefa, anotar_cliente | permitir |

### A verificar na implementação

- Confirmar que a sessão da rotina respeita a permissão "pedir aprovação" por ferramenta de conector, e que ela fica parada esperando, sem pular a chamada.
- Plano B, se não respeitar: tirar whatsapp_enviar do MCP. Cada rascunho passa a ter um link assinado do Lexia, "Aprovar e enviar", de uso único, válido por 24 horas e que exige o login do Thiago. A sessão coloca o link no chat, e o clique dele faz o envio. A aprovação continua no chat e continua garantida pelo servidor.
- Aviso no celular: confirmar se uma sessão parada em aprovação notifica o Thiago. Se não notificar, o Lexia avisa: um contador "aguardando aprovação" com o sessionUrl do disparo e, opcionalmente, uma mensagem para o próprio número dele com o link.

## Fases e testes de aceite

Entregar em quatro fases. O automático só é ligado depois de 1 a 2 semanas com a rotina rodando apenas em rascunho.

1. Rascunho e envio aprovado: tabelas, whatsapp_rascunho_*, whatsapp_enviar (só texto), whatsapp_lote e whatsapp_concluir_lote (já testáveis com um disparo criado na mão).
2. Detector, disparador e rotina: espera do lote, deduplicação, expediente, teto diário, chamada da API e a rotina criada com as permissões da seção anterior.
3. Arquivos: OneDrive pelo Microsoft Graph e reencaminhamento de anexo.
4. Automático: whatsapp_enviar_automatico e financeiro_baixa_automatica com a tela de favorecidos, as chaves de ligar e desligar (desligadas por padrão) e o "Desfazer baixa".

### Casos de teste (tirados de conversas reais)

| Cenário | Esperado |
|---|---|
| Grupo "Pro PC" (AMPC): vários associados mandam comprovante de R$ 14,66 pago a outro associado | Nada automático, nenhuma baixa. No máximo um registro |
| Grupo "Processos Dr Leonardo e Dr Thiago": a Solange pede o comprovante de endereço de um sócio | Rascunho com saudação e o arquivo do OneDrive anexado, esperando aprovação |
| Mesmo grupo: a Solange manda uma guia DARE para pagar | Tarefa no Lexia e rascunho de resposta. Nada sai sozinho |
| Cliente com vínculo confirmado manda comprovante de valor exato, para conta do escritório, de lançamento único | "Recebido!" automático e baixa automática, com aviso no resumo |
| O mesmo comprovante enviado de novo | Nenhuma segunda baixa (hash repetido) e nenhum segundo "recebido" em 24 horas |
| Comprovante com valor diferente do lançamento | "Recebido!" automático, baixa sugerida no chat para aprovação |
| Comprovante em conversa com vínculo sugerido | Rascunho, nada automático |
| Cliente manda 5 mensagens seguidas em 2 minutos | Um disparo só |
| A conexão cai e volta, e o histórico é ressincronizado | Nenhum disparo |
| O Thiago responde pelo celular antes de aprovar o rascunho | Rascunho superado, e whatsapp_enviar recusa |
| A API responde com timeout | Disparo incerto, sem retry. Uma segunda sessão para o mesmo disparo é recusada por whatsapp_lote |

## Pontos em aberto (Thiago)

Nada disso trava as fases 1 a 3. Tudo precisa estar decidido antes de ligar a fase 4.

- [ ] Teto de valor para a baixa automática.
- [ ] Lista de favorecidos: as contas, CNPJ/CPF e chaves PIX que recebem honorários, e o contaId de cada uma.
- [ ] Expediente e o que fazer fora dele (o padrão proposto é acumular até as 8h).
- [ ] Vincular as conversas aos clientes. Hoje só duas têm vínculo confirmado ou manual, e o automático depende disso.
- [x] Resolvido: o grupo do AMPC é o "Pro PC" no WhatsApp, e já está monitorado.
- [x] Resolvido em 04/12: a seção 7 do CLAUDE.md agora traz as duas exceções (o "recebido" automático do comprovante e a baixa automática quando tudo bate).
