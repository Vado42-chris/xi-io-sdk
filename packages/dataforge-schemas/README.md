# @xi-io/dataforge-schemas

Reusable DataForge table schemas and the hash-gated ingest CLI.

`xiio dataforge ingest --file <path> --resource-version <ref>` recomputes SHA-256 and byte count, compares them to the registered BINS ResourceVersion (`CHECKER_REHASH_MATCHES`), and exits `1` with `HASH_MISMATCH_VETO` before writing anything on mismatch. Nothing enters DataForge without a ResourceVersion. A storage path is not identity.

This package reuses the BINS ResourceVersion field contract (`version_ref`, `resource_ref`, `digest.algorithm`/`digest.value`, `size_bytes`) from `xi-io_bins` `src/bins/resource-contract.js` (`createResourceVersion`). It does not write BINS custody.

Tests use synthetic fixtures only.
