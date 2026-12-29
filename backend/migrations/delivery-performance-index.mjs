// Online, additive indexes: no lead content or delivery state is changed.
export const deliveryPerformanceColumns = {
  record_inbound_id: "VARCHAR(255) GENERATED ALWAYS AS (JSON_UNQUOTE(JSON_EXTRACT(data, '$.extra_data.inbound_lead_id'))) VIRTUAL",
  record_retry_eligible: "TINYINT GENERATED ALWAYS AS (collection = 'leads' AND record_status IN ('Fail','failed') AND CAST(JSON_UNQUOTE(JSON_EXTRACT(data, '$.retry_count')) AS DECIMAL(20,4)) < 10 AND JSON_UNQUOTE(JSON_EXTRACT(data, '$.deleted_at')) IS NULL) VIRTUAL",
  record_location_retry: "TINYINT GENERATED ALWAYS AS (collection = 'leads' AND record_status = 'Fail' AND JSON_EXTRACT(data, '$.deleted_at') IS NULL AND JSON_EXTRACT(data, '$.extra_data.inbound_lead_id') IS NOT NULL AND (LOWER(JSON_UNQUOTE(JSON_EXTRACT(data, '$.api_response'))) LIKE '%state%' OR LOWER(JSON_UNQUOTE(JSON_EXTRACT(data, '$.api_response'))) LIKE '%city%')) VIRTUAL",
};
export const deliveryPerformanceIndexes = {
  records_inbound: '(collection, record_inbound_id)',
  records_retry_scan: '(collection, record_retry_eligible, created_at)',
  records_location_retry: '(collection, record_location_retry, record_university_id, created_at)',
};
export async function addDeliveryPerformanceIndexes(db) {
  await db.query('SET SESSION lock_wait_timeout = 2');
  for (const [name,definition] of Object.entries(deliveryPerformanceColumns)) {
    const [rows]=await db.query('SHOW COLUMNS FROM lms_records LIKE ?', [name]);
    if (!rows.length) await db.query(`ALTER TABLE lms_records ADD COLUMN ${name} ${definition}, ALGORITHM=INPLACE, LOCK=NONE`);
    else if (!String(rows[0].Extra).includes('VIRTUAL')) throw Error(`Unexpected existing column ${name}`);
  }
  for (const [name,columns] of Object.entries(deliveryPerformanceIndexes)) {
    const [rows]=await db.query('SHOW INDEX FROM lms_records WHERE Key_name=?',[name]);
    if (!rows.length) await db.query(`ALTER TABLE lms_records ADD INDEX ${name} ${columns}, ALGORITHM=INPLACE, LOCK=NONE`);
  }
}
