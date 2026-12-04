import test from 'node:test';
import assert from 'node:assert/strict';

// Public contract: consumers (Framework, BINS DataForge custody) import service identity through the package name.
// Falsifier: removing any exports entry from package.json makes the matching import throw ERR_PACKAGE_PATH_NOT_EXPORTED.

const EXPORTS={
  '@xi-io/sdk/identity/identity-root-first-writer':{
    strings:['IDENTITY_ROOT_FIRST_WRITER_SCHEMA','IDENTITY_ROOT_FIRST_WRITER_DECISION_REF','DATAFORGE_IDENTITY_ROOT_REF'],
    functions:['verifyIdentityRootFirstWriterAdmission','admitIdentityRootFirstWriter']},
  '@xi-io/sdk/identity/service-principal-provisioning':{
    strings:['SERVICE_PRINCIPAL_SCHEMA','SERVICE_PRINCIPAL_PROVISION_CAPABILITY'],
    functions:['createServicePrincipalProvisioner','createServicePrincipalResolver','dataforgeIdentityRootWriterRequest']},
  '@xi-io/sdk/identity/identity-root-bootstrap':{
    strings:['BOOTSTRAP_PROCEDURE_ID'],
    functions:['createIdentityRootBootstrapProcedure','createEnrolledDeviceOwnerAuthorizationVerifier','createIdentityRootFirstWriterBinding','bootstrapIdempotencyKey']},
  '@xi-io/sdk/identity/service-credential-lifecycle':{
    strings:['SERVICE_CREDENTIAL_SCHEMA'],
    functions:['createServiceCredentialHolder','createServiceCredentialRegistry','serviceCredentialRef','deviceKeyFingerprint']},
};
for(const [name,spec] of Object.entries(EXPORTS)){
  test(`${name} is a public export with its contract names`,async()=>{
    const m=await import(name);
    for(const s of spec.strings)assert.equal(typeof m[s],'string',`${s} must be a string`);
    for(const f of spec.functions)assert.equal(typeof m[f],'function',`${f} must be a function`);
  });
}
test('the seven Ward capabilities named by the SDK match the Ward definition set',async()=>{
  const {IDENTITY_ROOT_CAPABILITIES}=await import('@xi-io/sdk/identity/identity-root-first-writer');
  const {SERVICE_PRINCIPAL_PROVISION_CAPABILITY}=await import('@xi-io/sdk/identity/service-principal-provisioning');
  const {SERVICE_CREDENTIAL_CAPABILITIES}=await import('@xi-io/sdk/identity/service-credential-lifecycle');
  assert.deepEqual([SERVICE_PRINCIPAL_PROVISION_CAPABILITY,...Object.values(SERVICE_CREDENTIAL_CAPABILITIES),...Object.values(IDENTITY_ROOT_CAPABILITIES)].sort(),[
    'dataforge.identity_root.bootstrap','dataforge.identity_root.write',
    'framework.service_credential.issue','framework.service_credential.recover','framework.service_credential.revoke','framework.service_credential.rotate',
    'framework.service_principal.provision']);
});
