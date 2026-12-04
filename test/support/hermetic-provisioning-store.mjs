// Hermetic canonical-store adapter for #1791 provisioning tests: a temp SQLite file,
// never a live service. Implements readOperation / commitProvisioning / readIndependent
// (same port as createWorkspaceProvisioner) plus readServicePrincipal.
import {DatabaseSync} from 'node:sqlite';

export function createHermeticProvisioningStore(file=':memory:',{fixture_custody}={}){
  const db=new DatabaseSync(file);
  db.exec(`CREATE TABLE IF NOT EXISTS ops(tenant_id TEXT,idempotency_key TEXT,digest TEXT,state TEXT,records_json TEXT,authority_ref TEXT,
    PRIMARY KEY(tenant_id,idempotency_key));
    CREATE TABLE IF NOT EXISTS service_principals(principal_id TEXT PRIMARY KEY,record_json TEXT)`);
  const store={
    async readOperation({tenant_id,idempotency_key}){
      return db.prepare('SELECT digest,state FROM ops WHERE tenant_id=? AND idempotency_key=?').all(tenant_id,idempotency_key)[0]??null;
    },
    async commitProvisioning({tenant_id,idempotency_key,digest,records,authority_ref}){
      db.exec('BEGIN IMMEDIATE');
      try{
        db.prepare('INSERT INTO ops VALUES(?,?,?,?,?,?)').run(tenant_id,idempotency_key,digest,'committed',JSON.stringify(records),authority_ref);
        if(records.ServicePrincipal)db.prepare('INSERT INTO service_principals VALUES(?,?)').run(records.ServicePrincipal.principal_id,JSON.stringify(records.ServicePrincipal));
        db.exec('COMMIT');
      }catch(e){db.exec('ROLLBACK');throw e}
    },
    async readIndependent({tenant_id,idempotency_key}){
      // File-backed: a separate read-only connection, i.e. what another process would see.
      const src=file===':memory:'?db:new DatabaseSync(file,{readOnly:true});
      try{
        const row=src.prepare('SELECT digest,state,records_json FROM ops WHERE tenant_id=? AND idempotency_key=?').all(tenant_id,idempotency_key)[0];
        return row?{tenant_id,idempotency_key,digest:row.digest,state:row.state,records:JSON.parse(row.records_json)}:null;
      }finally{if(src!==db)src.close();}
    },
    async readServicePrincipal({principal_id}){
      const row=db.prepare('SELECT record_json FROM service_principals WHERE principal_id=?').all(principal_id)[0];
      return row?JSON.parse(row.record_json):null;
    },
    close(){db.close();},
  };
  if(fixture_custody!==undefined)store.fixture_custody=fixture_custody;
  return store;
}
