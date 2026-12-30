# TAS+BF — mod PML compacto (mobile) v1.2.0

Mod do PolyModLoader (PML) p/ PolyTrack **0.6.3**: extrair o WR como seed,
editar toggles (TAS manual), **BF total** (avalia candidatos na física real
dentro do jogo) e **speed do jogo** (0.1x–3x). UI menor: botão flutuante
40px, painel inferior recolhível (54vh), botões 34px.

**Nada é enviado ao leaderboard.** O mod bloqueia uploads do jogo p/
`leaderboard`/`verifyRecordings` enquanto estiver carregado.

## Instalar / atualizar no PML

Import pela URL base (mesma de sempre, agora aponta p/ 1.2.0):

```
https://cdn.jsdelivr.net/gh/Zash60/polytrack-tas-bf-mod@main
```

Se já tinha a 1.0.0, remova/recarregue o mod p/ pegar a 1.2.0.

## Uso

1. **Abra uma pista no jogo** (o mod captura o payload `Init` do simulation
   worker — sem isso o BF não roda; o painel mostra `sim ✓`).
2. **1·WR** — cole o track code (`PolyTrack2…`) ou trackId; o WR vira a seed
   (e o track code é convertido p/ o formato que o worker aceita).
   Sem colar nada, o BF usa a pista aberta no jogo.
3. **2·TAS** — editar toggles (−10/−1/+1/+10, ✕), pulso 1ms, importar/exportar.
4. **3·BF** — sigma + workers (1–8, padrão = núcleos−1 até 6) → **▶ BF total**. Ele confirma a seed na
   física, depois muta e avalia em loop; best atualiza ao vivo, sigma cai
   sozinho no platô. **■ Parar** encerra. **Best → TAS** / **Copiar best**.
5. **Speed** (topo do painel) — 0.1x/0.25x/0.5x/1x/2x/3x no relógio do
   simulation worker do jogo (mixin + msg interna). Vale p/ corrida e replay.

## Como o BF total funciona

Protocolo real do `simulation_worker` 0.6.3 (verificado fora do jogo com o
bundle oficial): `Init{0}` → `CreateCar{3, trackData=save string,
carRecording=replay code}` → `StartCar{5, targetSimulationTimeFrames}` →
`UpdateResult{10, carStateBuffers}` (finishFrames no buffer de 227B).
O mod captura o `Init` (trackParts etc.) do worker do jogo e sobe workers
próprios não-realtime via `getSimURL()` do PML. Candidato só é avaliado até
o best atual (DNF = descartado). Ganho só entra se `finishFrames < best`.

## Limitações honestas

- **Velocidade no celular:** medido 3,6 evals/s no celular do Zash (v1.1.1, 2 workers) em pista curta;
  menos em pista longa. Workers a mais ajudam até o limite de núcleos/RAM.
  BF sério continua sendo no PC; aqui é p/ ganhar ms sem sair do jogo.
- Precisa abrir uma pista antes (captura do sim) e a seed tem que ser da
  mesma pista do track code/pista aberta, senão a seed "não termina".
- Speed mexe no relógio do sim; a renderização pode interpolar estranho em
  0.1x/3x. Não testado no aparelho ainda — se o mixin falhar numa versão
  futura do jogo, o speed simplesmente não faz efeito (BF continua).
- Só PolyTrack 0.6.3 / códigos `PolyTrack2`.

## Estrutura

```
manifest.json          latest 0.6.3 -> 1.1.0
1.1.0/main.mod.js      o mod inteiro (sem dependências)
1.0.0/                 versão anterior (só gerava candidatos)
```

## v1.2.0
Fix Android: speed não usa mais mixin do PML (token do bundle sim difere no Android e derrubava o load); relógio virtual é injetado reescrevendo o blob do worker, com fallback sem quebrar UI/BF.

## v1.2.0 — velocidade do BF

- **Workers padrão = núcleos−1 (até 6)**, seleção 1–8 (antes padrão 2, máx 4).
  No celular de 8 núcleos isso é o maior ganho.
- **Pipeline:** 3 carros enfileirados por worker — o worker nunca espera a
  main thread mutar/codificar entre candidatos.
- **Corte por ritmo:** candidato >10m atrás da posição da seed no mesmo
  frame é deletado cedo (à frente nunca corta); trajetória da seed é
  capturada na confirmação. Contador de cortes no painel.
- **Encode síncrono** do replay do candidato (zlib stored, sem
  CompressionStream async) e mutate sem Set/sort por candidato.
- Lote do sim ~40ms (relógio virtual 0,25) p/ buffers em fluxo; parse só
  do último buffer de cada carro. Painel mostra evals/s + workers + cortes.
- Medido em node c/ bundle oficial (seed slop 5.662, 24 candidatos σ8,
  2 workers, máquina compartilhada): v1.1.1 ~1,24 evals/s → v1.2.0
  ~1,28–1,42 evals/s no mesmo nº de workers; o salto grande no celular
  vem dos workers a mais.
