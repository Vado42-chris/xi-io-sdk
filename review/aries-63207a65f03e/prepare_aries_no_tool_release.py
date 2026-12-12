#!/usr/bin/env python3
"""Prepare an installer-v1 CLI release from a validated native install receipt.

Preparation only. No apply, selector edits, rollback or service restarts.
"""
from __future__ import annotations
import argparse
import base64
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys

OLD = '4096cf5ace60-aries-ddac4b56cede'
OLD_AGENT_SHA = 'ddac4b56cedeaf44d9d9886acc2166e5a3dfdeceb0b4aa2420cb693f5895b8e7'
NEW_AGENT_SHA = '7afd85d80320d7e40d917ee4b87ff40c48d81f9a8382b49e9b29a67af2b5da42'
OLD_SELECTOR_SHA = 'bd2dc0db746017e6a30b7880877dec96c37e590d78c8da08fc161d41c0f6c80e'
SOURCE_COMMIT = '96ccdd3930ec303030b64aad913532f52b01a97c'
SOURCE_PATH = 'review/aries-63207a65f03e/xi-local-agent.no-tool-review.mjs'
NEW = '96ccdd3930ec-aries-7afd85d80320'
BASE = Path.home() / '.local/share/xi-io/cli'
STATE = Path.home() / '.local/state/xi-io/installer'
KERNEL = Path.home() / '.local/share/xi-io/installer-kernel-main'

def sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()

def must(test: bool, message: str) -> None:
    if not test: raise RuntimeError(message)

def safe_file(path: Path) -> bytes:
    must(not path.is_symlink() and path.is_file(), f'UNTRUSTED_OR_MISSING_FILE: {path}')
    return path.read_bytes()

def fetch_pinned_candidate() -> bytes:
    api = f'repos/Vado42-chris/xi-io-sdk/contents/{SOURCE_PATH}?ref={SOURCE_COMMIT}'
    proc = subprocess.run(['gh','api',api], capture_output=True, text=True, check=True, timeout=45)
    value = json.loads(proc.stdout)
    must(value.get('type') == 'file' and value.get('encoding') == 'base64', 'GITHUB_ARTIFACT_RESPONSE_INVALID')
    return base64.b64decode(''.join(value['content'].split()), validate=True)

def prepare(root: Path, candidate: bytes, receipt: dict, installed_root: Path, selected_path: Path) -> tuple[dict, Path]:
    must(sha(candidate) == NEW_AGENT_SHA and len(candidate) == 40491, 'CANDIDATE_DIGEST_OR_SIZE_MISMATCH')
    must(not root.exists(), 'STAGING_DESTINATION_EXISTS')
    entries = receipt.get('entries')
    must(isinstance(entries,list) and len(entries) == 144, 'EXPECTED_144_RECEIPT_ROWS')
    must(receipt.get('product_id') == 'xiio-native-cli' and receipt.get('version') == OLD and receipt.get('profile_id') == 'xiio-native-cli:unified-order7', 'RECEIPT_IDENTITY_MISMATCH')
    must(receipt.get('schema_version') == 'xiio-installer-receipt-v1', 'RECEIPT_SCHEMA_MISMATCH')
    first, selector = entries[:-1],entries[-1]
    must(selector.get('destination') == 'xi-io/cli/sdk.path' and selector.get('action') == 'backup_replace', 'ACTIVATION_ROW_MISMATCH')
    must(selector.get('installed_sha256') == OLD_SELECTOR_SHA and selector.get('expected_sha256') == OLD_SELECTOR_SHA, 'OLD_SELECTOR_RECEIPT_DIGEST_MISMATCH')
    must(sha(safe_file(selected_path)) == OLD_SELECTOR_SHA, 'ACTIVE_SELECTOR_DRIFT')
    must(safe_file(selected_path) == (str(installed_root)+'\n').encode('utf-8'), 'ACTIVE_SELECTOR_FORMAT_OR_TARGET_DRIFT')
    must(selector.get('installed_mode') == 0o600, 'SELECTOR_MODE_MISMATCH')
    must(stat.S_IMODE(selected_path.stat().st_mode) == 0o600, 'ACTIVE_SELECTOR_MODE_DRIFT')
    must(len({e['destination'] for e in entries}) == 144, 'DUPLICATE_RECEIPT_DESTINATIONS')
    must(all(e.get('action') == 'create' and e.get('destination_scope') == 'xdg_data' for e in first), 'PREDECESSOR_FILE_ACTION_INVALID')
    must(all(e['destination'].startswith(f'xi-io/cli/releases/{OLD}/') for e in first), 'PREDECESSOR_SCOPE_INVALID')
    agents=[e for e in first if e['destination'].endswith('/bin/xi-local-agent.mjs')]
    must(len(agents)==1 and agents[0].get('expected_sha256') == OLD_AGENT_SHA, 'OLD_AGENT_RECEIPT_MISMATCH')
    must(not (BASE / 'releases' / NEW).exists(), 'NEW_RELEASE_ALREADY_EXISTS')
    new_rows = []
    try:
        for idx, row in enumerate(first):
            suffix = row['destination'].split(f'xi-io/cli/releases/{OLD}/',1)[1]
            must(suffix and '..' not in Path(suffix).parts and not Path(suffix).is_absolute(), 'INVALID_RELATIVE_FILE')
            source = installed_root / suffix
            data = safe_file(source)
            must(sha(data) == row['expected_sha256'] == row['installed_sha256'], f'PREDECESSOR_DRIFT: {suffix}')
            mode = stat.S_IMODE(source.stat().st_mode)
            must(mode == row['installed_mode'] == row['expected_mode'], f'PREDECESSOR_MODE_DRIFT: {suffix}')
            if suffix == 'bin/xi-local-agent.mjs': data = candidate
            target = root / 'payload' / 'generation' / suffix
            target.parent.mkdir(parents=True,exist_ok=True)
            target.write_bytes(data)
            target.chmod(mode)
            new_rows.append({'source':f'generation/{suffix}', 'sha256':sha(data), 'size':len(data), 'destination_scope':'xdg_data', 'destination':f'xi-io/cli/releases/{NEW}/{suffix}', 'mode':f'{mode:04o}', 'overwrite':'fail'})
        selector_bytes = (str(BASE / 'releases' / NEW)+'\n').encode()
        must((BASE / 'releases' / NEW).is_absolute(), 'NEW_RELEASE_SELECTOR_INVALID')
        selector_file = root / 'payload' / 'selector' / 'sdk.path'
        selector_file.parent.mkdir(parents=True,exist_ok=True)
        selector_file.write_bytes(selector_bytes)
        selector_file.chmod(0o600)
        new_rows.append({'source':'selector/sdk.path', 'sha256':sha(selector_bytes), 'size':len(selector_bytes), 'destination_scope':'xdg_data', 'destination':'xi-io/cli/sdk.path', 'mode':'0600', 'overwrite':'backup_replace'})
        manifest={'schema_version':'xiio-installer-product-manifest-v1','profile_id':'xiio-native-cli:unified-order7', 'product_id':'xiio-native-cli','display_name':'XI-IO CLI Aries explicit no-tool turn repair','version':NEW,'channel':'stable','fixture':False,'payload':new_rows}
        manifest_file = root/'manifest.json'
        manifest_file.write_text(json.dumps(manifest,indent=2)+'\n')
        return manifest,manifest_file
    except Exception:
        # Partial staging is explicitly not considered a qualified payload.
        raise

