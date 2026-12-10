# Folium

App desktop minimalista que converte **PDF em EPUB** e envia o livro para o Kindle **pelo cabo USB** ou **por e-mail (Send to Kindle)**. Não tem login e não depende de nenhum programa externo: depois de instalado, converte, detecta o Kindle e envia com a capa.

**Versão atual: 1.3.0**

Documentação técnica completa: [Folium — Documentação técnica](https://claude.ai/artifact/ApKwv3KBpx2YG4kRJCQSWh).

## Download

| Sistema | Arquivo |
|---|---|
| **Windows** 10/11 (64 bits) | [Folium-Windows-Setup.exe](https://github.com/jeffdevcoder/folium/releases/latest/download/Folium-Windows-Setup.exe) |
| **Linux** (Ubuntu, Debian, Mint) | [Folium-Linux.deb](https://github.com/jeffdevcoder/folium/releases/latest/download/Folium-Linux.deb) |
| **Linux** (outras distribuições) | [Folium-Linux.AppImage](https://github.com/jeffdevcoder/folium/releases/latest/download/Folium-Linux.AppImage) |
| **macOS** (Apple Silicon: M1, M2, M3…) | [Folium-macOS-arm64.dmg](https://github.com/jeffdevcoder/folium/releases/latest/download/Folium-macOS-arm64.dmg) |
| **macOS** (Intel) | [Folium-macOS-x64.dmg](https://github.com/jeffdevcoder/folium/releases/latest/download/Folium-macOS-x64.dmg) |

Todas as versões ficam em [Releases](https://github.com/jeffdevcoder/folium/releases).

**Primeira abertura:** os instaladores não têm assinatura digital paga, então o sistema avisa na primeira vez.

- **Windows:** na tela "O Windows protegeu o computador", clique em **Mais informações → Executar assim mesmo**.
- **macOS:** clique com o botão direito no Folium em Aplicativos → **Abrir** → **Abrir**. Se aparecer "está danificado", rode no Terminal `xattr -cr /Applications/Folium.app`.

## Novidades da 1.3.0

- **Verificar se há atualização:** botão no topo da janela que consulta a última versão publicada nas Releases do GitHub. Se houver uma versão nova, mostra qual é e oferece o instalador certo para o seu sistema; se não houver, avisa que o app já está atualizado.
- **Nova logo:** ícone novo (livro com folha) no app, na barra de tarefas, no menu de aplicativos e nos instaladores.

## Instalar no Ubuntu

```bash
sudo apt install ./Folium-Linux.deb
```

- Abra pelo menu de aplicativos ("Folium") ou pelo terminal com `folium`.
- O pacote substitui o antigo `leia-se` automaticamente, e os livros convertidos nele são copiados para o Folium na primeira execução.
- No Ubuntu 24.04 ou mais novo, use o `.deb` e não o AppImage: o AppImage precisa de `libfuse2` e esbarra no bloqueio do AppArmor ao sandbox do Electron.
- Para desinstalar: `sudo apt remove folium`. Os livros ficam em `~/.config/Folium` até você apagar a pasta.

## Telas

| Tela | O que faz |
|---|---|
| **Converter** | Arraste ou escolha um PDF, ajuste o título, escolha o formato e, se quiser, **edite a capa** (lápis sobre a capa ou arrastando uma imagem). Ao terminar, mostra a confirmação e volta sozinho para converter outro PDF. |
| **Envio para o Kindle** | Escolha o livro num seletor que mostra **capa, título, páginas, tamanho e formato**. **USB:** se o Kindle estiver conectado, envia na hora; se não estiver, pede para conectar (no PC de mesa, numa porta traseira) e envia sozinho quando ele aparece. **E-mail:** envia o EPUB para o endereço `@kindle.com`. |
| **Arquivos convertidos** | Biblioteca local com a capa de cada livro. Permite enviar, salvar uma cópia do EPUB, abrir a pasta e remover. |

Todas as telas abrem com uma animação suave, e as bolinhas **?** explicam a senha de app e os formatos de conversão. No topo da janela ficam o botão **Verificar se há atualização** e a troca entre os modos claro e escuro.

## Atualizações

O botão **Verificar se há atualização** compara a versão instalada com a última Release do GitHub:

- **Já atualizado:** aparece o aviso "Você já está na versão mais recente".
- **Versão nova:** abre uma janela com a versão nova, o nome e o tamanho do arquivo. **Baixar** abre no navegador o download do instalador do seu sistema (`.exe` no Windows, `.dmg` do processador certo no macOS, `.deb` ou `.AppImage` no Linux, conforme o que você usa). **Ver novidades** abre a página da Release.
- Sem internet, ou se o GitHub limitar as consultas, o app mostra o motivo e você pode tentar de novo depois.
- O app não se atualiza sozinho: depois de baixar, instale o arquivo por cima da versão atual. Os livros convertidos são mantidos.

## Formatos de conversão

| Formato | Letra ajustável no Kindle | Como fica | Melhor para |
|---|---|---|---|
| **Texto ajustável** (padrão) | Sim | Texto de verdade: parágrafos e títulos reconstruídos, palavras hifenizadas e parágrafos que cruzam páginas emendados, cabeçalhos, rodapés e números de página removidos. Páginas com figuras, tabelas ou sem texto entram como imagem. | Livros e textos corridos |
| **Página fiel ao PDF** | Não | Cada página vira uma imagem idêntica ao original, sem as margens brancas (corte igual em todas as páginas), com contraste reforçado para e-ink. | Mangá, quadrinhos, revistas, diagramação complexa |

- PDFs escaneados (sem texto selecionável) usam sempre a Página fiel.
- Páginas totalmente em branco do PDF original são puladas.
- A conversão continua normalmente com a janela minimizada.

## Capa

- A capa padrão é a primeira página do PDF.
- No editor, a imagem é recortada no formato de capa do Kindle, **1600 × 2560 px**: arraste para posicionar e use a barra ou a roda do mouse para o zoom. O editor avisa quando a imagem tem resolução baixa.
- A capa entra no EPUB e no MOBI. No envio pelo cabo, o Folium também grava a capa em `system/thumbnails` do Kindle, pelo identificador do livro (o mesmo método do Calibre). É isso que faz a capa aparecer na biblioteca do Kindle.

## Envio para o Kindle

**Pelo cabo USB**

- O Kindle não abre EPUB copiado pelo cabo, por isso o Folium copia um **MOBI**: de texto no modo Texto ajustável e de **layout fixo** (uma imagem por página, como o Kindle usa para mangá) no modo Página fiel.
- O formato de layout fixo foi validado num Kindle com firmware 5.19.2: cada página é uma imagem solta seguida de quebra de página. Envolver a imagem num bloco faz o Kindle criar páginas em branco, e PDF copiado pelo cabo não mostra capa.
- As imagens do Kindle ficam em tons de cinza, no tamanho da tela (até 1264 × 1680 px) e com no máximo 127 KB cada.
- Detecção: um Kindle montado tem as pastas `documents` e `system`. No Linux, o Folium monta o Kindle sozinho quando ele aparece sem estar montado, detecta Kindles por MTP (via gvfs) e permite **ejetar** no final.
- Se o Kindle estiver no USB mas o armazenamento não abrir, o app pede para reconectar o cabo, de preferência numa porta traseira.

**Por e-mail**

- Configure o servidor SMTP (há predefinições para Gmail, Outlook, Yahoo e iCloud) e o e-mail `@kindle.com` do seu Kindle.
- Use uma **senha de app** do provedor, não a senha normal. Ela fica criptografada com o cofre do sistema.
- Cadastre o seu e-mail na lista de remetentes aprovados da Amazon: Conteúdo e dispositivos → Preferências → Configurações de documentos pessoais.
- Use **Testar conexão** antes do primeiro envio.

## Desenvolvimento

```bash
npm install          # instala as dependências (o binário do Electron vem no postinstall)
npm start            # roda o app; no Ubuntu: npx electron . --no-sandbox
```

## Gerar o executável

```bash
npm run dist:linux   # dist/Folium-Linux.deb e dist/Folium-Linux.AppImage
npm run dist:win     # dist/Folium-Windows-Setup.exe; melhor gerar no próprio Windows
npm run dist:mac     # dist/Folium-macOS-arm64.dmg e -x64.dmg; precisa ser gerado num Mac
```

### Publicar uma versão

O GitHub Actions (`.github/workflows/release.yml`) gera os instaladores de Windows, Linux e macOS, cada um no seu sistema, e os publica numa Release. Para publicar, atualize `version` no `package.json` e envie uma tag:

```bash
git tag v1.3.0
git push origin v1.3.0
```

Os links da seção Download sempre apontam para a versão mais recente, e o botão **Verificar se há atualização** passa a oferecer a nova versão para quem tem uma anterior.

O mesmo código roda em Linux, Windows e macOS. No Windows e no macOS, só são detectados Kindles que aparecem como unidade de disco (não MTP).

## Stack

| Camada | Tecnologia | Versão |
|---|---|---|
| App desktop | Electron (Node.js + Chromium) | 45.3.4 |
| Leitura de PDF | pdf.js (pdfjs-dist) | 6.5.438 |
| Arquivo EPUB | JSZip | 3.10.1 |
| Arquivo MOBI | Código próprio (`lib/mobi.js`) | — |
| E-mail | Nodemailer | 10.6.0 |
| Empacotamento | electron-builder | 26.18.1 |
| Interface | HTML, CSS e JavaScript puros (ES modules), sem framework | — |

## Estrutura

```
main.js              processo principal: janela, IPC, protocolo app://, verificação de atualização, migração do Leia-se
preload.js           ponte segura entre a interface e o processo principal (window.api)
lib/book.js          junta as páginas, emenda parágrafos entre páginas, gera EPUB + MOBI e o identificador
lib/epub.js          EPUB 3 (texto ajustável ou layout fixo), sumário e lista de páginas
lib/mobi.js          MOBI (PalmDB, MOBI/EXTH), com identificador e marcação de layout fixo
lib/jpeg.js          lê largura, altura e componentes de um JPEG
lib/kindle.js        detecção, montagem automática, envio, capa em system/thumbnails, ejeção
lib/mailer.js        envio SMTP (Nodemailer)
lib/store.js         biblioteca local, arquivos e configurações (senha criptografada)
renderer/index.html  estrutura das telas, modais e textos de ajuda
renderer/styles.css  temas escuro e claro, animações e componentes
renderer/app.js      navegação, conversão, biblioteca, envio, seletor com capa, ajuda "?", atualização
renderer/pdfconvert.js  análise do PDF, margens, páginas em branco, imagens para e-ink, texto
renderer/cover.js    editor de capa (1600 × 2560)
renderer/theme.js    aplica o tema salvo (claro ou escuro) antes da primeira pintura
build/               logo (folium_logo.png) e ícone gerado a partir dela (icon.png, icons/ em 8 tamanhos)
dist/                pacotes gerados
.github/workflows/   release.yml: gera e publica os instaladores
```

## Dados locais

Tudo fica na pasta de dados do app, sem conta nem servidor: `~/.config/Folium` no Linux, `%APPDATA%\Folium` no Windows e `~/Library/Application Support/Folium` no macOS.

- `books/`: para cada livro, o EPUB, o MOBI e a miniatura da capa.
- `library.json`: lista dos livros (título, formato, páginas, tamanho, data e identificador).
- `settings.json`: configuração de e-mail; a senha de app é criptografada.
- O tema escolhido (claro ou escuro) fica salvo na própria interface (`localStorage`); o padrão é o escuro.
- No Windows, o desinstalador apaga essa pasta.

## Limitações conhecidas

- O MOBI limita cada imagem a 127 KB; em páginas de mangá muito detalhadas, a imagem do Kindle é reduzida.
- O modo Texto ajustável perde negrito e itálico, e diagramação em várias colunas pode sair fora de ordem.
- No modo Página fiel, livros grandes geram EPUBs pesados (um mangá de 220 páginas chegou a 156 MB), acima do limite do envio por e-mail (25 MB no Gmail, 50 MB na Amazon). Pelo cabo não há esse limite.
- No Outlook/Hotmail, o envio SMTP por senha pode estar bloqueado pela Microsoft.
- Um livro inteiro no formato de layout fixo e o envio por e-mail ainda não foram testados num Kindle real.
