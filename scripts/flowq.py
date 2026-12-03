#!/usr/bin/env python3
"""flowq: Google Flow batch generation in ONE Ego tab.

- Uses the single Flow project tab in an Ego space (default `hualun-flow`). Never reloads,
  never navigates, never opens the detail page, never opens another tab.
- Submits up to --concurrency (default 3) prompts at once; maps results by the submit /
  completion replies (prompt text -> IDs), not by card titles.
- Videos are generated at 720p by default. Downloads from the card menu: ⋮ 更多选项 -> 下载 ->
  720p (default) / 1080p / 4K for video, 1K (default) / 2K / 4K for images. 1080p/2K/4K only
  when the user asks; 4K also needs --approve-4k-credits matching the credits shown in the menu.
- Reuses hualun-flow only for `configure` (set model/aspect/...) and `quote` (credit check).
"""
import argparse, json, os, re, shutil, subprocess, sys, time
from pathlib import Path

HERE = Path(__file__).resolve().parent
BRIDGE = HERE / 'flowq_bridge.mjs'
HUALUN = Path(os.environ.get('HUALUN_FLOW_HOME', Path.home() / '.local/share/hualun-hajimi-flow'))
SPACE = os.environ.get('FLOWQ_SPACE', 'hualun-flow')          # Ego TaskSpace that holds the Flow tab
STATE_DIR = os.environ.get('FLOWQ_HUALUN_STATE', '/tmp/flowq_hualun_state')  # hualun-flow queue dir
EGO = shutil.which('ego-browser') or str(Path.home() / '.local/bin/ego-browser')


def bridge(args, stream=False):
    src = BRIDGE.read_text().replace('__ARGS__', json.dumps(args, ensure_ascii=False))
    p = subprocess.Popen([EGO, 'nodejs'], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                         stderr=subprocess.STDOUT, text=True)
    p.stdin.write(src); p.stdin.close()
    res, tail = None, []
    for line in p.stdout:
        line = line.rstrip('\n')
        if line.startswith('FQRESULT '):
            res = json.loads(line[9:])
        elif line.startswith('FQLOG '):
            if stream: print('  ·', line[6:], flush=True)
        elif 'ego-browser:notice' not in line:
            tail.append(line)
    p.wait()
    if res is None:
        sys.exit('bridge failed:\n' + '\n'.join(tail[-40:]))
    return res


def hualun(*a):
    env = dict(os.environ, HUALUN_FLOW_SPACE=SPACE, HUALUN_FLOW_STATE=STATE_DIR)
    p = subprocess.run([str(HUALUN / 'hualun-flow'), *a], text=True, capture_output=True, env=env, cwd=HUALUN)
    text = '\n'.join(l for l in p.stdout.splitlines() if '新版本' not in l)
    i = text.rfind('\n{')
    blob = text[i + 1:] if i >= 0 else text[text.find('{'):]
    try:
        data = json.loads(blob)
    except Exception:
        sys.exit(f'hualun-flow {a[0]} failed:\n{text[-1500:]}\n{p.stderr[-1500:]}')
    if p.returncode != 0 or data.get('status') == 'blocked':
        sys.exit(f'hualun-flow {a[0]} blocked: {data.get("reason") or data}')
    return data


def hf_hook_source():
    src = (HUALUN / 'ego-bridge.mjs').read_text()
    m = re.search(r'const HOOK = `(.*?)`;', src, re.S)
    return m.group(1) if m else None


def load_items(path, kind):
    p = Path(path)
    if p.suffix == '.json':
        raw = json.loads(p.read_text())
        items = [{'id': str(x['id']), 'prompt': x['prompt'].strip()} for x in raw]
    else:
        lines = [l.strip() for l in p.read_text().splitlines() if l.strip() and not l.startswith('#')]
        items = [{'id': f'{kind}-{i + 1:02d}', 'prompt': l} for i, l in enumerate(lines)]
    prompts = [i['prompt'] for i in items]
    if len(set(prompts)) != len(prompts):
        sys.exit('同一批次里提示词不能重复（结果按提示词对应）')
    if len({i['id'] for i in items}) != len(items):
        sys.exit('id 不能重复')
    return items


def probe(path):
    p = subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'format=duration,size:stream=codec_type,codec_name,width,height',
                        '-of', 'json', path], text=True, capture_output=True)
    if p.returncode != 0:
        return {'ok': False, 'error': p.stderr.strip()[:200]}
    j = json.loads(p.stdout)
    v = next((s for s in j.get('streams', []) if s.get('codec_type') == 'video'), {})
    return {'ok': True, 'codec': v.get('codec_name'), 'width': v.get('width'), 'height': v.get('height'),
            'duration': j.get('format', {}).get('duration'), 'bytes': int(j.get('format', {}).get('size', 0))}


