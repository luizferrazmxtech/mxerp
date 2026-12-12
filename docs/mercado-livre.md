# Mercado Livre no MXERP

Pedido pago no Mercado Livre vira venda no MXERP (baixa o estoque e lança a conta a receber). Quando o Mercado Pago
libera o dinheiro, a conta é baixada sozinha na conta "Mercado Pago" e a diferença para o líquido (comissão, taxa e
frete cobrado) é lançada como despesa paga em "Tarifas de marketplace".

## 1. Criar o aplicativo (uma vez, ~5 minutos)

1. Entre em https://developers.mercadolivre.com.br com a **conta de vendedor** e abra **Minhas aplicações › Criar aplicação**.
2. Preencha nome (ex.: "MXERP"), descrição e logo (qualquer imagem).
3. **URL de redirecionamento**:
   - ERP com endereço https público (VPS): `https://SEU-ERP/api/mercadolivre/callback`;
   - ERP só no PC: um endereço https seu (ex.: `https://www.mxtech.inf.br/`). Depois de autorizar, você copia o endereço final e cola no MXERP.
4. **Escopos**: leitura e escrita (`read`, `write`) e `offline_access` (renovação automática do acesso).
5. **Tópicos de notificação** (opcional, só com endereço público): marque **Orders** e use a URL que aparece em
   Vendas › Marketplaces › Mercado Livre.
6. Salve e copie o **Client ID** e a **Secret Key**.

## 2. Configurar no MXERP

Vendas › Marketplaces › Mercado Livre (só o administrador):

1. Cole Client ID, Secret Key e a mesma URL de redirecionamento do aplicativo.
2. **Pedidos a partir de**: a data em que o MXERP passa a cuidar dos pedidos. Os anteriores (já lançados à mão) ficam de fora.
3. Escolha a situação da venda (padrão: a que lança estoque e financeiro), a conta onde o dinheiro é liberado e a forma
   de pagamento (padrão: "Mercado Pago", criadas sozinhas) e salve.
4. Clique em **Conectar com o Mercado Livre**, entre na conta de vendedor e autorize. Se a página final não for o ERP,
   copie o endereço inteiro dela (tem `?code=TG-…`) e cole em "Concluir conexão" (vale 10 minutos).
5. Clique em **Sincronizar agora**.

## 3. No dia a dia

- O agendador busca pedidos e liberações de hora em hora (8h às 20h). Com notificações, o pedido entra na hora.
- **Produtos**: o item do pedido é ligado ao produto pelo SKU do anúncio (= código, código de barras ou código da variação).
  O que não casar aparece em Vendas › Marketplaces › Anúncios: informe o código do produto e os pedidos parados viram venda.
- **Cancelamento** antes da liberação: a venda vai para a situação cancelada (devolve o estoque, tira a conta a receber).
  Depois da liberação, o pedido mostra um aviso para fazer a devolução à mão.
- Conta a receber já baixada à mão não é mexida; o pedido avisa que a tarifa não foi lançada.

## 4. Módulo de e-commerce (anúncios, custos, publicação)

Tudo fica em Vendas › Marketplaces e vale só para a empresa ligada ao Mercado Livre (com outra empresa escolhida, as
telas mostram apenas o aviso para trocar).

- **Selo do Mercado Livre**: a venda gerada por um pedido mostra o selo amarelo "ML" ao lado do número nas listas, o
  selo "Mercado Livre" no topo da venda (abre o pedido no Mercado Livre), um cartão com comprador, tarifas, líquido e
  liberação, e as linhas do histórico vindas de lá (pedido recebido, entregue, dinheiro liberado, cancelado). Na busca
  avançada de vendas há o filtro **Origem** (Mercado Livre / feitas no sistema).
- **Custos** (Mercado Livre › Custos e anúncios): imposto (% da venda; em branco usa a alíquota do Simples de Fiscal ›
  Impostos), embalagem por pedido, outros custos (%) e margem mínima. A tarifa (comissão + custo fixo) e o frete pago
  pelo vendedor vêm da API para o preço, a categoria e o tipo de anúncio. A **Calculadora de preço** mostra Clássico e
  Premium lado a lado e o preço para a margem desejada; a lista de pedidos ganhou a coluna **Lucro**.
