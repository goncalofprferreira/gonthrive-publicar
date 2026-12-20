// Publicação e métricas na Meta (Instagram @gonthrive e página Gonthrive), pela API oficial.
// Só publica o que o Gonçalo agendou no painel (POST /api/agendar) e que tem o vídeo aprovado.
// Métricas: às 48 h e aos 7 dias depois de publicar. Tudo em maquina/publicacoes.json.
// Token: variável de utilizador META_TOKEN (utilizador de sistema «Painel»). IDs: maquina/meta.json.
// Desligar a publicação: arrancar o servidor com SEM_PUBLICAR=1.
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const RAIZ = path.resolve(__dirname, '..');
const MAQ = path.join(RAIZ, 'maquina');
// Nuvem (01/12/2026): com ../publicar-nuvem (repositório privado gonthrive-publicar) quem publica é o GitHub Actions
// (nuvem.js de lá), sem depender deste PC. O painel só agenda: copia os ficheiros, faz push e lê o estado de lá.
const NUVEM = path.join(RAIZ, 'publicar-nuvem');
const NA_NUVEM = !process.env.GITHUB_ACTIONS && fs.existsSync(path.join(NUVEM, '.git'));
const ESTADO = path.join(NA_NUVEM ? path.join(NUVEM, 'maquina') : MAQ, 'publicacoes.json');
const CONF = JSON.parse(fs.readFileSync(path.join(MAQ, 'meta.json'), 'utf8'));
const API = CONF.api;
const IG = CONF.instagram.id, PAGINA = CONF.pagina_facebook.id;
const HORA = 3600 * 1000;

function token() {
  if (process.env.META_TOKEN) return process.env.META_TOKEN.trim();
  try {   // o servidor pode ter arrancado antes de a variável existir: lê-a do registo do Windows
    const o = execSync('reg query HKCU\\Environment /v META_TOKEN', { encoding: 'utf8', windowsHide: true });
    return (o.match(/META_TOKEN\s+REG_\w+\s+(\S+)/) || [])[1] || '';
  } catch { return ''; }
}
const ler = () => { try { return JSON.parse(fs.readFileSync(ESTADO, 'utf8')); } catch { return {}; } };
function gravar(e) { fs.writeFileSync(ESTADO + '.tmp', JSON.stringify(e, null, 2)); fs.renameSync(ESTADO + '.tmp', ESTADO); }
const espera = ms => new Promise(r => setTimeout(r, ms));

async function graph(metodo, caminho, params = {}, tk = token()) {
  const u = new URL(API + caminho);
  const corpo = new URLSearchParams({ ...params, access_token: tk });
  const r = metodo === 'GET' ? await fetch(u + '?' + corpo) : await fetch(u, { method: metodo, body: corpo });
  const j = await r.json();
  if (j.error) throw new Error(`${j.error.message} (${j.error.code}${j.error.error_subcode ? '/' + j.error.error_subcode : ''})`);
  return j;
}
async function enviarFicheiro(url, ficheiro, tk) {   // envio «resumable» para rupload.facebook.com
  // 02/12: o vídeo inteiro num só pedido passou a demorar ~2 min do lado da Meta e a cair em ProcessingFailedError;
  // aos bocados de 2 MB cada pedido leva ~5 s (a Meta responde 206 «PartialRequestError» até ao último, que dá 200).
  const dados = fs.readFileSync(ficheiro), PEDACO = 2 * 1024 * 1024;
  for (let off = 0; ; off += PEDACO) {
    const r = await fetch(url, { method: 'POST', headers: { Authorization: `OAuth ${tk}`, offset: String(off), file_size: String(dados.length) }, body: dados.subarray(off, off + PEDACO) });
    const j = await r.json().catch(() => ({}));
    if (r.status === 206 && off + PEDACO < dados.length) continue;
    if (!r.ok || j.success === false || j.error) throw new Error('envio do ficheiro falhou: ' + JSON.stringify(j).slice(0, 200));
    return j;
  }
}
async function esperarContentor(id) {
  for (let i = 0; i < 90; i++) {   // até 7,5 min
    const s = await graph('GET', `/${id}`, { fields: 'status_code,status' });
    if (s.status_code === 'FINISHED') return;
    if (s.status_code === 'ERROR' || s.status_code === 'EXPIRED') throw new Error('o Instagram recusou o ficheiro: ' + (s.status || s.status_code));
    await espera(5000);
  }
  throw new Error('o Instagram demorou demasiado a processar o vídeo');
}
async function tokenPagina() { return (await graph('GET', `/${PAGINA}`, { fields: 'access_token' })).access_token; }
// Fotografia não publicada na página: dá um endereço público (fbcdn) que o Instagram aceita para carrosséis.
async function fotoNaPagina(ficheiro, tkPag) {
  const f = new FormData();
  f.append('published', 'false'); f.append('access_token', tkPag);
  f.append('source', new Blob([fs.readFileSync(ficheiro)]), path.basename(ficheiro));
  const j = await (await fetch(`${API}/${PAGINA}/photos`, { method: 'POST', body: f })).json();
  if (j.error) throw new Error(j.error.message);
  const img = await graph('GET', `/${j.id}`, { fields: 'images' }, tkPag);
  return { id: j.id, url: img.images[0].source };
}