def cmd_run(a):
    kind = a.kind
    download = (a.download or ('720p' if kind == 'video' else '1K')).replace('k', 'K')
    if download == '4K' and a.approve_4k_credits is None:
        sys.exit('4K 只在用户明确要求时使用：需要加 --approve-4k-credits <每个点数>（视频 4K 目前每个 50 点）')
    if kind == 'video' and not a.resolution:
        a.resolution = '720'   # 默认按 720p 生成；1080p/4K 只在下载时按需高清重塑
    out = Path(a.out or Path.cwd() / 'out' / 'flow' / time.strftime('%Y%m%d-%H%M%S')).resolve()
    out.mkdir(parents=True, exist_ok=True)
    state = out / 'flowq_state.json'
    if state.exists() and a.resume:
        items = json.loads(state.read_text())['items']
    else:
        items = load_items(a.jobs, kind)

    prep = bridge({'cmd': 'prepare', 'space': SPACE, 'hfHook': hf_hook_source()})
    if not prep.get('ok'):
        sys.exit('prepare: ' + prep.get('error', ''))
    label, project, marker = prep['label'], prep['project'], prep['marker']
    print(f'tab {label} · project {project[:8]} · recorder {prep["fqHook"]}/{prep["hfHook"]}')
    try:
        if not a.skip_configure:
            cfg = ['configure', '--tab', label, '--kind', kind]
            for flag, val in (('--model', a.model), ('--aspect', a.aspect), ('--resolution', a.resolution),
                              ('--duration', a.duration), ('--count', '1')):
                if val: cfg += [flag, str(val)]
            hualun(*cfg)
        q = hualun('quote', '--tab', label)
        if not any(('视频' if kind == 'video' else '图片') in s for s in q.get('selected', [])):
            sys.exit(f'输入框当前不是{kind}：{q.get("selected")}')
        if not any(s.strip() == 'x1' for s in q.get('selected', [])):
            sys.exit('flowq 要求每次只生成 1 个（x1），当前：' + str(q.get('selected')))
        credits = int(q.get('credits', -1))
        pending = [i for i in items if i.get('status') in (None, 'queued')]
        total = credits * len(pending)
        print(f'quote: {q.get("model")} {q.get("selected")} · {credits} 点/个 · 本批 {len(pending)} 个 = {total} 点')
        if credits != a.approve_credits:
            sys.exit(f'报价 {credits} 点/个 与 --approve-credits {a.approve_credits} 不一致；未提交')
        res = bridge({'cmd': 'run', 'space': SPACE, 'label': label, 'marker': marker, 'project': project,
                      'kind': kind, 'items': items, 'concurrency': a.concurrency, 'credits': credits,
                      'download': download, 'approve4k': a.approve_4k_credits, 'out': str(out), 'state': str(state),
                      'downloadTimeout': {'720p': 90, '1K': 90, '1080p': 360, '2K': 360}.get(download, 600) * 1000,
                      'genTimeout': a.gen_timeout * 1000}, stream=True)
    finally:
        bridge({'cmd': 'release', 'space': SPACE, 'label': label})

    items = res.get('items') or items
    for it in items:
        if it.get('file') and Path(it['file']).is_file():
            it['probe'] = probe(it['file'])
            if download in ('720p',) and it.get('size') and it['probe'].get('bytes') != it['size']:
                it['probe']['size_mismatch'] = f'server {it["size"]} vs file {it["probe"].get("bytes")}'
    state.write_text(json.dumps({'updated': time.time(), 'kind': kind, 'items': items}, ensure_ascii=False, indent=2))
    print(json.dumps({'ok': res.get('ok'), 'error': res.get('error'), 'out': str(out),
                      'items': [{k: it.get(k) for k in ('id', 'status', 'file', 'media', 'probe')} for it in items]},
                     ensure_ascii=False, indent=2))
    if not res.get('ok'):
        sys.exit(1)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest='cmd', required=True)
    r = sub.add_parser('run', help='submit a batch in the single Flow tab and download results')
    r.add_argument('--kind', choices=['image', 'video'], required=True)
    r.add_argument('--jobs', help='prompts: .txt (one per line) or .json [{"id","prompt"}]')
    r.add_argument('--out', help='output dir (default ./out/flow/<timestamp>)')
    r.add_argument('--concurrency', type=int, default=3)
    r.add_argument('--approve-credits', type=int, required=True, help='expected credits per item (image usually 0)')
    r.add_argument('--download', help='video: 720p (default) | 1080p | 4K; image: 1K (default) | 2K | 4K. 1080p/2K/4K only when the user asks')
    r.add_argument('--approve-4k-credits', type=int, help='required for --download 4K: credits per item shown in the menu (video 4K = 50)')
    r.add_argument('--model'); r.add_argument('--aspect'); r.add_argument('--resolution'); r.add_argument('--duration')
    r.add_argument('--skip-configure', action='store_true', help='keep current composer settings (still quoted)')
    r.add_argument('--gen-timeout', type=int, default=600, help='seconds before an item is marked timeout')
    r.add_argument('--resume', action='store_true', help='continue from <out>/flowq_state.json')
    a = ap.parse_args()
    if a.cmd == 'run':
        if not a.jobs and not a.resume:
            ap.error('--jobs is required')
        if a.concurrency < 1 or a.concurrency > 3:
            ap.error('--concurrency must be 1..3')
        cmd_run(a)


if __name__ == '__main__':
    main()
