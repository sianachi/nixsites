"""Builds <workspace>/index.html: every judged view's before and after, with its judgement embedded
so the page works from file://. The workspace defaults to .local/enrich in the repo.
Run again whenever a view folder changes: python3 dev-skills/nix-enrich/compare/build_compare.py [workspace]"""
import json, pathlib, shutil, sys
here = pathlib.Path(__file__).parent
root = pathlib.Path(sys.argv[1]) if len(sys.argv) > 1 else here.parents[2] / '.local' / 'enrich'
(root / 'views').mkdir(parents=True, exist_ok=True)
shutil.copytree(here / 'shared', root / 'shared', dirs_exist_ok=True)
ORDER = ['list', 'board', 'calendar', 'timeline', 'gallery', 'sheet', 'form', 'interactive-form', 'query', 'chart',
         'checklist', 'matrix', 'outline', 'properties', 'chat', 'custom', 'graph', 'habit-tracker', 'drive']
views, skipped = [], []
for name in ORDER + sorted(p.name for p in (root / 'views').iterdir() if p.is_dir() and p.name not in ORDER):
    folder = root / 'views' / name
    need = [folder / 'judgement.json', folder / 'before.html', folder / 'after.html']
    if not all(p.exists() for p in need):
        skipped.append(name); continue
    try:
        j = json.loads(need[0].read_text())
    except json.JSONDecodeError as e:
        skipped.append(f'{name} (bad JSON: {e})'); continue
    j['dir'] = name; j.setdefault('title', name)
    views.append(j)
data = json.dumps(views).replace('</', '<\\/')
(root / 'index.html').write_text((here / 'compare_template.html').read_text().replace('/*__DATA__*/[]', data))
print(f'{len(views)} views built into {root / "index.html"}; skipped: {skipped or "none"}')
