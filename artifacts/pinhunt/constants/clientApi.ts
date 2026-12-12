/**
 * The server contract this build speaks (#1099).
 *
 * app.json's version stays 1.0.0 and fixes ship over the air, so the version
 * string can't tell builds apart. Instead every Supabase request carries this
 * integer in the x-pinhunt-api-level header, and the server can require a
 * minimum (client_requirements, migration 118). Builds from before this
 * constant send no header and count as level 1.
 *
 * Bump it only when a release needs a newer server contract, together with the
 * migration that depends on it:
 *   1  no header (every build before the update-required gate)
 *   2  has the update-required gate (ClientRequirementsGate)
 *   3  per-copy inventory: writes split quantities (#1097 / #1098)
 */
export const CLIENT_API_LEVEL = 3;

export const CLIENT_API_LEVEL_HEADER = 'x-pinhunt-api-level';

/**
 * Whether this build may write split rows (some copies For Trade, some kept).
 * On from CLIENT_API_LEVEL 3. The server accepts split rows once migration
 * 131 is applied (after 122). Before that it refuses them
 * (PH_SPLIT_NOT_ENABLED): the split stays queued on the phone and syncs once
 * 131 is applied, so apply 131 before this build ships.
 */
export const PER_COPY_SPLITS = true;
