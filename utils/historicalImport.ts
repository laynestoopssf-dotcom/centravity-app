import { supabase } from "./supabase";

export type HistoricalImportTable = "activities" | "policies";

// Settings -> Manage Historical Data bulk imports (Smart Scatter Matrix, ECRM CSV). They go through
// import_historical_ledger() rather than a plain insert so the agency's "Manage Historical Data" switch is
// enforced in Postgres (supabase/migrations/20261218010000_align_role_switch_permissions.sql). The RPC caps a
// call at 1000 rows.
export async function importHistoricalRows(table: HistoricalImportTable, rows: Record<string, unknown>[], chunkSize = 500): Promise<number> {
  let inserted = 0;
  for (let i = 0; i < rows.length; i += chunkSize) {
    const { data, error } = await supabase.rpc("import_historical_ledger", { p_table: table, p_rows: rows.slice(i, i + chunkSize) });
    if (error) throw error;
    inserted += Number(data) || 0;
  }
  return inserted;
}
