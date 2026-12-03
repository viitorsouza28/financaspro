# FinançasPro

Sistema de controle de reserva, caixa e empréstimos (HTML único, funciona como app no Android).

## Publicar (GitHub Pages)
1. Suba estes arquivos para o repositório (`index.html`, `manifest.webmanifest`, `sw.js`, pasta `icons/`).
2. Settings > Pages > Branch `main` / pasta `/ (root)`.
3. Abra o endereço `https://SEU-USUARIO.github.io/NOME-DO-REPOSITORIO/` no Chrome do Android.
4. Entre com o login da nuvem e toque em **Instalar app** (ou menu ⋮ > Instalar app).

## Atualizar o app nos aparelhos
Depois de alterar o `index.html`, troque `VERSION` em `sw.js` (ex.: `v2`) para os aparelhos pegarem a versão nova.

## Atenção
Nunca suba arquivos de backup com dados reais (veja `.gitignore`).
