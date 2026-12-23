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

OLD = '30a757cf0561-aries-63207a65f03e'
OLD_AGENT_SHA = '8c64eae477db7c046a790aa3e72d1278ce43b07e6436bb9b4efb8f9f58da86d5'
NEW_AGENT_SHA = 'ddac4b56cedeaf44d9d9886acc2166e5a3dfdeceb0b4aa2420cb693f5895b8e7'
OLD_SELECTOR_SHA = '3a21238f6af601e496a3f9be0b95498542ea14b05787ba2de6009c285949b7ad'
SOURCE_COMMIT = '4096cf5ace601ff3fd2741100cd55ba3084ed4d0'
SOURCE_PATH = 'review/aries-63207a65f03e/xi-local-agent.aries-display-review.mjs'
NEW = '4096cf5ace60-aries-ddac4b56cede'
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
    must(sha(candidate) == NEW_AGENT_SHA and len(candidate) == 39368, 'CANDIDATE_DIGEST_OR_SIZE_MISMATCH')
    must(not root.exists(), 'STAGING_DESTINATION_EXISTS')
    entries = receipt.get('entries')
    must(isinstance(entries,list) and len(entries) == 144, 'EXPECTED_144_RECEIPT_ROWS')
    must(receipt.get('product_id') == 'xiio-native-cli' and receipt.get('version') == OLD, 'RECEIPT_IDENTITY_MISMATCH')
    must(receipt.get('schema_version') == 'xiio-installer-receipt-v1', 'RECEIPT_SCHEMA_MISMATCH')
    first, selector = entries[:-1],entries[-1]
    must(selector.get('destination') == 'xi-io/cli/sdk.path' and selector.get('action') == 'backup_replace', 'ACTIVATION_ROW_MISMATCH')
    must(selector.get('installed_sha256') == OLD_SELECTOR_SHA and selector.get('expected_sha256') == OLD_SELECTOR_SHA, 'OLD_SELECTOR_RECEIPT_DIGEST_MISMATCH')
    must(sha(safe_file(selected_path)) == OLD_SELECTOR_SHA, 'ACTIVE_SELECTOR_DRIFT')
    must(safe_file(selected_path) == (str(installed_root)+'\n').encode('utf-8'), 'ACTIVE_SELECTOR_FORMAT_OR_TARGET_DRIFT')
    must(selector.get('installed_mode') == 0o600, 'SELECTOR_MODE_MISMATCH')
    must(len({e['destination'] for e in entries}) == 144, 'DUPLICATE_RECEIPT_DESTINATIONS')
    must(all(e.get('action') == 'create' and e.get('destination_scope') == 'xdg_data' for e in first), 'PREDECESSOR_FILE_ACTION_INVALID')
    must(all(e['destination'].startswith(f'xi-io/cli/releases/{OLD}/') for e in first), 'PREDECESSOR_SCOPE_INVALID')
    must(next(e for e in first if e['destination'].endswith('/bin/xi-local-agent.mjs')).get('expected_sha256') == OLD_AGENT_SHA, 'OLD_AGENT_RECEIPT_MISMATCH')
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
        manifest={'schema_version':'xiio-installer-product-manifest-v1','profile_id':'xiio-native-cli:unified-order7', 'product_id':'xiio-native-cli','display_name':'XI-IO CLI Aries renderer and receipt repair','version':NEW,'channel':'stable','fixture':False,'payload':new_rows}
        manifest_file = root/'manifest.json'
        manifest_file.write_text(json.dumps(manifest,indent=2)+'\n')
        return manifest,manifest_file
    except Exception:
        # Partial staging is explicitly not considered a qualified payload.
        raise


