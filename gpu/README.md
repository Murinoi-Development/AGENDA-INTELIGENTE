# Espelho de IA: máquina com GPU

Simula cortes, cores e finalizações na foto da cliente. O VPS da agenda não precisa de GPU: este programa roda em outra máquina, busca os pedidos por HTTPS e devolve o resultado. Nenhuma porta é aberta.

```
Cliente -> agenda (VPS, fila só na memória) <- busca pedidos - máquina com GPU
```

## O que é preciso

- GPU NVIDIA com 16 GB de memória ou mais (com menos de 20 GB, parte do modelo fica na RAM e a simulação é mais lenta)
- 32 GB de RAM e cerca de 40 GB de disco livre
- Linux com Docker e NVIDIA Container Toolkit

Serve um computador no próprio salão ou uma GPU alugada.

## Ligar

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