def main() -> int:
    ap=argparse.ArgumentParser()
    ap.add_argument('--stage',type=Path,required=True,help='new, nonexisting staging directory outside live xi-io release tree')
    ap.add_argument('--receipt',type=Path,default=STATE/'receipts'/f'xiio-native-cli-{OLD}.receipt.json')
    ap.add_argument('--installer',type=Path,default=KERNEL)
    args=ap.parse_args()
    selected=BASE/'sdk.path'
    installed=BASE/'releases'/OLD
    must(installed.is_dir() and not installed.is_symlink(), 'ORIGINAL_RELEASE_MISSING_OR_SYMLINK')
    must(args.stage.is_absolute() and args.stage.resolve() != Path('/'), 'STAGE_ABSOLUTE_REQUIRED')
    must(BASE.resolve() not in args.stage.resolve().parents and args.stage.resolve() != BASE.resolve(), 'STAGE_MUST_BE_OUTSIDE_INSTALLED_TREE')
    receipt=json.loads(safe_file(args.receipt))
    candidate=fetch_pinned_candidate()
    manifest,manifest_file=prepare(args.stage,candidate,receipt,installed,selected)
    syntax=subprocess.run(['node','--check',str(args.stage/'payload'/'generation'/'bin'/'xi-local-agent.mjs')],capture_output=True,text=True,timeout=30)
    must(syntax.returncode == 0, 'STAGED_AGENT_SYNTAX_FAIL: '+syntax.stderr[:800])
    env=os.environ.copy()
    env['PYTHONPATH']=str(args.installer)
    for sub in ['verify-payload','plan']:
        cmd=[sys.executable,'-m','xiio_installer.cli',sub,str(manifest_file),str(args.stage/'payload')]
        completed=subprocess.run(cmd,capture_output=True,text=True,env=env,timeout=90)
        print(f'=== INSTALLER {sub} exit {completed.returncode} ===',flush=True)
        print(completed.stdout[:16000],flush=True)
        if completed.returncode:
            print(completed.stderr[:4000],file=sys.stderr)
            raise RuntimeError(f'INSTALLER_{sub.upper().replace("-","_")}_FAILED')
    print(json.dumps({'state':'STAGED_VERIFIED_AND_PLANNED_ONLY','candidate_sha256':NEW_AGENT_SHA,'predecessor_sha256':OLD_AGENT_SHA,'new_generation':NEW,'payload_rows':len(manifest['payload']),'selector_sha256':manifest['payload'][-1]['sha256'],'manifest':str(manifest_file),'old_receipt_unchanged':True,'installer_apply_performed':False},indent=2))
    return 0
if __name__ == '__main__':
    try: raise SystemExit(main())
    except Exception as error:
        print(f'BLOCKED: {error}',file=sys.stderr)
        raise SystemExit(2)
