// Fail-closed column conservation for exporters.
// Compares source column names against exported column names. A column absent
// from the export is a DROP; a required custody field absent from the source
// is a schema gap. No renaming logic: a renamed column counts as dropped.
export function assertSchemaConservation({ sourceColumns, exportedColumns, requiredCustodyFields = [] } = {}) {
  if (!Array.isArray(sourceColumns) || !Array.isArray(exportedColumns)) {
    throw new TypeError('sourceColumns and exportedColumns must be arrays');
  }
  const exported = new Set(exportedColumns);
  const source = new Set(sourceColumns);
  const dropped = [...source].filter(c => !exported.has(c)).sort();
  const custodyGaps = requiredCustodyFields.filter(f => !source.has(f)).sort();
  if (dropped.length || custodyGaps.length) {
    const err = new Error(`SCHEMA_CONSERVATION_FAILED dropped=${dropped.length} custody_gaps=${custodyGaps.length}`);
    err.code = 'SCHEMA_CONSERVATION_FAILED';
    err.dropped = dropped;
    err.custody_gaps = custodyGaps;
    throw err;
  }
  return { conserved: source.size, dropped: [], custody_gaps: [] };
}
