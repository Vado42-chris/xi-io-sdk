/**
 * DataForge table schemas and row validators.
 * Actual cash is accepted only from verified bank-credit line ResourceVersions.
 * Arrears and bad debt stay off the actuals table.
 */
export const TABLE_HOUSEHOLD_CASHFLOW_ACTUALS = 'Table_Household_Cashflow_Actuals';
export const TABLE_VEHICLE_MITIGATION_WASTE = 'Table_Vehicle_Mitigation_Waste';
export const TABLE_UTILITY_DEFICIT_LEDGER = 'Table_Utility_Deficit_Ledger';
export const TABLE_ARREARS_BAD_DEBT = 'Table_Arrears_Bad_Debt';

export const IMPUTED_CASH_REJECTED = 'IMPUTED_CASH_REJECTED';
export const SCHEMA_VALIDATION_FAILED = 'SCHEMA_VALIDATION_FAILED';

export const IMPUTED_OR_THEORETICAL_CATEGORIES = Object.freeze([
  'imputed_rent',
  'theoretical_rent',
  'contractual_accrual',
  'imputed',
  'theoretical',
]);

const BANK_CREDIT_CLASSES = new Set(['bank_credit_line', 'verified_bank_credit_line']);
const BANK_CREDIT_PROVENANCE = new Set(['verified_bank_credit_line', 'bank_credit_line']);

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const BILLING_PERIOD = /^\d{4}-\d{2}(-\d{2})?$/;

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim() !== '';
}

function extraKeys(row, allowed) {
  return Object.keys(row || {}).filter((key) => !allowed.has(key));
}

function requiredFields(row, fields, table, errors) {
  for (const field of fields) {
    if (row[field] == null || row[field] === '') {
      errors.push({ table, field, code: 'FIELD_REQUIRED', message: `${field} is required` });
    }
  }
}

function lookupResource(registry, ref) {
  if (!registry || !ref) return null;
  return registry.resourceByRef?.get(ref) || null;
}

function lookupVersion(registry, ref) {
  if (!registry || !ref) return null;
  return registry.versionByRef?.get(ref) || null;
}

function isVerifiedBankCredit(registry, binsRef) {
  const version = lookupVersion(registry, binsRef);
  const resource = version
    ? lookupResource(registry, version.resource_ref)
    : lookupResource(registry, binsRef);
  if (resource && BANK_CREDIT_CLASSES.has(resource.resource_class)) return true;
  const provenance = [
    ...(resource?.provenance_refs || []),
    ...(version?.provenance_refs || []),
  ];
  return provenance.some((item) => BANK_CREDIT_PROVENANCE.has(item));
}

export function validateHouseholdCashflowActualsRow(row, { registry } = {}, errors = []) {
  const table = TABLE_HOUSEHOLD_CASHFLOW_ACTUALS;
  const allowed = new Set([
    'Entry_ID',
    'Date',
    'Source_Party',
    'Category',
    'Claimed_Contract_Rate',
    'Actual_Cash_Received',
    'Shortfall_Arrears',
    'BINS_Ref',
  ]);
  if (!row || typeof row !== 'object' || Array.isArray(row)) {
    errors.push({ table, code: 'ROW_NOT_OBJECT' });
    return errors;
  }
  const unknown = extraKeys(row, allowed);
  if (unknown.length) {
    errors.push({ table, code: 'UNKNOWN_KEYS', keys: unknown });
  }
  requiredFields(
    row,
    allowed,
    table,
    errors
  );
  if (row.Date && !ISO_DATE.test(row.Date)) {
    errors.push({ table, field: 'Date', code: 'DATE_FORMAT', message: 'Date must be YYYY-MM-DD' });
  }
  for (const field of ['Claimed_Contract_Rate', 'Actual_Cash_Received', 'Shortfall_Arrears']) {
    if (row[field] != null && !isFiniteNumber(row[field])) {
      errors.push({ table, field, code: 'NUMERIC_REQUIRED' });
    }
  }
  if (isFiniteNumber(row.Actual_Cash_Received) && row.Actual_Cash_Received < 0) {
    errors.push({ table, field: 'Actual_Cash_Received', code: 'NEGATIVE_CASH_REFUSED' });
  }

  const category = typeof row.Category === 'string' ? row.Category.trim().toLowerCase() : '';
  if (IMPUTED_OR_THEORETICAL_CATEGORIES.includes(category)) {
    errors.push({
      table,
      field: 'Category',
      code: IMPUTED_CASH_REJECTED,
      message: 'Imputed or theoretical rent is not allowed on the cash-actuals table',
    });
  }
  if (isFiniteNumber(row.Actual_Cash_Received) && row.Actual_Cash_Received > 0) {
    if (!isNonEmptyString(row.BINS_Ref) || !isVerifiedBankCredit(registry, row.BINS_Ref)) {
      errors.push({
        table,
        field: 'Actual_Cash_Received',
        code: IMPUTED_CASH_REJECTED,
        message: 'Actual_Cash_Received may be populated only from a verified bank-credit line ResourceVersion',
      });
    }
  }
  return errors;
}