// ---------- Publicar ----------
// O ManyChat só responde a «QUERO» no Instagram: no Facebook a frase do CTA passa a link (que lá é clicável).
// Facebook (02/12): sem ManyChat lá, o pedido é o link. Vai na 1.ª linha (a que se vê sem «ver mais») e sai o «Comente QUERO».
const legendaFB = l => 'Veja o site da sua casa: https://gonthrive.pt/versao-base/?src=fb\n\n' + l.replace(/^.*(Comente QUERO|está na bio).*$\n?/gim, '').replace(/\n{3,}/g, '\n\n').trim();
async function reelInstagram(video, legenda) {
  const c = await graph('POST', `/${IG}/media`, { media_type: 'REELS', upload_type: 'resumable', caption: legenda, share_to_feed: 'true' });
  await enviarFicheiro(c.uri, video, token());
  await esperarContentor(c.id);
  const p = await graph('POST', `/${IG}/media_publish`, { creation_id: c.id });
  const m = await graph('GET', `/${p.id}`, { fields: 'permalink' });
  return { id: p.id, permalink: m.permalink };
}
async function reelFacebook(video, legenda) {
  const tk = await tokenPagina();
  const s = await graph('POST', `/${PAGINA}/video_reels`, { upload_phase: 'start' }, tk);
  await enviarFicheiro(s.upload_url, video, tk);
  await graph('POST', `/${PAGINA}/video_reels`, { upload_phase: 'finish', video_id: s.video_id, video_state: 'PUBLISHED', description: legenda }, tk);
  return { id: s.video_id };
}
async function carrossel(imagens, legenda) {
  const tk = await tokenPagina();
  const fotos = [];
  for (const im of imagens.slice(0, 10)) fotos.push(await fotoNaPagina(im, tk));
  const filhos = [];
  for (const f of fotos) filhos.push((await graph('POST', `/${IG}/media`, { image_url: f.url, is_carousel_item: 'true' })).id);
  for (const id of filhos) await esperarContentor(id);
  const c = await graph('POST', `/${IG}/media`, { media_type: 'CAROUSEL', children: filhos.join(','), caption: legenda });
  await esperarContentor(c.id);
  const p = await graph('POST', `/${IG}/media_publish`, { creation_id: c.id });
  const m = await graph('GET', `/${p.id}`, { fields: 'permalink' });
  const fb = await graph('POST', `/${PAGINA}/feed`, { message: legendaFB(legenda), attached_media: JSON.stringify(fotos.map(f => ({ media_fbid: f.id }))) }, tk);
  return { ig: { id: p.id, permalink: m.permalink }, fb: { id: fb.id } };
}

// ---------- Métricas ----------
async function metricasIG(id, reel) {
  const lista = reel
    ? ['views', 'reach', 'saved', 'shares', 'comments', 'likes', 'total_interactions', 'ig_reels_avg_watch_time', 'ig_reels_video_view_total_time', 'follows']
    : ['views', 'reach', 'saved', 'shares', 'comments', 'likes', 'total_interactions', 'follows', 'profile_visits'];
  const r = {};
  for (const m of lista) {   // uma a uma: se a Meta deixar de aceitar uma, as outras continuam
    try { const j = await graph('GET', `/${id}/insights`, { metric: m }); r[m] = j.data?.[0]?.values?.[0]?.value ?? j.data?.[0]?.total_value?.value; } catch { }
  }
  return r;
}
async function metricasFB(id, video = true) {
  const tk = await tokenPagina(), r = {};
  // reels: video_insights; posts normais (carrosséis): insights com os nomes de 2026 (post_impressions deixou de existir)
  const [rota, lista] = video ? ['video_insights', ['blue_reels_play_count', 'fb_reels_total_plays', 'post_impressions_unique', 'post_video_avg_time_watched', 'post_video_followers']]
    : ['insights', ['post_media_view', 'post_total_media_view_unique', 'post_clicks', 'post_reactions_by_type_total']];
  for (const m of lista) {
    try { const j = await graph('GET', `/${id}/${rota}`, { metric: m }, tk); r[m] = j.data?.[0]?.values?.[0]?.value; } catch { }
  }
  return r;
}

