# Service identity and the DataForge identity-root first writer

Status: SDK export of an **unmerged** Framework contract. The SDK owns the reusable shape. Framework owns
provisioning and identity truth. Ward owns every decision. SDK main is not a live provider effect.

Decision: Framework ADR `dataforge-identity-root-first-writer-v1` (Vado42-chris/xi-io.net #1791).
Ward definitions: Vado42-chris/xi-io-ward `capabilities/service-identity-capabilities.v1.json` (separate PR).

| Export | Purpose |
| --- | --- |
| `@xi-io/sdk/identity/identity-root-first-writer` | Pure verifier of the first-writer admission a consumer must hold before writing `dataforge://root/identity`. dev/test/live profile. |
| `@xi-io/sdk/identity/service-principal-provisioning` | Provision a Framework-managed `service` principal with one Ward-issued grant per capability. Idempotent, independently read back. |
| `@xi-io/sdk/identity/identity-root-bootstrap` | One-use bootstrap ceremony authorized by an enrolled owner device (never user sign-in), and the Framework-side binding consumers bind. |
| `@xi-io/sdk/identity/service-credential-lifecycle` | Key holder (0600 file in a 0700 dir, addressed by `keyring:xiio/service/<name>/<env>`), public-key registry, rotation, revocation, recovery, tamper-evident audit. |

Hard: AUTHENTICATION != PROVISIONING != WRITE_AUTHORITY · BOOTSTRAP != USER_SIGN_IN · BOOTSTRAP != WRITE ·
CREDENTIAL_REF != SECRET · EXISTING_ROOT != REPLACEABLE · DEV/TEST != LIVE · SDK_EXPORT != LIVE_PROVISIONING.

Every Framework port (`wardAuthorize`, `verifyInstalledHostAuthority`, `canonicalStore`, `enrolledDeviceReader`,
`servicePrincipalResolver`) is injected. The SDK binds none of them and creates no identity, credential or grant.