export function validateVehicleMitigationWasteRow(row, _ctx, errors = []) {
  const table = TABLE_VEHICLE_MITIGATION_WASTE;
  const allowed = new Set([
    'Expense_ID',
    'Asset',
    'Item_Description',
    'Invoiced_Amount',
    'Cause_Attribution',
    'BINS_Ref',
  ]);
  if (!row || typeof row !== 'object' || Array.isArray(row)) {
    errors.push({ table, code: 'ROW_NOT_OBJECT' });
    return errors;
  }
  const unknown = extraKeys(row, allowed);
  if (unknown.length) errors.push({ table, code: 'UNKNOWN_KEYS', keys: unknown });
  requiredFields(row, [...allowed], table, errors);
  if (row.Invoiced_Amount != null && !isFiniteNumber(row.Invoiced_Amount)) {
    errors.push({ table, field: 'Invoiced_Amount', code: 'NUMERIC_REQUIRED' });
  }
  return errors;
}

export function validateUtilityDeficitLedgerRow(row, _ctx, errors = []) {
  const table = TABLE_UTILITY_DEFICIT_LEDGER;
  const allowed = new Set([
    'Billing_Period',
    'Utility_Provider',
    'Invoiced_Amount',
    'Tenant_Contribution',
    'Net_Carried_By_Respondent',
    'Status',
    'BINS_Ref',
  ]);
  if (!row || typeof row !== 'object' || Array.isArray(row)) {
    errors.push({ table, code: 'ROW_NOT_OBJECT' });
    return errors;
  }
  const unknown = extraKeys(row, allowed);
  if (unknown.length) errors.push({ table, code: 'UNKNOWN_KEYS', keys: unknown });
  // BINS_Ref is optional here: it was not listed in the required column set.
  requiredFields(
    row,
    ['Billing_Period', 'Utility_Provider', 'Invoiced_Amount', 'Tenant_Contribution', 'Net_Carried_By_Respondent', 'Status'],
    table,
    errors
  );
  if (row.Billing_Period && !BILLING_PERIOD.test(row.Billing_Period)) {
    errors.push({ table, field: 'Billing_Period', code: 'PERIOD_FORMAT' });
  }
  for (const field of ['Invoiced_Amount', 'Tenant_Contribution', 'Net_Carried_By_Respondent']) {
    if (row[field] != null && !isFiniteNumber(row[field])) {
      errors.push({ table, field, code: 'NUMERIC_REQUIRED' });
    }
  }
  return errors;
}

export function validateArrearsBadDebtRow(row, _ctx, errors = []) {
  const table = TABLE_ARREARS_BAD_DEBT;
  const allowed = new Set([
    'Entry_ID',
    'Date',
    'Source_Party',
    'Obligation_Type',
    'Claimed_Contract_Rate',
    'Amount_Unpaid',
    'Status',
    'BINS_Ref',
  ]);
  if (!row || typeof row !== 'object' || Array.isArray(row)) {
    errors.push({ table, code: 'ROW_NOT_OBJECT' });
    return errors;
  }
  const unknown = extraKeys(row, allowed);
  if (unknown.length) errors.push({ table, code: 'UNKNOWN_KEYS', keys: unknown });
  requiredFields(row, [...allowed], table, errors);
  if (row.Date && !ISO_DATE.test(row.Date)) {
    errors.push({ table, field: 'Date', code: 'DATE_FORMAT' });
  }
  for (const field of ['Claimed_Contract_Rate', 'Amount_Unpaid']) {
    if (row[field] != null && !isFiniteNumber(row[field])) {
      errors.push({ table, field, code: 'NUMERIC_REQUIRED' });
    }
  }
  if (Object.prototype.hasOwnProperty.call(row, 'Actual_Cash_Received')) {
    errors.push({
      table,
      field: 'Actual_Cash_Received',
      code: 'CASH_NOT_ALLOWED_ON_ARREARS',
      message: 'Cash actuals must not be recorded on the arrears/bad-debt table',
    });
  }
  return errors;
}

const VALIDATORS = {
  [TABLE_HOUSEHOLD_CASHFLOW_ACTUALS]: validateHouseholdCashflowActualsRow,
  [TABLE_VEHICLE_MITIGATION_WASTE]: validateVehicleMitigationWasteRow,
  [TABLE_UTILITY_DEFICIT_LEDGER]: validateUtilityDeficitLedgerRow,
  [TABLE_ARREARS_BAD_DEBT]: validateArrearsBadDebtRow,
};

export function validateIngestEnvelope(envelope, { registry } = {}) {
  if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) {
    return { ok: false, code: SCHEMA_VALIDATION_FAILED, errors: [{ code: 'ENVELOPE_NOT_OBJECT' }] };
  }
  const tables = envelope.tables && typeof envelope.tables === 'object' ? envelope.tables : envelope;
  if (!tables || typeof tables !== 'object') {
    return { ok: false, code: SCHEMA_VALIDATION_FAILED, errors: [{ code: 'TABLES_REQUIRED' }] };
  }
  const errors = [];
  for (const [name, rows] of Object.entries(tables)) {
    if (name === 'schema') continue;
    const validator = VALIDATORS[name];
    if (!validator) {
      errors.push({ table: name, code: 'UNKNOWN_TABLE' });
      continue;
    }
    if (!Array.isArray(rows)) {
      errors.push({ table: name, code: 'TABLE_NOT_ARRAY' });
      continue;
    }
    rows.forEach((row, index) => {
      const before = errors.length;
      validator(row, { registry }, errors);
      for (let i = before; i < errors.length; i += 1) {
        errors[i].row = index;
      }
    });
  }
  const imputed = errors.some((item) => item.code === IMPUTED_CASH_REJECTED);
  if (errors.length) {
    return {
      ok: false,
      code: imputed ? IMPUTED_CASH_REJECTED : SCHEMA_VALIDATION_FAILED,
      errors,
    };
  }
  return { ok: true, code: 'PASS', errors: [] };
}