// Curvas para a página Métricas: a nuvem guarda só a última leitura («atual»), mas cada leitura de hora a hora fica
// num commit do publicar-nuvem. O histórico do git é a série. Cada commit lê-se uma vez (fica em memória).
const lidos = new Map();
function serie() {
  if (!NA_NUVEM) return {};
  const hs = git('log', '--format=%H', '--', 'maquina/publicacoes.json').trim().split('\n').filter(Boolean).reverse();
  const s = {};
  for (const h of hs) {
    if (!lidos.has(h)) { let e = {}; try { e = JSON.parse(git('show', `${h}:maquina/publicacoes.json`)); } catch { } lidos.set(h, e); }
    for (const [id, p] of Object.entries(lidos.get(h)))
      for (const m of [...(p.metricas || []), p.atual]) if (m?.ts && !(s[id] ||= []).some(x => x.ts === m.ts)) s[id].push({ ts: m.ts, ig: m.ig || {}, fb: m.fb || {} });
  }
  for (const l of Object.values(s)) l.sort((a, b) => a.ts.localeCompare(b.ts));
  return s;
}

// ---------- Ciclo ----------
let api = null, ocupado = false;
const painelAPI = () => api;
function aprovadoParaPublicar(item) {   // vídeo aprovado (e corrigido, se foi com notas)
  const { decisoes, painel } = painelAPI();
  let v = null;
  for (const d of decisoes) if (d.item === item && d.fase === 'video' && ['aprovar', 'aprovar-notas', 'alterar', 'chumbar', 'desfazer'].includes(d.acao)) v = d;
  if (!v || !['aprovar', 'aprovar-notas'].includes(v.acao)) return null;
  const peca = painel.itens.findLast(i => i.tipo === 'peca' && i.ideia === item);
  if (!peca) return null;
  if (v.acao === 'aprovar-notas' && !(peca.revisto && peca.revisto > v.ts)) return null;
  return peca;
}

