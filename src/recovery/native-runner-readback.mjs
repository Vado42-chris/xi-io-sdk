import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { homedir, hostname } from 'node:os';
import path from 'node:path';

const surfaces=[
  {role:'sdk-local-agent',units:['xiio-local-agent.service','xiio-sdk-local-agent.service'],endpoint:'http://127.0.0.1:3109/v1/status'},
  {role:'hex-installer',units:['xi-io-hex-rc.service'],endpoint:'http://127.0.0.1:8798/health'},
];

function readManagerState(unit, exec) {
  const result=exec('systemctl',['--user','show','--property=LoadState,ActiveState',unit],{
    encoding:'utf8',timeout:1500,
  });
  if (result.error?.code==='EPERM' || result.error?.code==='EACCES'
      || /operation not permitted|permission denied|access denied/i.test(result.stderr || '')) {
    return 'ACCESS_DENIED';
  }
  if (result.error) return 'UNAVAILABLE';
  const output=String(result.stdout || '');
  const loadState=output.match(/^LoadState=(.+)$/m)?.[1];
  const activeState=output.match(/^ActiveState=(.+)$/m)?.[1];
  if (loadState==='not-found') return 'SERVICE_MISSING';
  if (result.status!==0) return 'UNAVAILABLE';
  if (loadState==='loaded' && ['inactive','failed'].includes(activeState)) return 'SERVICE_STOPPED';
  if (loadState==='loaded' && activeState==='active') return 'MANAGER_REPORTS_ACTIVE';
  return 'UNKNOWN';
}

export function readAssignmentDiscovery({ env=process.env, home=homedir() }={}) {
  const stateRoot=path.join(env.XDG_STATE_HOME || path.join(home,'.local','state'),'xi-io');
  const dataRoot=env.XDG_DATA_HOME || path.join(home,'.local','share');
  const override=env.XIIO_WORKER_ASSIGNMENT_RUNTIME_DIR;
  const directory=override || path.join(stateRoot,'switchboard','assignments');
  const bindingFile=path.join(stateRoot,'installer','dependencies','framework-runtime.binding.json');

  let reader_state='UNBOUND';
  try {
    const receipt=JSON.parse(readFileSync(bindingFile,'utf8'));
    const entry=receipt.runtime_exports?.current_assignment_module;
    if (receipt.state==='BOUND' && entry?.destination_scope==='xdg_data'
      && typeof entry.destination==='string' && /^[a-f0-9]{64}$/.test(entry.sha256 || '')) {
      const target=path.resolve(dataRoot,entry.destination);
      if (target.startsWith(path.resolve(dataRoot)+path.sep)) {
        const observed=createHash('sha256').update(readFileSync(target)).digest('hex');
        reader_state=observed===entry.sha256?'DIGEST_MATCH':'DIGEST_MISMATCH';
      }
    }
  } catch (error) {
    if (error.code!=='ENOENT') reader_state='UNREADABLE';
  }

  let directory_state='VISIBLE';
  let candidate_entries=null;
  try {
    if (!path.isAbsolute(directory) || !statSync(directory).isDirectory()) {
      directory_state='INVALID';
    } else {
      candidate_entries=readdirSync(directory,{withFileTypes:true})
        .filter(entry=>entry.isFile() && /^[a-f0-9]{32}\.json$/.test(entry.name)).length;
    }
  } catch (error) {
    directory_state=error.code==='ENOENT'?'MISSING':
      ['EACCES','EPERM'].includes(error.code)?'ACCESS_DENIED':'UNAVAILABLE';
  }

  return {
    reader_state,
    directory_source:override?'EXPLICIT':'DEFAULT',
    directory_state,
    candidate_entries,
    current_assignment_verified:false,
    effect_authority:false,
  };
}

export function readNativeRunnerSurfaces({
  unitDir=path.join(process.env.XDG_CONFIG_HOME || path.join(homedir(),'.config'),'systemd','user'),
  exists=existsSync,
  exec=spawnSync,
  host=hostname(),
}={}) {
  return {
    host,
    assignment_discovery:readAssignmentDiscovery(),
    native_services:surfaces.map(({role,units,endpoint})=>{
      const installed=units.filter(unit=>exists(path.join(unitDir,unit)));
      return {
        role,
        candidate_unit_files:installed.map(unit=>path.join(unitDir,unit)),
        endpoint,
        unit_observations:(installed.length ? installed : units).map(unit=>({
          unit,manager_state:readManagerState(unit,exec),
        })),
        running_verified:false,
        effect_authority:false,
      };
    }),
    provider_effect:false,
    authority_granted:false,
  };
}
