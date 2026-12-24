"""Fetch the exact Nicotine revision for this product and invoke its local builder."""
import os
from pathlib import Path
import re
import subprocess
import sys

root = Path(__file__).resolve().parent
revision = (root / 'nicotine.lock').read_text().strip()
if not re.fullmatch('[0-9a-f]{40}', revision):
    raise ValueError('Expected a full Nicotine commit ID')
sdk = root / '.cache' / 'sdk' / revision
if not (sdk / '.git').is_dir():
    sdk.mkdir(parents=True, exist_ok=True)
    subprocess.run(['git', 'init', '-q'], cwd=sdk, check=True)
if subprocess.call(['git', 'cat-file', '-e', revision + '^{commit}'], cwd=sdk, stderr=subprocess.DEVNULL):
    remote = os.environ.get('NICOTINE_REPOSITORY', 'https://github.com/timkay/nicotine.git')
    subprocess.run(['git', 'fetch', '--depth=1', remote, revision], cwd=sdk, check=True)
subprocess.run(['git', 'checkout', '-q', revision, '--', 'tools/product_build.py'], cwd=sdk, check=True)
sys.exit(subprocess.call([sys.executable, sdk / 'tools/product_build.py', *sys.argv[1:]], cwd=root))
