# Espelho de IA: máquina com GPU

A cliente mostra um exemplo e a foto de hoje; o espelho coloca o cabelo do exemplo nela. O VPS da agenda não precisa de GPU: este programa roda em outra máquina, busca os pedidos por HTTPS e devolve o resultado. Nenhuma porta é aberta.

```
Cliente -> agenda (VPS, fila só na memória) <- busca pedidos - máquina com GPU
```

## Modal (recomendado)

A GPU liga quando uma cliente pede e desliga cerca de um minuto depois da última simulação. A agenda precisa estar no ar com HTTPS.

### Testar antes, com duas fotos

Não precisa da agenda no ar nem de segredos. Em um Mac:

```bash
curl -LsSf https://astral.sh/uv/install.sh | sh
```

Feche e abra o terminal, volte a esta pasta, entre na sua conta e rode o teste. Ele abre uma janela para cada foto:

```bash
uvx --python 3.12 modal setup
```
```bash
bash testar.sh
```

Os resultados ficam em `gpu/resultados`. A comparação mostra exemplo, hoje e resultado; os arquivos `etapas` mostram todas as versões criadas. Para mudar uma opção por escrito, como faria a cliente, rode `bash ajustar.sh`. Neste teste, as fotos podem ficar guardadas na Modal por até 7 dias; use só foto sua ou de adulto que autorizou.

### Publicar

1. No painel, em **Ajustes > Espelho de IA**, crie a chave da GPU.
2. No seu computador, dentro desta pasta, entre na sua conta:

```bash
uvx --python 3.12 modal setup
```

3. No site da Modal, em **Secrets**, crie um segredo do tipo Custom chamado `espelho-agenda` com `AGENDA_URL` (`https://agenda.seudominio.com.br`) e `CHAVE_GPU` (a chave do passo 1).
4. Baixe o modelo uma vez, sem gastar GPU, e publique:

```bash
uvx --python 3.12 modal run modal_app.py::baixar
```
```bash
uvx --python 3.12 modal deploy modal_app.py
```

5. Copie o endereço de `acordar` que aparece no final. Nas configurações da Modal, crie um **Proxy Auth Token**.
6. No VPS, acrescente ao arquivo `.env` da agenda (`sudo nano .env`):

```
MODAL_URL=https://...modal.run
MODAL_KEY=wk-...
MODAL_SECRET=ws-...
```

7. Aplique com `sudo bash deploy/instalar.sh` e marque "Mostrar o espelho" em **Ajustes**.

Defina também um limite de gasto na sua conta da Modal. Para ver o que aconteceu: `uvx --python 3.12 modal app logs espelho-agenda`.

As fotos nunca vão na chamada que acorda a GPU, porque a Modal guarda entradas e saídas de funções por até 7 dias. O contêiner busca as fotos na agenda e as mantém só na memória.

## Máquina própria: o que é preciso

- GPU NVIDIA com 80 GB para velocidade total; com 48 GB, partes do modelo se alternam na placa e fica mais lento
- 96 GB de RAM e cerca de 100 GB de disco livre
- Linux com Docker e NVIDIA Container Toolkit

Um PC comum não atende a esse modelo; para um salão, a Modal costuma sair mais barata.

## Máquina própria: ligar

1. No painel, em **Ajustes > Espelho de IA**, crie a chave da GPU e marque "Mostrar o espelho".
2. Na máquina com GPU, dentro desta pasta:

```bash
docker build -t espelho .
```
```bash
read -rsp "Chave da GPU: " CHAVE_GPU && export CHAVE_GPU
```
```bash
docker run -d --name espelho --restart unless-stopped --gpus all -v espelho-modelos:/modelos -e AGENDA_URL=https://agenda.seudominio.com.br -e CHAVE_GPU espelho
```

3. Acompanhe com `docker logs -f espelho`. Ao aparecer "GPU pronta", o espelho surge no agendamento.

Se a GPU desligar, o espelho some sozinho para as clientes e a agenda segue normal. Para pausar o gasto de uma GPU alugada, pare a máquina fora do expediente.

## Qualidade

1. A IA lê o exemplo e descreve corte, comprimento, franja, textura e cor. O comprimento também é medido na foto.
2. O rosto do exemplo é desfocado antes de chegar ao gerador.
3. O cabelo atual da cliente é retirado, para não influenciar o corte novo.
4. O corte é recriado em várias versões. As que alteram o rosto são descartadas, e fica a mais parecida em forma e comprimento.
5. A cor é acertada em uma etapa própria, com os tons medidos no exemplo: cada um no lugar certo da cabeça, como uma mecha clara de um lado só.
6. Rosto, roupa e fundo voltam da foto real, com luz e posição ajustadas.

Depois, a cliente escolhe uma das opções e pode pedir mudanças por escrito. A IA traduz o pedido em instrução e recusa o que não for cabelo. A montagem parte sempre da foto real, então vários ajustes seguidos não desgastam o rosto. Cada ajuste conta no limite diário.

- Modelo: Qwen-Image-Edit-2511 com acelerador Lightning, ambos Apache 2.0. A comparação usa DINOv2.
- `VERSOES` define quantas versões são criadas em cada etapa (padrão: 3).
- Antes de divulgar, teste com fotos autorizadas de pessoas com tons de pele e tipos de cabelo variados.

## Privacidade

As fotos são reduzidas no aparelho, perdem localização e outros metadados, e passam só pela memória. São descartadas ao fim da simulação; o resultado some em até 15 minutos ou quando a cliente apaga. Nada vai para banco, backup ou log. Em GPU alugada, as fotos são processadas por esse fornecedor: informe isso na sua política de privacidade.

Testes: `python -m unittest test_worker` (precisa de `numpy`, `pillow` e `opencv-python-headless`; não usa GPU).
