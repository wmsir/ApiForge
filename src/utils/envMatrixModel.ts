import type { EnvVariable, EnvironmentsFile } from "../types/api";
import type { EnvMatrixCell, EnvMatrixRow } from "../types/v090";

export const ENV_MATRIX_GLOBALS_ID = "__globals__";

function indexVariables(vars: EnvVariable[] | undefined): Map<string, EnvVariable> {
  const map = new Map<string, EnvVariable>();
  for (const item of vars ?? []) {
    const k = item.key.trim();
    if (!k) continue;
    map.set(k, item);
  }
  return map;
}

export function recomputeEnvMatrixRowFlags(
  row: EnvMatrixRow,
  profileIds: string[]
): EnvMatrixRow {
  const globalProvides =
    row.globalCell.present && row.globalCell.enabled && row.globalCell.value !== "";
  const nonEmptyValues: string[] = [];
  if (row.globalCell.present && row.globalCell.value !== "") {
    nonEmptyValues.push(row.globalCell.value);
  }
  for (const id of profileIds) {
    const cell = row.cells[id];
    if (cell?.present && cell.value !== "") nonEmptyValues.push(cell.value);
  }
  const hasAnyNonEmpty = nonEmptyValues.length > 0;

  let hasMissing = false;
  const distinctValues = new Set<string>();
  if (row.globalCell.present) distinctValues.add(row.globalCell.value);

  for (const id of profileIds) {
    const cell = row.cells[id];
    const present = Boolean(cell?.present);
    const val = cell?.value ?? "";
    if (!present) {
      if (!globalProvides) hasMissing = true;
      else distinctValues.add(row.globalCell.value);
    } else {
      distinctValues.add(val);
      if (val === "" && hasAnyNonEmpty) hasMissing = true;
    }
  }

  return {
    ...row,
    hasMissing,
    hasDiff: distinctValues.size > 1,
  };
}

export function createEmptyEnvMatrixRow(
  key: string,
  envs: EnvironmentsFile,
  secret = false
): EnvMatrixRow {
  const cells: Record<string, EnvMatrixCell> = {};
  const profileIds: string[] = [];
  for (const profile of envs.profiles) {
    profileIds.push(profile.id);
    cells[profile.id] = {
      envId: profile.id,
      value: "",
      enabled: true,
      present: false,
    };
  }
  return recomputeEnvMatrixRowFlags(
    {
      key,
      secret,
      globalCell: {
        envId: ENV_MATRIX_GLOBALS_ID,
        value: "",
        enabled: true,
        present: false,
      },
      cells,
      hasMissing: profileIds.length > 0,
      hasDiff: false,
    },
    profileIds
  );
}

export function buildEnvMatrix(envs: EnvironmentsFile): EnvMatrixRow[] {
  const orderedKeys: string[] = [];
  const seenKeys = new Set<string>();
  const registerKey = (raw: string) => {
    const k = raw.trim();
    if (!k || seenKeys.has(k)) return;
    seenKeys.add(k);
    orderedKeys.push(k);
  };

  const globalsMap = indexVariables(envs.globals);
  for (const k of globalsMap.keys()) registerKey(k);

  const profileMaps = envs.profiles.map((p) => {
    const map = indexVariables(p.variables);
    for (const k of map.keys()) registerKey(k);
    return { id: p.id, map };
  });
  const profileIds = envs.profiles.map((p) => p.id);

  return orderedKeys.map((key) => {
    const gVar = globalsMap.get(key);
    let secret = Boolean(gVar?.secret);
    const globalCell: EnvMatrixCell = gVar
      ? { envId: ENV_MATRIX_GLOBALS_ID, value: gVar.value, enabled: gVar.enabled, present: true }
      : { envId: ENV_MATRIX_GLOBALS_ID, value: "", enabled: true, present: false };

    const cells: Record<string, EnvMatrixCell> = {};
    for (const { id, map } of profileMaps) {
      const v = map.get(key);
      if (v?.secret) secret = true;
      cells[id] = v
        ? { envId: id, value: v.value, enabled: v.enabled, present: true }
        : { envId: id, value: "", enabled: true, present: false };
    }

    return recomputeEnvMatrixRowFlags(
      { key, secret, globalCell, cells, hasMissing: false, hasDiff: false },
      profileIds
    );
  });
}

export function applyEnvMatrixToEnvs(
  envs: EnvironmentsFile,
  rows: EnvMatrixRow[]
): EnvironmentsFile {
  const dedupedRows: EnvMatrixRow[] = [];
  const keyToIdx = new Map<string, number>();
  for (const row of rows) {
    const cleanKey = row.key.trim();
    if (!cleanKey) continue;
    const normalizedRow: EnvMatrixRow = { ...row, key: cleanKey };
    const existingIdx = keyToIdx.get(cleanKey);
    if (existingIdx !== undefined) {
      dedupedRows[existingIdx] = normalizedRow;
    } else {
      keyToIdx.set(cleanKey, dedupedRows.length);
      dedupedRows.push(normalizedRow);
    }
  }

  const nextGlobals: EnvVariable[] = [];
  for (const row of dedupedRows) {
    if (row.globalCell.present || row.globalCell.value !== "") {
      nextGlobals.push({
        key: row.key,
        value: row.globalCell.value,
        secret: row.secret,
        enabled: row.globalCell.enabled,
      });
    }
  }

  const nextProfiles = envs.profiles.map((profile) => {
    const nextVariables: EnvVariable[] = [];
    for (const row of dedupedRows) {
      const cell = row.cells[profile.id];
      if (cell && (cell.present || cell.value !== "")) {
        nextVariables.push({
          key: row.key,
          value: cell.value,
          secret: row.secret,
          enabled: cell.enabled,
        });
      }
    }
    return {
      ...profile,
      variables: nextVariables,
    };
  });

  return {
    activeId: envs.activeId,
    profiles: nextProfiles,
    globals: nextGlobals,
  };
}
