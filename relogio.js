// O relógio da publicação (20/12/2026). Corre no GitHub Actions (.github/workflows/publicar.yml).
// O agendador do GitHub atrasa horas os crons; por isso cada corrida fica de vigia até ~5 h: corre o nuvem.js de hora a
// hora (atrasados, falhas a repetir, métricas) e 12 min antes de cada publicação (o nuvem.js publica à hora exata). No fim
// lança a corrida seguinte (workflow_dispatch com o GITHUB_TOKEN cria corrida nova). Repositório público: minutos grátis.
// Os crons do workflow ficam de reserva: se a cadeia partir, o primeiro que disparar volta a pô-la a andar.
const { execSync } = require('child_process');
const fs = require('fs'), path = require('path');
const ESTADO = path.join(__dirname, 'maquina', 'publicacoes.json');
const MIN = 60 * 1000, INICIO = Date.now();
const LIMITE = (Number(process.env.LIMITE_MIN) || 280) * MIN;   // ~4h40 de vigia (o job tem 355 min)
const sh = c => execSync(c, { cwd: __dirname, stdio: 'inherit' });
const dorme = ms => new Promise(r => setTimeout(r, Math.max(0, ms)));

const desfaz = () => { try { execSync('git rebase --abort', { cwd: __dirname, stdio: 'ignore' }) } catch { } };
function puxar() { try { sh('git pull -q --rebase') } catch (e) { desfaz(); console.log('pull falhou:', e.message) } }
function gravarEstado() {
  sh('git add maquina/publicacoes.json');
  try { execSync('git diff --cached --quiet', { cwd: __dirname }); return } catch { }
  sh('git commit -q -m "estado das publicações"');
  for (let i = 1; i <= 4; i++) { try { sh('git pull -q --rebase && git push -q'); return } catch { desfaz(); console.log('push falhou, tentativa', i); execSync('sleep 5') } }
}
function proxima() {   // a próxima hora em que há trabalho: uma publicação agendada ou uma falha ainda a repetir
  const e = JSON.parse(fs.readFileSync(ESTADO, 'utf8'));
  const t = Object.values(e).filter(p => p.peca && (p.estado === 'agendado' || (p.estado === 'falhou' && (p.tentativas || 1) < 3)))
    .map(p => p.estado === 'falhou' ? Date.parse(p.falhou_em || 0) + 11 * MIN : Date.parse(p.quando));
  return t.length ? Math.min(...t) : Infinity;
}
function seguinte() {   // 3 tentativas; se falharem todas, o passo «if: failure()» tenta outra vez 10 min depois
  for (let i = 1; i <= 3; i++) {
    try { sh(`gh workflow run publicar.yml --ref main --repo ${process.env.REPO}`); console.log('corrida seguinte lançada'); return }
    catch (e) { console.log('não lancei a seguinte, tentativa', i, e.message); execSync('sleep 30') }
  }
  process.exitCode = 1;
}

(async () => {
  for (;;) {
    puxar();
    try { sh('node nuvem.js') } catch (e) { console.log('nuvem.js falhou:', e.message) }
    gravarEstado();
    const passou = Date.now() - INICIO, prox = proxima();
    // perto do fim só fica se houver uma publicação nos próximos 20 min (para não a apanhar na troca de corrida)
    if (passou > LIMITE && !(prox - Date.now() < 20 * MIN)) break;
    const espera = Math.max(MIN, Math.min(prox - 12 * MIN - Date.now(), 50 * MIN, LIMITE + 20 * MIN - passou));
    console.log(new Date().toISOString(), '· próxima:', isFinite(prox) ? new Date(prox).toISOString() : 'nenhuma', '· durmo', Math.round(espera / MIN), 'min');
    await dorme(espera);
  }
  seguinte();
})().catch(e => { console.error(e); seguinte(); process.exitCode = 1 });