- **Publicar anúncios**: lista os produtos ativos sem anúncio. "Revisar" abre o formulário (categoria sugerida, campos
  que a categoria exige, margem na hora); "Publicar marcados" publica vários de uma vez, um por vez com a barra de
  progresso. Exige foto no cadastro e estoque disponível. Campos extras de produto chamados "Marca" e "Modelo" são
  usados sozinhos. O anúncio nasce ligado ao produto.
- **Estoque**: com "Mandar o estoque do MXERP para os anúncios" ligado, o disponível (físico − reservado, sem os carros)
  vai para os anúncios ligados a cada hora, só quando muda. Anúncios Full não recebem.
- **Análise** (Anúncios): uma vez por dia, ou no botão "Analisar agora", traz visitas dos últimos 30 dias, vendas,
  conversão, situação no catálogo (ganhando/perdendo, preço do vencedor e preço para ganhar), tarifa e frete no preço
  atual e a margem. Cada anúncio fica Ganhando, Perdendo, Estável, Sem vendas, Prejuízo ou Pausado, com o motivo em uma
  frase. No ⋮ da linha: calcular custos, mudar preço, usar o preço para ganhar o catálogo, pausar/reativar.
- O aplicativo do Mercado Livre precisa dos escopos de **leitura e escrita** (publicar, preço e estoque são escrita).

## 5. Atendimento, preço, Ads, promoções, reputação e avisos

- **Avisos no WhatsApp** (Mercado Livre › Avisos no WhatsApp): informe os números que recebem os avisos. São dois, cada
  um com a sua caixa: o aviso **na hora** (pergunta de comprador, mensagem pós-venda e reclamação nova; cada item avisa
  uma vez só) e o **resumo diário** (anúncio que virou prejuízo, perdeu o catálogo ou zerou o estoque na análise do dia,
  mais o que está esperando resposta; dia sem novidade não manda nada). Sai pelo WhatsApp do MXERP (MXChat).
- **Atendimento** (Vendas › Marketplaces › Atendimento do ML), atualizado de hora em hora, nas notificações do Mercado
  Livre e no botão "Atualizar agora":
  - **Perguntas**: responde daqui; a resposta é publicada no anúncio.
  - **Mensagens pós-venda**: a conversa de cada pedido, com resposta de até 350 caracteres (limite do Mercado Livre).
    Abrir a conversa marca como lida. A venda também tem o link "Mensagens com o comprador".
  - **Reclamações e devoluções**: o MXERP só mostra e avisa. Quando o Mercado Livre encerra com **reembolso ao
    comprador**, aparece "Ver e confirmar a devolução", que mostra o que vai acontecer antes de qualquer lançamento.
    Dinheiro ainda não liberado: cancela a venda, devolve o estoque e apaga a conta a receber. Dinheiro já liberado:
    lança a devolução (estoque volta) e o estorno já pago na conta do Mercado Pago, com as tarifas devolvidas como
    desconto. **Nada disso acontece sem alguém confirmar**; "Não devolver no MXERP" encerra sem mexer na venda.
- **Sugestão de preço** (Anúncios › Sugestões de preço): para anúncio de catálogo que está perdendo, a análise calcula
  a margem no "preço para ganhar". Se ficar igual ou acima da margem mínima, vira sugestão; se ficar abaixo, a linha
  explica e não sugere. **O preço só muda** depois de marcar os anúncios e confirmar.
- **Mercado Ads**: o gasto de 30 dias de cada anúncio (Product Ads) entra na margem como custo por unidade vendida
  (gasto ÷ unidades vendidas em 30 dias). A coluna Margem mostra "Ads R$ x/un." e, ao passar o mouse, cliques e ACOS.
- **Promoções** (Vendas › Marketplaces › Promoções): cada convite do Mercado Livre com a margem **no preço
  promocional** (já com a parte do desconto que o Mercado Livre paga). "Entrar" mostra a margem e pede confirmação; se
  o preço for digitado, a margem é simulada de novo antes. "Sair da promoção" também pede confirmação.
- **Reputação** (Vendas › Marketplaces › Reputação): termômetro, medalha MercadoLíder, reclamações, atrasos de
  despacho e cancelamentos, mais o que está parado esperando resposta. Atualiza uma vez por dia e no botão.
- No aplicativo do Mercado Livre, marque também os tópicos de notificação **questions**, **messages** e **claims** (e a
  permissão de publicidade, para o Mercado Ads). Sem eles tudo continua funcionando pela atualização de hora em hora.
- A NF-e das vendas do Mercado Livre continua sendo emitida à mão, na própria venda.
