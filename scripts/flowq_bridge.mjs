// flowq bridge: runs inside `ego-browser nodejs`. flowq.py replaces __ARGS__ with a JSON object.
// Rules: one Flow project tab only, never reload, never navigate, never open the detail page.
const A = __ARGS__;
const fs = await import('node:fs/promises');
const log = (...m) => console.log('FQLOG ' + m.join(' '));
const result = (o) => console.log('FQRESULT ' + JSON.stringify(o));
class Stop extends Error {}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const BOX = '[role=textbox], [contenteditable=true], textarea';

async function getTask() {
  const e = (await listTaskSpaces()).find((s) => s.name === A.space);
  if (!e) throw new Stop('找不到 Ego 空间 ' + A.space + '；先在 Ego 里用已登录 Flow 的浏览器资料打开一个 Flow 项目');
  if (e.ownership === 'user') return await claimTaskSpace(e.id);
  if (e.ownership === 'agentDelegatedToUser') return await takeOverTaskSpace(e.id);
  return await taskSpace(e.id);
}

// In-page network recorder (no reload). Keeps the batchexecute replies flowq needs.
const INSTALL_FQ = () => {
  if (window.__fqHooked) return 'present';
  window.__fqHooked = true;
  window.__fqNet = window.__fqNet || [];
  const KEEP = /rpcids=(YhhmEf|ogiZ0b|as29s|jwpduf)/;
  const push = (e) => { window.__fqNet.push(e); if (window.__fqNet.length > 600) window.__fqNet.splice(0, 100); };
  const rpc = (u) => (String(u).match(/rpcids=([^&]+)/) || [])[1] || '';
  const of = window.fetch;
  window.fetch = async function (input, init) {
    const u = typeof input === 'string' ? input : (input && input.url) || String(input);
    const res = await of.apply(this, arguments);
    if (KEEP.test(u)) { const e = { t: Date.now(), rpc: rpc(u) }; push(e); res.clone().text().then((b) => (e.res = b.slice(0, 400000))).catch(() => {}); }
    return res;
  };
  const oo = XMLHttpRequest.prototype.open, os = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (m, u) { this.__fq = String(u); return oo.apply(this, arguments); };
  XMLHttpRequest.prototype.send = function () {
    const x = this;
    if (x.__fq && KEEP.test(x.__fq)) { const e = { t: Date.now(), rpc: rpc(x.__fq) }; push(e);
      x.addEventListener('loadend', () => { try { e.res = String(x.responseText).slice(0, 400000); } catch (_) {} }); }
    return os.apply(this, arguments);
  };
  return 'installed';
};