# Current whole-SDK receiving candidate. The historical one-file donor above is
# deliberately unchanged: its target-specific selector is not source custody.
# A Publisher release lock authenticates generation and the actual Installer
# binding. No selector, service start, or provider authority is created here.
def prepare_whole_sdk_source(root: Path, repository: Path, generation: str, *, test_fixture: bool=False, target_platform: str|None=None) -> tuple[dict, dict]:
    # Construction selects the artifact's target, not an installation authority.
    # Leave the fixture bit independent; no Windows SDK is activated here.
    target_platform = target_platform or sys.platform
    must(sys.platform in {'linux','win32'} and target_platform in {'linux','win32'}, 'WHOLE_SDK_TARGET_PLATFORM_UNQUALIFIED')
    windows_target = target_platform == 'win32'
    windows_names = set()
    must(re.fullmatch(r'[0-9a-f]{40}', generation) is not None, 'SDK_EXACT_ACCEPTED_GENERATION_REQUIRED')
    must(root.is_absolute() and root.resolve() == root and not root.exists(), 'SDK_STAGE_NEW_ABSOLUTE_REQUIRED')
    must(root != Path('/') and BASE.resolve() not in root.parents and root != BASE.resolve(), 'STAGE_MUST_BE_OUTSIDE_INSTALLED_TREE')
    repository = repository.resolve(strict=True)
    must(repository != root and repository not in root.parents, 'SOURCE_AND_STAGE_MUST_BE_SEPARATE')
    def git(*args: str) -> bytes:
        result=subprocess.run(['git','-C',str(repository),*args],capture_output=True,check=True,timeout=30)
        return result.stdout
    must(git('rev-parse','--verify',generation+'^{commit}').decode().strip() == generation, 'SDK_COMMIT_NOT_FOUND')
    tree=git('rev-parse',generation+'^{tree}').decode().strip()
    inventory=git('ls-tree','-r','-z',generation,'--','bin','src','package.json').split(b'\0')
    rows=[]; exports={}; seen=set(); total=0
    names={'bin/xi.mjs':'sdk_cli_module','bin/xi-local-agent.mjs':'local_agent_entrypoint_module',
           'src/install/local-agent-service.mjs':'local_agent_service_module','package.json':'sdk_package_manifest'}
    for item in inventory:
        if not item: continue
        metadata,raw=item.split(b'\t',1); mode,kind,blob=metadata.decode('ascii').split(); relative=raw.decode('utf-8')
        parts=Path(relative).parts
        must(kind=='blob' and mode in {'100644','100755'} and not Path(relative).is_absolute() and '..' not in parts, 'SDK_RUNTIME_TREE_UNSAFE')
        must(relative=='package.json' or parts[0] in {'bin','src'}, 'SDK_RUNTIME_PATH_UNEXPECTED')
        must(relative not in seen and not '\\' in relative and not '\n' in relative and not '\r' in relative, 'SDK_RUNTIME_PATH_DUPLICATE_OR_UNSAFE')
        if windows_target:
            windows_key=relative.casefold()
            must(windows_key not in windows_names, 'SDK_WINDOWS_CASE_COLLISION')
            for part in relative.split('/'):
                must(part and part not in {'.','..'} and not part.endswith(('.', ' ')) and
                     not re.search(r'[<>:"|?*\x00-\x1f]',part) and
                     not re.fullmatch(r'(?i)(CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³]|CONIN\$|CONOUT\$)',part.split('.')[0]),
                     'SDK_WINDOWS_DESTINATION_NAME_UNSAFE')
            windows_names.add(windows_key)
        seen.add(relative)
        data=git('cat-file','blob',blob)
        must(hashlib.sha1(('blob %d\0'%len(data)).encode()+data).hexdigest()==blob, 'SDK_RUNTIME_BLOB_MISMATCH')
        total+=len(data); must(total<=64*1024*1024 and len(seen)<=4096, 'SDK_RUNTIME_PAYLOAD_BOUNDS')
        if relative=='package.json': must(json.loads(data).get('name')=='@xi-io/sdk', 'SDK_PACKAGE_IDENTITY_MISMATCH')
        destination=f'xi-io/cli/releases/{generation}/{relative}'
        payload_mode=mode[-4:]
        if windows_target:
            if mode=='100755': must(relative.startswith('bin/') and relative.endswith('.mjs'), 'SDK_WINDOWS_NATIVE_EXECUTABLE_UNQUALIFIED')
            payload_mode='0644'  # Node module content, not a Windows native executable.
        rows.append((relative,data,{'source':f'generation/{relative}','sha256':sha(data),'size':len(data),
                     'destination_scope':'xdg_data','destination':destination,'mode':payload_mode,'overwrite':'fail'}))
        field=names.get(relative,'sdk_file_'+str(len(rows)-1))
        must(field not in exports,'SDK_EXPORT_DUPLICATE')
        exports[field]={'destination_scope':'xdg_data','destination':destination}
    must(len(rows)>0 and set(names).issubset(seen),'SDK_RUNTIME_CLOSURE_INCOMPLETE')
    # Do not claim a host-specific current selector or receipt without its owner.
    root.mkdir(mode=0o700)
    for relative,data,row in rows:
        target=root/'payload'/row['source']; target.parent.mkdir(parents=True,exist_ok=True,mode=0o700)
        with target.open('xb') as handle: handle.write(data)
        target.chmod(int(row['mode'],8))
    manifest={'schema_version':'xiio-installer-product-manifest-v1','profile_id':'xiio-native-cli:whole-sdk-receiving-fixture' if test_fixture else 'xiio-native-cli:unified-order7',
              'product_id':'xiio-native-cli','display_name':'XI-IO SDK local-agent runtime','version':generation,
              'channel':'fixture' if test_fixture else 'stable','fixture':test_fixture,'payload':[row for _,_,row in rows]}
    descriptor={'schema':'xiio.installer-dependency-descriptor/v1','product_id':manifest['product_id'],
                'dependency_id':'xiio-local-agent','owner_repo':'Vado42-chris/xi-io-sdk','accepted_generation':generation,
                'runtime_exports':exports}
    for filename,value in [('manifest.json',manifest),('dependency-descriptor.json',descriptor)]:
        with (root/filename).open('x',encoding='utf-8',newline='\n') as handle: json.dump(value,handle,indent=2);handle.write('\n')
    print(json.dumps({'state':'STAGED_SOURCE_ONLY','source_generation':generation,'source_tree':tree,'target_platform':target_platform,'payload_rows':len(rows),
                      'payload_bytes':total,'runtime_exports':len(exports),'manifest':str(root/'manifest.json'),
                      'descriptor':str(root/'dependency-descriptor.json'),'selector_materialized':False,
                      'installer_apply_performed':False,'provider_effect':False,'effect_authority':False}))
    return manifest,descriptor

