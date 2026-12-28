// Additive online migration. No lead data is changed; writes remain available.
export async function addHistoryDateIndex(db) {
 await db.query('SET SESSION lock_wait_timeout = 5');
 const [columns] = await db.query("SHOW COLUMNS FROM lms_records LIKE 'record_history_at'");
 if (columns.length) {
   const [definitions] = await db.query("SELECT GENERATION_EXPRESSION AS expression FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='lms_records' AND COLUMN_NAME='record_history_at'");
   if (!String(columns[0].Extra).includes('VIRTUAL') || (!/case.*collection.*upload_batches/i.test(String(definitions[0]?.expression)) || !/substring_index/i.test(String(definitions[0]?.expression)))) {
     throw new Error('Existing history column is not batch-scoped; inspect and replace the unused column in a quiet window before indexing');
   }
 }
 if (!columns.length) await db.query(`ALTER TABLE lms_records ADD COLUMN record_history_at DATETIME(3) GENERATED ALWAYS AS (CASE WHEN collection = 'upload_batches' THEN CAST(SUBSTRING_INDEX(REPLACE(REPLACE(COALESCE(NULLIF(NULLIF(JSON_UNQUOTE(JSON_EXTRACT(data, '$.scheduled_at')), 'null'), ''), NULLIF(NULLIF(JSON_UNQUOTE(JSON_EXTRACT(data, '$.completed_at')), 'null'), ''), NULLIF(NULLIF(JSON_UNQUOTE(JSON_EXTRACT(data, '$.created_at')), 'null'), ''), created_at), 'T', ' '), 'Z', ''), '+', 1) AS DATETIME(3)) ELSE NULL END) VIRTUAL, ALGORITHM=INPLACE, LOCK=NONE`);
 const [indexes] = await db.query("SHOW INDEX FROM lms_records WHERE Key_name='records_history'");
 if (!indexes.length) await db.query('ALTER TABLE lms_records ADD INDEX records_history (collection, record_history_at), ALGORITHM=INPLACE, LOCK=NONE');
}