// Parse recorded replies and map each prompt to its IDs / completion state.
const SCAN = ({ prompts, project }) => {
  const U = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  const parse = (res) => {
    const out = [];
    for (const line of String(res || '').split('\n')) {
      const s = line.trim(); if (!s.startsWith('[')) continue;
      let arr; try { arr = JSON.parse(s); } catch { continue; }
      for (const e of arr) if (Array.isArray(e) && e[0] === 'wrb.fr' && typeof e[2] === 'string') { try { out.push({ rpc: e[1], data: JSON.parse(e[2]) }); } catch {} }
    }
    return out;
  };
  const strings = (x, acc = []) => { if (typeof x === 'string') acc.push(x); else if (Array.isArray(x)) for (const y of x) strings(y, acc); return acc; };
  const nodes = (x, f, acc = []) => { if (Array.isArray(x)) { if (f(x)) acc.push(x); for (const y of x) nodes(y, f, acc); } return acc; };
  const info = {}; for (const p of prompts) info[p] = {};
  for (const e of window.__fqNet || []) {
    for (const { rpc, data } of parse(e.res)) {
      if (rpc === 'YhhmEf' && typeof data?.[1] === 'number') {
        const ss = strings(data); const p = prompts.find((p) => ss.includes(p)); if (p) info[p].balance = data[1];
      }
      if (rpc === 'ogiZ0b') {
        const ss = strings(data); const p = prompts.find((p) => ss.includes(p));
        if (p) { const img = ss.find((s) => /flow-content\.google\/image\//.test(s)); if (img) info[p].image = (img.match(/image\/([0-9a-f-]{36})/) || [])[1]; }
      }
      const recs = nodes(data, (a) => typeof a[0] === 'string' && U.test(a[0]) && a[1] === project && typeof a[2] === 'string' && U.test(a[2]));
      for (const r of recs) {
        const ss = strings(r); const p = prompts.find((p) => ss.includes(p)); if (!p) continue;
        const i = info[p]; i.media = i.media || r[0]; i.asset = i.asset || r[2];
        // Details live in r[5]: [[ts], prompt, ..., [status], 1, "https://…/asb/…", [], null, bytes]
        const det = Array.isArray(r[5]) ? r[5] : [];
        const status = det.find((x) => Array.isArray(x) && x.length === 1 && typeof x[0] === 'number');
        if (status) i.status = status[0];
        const url = det.find((x) => typeof x === 'string' && /\/asb\//.test(x));
        // Video records carry a status array ([6] pending, [3] done); image records have none and
        // only show up once the image exists. A thumbnail URL plus "no status or status 3" = done.
        if (url && (!status || status[0] === 3)) {
          i.done = true; i.token = (url.match(/\/asb\/([A-Za-z0-9_-]{24})/) || [])[1];
          const k = det.indexOf(url); const sz = det.slice(k + 1, k + 4).find((v) => typeof v === 'number'); if (sz) i.size = sz;
        }
      }
    }
  }
  return info;
};

const SIG = () => {
  const b = [...document.querySelectorAll('button')].map((b) => b.innerText.replace(/\s+/g, ' ').trim()).find((t) => /\bx[1-4]$/.test(t));
  return b || null;
};

async function claimPage() {
  const task = await getTask();
  const tabs = await task.tabs();
  const flow = tabs.filter((t) => /^https:\/\/flow\.google\.com\/project\/[0-9a-f-]{36}\/?$/.test(t.url.split('?')[0]));
  if (flow.length !== 1) throw new Stop(`需要恰好 1 个 Flow 项目标签页（不能停在详情页），当前 ${flow.length} 个`);
  const page = flow[0].label ? task.page(flow[0].label) : await task.adopt(flow[0].page);
  return { task, page };
}

async function cmdPrepare() {
  const { page } = await claimPage();
  const url = await page.url();
  const project = (url.match(/\/project\/([0-9a-f-]{36})/) || [])[1];
  const fq = await page.evaluate(INSTALL_FQ);
  // hualun-flow reloads the page when its own recorder is missing; install it in place instead.
  const hf = await page.evaluate(() => !!window.__hfNet);
  if (!hf && A.hfHook) await page.cdp('Runtime.evaluate', { expression: A.hfHook });
  const marker = await page.evaluate(() => (window.__fqMarker = window.__fqMarker || 'fq-' + Date.now()));
  result({ ok: true, label: page.label, project, marker, fqHook: fq, hfHook: hf ? 'present' : 'installed' });
}

async function cmdRelease() {
  const task = await getTask();
  await task.finish({ keep: A.label ? [A.label] : [] });
  result({ ok: true });
}

async function cmdRun() {
  const task = await getTask();
  const page = task.page(A.label);
  const checkMarker = async () => {
    const m = await page.evaluate(() => window.__fqMarker || null);
    if (m !== A.marker) throw new Stop('页面被刷新或跳转了（标记丢失）；已停止，不重复提交');
    if (!/\/project\/[0-9a-f-]{36}\/?$/.test((await page.url()).split('?')[0])) throw new Stop('页面不在项目主界面；已停止');
  };
  await checkMarker();
  await page.evaluate(INSTALL_FQ);
  const items = A.items;
  const save = () => fs.writeFile(A.state, JSON.stringify({ updated: Date.now(), kind: A.kind, items }, null, 2));
  const sig0 = await page.evaluate(SIG);
  if (!sig0) throw new Stop('读不到输入框参数');
  log('composer', sig0);
  const queue = items.filter((i) => !i.status || i.status === 'queued');
  const inflight = items.filter((i) => i.status === 'submitted');
  let stopSubmitting = false, lastSubmit = 0, lastBalance = null;

  async function submit(it) {
    await page.keyboard.press('Escape');
    const sig = await page.evaluate(SIG);
    if (sig !== sig0) throw new Stop(`输入框参数被改动（${sig0} → ${sig}）；已停止提交`);
    await page.click(BOX, { label: '输入提示词 ' + it.id });
    await page.keyboard.press('Meta+A');
    await page.keyboard.press('Backspace');
    await page.keyboard.insertText(it.prompt);
    await page.waitForTimeout(400);
    const typed = await page.evaluate((sel) => { const el = document.querySelector(sel); return (el?.value ?? el?.innerText ?? '').replace(/\s+/g, ' ').trim(); }, BOX);
    if (typed !== it.prompt.replace(/\s+/g, ' ').trim()) throw new Stop('提示词没有完整输入：' + it.id);
    await page.click('button[aria-label="开始生成"]', { label: '提交 ' + it.id });
    it.status = 'submitted'; it.submittedAt = Date.now(); await save();
    log('submitted', it.id);
    if (A.kind === 'video') {
      // The submit reply carries this prompt, the media/asset IDs and the new credit balance.
      for (let k = 0; k < 40; k++) {
        await page.waitForTimeout(500);
        const x = (await page.evaluate(SCAN, { prompts: [it.prompt], project: A.project }))[it.prompt];
        if (x.media && x.balance != null) {
          Object.assign(it, { media: x.media, asset: x.asset, balance: x.balance });
          if (lastBalance != null && lastBalance - x.balance !== A.credits) {
            stopSubmitting = true; log('WARN', `扣点异常：${lastBalance} → ${x.balance}，预期每个 ${A.credits}；停止继续提交`);
          }
          lastBalance = x.balance; await save(); log('ids', it.id, 'media', x.media.slice(0, 8), 'balance', x.balance);
          return;
        }
      }
      stopSubmitting = true; log('WARN', '没有收到提交回执：' + it.id + '；停止继续提交，等待已提交任务');
    }
  }

  async function markTile(token) {
    for (let a = 0; a < 4; a++) {
      const n = await page.evaluate((token) => {
        document.querySelectorAll('[data-fq-tile]').forEach((x) => x.removeAttribute('data-fq-tile'));
        const t = [...document.querySelectorAll('flow-grid-tile-container')].filter((t) =>
          [...t.querySelectorAll('img,video,source')].some((m) => [m.src, m.currentSrc, m.poster].some((s) => (s || '').includes(token))));
        if (t.length === 1) { t[0].setAttribute('data-fq-tile', '1'); t[0].scrollIntoView({ block: 'center' }); }
        return t.length;
      }, token);
      if (n === 1) return;
      if (n > 1) throw new Stop('多张卡片匹配同一个标识；不下载');
      await page.evaluate(() => { const c = document.querySelector('.virtual-scroll-container')?.parentElement; if (c) c.scrollTop = 0; });
      await page.waitForTimeout(800);
    }
    throw new Stop('网格里找不到对应卡片');
  }

  async function download(it) {
    await markTile(it.token);
    await page.hover('[data-fq-tile="1"]', { label: '悬停卡片 ' + it.id });
    await page.waitForTimeout(500);
    const ok = await page.evaluate(() => {
      const b = [...document.querySelector('[data-fq-tile="1"]').querySelectorAll('button')].find((b) => /更多/.test(b.getAttribute('aria-label') || '') || /more_vert/.test(b.innerText));
      if (b) b.setAttribute('data-fq-more', '1'); return !!b;
    });
    if (!ok) throw new Stop('卡片上没有"更多选项"按钮');
    await page.click('[data-fq-more="1"]', { label: '打开卡片菜单' });
    await page.waitForSelector('[role=menuitem]', { timeout: 8000 });
    await page.evaluate(() => { const m = [...document.querySelectorAll('[role=menuitem]')].find((m) => /下载/.test(m.innerText)); if (m) m.setAttribute('data-fq-dl', '1'); });
    await page.click('[data-fq-dl="1"]', { label: '打开下载子菜单' });
    await page.waitForTimeout(700);
    const opt = await page.evaluate((want) => {
      const ms = [...document.querySelectorAll('[role=menuitem]')].filter((m) => {
        const t = m.innerText.replace(/\s+/g, ' ').trim();
        return t.startsWith(want) && (want === '4K' || !/4K|点数/.test(t));
      });
      if (ms.length === 1) ms[0].setAttribute('data-fq-res', '1');
      const text = ms[0] ? ms[0].innerText.replace(/\s+/g, ' ') : '';
      const cost = (text.match(/消耗\s*(\d+)\s*个?点数/) || [])[1];
      return { n: ms.length, cost: cost ? Number(cost) : 0 };
    }, A.download);
    if (opt.n !== 1) throw new Stop('下载子菜单里没有唯一的 ' + A.download);
    if (A.download === '4K' && opt.cost !== A.approve4k) {
      await page.keyboard.press('Escape'); await page.keyboard.press('Escape');
      throw new Stop(`4K 菜单显示每个 ${opt.cost} 点，与批准的 ${A.approve4k} 点不一致；未下载`);
    }
    const dl = page.waitForEvent('download', { timeout: A.downloadTimeout });
    await page.click('[data-fq-res="1"]', { label: '下载 ' + A.download });
    const d = await dl;
    const name = d.suggestedFilename();
    if (it.media && !name.includes(it.media.slice(0, 8))) throw new Stop(`下载文件名 ${name} 与素材 ID ${it.media.slice(0, 8)} 不符；不保存`);
    const ext = (name.match(/\.([a-z0-9]+)$/i) || [, A.kind === 'video' ? 'mp4' : 'jpg'])[1];
    const file = `${A.out}/${it.id}.${ext}`;
    await d.saveAs(file);
    await page.keyboard.press('Escape');
    await page.mouse.move(5, 5);
    Object.assign(it, { status: 'downloaded', file, flowName: name, downloadedAt: Date.now() });
    await save();
    log('downloaded', it.id, name);
  }

  try {
    while (queue.length || inflight.length) {
      await checkMarker();
      while (!stopSubmitting && inflight.length < A.concurrency && queue.length) {
        const gap = 2500 + Math.random() * 1500 - (Date.now() - lastSubmit);
        if (gap > 0) await page.waitForTimeout(gap);
        const it = queue.shift();
        await submit(it); inflight.push(it); lastSubmit = Date.now();
      }
      const info = await page.evaluate(SCAN, { prompts: inflight.map((i) => i.prompt), project: A.project });
      for (const it of [...inflight]) {
        const x = info[it.prompt] || {};
        for (const k of ['media', 'asset', 'image', 'size', 'token']) if (x[k] && !it[k]) it[k] = x[k];
        if (x.done) {
          await download(it);
          inflight.splice(inflight.indexOf(it), 1);
        } else if (Date.now() - it.submittedAt > A.genTimeout) {
          it.status = 'timeout'; inflight.splice(inflight.indexOf(it), 1); await save();
          log('WARN', '生成超时：' + it.id + '（不重复提交）');
        }
      }
      if (stopSubmitting && queue.length) { for (const q of queue) q.status = 'skipped'; queue.length = 0; await save(); }
      await page.waitForTimeout(2000);
    }
    await checkMarker();
    result({ ok: true, items });
  } catch (e) {
    await save().catch(() => {});
    result({ ok: false, error: String(e?.message || e), items });
  }
}

try {
  if (A.cmd === 'prepare') await cmdPrepare();
  else if (A.cmd === 'run') await cmdRun();
  else if (A.cmd === 'release') await cmdRelease();
  else throw new Stop('unknown cmd ' + A.cmd);
} catch (e) {
  result({ ok: false, error: String(e?.message || e) });
}
