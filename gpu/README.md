# Espelho de IA: máquina com GPU

A cliente mostra um exemplo e a foto de hoje; o espelho coloca o cabelo do exemplo nela. O VPS da agenda não precisa de GPU: este programa roda em outra máquina, busca os pedidos por HTTPS e devolve o resultado. Nenhuma porta é aberta.

```
Cliente -> agenda (VPS, fila só na memória) <- busca pedidos - máquina com GPU
```

## Licença: leia antes

O FLUX.1 Fill [dev] e o Redux [dev] têm licença **não comercial**. Testar é livre; para atender clientes do salão, contrate a licença comercial da Black Forest Labs em https://bfl.ai/licensing.

## Modal: ligar pelo servidor da agenda

Tudo é feito no terminal do VPS, sem Mac. A GPU liga quando uma cliente pede e desliga cerca de um minuto depois da última simulação.

1. Entre em huggingface.co, aceite a licença do [Fill](https://huggingface.co/black-forest-labs/FLUX.1-Fill-dev) e a do [Redux](https://huggingface.co/black-forest-labs/FLUX.1-Redux-dev), e crie um token do tipo *Read*.
2. No VPS, dentro da pasta da agenda:

```bash
sudo bash deploy/ligar-gpu.sh
```

O programa mostra um link para autorizar a sua conta da Modal, pede o token e, se for a primeira vez, a chave criada em **Ajustes > Espelho de IA**. Depois baixa os modelos, **testa na GPU** e só publica se o teste passar. O teste é uma simulação completa com duas pessoas inventadas pela própria IA; as imagens ficam em `gpu/resultados`.

3. Em **Ajustes > Espelho de IA**, escolha o limite por dia e marque "Mostrar o espelho no agendamento".

Dali em diante, com a atualização automática ligada, cada mudança no espelho é testada na GPU e publicada sozinha. Cada teste usa alguns minutos de GPU. Se falhar, o espelho que está no ar continua. Acompanhe com `journalctl -u agenda-gpu`.

| Para | Comando |
| --- | --- |
| Só testar na GPU, sem publicar | `sudo bash deploy/ligar-gpu.sh testar` |
| Trocar a chave da GPU | `sudo bash deploy/ligar-gpu.sh chave` |
| Trocar o token da Hugging Face | `sudo bash deploy/ligar-gpu.sh licenca` |

A autorização da Modal fica em `.gpu/`, só neste servidor, com acesso restrito ao administrador. Defina também um limite de gasto na sua conta da Modal.

Para comparar com duas fotos suas em um Mac, `testar.sh` e `ajustar.sh` continuam funcionando depois desses passos. Nesse teste, as fotos podem ficar guardadas na Modal por até 7 dias; use só foto sua ou de adulto que autorizou.

As fotos nunca vão na chamada que acorda a GPU, porque a Modal guarda entradas e saídas de funções por até 7 dias. O contêiner busca as fotos na agenda e as mantém só na memória.

## Máquina própria: o que é preciso

- GPU NVIDIA com 80 GB para velocidade total; com 48 GB, o ComfyUI alterna partes do modelo na placa e fica mais lento
- 64 GB de RAM e cerca de 90 GB de disco livre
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
read -rsp "Token da Hugging Face: " HF_TOKEN && export HF_TOKEN
```
```bash
docker run -d --name espelho --restart unless-stopped --gpus all -v espelho-modelos:/modelos -e AGENDA_URL=https://agenda.seudominio.com.br -e CHAVE_GPU -e HF_TOKEN espelho
```

3. Acompanhe com `docker logs -f espelho`. Ao aparecer "GPU pronta", o espelho surge no agendamento.

Se a GPU desligar, o espelho some sozinho para as clientes e a agenda segue normal. Para pausar o gasto de uma GPU alugada, pare a máquina fora do expediente.

## Qualidade

1. A IA lê o exemplo e descreve corte, comprimento, franja, textura e cor. O comprimento também é medido na foto.
2. O rosto do exemplo é desfocado antes de chegar ao gerador.
3. O cabelo atual da cliente é retirado, para não influenciar o corte novo.
4. A área onde o corte do exemplo cai na cabeça da cliente é medida, e o Fill só pode desenhar ali. O exemplo entra ao lado da foto e, em metade das versões, também como estilo, pelo Redux.
   O corte é recriado em várias versões. As que alteram o rosto são descartadas, e fica a mais parecida em forma e comprimento.
5. A cor é acertada em uma etapa própria, com os tons medidos no exemplo: cada um no lugar certo da cabeça, como uma mecha clara de um lado só.
6. Rosto, roupa e fundo voltam da foto real, com luz e posição ajustadas. Olhos, sobrancelhas, nariz e boca são localizados na foto de hoje e nunca vêm da IA, a não ser onde o cabelo os escondia.

Depois, a cliente escolhe uma das opções e pode pedir mudanças por escrito. A IA traduz o pedido em instrução e recusa o que não for cabelo. A montagem parte sempre da foto real, então vários ajustes seguidos não desgastam o rosto. Cada ajuste conta no limite diário.

- Modelo: FLUX.1 Fill [dev] e Redux [dev], rodando no ComfyUI. O ComfyUI funciona como motor, dentro do mesmo programa, sem tela nem servidor: nenhuma foto passa por disco ou histórico.
- O Fill só desenha. Quem lê o exemplo e os pedidos por escrito é o Qwen2.5-VL (Apache 2.0). A comparação usa DINOv2.
- `PASSOS` define o acabamento de cada versão (padrão: 30).
- `VERSOES` define quantas versões são criadas em cada etapa (padrão: 3).
- Antes de divulgar, teste com fotos autorizadas de pessoas com tons de pele e tipos de cabelo variados.

## Privacidade

As fotos são reduzidas no aparelho, perdem localização e outros metadados, e passam só pela memória. São descartadas ao fim da simulação; o resultado some em até 15 minutos ou quando a cliente apaga. Nada vai para banco, backup ou log. Em GPU alugada, as fotos são processadas por esse fornecedor: informe isso na sua política de privacidade.

Testes: `python -m unittest test_worker` (precisa de `numpy`, `pillow` e `opencv-python-headless`; não usa GPU).

## Assistente por voz

É um programa separado do espelho (`voz.py` e `voz_modal.py`), em uma B200 (`GPU` em `voz_modal.py`; a L4 também dá conta e custa cerca de um décimo). Ligar, no VPS, dentro da pasta da agenda:

```bash
sudo bash deploy/ligar-voz.sh
```

O programa monta a imagem na Modal, faz a prova na própria GPU (fala, ouve o que falou, confere que não inventa fala no silêncio e chama uma função) e só publica se passar. Depois disso, as mudanças são testadas e publicadas sozinhas: `journalctl -u agenda-voz`. Para desligar, `sudo bash deploy/ligar-voz.sh desligar`.

| Parte | Programa | Licença |
| --- | --- | --- |
| Cérebro | Ollama com Qwen 2.5 7B (`CEREBRO` em `voz_modal.py` troca para `llama3.1:8b`) | MIT e Apache 2.0 |
| Ouvido | faster-whisper, modelo large-v3-turbo | MIT |
| Boca | Kokoro 82M, voz feminina `pf_dora` (`TIMBRE` troca) | Apache 2.0; a pronúncia usa o eSpeak NG, GPL 3 |
| Memória | SQLite da agenda, no VPS | domínio público |

Os três modelos rodam na placa, e a prova só aprova se o Kokoro também estiver nela. Ele usa o PyTorch, porque o ONNX Runtime ainda não atende a B200. A fala sai por trechos para começar logo. O Coqui XTTS ficou de fora porque a licença do modelo de voz não permite uso comercial. Testes: `python -m unittest test_voz` (precisa de `numpy`, `httpx` e `fastapi`; não usa GPU).
