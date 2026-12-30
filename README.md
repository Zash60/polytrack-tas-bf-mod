# TAS+BF — mod PML compacto (mobile)

Mod do PolyModLoader (PML) p/ PolyTrack **0.6.3**: extrair o WR de uma pista
como seed, editar os toggles na mão (TAS manual) e gerar candidatos de
bruteforce (BF). UI pensada p/ celular: botão flutuante pequeno **TAS** no
canto superior direito (não cobre os controles do jogo) que abre um painel
inferior (bottom-sheet) recolhível, botões grandes (≥48px) e texto legível.

**Nada é enviado ao leaderboard.** O mod bloqueia uploads do jogo p/
`leaderboard`/`verifyRecordings` enquanto estiver carregado.

## Estrutura

```
tas-bf-mod/
  manifest.json          { name, author, id: "tasbf", latest: { "0.6.3": "1.0.0" } }
  1.0.0/
    version.json         { targets: ["0.6.3"], dependencies: [], main: "main.mod.js" }
    main.mod.js          o mod inteiro (sem dependências)
```

## Instalar no PML

O PML importa mods por **URL base da pasta do mod** (a pasta que contém o
`manifest.json` na raiz). Formatos verificados em mods reais:

- Hospedado no CDN do PML via GitHub: `https://cdn.polymodloader.com/cb/<user>/<repo>/<branch>`
  (ex.: o próprio PolyTypes vem de `cdn.polymodloader.com/cb/PolyTrackMods/PolyModLoader/0.6.3/…`).
- Hospedagem própria (GitHub Pages etc.): a URL da pasta publicada, ex.
  `https://zash60.github.io/replayviewer/` (replayviewer) ou
  `https://mods.jadestone.dev/THREElib/main` (THREElib).

Ou seja: **precisa hospedar esta pasta** (subir p/ um repo GitHub e usar a URL
`cb/...` ou GitHub Pages) e colar essa URL base no import do PML. Sem
hospedagem, dá p/ servir a pasta localmente (ex.: `python3 -m http.server`
na pasta `tas-bf-mod/`, ou extrair o `tas-bf-mod.tar.gz` num servidor
qualquer) e importar pela URL local — o PML precisa alcançar
`<url>/manifest.json` e `<url>/1.0.0/main.mod.js`.

## Uso (mobile)

Toque no botão **TAS** (canto superior direito) p/ abrir/fechar o painel.

1. **1·WR** — cole o track code (`PolyTrack2…`) ou o trackId (sha256).
   Mostra o top 5 do leaderboard; o WR vira a seed automaticamente
   (ou toque "Usar seed" em outra run).
2. **2·TAS** — lista de toggles (canal + frame em ms; 1 frame = 1ms).
   Cada toggle tem botões **−10 −1 +1 +10** e **✕** (remover). Filtre por
   canal (cima/direita/baixo/esquerda/reset). Adicione **pulso de 1ms**
   escolhendo canal + frame. **Exportar + copiar** gera o replay code;
   também dá p/ colar um replay code e carregar como seed.
3. **3·BF** — escolha sigma (ms) e quantidade, **Gerar candidatos**.
   Cada candidato é uma mutação da seed (shift gaussiano de toggle, pulso
   1ms, remover toggle). Copie o code ou mande p/ aba TAS p/ editar.

## Limitações honestas (v1)

- **O BF não avalia candidatos dentro do jogo.** Avaliar de verdade exigiria
  dirigir o simulation worker do jogo (`simulation_worker.bundle.js`,
  protocolo `messageType 0` com trackParts etc.), que não está implementado
  nesta versão. Aqui o BF é um **gerador de candidatos exportáveis**: teste
  cada code manualmente (replayviewer/TAS) ou rode o BF de verdade no PC.
  Não finja que um candidato é PB sem testar.
- Só PolyTrack 0.6.3 / códigos `PolyTrack2`.
- A busca de WR depende da API `vps.kodub.com/v6` (mesma do jogo) e de rede.
- Lista de toggles mostra no máximo 300 linhas por vez (use o filtro).

## Formatos (referência)

- Track code: `PolyTrack2` + base62 (A–Z a–z 0–9, bits LSB-first; valor com
  `(v & 30) == 30` ocupa 5 bits, senão 6) de zlib de (base62 de zlib de
  metadados + dados da pista). `trackId = sha256(dados da pista)`.
- Replay: zlib + base64url; 5 canais (up/right/down/left/reset), cada um
  `count` 3 bytes LE + toggles em delta 3 bytes LE.
