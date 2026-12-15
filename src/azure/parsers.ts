import { Subscription, KeyVault, IdentityType } from '../core/types';
import { KEY_VAULT_ALL_PERMISSIONS, LEGACY_KEY_VAULT_PERMISSIONS } from '../core/permissions/legacy';
import { getPolicyKey } from '../core/identity/policyKey';

/**
 * Pure parsers from raw ARM/Graph response shapes into the app's domain types.
 * Kept free of fetch logic so they can be tested with plain fixtures.
 */

interface KeyVaultProperties {
  sku?: { name: string };
  enableRbacAuthorization?: boolean | null;
  tenantId?: string;
  accessPolicies?: Array<{
    tenantId: string;
    objectId: string;
    applicationId?: string | null;
    displayName?: string | null;
    permissions?: Record<string, string[] | null>;
  }>;
}

export interface KeyVaultResponse {
  id: string;
  name: string;
  location: string;
  properties: KeyVaultProperties;
}

const requireObject = (value: unknown, field: string): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${field} must be an object.`);
  }
  return value as Record<string, unknown>;
};

const requireString = (value: unknown, field: string): string => {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`${field} must be a nonempty string.`);
  }
  return value;
};

export const parseKeyVaultResponse = (
  input: unknown,
  principalTypeCache: Record<string, IdentityType>
): KeyVault => {
  const vaultData = requireObject(input, 'Key Vault');
  const id = requireString(vaultData.id, 'Key Vault id');
  const name = requireString(vaultData.name, 'Key Vault name');
  const location = requireString(vaultData.location, `Key Vault "${name}" location`);
  const properties = requireObject(vaultData.properties, `Key Vault "${name}" properties`);
  const rbac = properties.enableRbacAuthorization;
  if (rbac != null && typeof rbac !== 'boolean') {
    throw new Error(`Key Vault "${name}" enableRbacAuthorization must be a boolean.`);
  }
  let vaultTenant = properties.tenantId == null ? undefined
    : requireString(properties.tenantId, `Key Vault "${name}" tenantId`).toLowerCase();
  const policyKeys = new Set<string>();
  const sku = properties.sku === undefined
    ? 'Unknown'
    : requireString(requireObject(properties.sku, 'Key Vault sku').name, 'Key Vault sku.name');
  const policies = properties.accessPolicies === undefined ? [] : properties.accessPolicies;
  if (!Array.isArray(policies)) {
    throw new Error(`Key Vault "${name}" accessPolicies must be an array.`);
  }

  return {
    id,
    name,
    location,
    sku,
    enableRbacAuthorization: rbac === true,
    accessPolicies: policies.map((policy: unknown, index) => {
      const field = `Key Vault "${name}" accessPolicies[${index}]`;
      const ap = requireObject(policy, field);
      const tenantId = requireString(ap.tenantId, `${field}.tenantId`).trim();
      vaultTenant ??= tenantId.toLowerCase();
      if (tenantId.toLowerCase() !== vaultTenant) {
        throw new Error(`${field}.tenantId does not match the vault tenant.`);
      }
      const objectId = requireString(ap.objectId, `${field}.objectId`).trim();
      const applicationId = ap.applicationId == null
        ? undefined
        : requireString(ap.applicationId, `${field}.applicationId`).trim();
      const key = getPolicyKey({ objectId, applicationId }).toLowerCase();
      if (policyKeys.has(key)) throw new Error(`${field} duplicates an earlier objectId/applicationId pair.`);
      policyKeys.add(key);
      const displayName = ap.displayName == null
        ? undefined
        : requireString(ap.displayName, `${field}.displayName`);
      let type: IdentityType = 'Unknown';

      // 1. Infer from Access Policy data (if applicationId is present, it's an app/SP)
      if (applicationId) {
        type = 'Application';
      }
      // 2. Infer from Role Assignment Cache (high hit rate for users/groups)
      else if (Object.hasOwn(principalTypeCache, objectId.toLowerCase())) {
        type = principalTypeCache[objectId.toLowerCase()];
      }

      // Note: ap.displayName might not exist in standard ARM response,
      // but we check for it just in case the API version or proxy adds it.

      const rawPermissions = requireObject(ap.permissions, `${field}.permissions`);
      const expandedPermissions: Record<string, string[]> = {};

      Object.entries(rawPermissions).forEach(([category, perms]) => {
        const normalizedCategory = category.toLowerCase();
        if (!Object.hasOwn(LEGACY_KEY_VAULT_PERMISSIONS, normalizedCategory)) {
          throw new Error(`${field}.permissions has an unknown category "${category}".`);
        }
        if (perms === null) return;
        if (!Array.isArray(perms) || perms.some((p) => typeof p !== 'string' || !p.trim())) {
          throw new Error(`${field}.permissions.${category} must be an array of nonempty strings.`);
        }

        const verbs = new Set(expandedPermissions[normalizedCategory]);
        const canonical = LEGACY_KEY_VAULT_PERMISSIONS[normalizedCategory];
        for (const perm of perms) {
          const lower = perm.toLowerCase();
          if (lower === 'all' || lower === '*') {
            KEY_VAULT_ALL_PERMISSIONS[normalizedCategory].forEach((verb) => verbs.add(verb));
          } else {
            verbs.add(canonical.find((verb) => verb.toLowerCase() === lower) ?? perm);
          }
        }
        expandedPermissions[normalizedCategory] = [...verbs];
      });

      return {
        tenantId,
        objectId,
        applicationId,
        displayName,
        type: type,
        permissions: expandedPermissions,
      };
    }),
  };
};

export interface SubscriptionResponse {
  value: Array<{
    id: string;
    displayName: string;
    subscriptionId: string;
  }>;
}

export const parseSubscriptions = (data: SubscriptionResponse): Subscription[] => {
  return data.value.map((sub) => ({
    id: sub.id,
    displayName: sub.displayName,
    subscriptionId: sub.subscriptionId,
  }));
};

export interface TenantResponse {
  value: Array<{
    id: string;
    tenantId: string;
    displayName: string;
  }>;
}

export const parseTenants = (data: TenantResponse): Record<string, string> =>
  Object.fromEntries(data.value.map((t) => [t.tenantId, t.displayName]));

export interface RoleAssignmentResponse {
  value: Array<{
    properties: {
      principalId: string;
      principalType: string;
      roleDefinitionId?: string; // Optional for type cache
    };
  }>;
}

export const parsePrincipalTypes = (data: RoleAssignmentResponse): Record<string, IdentityType> => {
  const cache: Record<string, IdentityType> = {};
  if (data && data.value) {
    data.value.forEach((assignment) => {
      const pid = assignment.properties.principalId;
      const pType = assignment.properties.principalType; // 'User', 'Group', 'ServicePrincipal'
      if (pid && pType) {
        cache[pid.toLowerCase()] = pType === 'User' || pType === 'Group' || pType === 'ServicePrincipal'
          ? pType : 'Unknown';
      }
    });
  }
  return cache;
};

interface GraphObject {
  id: string;
  displayName?: string;
  appDisplayName?: string;
  userPrincipalName?: string;
  mailNickname?: string;
  '@odata.type': string;
}

export interface GraphResponse {
  value: GraphObject[];
}

export const parseGraphResponse = (data: GraphResponse): Record<string, { name: string; type: IdentityType }> => {
  const map: Record<string, { name: string; type: IdentityType }> = {};
  data.value.forEach((item) => {
    // 1. Determine Name
    const name = item.displayName || item.appDisplayName || item.userPrincipalName || item.mailNickname;

    // 2. Determine Type from OData Metadata
    let type: IdentityType = 'Unknown';
    const odataType = item['@odata.type']; // e.g., "#microsoft.graph.user"

    if (odataType === '#microsoft.graph.user') type = 'User';
    else if (odataType === '#microsoft.graph.group') type = 'Group';
    else if (odataType === '#microsoft.graph.servicePrincipal') type = 'ServicePrincipal';
    else if (odataType === '#microsoft.graph.application') type = 'Application';

    if (name) {
      map[item.id.toLowerCase()] = { name, type };
    }
  });
  return map;
};
