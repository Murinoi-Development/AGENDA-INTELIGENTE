# Espelho de IA: máquina com GPU

Simula cortes, cores e finalizações na foto da cliente. O VPS da agenda não precisa de GPU: este programa roda em outra máquina, busca os pedidos por HTTPS e devolve o resultado. Nenhuma porta é aberta.

```
Cliente -> agenda (VPS, fila só na memória) <- busca pedidos - máquina com GPU
```

## Modal (recomendado)

A GPU liga quando uma cliente pede e desliga cerca de um minuto depois da última simulação. A agenda precisa estar no ar com HTTPS.

### Testar antes, só com uma foto

Não precisa da agenda no ar nem de segredos. Requer Node.js no computador. O `uv` traz o Python certo, sem mexer no do sistema (o Python do Xcode é antigo demais para a Modal):

```bash
curl -LsSf https://astral.sh/uv/install.sh | sh
```

Feche e abra o terminal, volte a esta pasta e entre na sua conta:

```bash
uvx --python 3.12 modal setup
```
```bash
uvx --python 3.12 modal run testar_modal.py --foto minha-foto.jpg
```

Os resultados ficam em `gpu/resultados`. Neste teste, a foto pode ficar guardada na Modal por até 7 dias; use só foto sua ou de adulto que autorizou.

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

A foto nunca vai na chamada que acorda a GPU, porque a Modal guarda entradas e saídas de funções por até 7 dias. O contêiner busca a foto na agenda e a mantém só na memória.

## Máquina própria: o que é preciso

- GPU NVIDIA com 16 GB de memória ou mais (com menos de 20 GB, parte do modelo fica na RAM e a simulação é mais lenta)
- 32 GB de RAM e cerca de 40 GB de disco livre
- Linux com Docker e NVIDIA Container Toolkit

Serve um computador no próprio salão ou uma GPU alugada.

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

- Modelo: FLUX.2 [klein] 4B, licença Apache 2.0. As versões 9B e dev têm licença não comercial; não troque sem contratar a licença.
- Só o cabelo muda: rosto, roupa e fundo voltam da foto original. Se o modelo alterar o rosto, a tentativa é descartada e refeita.
- As opções e as instruções ficam em `server/mirror.js`.
- Antes de divulgar, teste com fotos autorizadas de pessoas com tons de pele e tipos de cabelo variados.

## Privacidade

A foto é reduzida no aparelho, perde localização e outros metadados, e passa só pela memória. É descartada ao fim da simulação; o resultado some em até 15 minutos ou quando a cliente apaga. Nada vai para banco, backup ou log. Em GPU alugada, a foto é processada por esse fornecedor: informe isso na sua política de privacidade.

Testes: `python -m unittest` (não precisa de GPU).
