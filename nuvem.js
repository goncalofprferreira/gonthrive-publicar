// Corre no GitHub Actions (.github/workflows/publicar.yml, escrito pelo painel a cada agendamento).
// Publica no Instagram e na página de Facebook o que o painel agendou, à hora marcada, e recolhe as métricas às 48 h e
// aos 7 dias. Os ficheiros estão aqui nos mesmos caminhos que em SITES/Conteudo; o estado é maquina/publicacoes.json.
// Teste sem publicar nada: node nuvem.js teste
const fs = require('fs'), path = require('path');
const meta = require('./painel/meta.js');
const ESTADO = path.join(__dirname, 'maquina', 'publicacoes.json');
const ler = () => JSON.parse(fs.readFileSync(ESTADO, 'utf8'));
const gravar = e => fs.writeFileSync(ESTADO, JSON.stringify(e, null, 2));
const espera = ms => new Promise(r => setTimeout(r, Math.max(0, ms)));
const ficheiro = rel => path.join(__dirname, rel.replace(/^\/ficheiros\//, ''));
const HORA = 3600 * 1000, JANELA = 15 * 60 * 1000;   // a corrida é marcada 10 min antes; o GitHub pode atrasá-la

async function reel(p) {   // prepara o vídeo antes da hora e publica-o à hora certa
  const f = ficheiro(p.peca.video), legenda = p.peca.legenda || '';
  // 02/12: capa própria (sem ela, a grelha do perfil mostra o 1.º fotograma); endereço público via foto não publicada na página
  const capa = p.peca.capa ? { cover_url: (await meta.fotoNaPagina(ficheiro(p.peca.capa), await meta.tokenPagina())).url } : {};
  // 02/12: rede de segurança; a causa (vídeo num só pedido) está corrigida em enviarFicheiro, que agora envia aos bocados
  // 07/12: post em colaboração (peca.colaboradores: até 3 nomes de conta; cada uma recebe o convite e tem de o aceitar).
  // Se a Meta recusar o parâmetro, o reel sai na mesma, sem convite, e fica a nota: convida-se à mão na aplicação.
  let colab = p.peca.colaboradores?.length ? { collaborators: JSON.stringify(p.peca.colaboradores) } : {};
  const contentor = extra => meta.graph('POST', `/${meta.IG}/media`, { media_type: 'REELS', upload_type: 'resumable', caption: legenda, share_to_feed: 'true', ...capa, ...extra });
  let c;
  for (let tentativa = 1; ; tentativa++) {
    try { c = await contentor(colab); }
    catch (err) { if (!colab.collaborators) throw err; p.nota = 'saiu sem convite de colaboração: ' + (err.message || err); colab = {}; c = await contentor(colab); }
    try { await meta.enviarFicheiro(c.uri, f, meta.token()); break; }
    catch (err) { if (tentativa >= 6) throw err; console.log('envio falhou, tentativa', tentativa); await espera(15000); }
  }
  await meta.esperarContentor(c.id);
  await espera(Date.parse(p.quando) - Date.now());
  const pub = await meta.graph('POST', `/${meta.IG}/media_publish`, { creation_id: c.id });
  p.ig = { id: pub.id, permalink: (await meta.graph('GET', `/${pub.id}`, { fields: 'permalink' })).permalink };
  const ffb = p.peca.video_fb ? ficheiro(p.peca.video_fb) : f;   // 02/12: no Facebook, a versão que acaba em «Clique no link da descrição»
  try { p.fb = await meta.reelFacebook(ffb, meta.legendaFB(legenda)); } catch (err) { p.erro_fb = String(err.message || err); }
}
async function carrossel(p) {   // leva cerca de 1,5 min a montar: começa antes
  await espera(Date.parse(p.quando) - Date.now() - 90 * 1000);
  const r = await meta.carrossel(p.peca.imagens.map(ficheiro), p.peca.legenda || '');
  p.ig = r.ig; p.fb = r.fb;
}

(async () => {
  if (process.argv[2] === 'teste') {
    const c = await meta.graph('GET', `/${meta.IG}`, { fields: 'username,media_count' });
    return console.log('ligação à Meta OK:', c.username, c.media_count, 'publicações');
  }
  const e = ler();
  // 20/12: uma falha repete-se até 3 tentativas (11 min entre elas, até 6 h depois da hora), sem ninguém a olhar.
  // Não publica a dobrar: a verificação da legenda igual nas últimas 6 h corre antes de cada tentativa.
  const repete = p => p.estado === 'falhou' && (p.tentativas || 1) < 3 && Date.now() - Date.parse(p.quando) < 6 * HORA
    && Date.now() - Date.parse(p.falhou_em || 0) > 10 * 60 * 1000;
  const prontos = Object.entries(e)
    .filter(([, p]) => p.peca && ((p.estado === 'agendado' && Date.parse(p.quando) - Date.now() <= JANELA) || repete(p)))
    .sort((a, b) => Date.parse(a[1].quando) - Date.parse(b[1].quando));
  // 01/12: uma corrida em espera publicou o C02 uma 2.ª vez (o checkout era o da hora do disparo). Agora o checkout é o
  // main mais recente e, por cima, nada sai se já houver no Instagram um post com a mesma legenda nas últimas 6 h.
  const recentes = (await meta.graph('GET', `/${meta.IG}/media`, { fields: 'id,caption,timestamp,permalink', limit: '15' })).data || [];
  for (const [item, p] of prontos) {
    const igual = recentes.find(m => (m.caption || '') === (p.peca.legenda || '') && Date.now() - Date.parse(m.timestamp) < 6 * HORA);
    if (igual) { p.estado = 'publicado'; p.publicado = igual.timestamp; p.ig = { id: igual.id, permalink: igual.permalink }; p.metricas = []; p.nota = 'já estava publicado: não saiu outra vez'; gravar(e); console.log(item, 'já publicado, ignorado'); continue; }
    try { await (p.peca.video ? reel(p) : carrossel(p)); p.estado = 'publicado'; p.publicado = new Date().toISOString(); p.metricas = []; }
    catch (err) { p.estado = 'falhou'; p.erro = String(err.message || err); p.tentativas = (p.tentativas || 0) + 1; p.falhou_em = new Date().toISOString(); }
    gravar(e);
    console.log(item, p.estado, p.ig?.permalink || p.erro || '');
  }
  for (const [item, p] of Object.entries(e)) {
    if (p.estado !== 'publicado') continue;
    // números de agora, de hora a hora nos primeiros 8 dias (página Métricas do painel)
    const semFB = p.fb && !Object.keys(p.atual?.fb || {}).length;   // carrosséis lidos antes de 01/12 sem números do Facebook
    if (p.ig && Date.now() - Date.parse(p.publicado) < 8 * 24 * HORA && (semFB || !(p.atual && Date.now() - Date.parse(p.atual.ts) < 50 * 60 * 1000))) {
      const video = !!p.peca?.video;
      p.atual = { tipo: 'agora', ts: new Date().toISOString(), ig: await meta.metricasIG(p.ig.id, video), fb: p.fb ? await meta.metricasFB(p.fb.id, video) : {} };
      gravar(e);
    }
    for (const [tipo, h] of [['48h', 48], ['7d', 168]]) {
      if (Date.now() - Date.parse(p.publicado) < h * HORA || (p.metricas || []).some(m => m.tipo === tipo)) continue;
      const video = !!p.peca?.video;
      (p.metricas ||= []).push({ tipo, ts: new Date().toISOString(), ig: p.ig ? await meta.metricasIG(p.ig.id, video) : {}, fb: p.fb ? await meta.metricasFB(p.fb.id, video) : {} });
      gravar(e);
      console.log(item, 'métricas', tipo);
    }
  }
})().catch(err => { console.error(err); process.exit(1); });
