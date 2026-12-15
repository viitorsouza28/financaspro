# FinançasPro

Sistema de controle de reserva, caixa e empréstimos (funciona como app no Android).

## Estrutura

```
index.html              estrutura da página
css/tailwind.css        CSS do Tailwind já compilado (gerado, não editar à mão)
css/styles.css          estilos próprios do app
js/app.js               aplicação: estado, cálculos, persistência e telas
js/supabase-sync.js     sincronização com a nuvem
js/ux-enhancements.js   melhorias de interface
js/pwa.js               botão "Instalar app" e registro do service worker
js/boot-head.js         aplica o tema antes de pintar a tela
js/boot-body.js         restaura o menu lateral recolhido
manifest.webmanifest    dados do app instalável
sw.js                   service worker (uso offline)
icons/                  ícones do app
tailwind.config.js      configuração para recompilar o CSS
input.css               entrada do Tailwind
```

## Publicar (GitHub Pages)
1. Suba para o repositório, **mantendo as pastas**: `index.html`, `css/`, `js/`, `manifest.webmanifest`, `sw.js`, `icons/`, `tailwind.config.js` e `input.css`.
2. Settings > Pages > Branch `main` / pasta `/ (root)`.
3. Abra o endereço `https://SEU-USUARIO.github.io/NOME-DO-REPOSITORIO/` no Chrome do Android.
4. Entre com o login da nuvem e toque em **Instalar app** (ou menu ⋮ > Instalar app).

## Atualizar o app nos aparelhos
Depois de alterar qualquer arquivo do app (`index.html`, `css/` ou `js/`), troque `VERSION` em `sw.js` (ex.: `v3`) para os aparelhos pegarem a versão nova.

Se criar ou renomear um arquivo em `css/` ou `js/`, inclua-o também na lista `APP_FILES` do `sw.js`. Um arquivo listado que não exista no repositório faz a instalação offline falhar.

## Recompilar o CSS do Tailwind
O Tailwind é compilado antes de publicar (não roda mais no navegador). Se adicionar uma **classe Tailwind nova** em `index.html` ou em `js/*.js`, rode na pasta do projeto:

    npx tailwindcss@3.4.17 -c tailwind.config.js -i input.css -o css/tailwind.css --minify

Mudanças de lógica, textos ou em `css/styles.css` não exigem recompilar.

## Atenção
Nunca suba arquivos de backup com dados reais (veja `.gitignore`).
