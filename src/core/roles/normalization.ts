import { RoleDefinition, RolePermission } from '../types';

/**
 * Shared normalization for Azure role-definition JSON coming from any source:
 * the bundled built-in roles file, pasted JSON, or a live ARM/CLI response.
 *
 * Accepts the common envelopes (`{ value: [...] }`, a bare array, or a single
 * object) and both shapes Azure emits:
 *  - ARM/REST: nested under `.properties`
 *  - Azure CLI: flat (`roleName`, `roleType`, `permissions`, ... at top level)
 *
 * Missing arrays are empty, but malformed arrays invalidate the role. In
 * particular, discarding malformed notDataActions would broaden a grant.
 */

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

const toStringArray = (value: unknown): string[] | null => {
  if (value == null) return [];
  return Array.isArray(value) && value.every((v) => typeof v === 'string' && v.trim() && v === v.trim())
    ? value : null;
};

const toRoleArray = (input: unknown): unknown[] => {
  if (Array.isArray(input)) return input;
  if (isRecord(input)) {
    if (Array.isArray(input.value)) return input.value;
    if (input.roleName || input.properties || input.id) return [input];
  }
  return [];
};

const normalizeSingleRole = (raw: unknown): RoleDefinition | null => {
  if (!isRecord(raw)) return null;
  if (
    (raw.id != null && typeof raw.id !== 'string') ||
    (raw.name != null && typeof raw.name !== 'string')
  ) return null;

  // ARM/REST shape already nests under `.properties`.
  // Flat Azure CLI shape exposes roleName/roleType/permissions at the top level.
  const props = raw.properties ?? raw;
  if (!isRecord(props)) return null;
  const roleName = props.roleName;
  if (typeof roleName !== 'string' || !roleName.trim()) return null;
  const roleType = raw.properties ? props.type : raw.roleType;
  const assignableScopes = toStringArray(props.assignableScopes);
  if (!assignableScopes || !Array.isArray(props.permissions) || !props.permissions.length) return null;

  const permissions: RolePermission[] = [];
  for (const p of props.permissions) {
    if (!isRecord(p)) return null;
    const actions = toStringArray(p.actions);
    const notActions = toStringArray(p.notActions);
    const dataActions = toStringArray(p.dataActions);
    const notDataActions = toStringArray(p.notDataActions);
    if (!actions || !notActions || !dataActions || !notDataActions) return null;
    permissions.push({ actions, notActions, dataActions, notDataActions });
  }

  return {
    id: raw.id ?? '',
    name: raw.name ?? '',
    type: typeof raw.type === 'string' ? raw.type : 'Microsoft.Authorization/roleDefinitions',
    properties: {
      roleName,
      description: typeof props.description === 'string' ? props.description : '',
      type: typeof roleType === 'string' ? roleType : 'Unknown',
      permissions,
      assignableScopes,
    },
  };
};

/**
 * Normalize an arbitrary parsed JSON value into a clean `RoleDefinition[]`.
 * Malformed entries are skipped.
 */
export const normalizeRoleDefinitions = (input: unknown): RoleDefinition[] =>
  toRoleArray(input)
    .map(normalizeSingleRole)
    .filter((r): r is RoleDefinition => r !== null);

/** Never plan a migration against a partially parsed or ambiguous role list. */
export const requireRoleDefinitions = (input: unknown): RoleDefinition[] => {
  const raw = toRoleArray(input);
  const names = new Set<string>();
  const ids = new Set<string>();
  return raw.map((entry, index) => {
    const role = normalizeSingleRole(entry);
    if (!role) {
      throw new Error(`No valid Role Definitions entry at index ${index}. Check the role name, permissions and scope arrays.`);
    }
    const name = role.properties.roleName.toLowerCase();
    const id = role.name.toLowerCase();
    if (names.has(name) || (id && ids.has(id))) {
      throw new Error(`Duplicate role name or ID at index ${index}: ${role.properties.roleName}.`);
    }
    names.add(name);
    if (id) ids.add(id);
    return role;
  });
};

/**
 * Parse a JSON string of role definitions into `RoleDefinition[]`.
 * Throws if the string is not valid JSON or yields no usable roles.
 */
export const parseRolesJson = (json: string): RoleDefinition[] => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch (e) {
    throw new Error(`Invalid JSON: ${e instanceof Error ? e.message : String(e)}`);
  }

  const roles = requireRoleDefinitions(parsed);
  if (roles.length === 0) {
    throw new Error('No valid Role Definitions found in JSON.');
  }
  return roles;
};