// ---------- Nuvem ----------
const git = (...a) => execSync('git ' + a.join(' '), { cwd: NUVEM, encoding: 'utf8', windowsHide: true, stdio: 'pipe' });
// O GitHub corre o nuvem.js 10 min antes de cada hora marcada (pode atrasar uns minutos; o vídeo é preparado antes e
// publicado à hora certa) e de hora a hora, para os atrasados e as métricas. As horas cron são UTC.
function workflow(e) {
  const crons = Object.values(e).filter(p => p.estado === 'agendado').map(p => {
    const d = new Date(Date.parse(p.quando) - 10 * 60 * 1000);
    return `    - cron: '${d.getUTCMinutes()} ${d.getUTCHours()} ${d.getUTCDate()} ${d.getUTCMonth() + 1} *'`;
  });
  // 20/12: o repositório passou a público (minutos grátis) e cada corrida é um relógio (relogio.js): fica de vigia até
  // ~5 h, publica à hora exata e lança a seguinte. Os crons ficam só de reserva: o GitHub atrasa-os horas.
  return `name: publicar
on:
  workflow_dispatch:
    inputs:
      limite: { description: 'minutos de vigia (teste)', required: false, default: '' }
  schedule:
    - cron: '41 * * * *'
${crons.join('\n')}
concurrency: { group: publicar, cancel-in-progress: false }
permissions: { contents: write, actions: write }
jobs:
  publicar:
    runs-on: ubuntu-latest
    timeout-minutes: 355
    steps:
      - uses: actions/checkout@v4
        with: { ref: main }
      - uses: actions/setup-node@v4
        with: { node-version: 22 }
      - run: git config user.name painel && git config user.email painel@users.noreply.github.com && node relogio.js
        env:
          META_TOKEN: \${{ secrets.META_TOKEN }}
          GH_TOKEN: \${{ github.token }}
          REPO: \${{ github.repository }}
          LIMITE_MIN: \${{ inputs.limite }}
      - if: failure()
        run: sleep 600 && gh workflow run publicar.yml --ref main --repo \${{ github.repository }}
        env:
          GH_TOKEN: \${{ github.token }}
`;
}
// ponytail: um commit por agendamento e pull --rebase antes do push; se a nuvem e o painel gravarem ao mesmo segundo
// o push falha e o painel mostra o erro (repetir o agendamento resolve).
function naNuvem(alterar, mensagem, ficheiros = []) {
  git('pull', '-q', '--rebase');   // o estado lê-se depois do pull: a nuvem pode ter acabado de publicar
  const atual = ler();
  alterar(atual);
  for (const rel of ficheiros) {
    const r = rel.replace(/^\/ficheiros\//, ''), de = path.join(RAIZ, r), para = path.join(NUVEM, r);
    fs.mkdirSync(path.dirname(para), { recursive: true });
    // 01/12: o envio do Instagram recusou um vídeo de 24 MB («ProcessingFailedError») e aceitou-o a 12 MB.
    // Acima de 15 MB vai recomprimido (o Instagram volta a comprimir; não se nota).
    if (/\.mp4$/i.test(r) && fs.statSync(de).size > 15 * 1024 * 1024)
      execSync(`ffmpeg -v error -y -i "${de}" -c:v libx264 -preset slow -crf 20 -maxrate 3500k -bufsize 7000k -pix_fmt yuv420p -c:a copy -movflags +faststart "${para}"`, { windowsHide: true });
    else fs.copyFileSync(de, para);
  }
  fs.copyFileSync(__filename, path.join(NUVEM, 'painel', 'meta.js'));
  fs.copyFileSync(path.join(MAQ, 'meta.json'), path.join(NUVEM, 'maquina', 'meta.json'));
  gravar(atual);
  fs.writeFileSync(path.join(NUVEM, '.github', 'workflows', 'publicar.yml'), workflow(atual));
  git('add', '-A');
  try { git('commit', '-q', '-m', JSON.stringify(mensagem)); } catch { return; }   // nada mudou
  git('push', '-q');
}
let ultimoPull = 0;
const sinais = new Set();
function cicloNuvem() {   // traz o estado da nuvem e marca no painel o que já saiu
  if (Date.now() - ultimoPull > 5 * 60 * 1000) { ultimoPull = Date.now(); try { git('pull', '-q', '--rebase'); } catch { } }
  // Rede de segurança (01/12): o agendador do GitHub falhou o dia inteiro num repositório novo. Com o PC ligado, o painel
  // dá ele o sinal 10 min antes da hora e outra vez 20 min depois, se ainda não saiu. Corridas a mais não publicam nada.
  const h = new Date(), horaK = 'hora' + h.toISOString().slice(0, 13);   // e uma volta por hora (7h-22h) para os números
  if (h.getHours() >= 7 && h.getHours() <= 22 && h.getMinutes() >= 45 && !sinais.has(horaK)) {
    sinais.add(horaK); try { execSync('gh workflow run publicar.yml --repo goncalofprferreira/gonthrive-publicar', { windowsHide: true, stdio: 'pipe' }); } catch { }
  }
  for (const [item, p] of Object.entries(ler())) {
    if (p.estado !== 'agendado') continue;
    const falta = Date.parse(p.quando) - Date.now();
    for (const [k, quando] of [['antes', falta <= 10 * 60 * 1000], ['depois', falta <= -20 * 60 * 1000]])
      if (quando && !sinais.has(item + k)) { sinais.add(item + k); try { execSync('gh workflow run publicar.yml --repo goncalofprferreira/gonthrive-publicar', { windowsHide: true, stdio: 'pipe' }); } catch { sinais.delete(item + k); } }
  }
  const { decisoes } = painelAPI();
  for (const [item, p] of Object.entries(ler()))
    if (p.estado === 'publicado' && p.peca && !decisoes.some(d => d.item === item && d.acao === 'publicado')) painelAPI().marcarPublicado(item, p.ig?.permalink);
}

async function ciclo() {
  if (NA_NUVEM) return cicloNuvem();
  if (ocupado) return; ocupado = true;
  try {
    const e = ler(), agora = Date.now();
    for (const [item, p] of Object.entries(e)) {
      if (p.estado === 'agendado' && Date.parse(p.quando) <= agora && !process.env.SEM_PUBLICAR) {
        const peca = aprovadoParaPublicar(item);
        if (!peca) { p.estado = 'falhou'; p.erro = 'o vídeo já não está aprovado'; gravar(e); continue; }
        p.estado = 'a-publicar'; gravar(e);
        try {
          const legenda = peca.legenda || '';
          if (peca.video) {
            const f = path.join(RAIZ, peca.video.replace(/^\/ficheiros\//, ''));
            p.ig = await reelInstagram(f, legenda);
            const ffb = peca.video_fb ? path.join(RAIZ, peca.video_fb.replace(/^\/ficheiros\//, '')) : f;   // versão que acaba em «Clique no link da descrição»
            try { p.fb = await reelFacebook(ffb, legendaFB(legenda)); } catch (err) { p.erro_fb = String(err.message || err); }
          } else {
            const r = await carrossel(peca.imagens.map(x => path.join(RAIZ, x.replace(/^\/ficheiros\//, ''))), legenda);
            p.ig = r.ig; p.fb = r.fb;
          }
          p.estado = 'publicado'; p.publicado = new Date().toISOString(); p.metricas = [];
          painelAPI().marcarPublicado(item, p.ig?.permalink);
        } catch (err) { p.estado = 'falhou'; p.erro = String(err.message || err); }
        gravar(e);
      }
      if (p.estado === 'publicado') {
        for (const [tipo, h] of [['48h', 48], ['7d', 168]]) {
          if (agora - Date.parse(p.publicado) >= h * HORA && !(p.metricas || []).some(m => m.tipo === tipo)) {
            const peca = painelAPI().painel.itens.findLast(i => i.tipo === 'peca' && i.ideia === item);
            const m = { tipo, ts: new Date().toISOString(), ig: p.ig ? await metricasIG(p.ig.id, !!peca?.video) : {}, fb: p.fb && peca?.video ? await metricasFB(p.fb.id) : {} };
            (p.metricas ||= []).push(m); gravar(e);
          }
        }
      }
    }
  } finally { ocupado = false; }
}

function agendar(item, quando) {
  const peca = aprovadoParaPublicar(item);
  if (!peca) throw new Error('Só se agenda o que tem o vídeo aprovado.');
  const t = Date.parse(quando); if (!t) throw new Error('Data inválida.');
  let duracao;   // segundos do vídeo, para a retenção na página Métricas
  if (peca.video) try { duracao = Math.round(Number(execSync(`ffprobe -v error -show_entries format=duration -of csv=p=0 "${path.join(RAIZ, peca.video.replace(/^\/ficheiros\//, ''))}"`, { encoding: 'utf8', windowsHide: true })) * 10) / 10 || undefined; } catch { }
  // 02/12: capa do reel (grelha do perfil) feita em posts/capas-reels/fonte/capas.js; segue com o vídeo se existir
  const capa = peca.video && fs.existsSync(path.join(RAIZ, 'posts', 'capas-reels', item + '.jpg')) ? `/ficheiros/posts/capas-reels/${item}.jpg` : undefined;
  const alterar = e => {
    if (e[item]?.estado === 'publicado' || e[item]?.estado === 'a-publicar') throw new Error('Já foi publicado.');
    // a nuvem não tem o painel.json: leva a peça tal como está agora (legenda e ficheiros)
    e[item] = { estado: 'agendado', quando: new Date(t).toISOString(), peca: { legenda: peca.legenda || '', video: peca.video, video_fb: peca.video_fb, capa, imagens: peca.imagens, duracao, ...(peca.colaboradores?.length ? { colaboradores: peca.colaboradores } : {}) } };
  };
  if (NA_NUVEM) return naNuvem(alterar, `agendar ${item} ${new Date(t).toISOString()}`, peca.video ? [peca.video, ...(peca.video_fb ? [peca.video_fb] : []), ...(capa ? [capa] : [])] : peca.imagens || []);
  const e = ler(); alterar(e); gravar(e);
}
function desagendar(item) {
  const alterar = e => { if (e[item]?.estado === 'agendado' || e[item]?.estado === 'falhou') delete e[item]; };
  if (NA_NUVEM) return naNuvem(alterar, `desagendar ${item}`);
  const e = ler(); alterar(e); gravar(e);
}

function iniciar(a) { api = a; setTimeout(ciclo, 20 * 1000); setInterval(ciclo, 60 * 1000); }

module.exports = { fotoNaPagina, tokenPagina, serie, legendaFB, carrossel, reelFacebook, metricasIG, metricasFB, iniciar, agendar, desagendar, ler, token, graph, reelInstagram, esperarContentor, enviarFicheiro, IG };
