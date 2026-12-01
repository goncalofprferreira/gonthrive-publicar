# gonthrive-publicar

Publicação automática da @gonthrive (Instagram e página de Facebook) sem depender do PC do Gonçalo.

- O **painel** (`SITES/Conteudo/painel`, separador Publicar) agenda: copia para aqui o vídeo ou as imagens, a legenda e a
  hora (`maquina/publicacoes.json`), reescreve as horas do `.github/workflows/publicar.yml` e faz push.
- O **GitHub Actions** corre o `nuvem.js` 10 min antes de cada hora marcada (prepara o vídeo e publica à hora certa) e de
  hora a hora das 7h41 às 21h41 UTC (atrasados e métricas às 48 h e aos 7 dias). Grava o estado e faz push.
- Token da Meta: segredo `META_TOKEN` do repositório (Settings › Secrets › Actions). Nunca em ficheiros.
- `painel/meta.js` e `maquina/meta.json` são cópias do painel, atualizadas a cada agendamento. Não editar aqui.
- Testar a ligação sem publicar: Actions › publicar › Run workflow (corre o mesmo; sem nada agendado não publica).