def whole_sdk_main() -> int:
    ap=argparse.ArgumentParser(description='Prepare existing SDK local-agent source package only; no selector or service activation')
    ap.add_argument('--whole-sdk-source',action='store_true',required=True)
    ap.add_argument('--source-repo',type=Path,required=True)
    ap.add_argument('--accepted-generation',required=True)
    ap.add_argument('--stage',type=Path,required=True)
    ap.add_argument('--test-fixture',action='store_true',help='label a disposable test custody package; not a publication')
    ap.add_argument('--target-platform',choices=('linux','win32'),help='explicit artifact target; defaults to build host')
    args=ap.parse_args()
    prepare_whole_sdk_source(args.stage,args.source_repo,args.accepted_generation,test_fixture=args.test_fixture,target_platform=args.target_platform)
    return 0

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
    must(not str(args.stage).startswith(str(BASE)), 'STAGE_MUST_BE_OUTSIDE_INSTALLED_TREE')
    receipt=json.loads(safe_file(args.receipt))
    candidate=fetch_pinned_candidate()
    manifest,manifest_file=prepare(args.stage,candidate,receipt,installed,selected)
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
    try: raise SystemExit(whole_sdk_main() if '--whole-sdk-source' in sys.argv[1:] else main())
    except Exception as error:
        print(f'BLOCKED: {error}',file=sys.stderr)
        raise SystemExit(2)
