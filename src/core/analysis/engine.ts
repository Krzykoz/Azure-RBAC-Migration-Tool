import {
  AccessPolicyEntry,
  KeyVault,
  MigrationAnalysis,
  RoleDefinition,
  SuggestedRole,
  RoleAssignment,
  ExistingCoverageResult,
} from '../types';
import { ANALYSIS_STRATEGIES } from '../constants';
import { defaultPermissionCatalog, PermissionCatalog } from './permissionCatalog';
import { calculateCoverage } from './coverage';
import { recommendRoles } from './strategies';

/**
 * Collapse strategies that resolved to the same role set into a single
 * recommendation, labelling it with all the contributing strategy names
 * (e.g. "Minimize Excess / Balanced").
 */
const mergeDuplicateStrategies = (strategies: SuggestedRole[]): SuggestedRole[] => {
  const groupsBySignature = new Map<string, SuggestedRole[]>();

  strategies.forEach((strategy) => {
    const signature = JSON.stringify([...strategy.roleNames].sort());
    const group = groupsBySignature.get(signature);
    if (group) group.push(strategy);
    else groupsBySignature.set(signature, [strategy]);
  });

  const uniqueStrategies: SuggestedRole[] = [];
  groupsBySignature.forEach((group) => {
    if (group.length > 1) {
      uniqueStrategies.push({
        ...group[0],
        strategy: group.map((s) => s.strategy).join(' / '),
        reasoning: group[0].roleNames.length
          ? 'Multiple strategies produced identical role assignments for this policy.'
          : 'No additional roles met the criteria for these strategies.',
      });
    } else {
      uniqueStrategies.push(group[0]);
    }
  });

  return uniqueStrategies;
};

/**
 * Analyze each legacy access policy and produce per-strategy role
 * recommendations (deduplicated where strategies agree).
 */
export const analyzePolicies = (
  policies: AccessPolicyEntry[],
  availableRoles: RoleDefinition[],
  catalog: PermissionCatalog = defaultPermissionCatalog
): MigrationAnalysis[] => {
  return policies.map((policy) => {
    const requiredActions = catalog.getRequiredActions(policy);
    const allRecommendations = recommendRoles(requiredActions, availableRoles, ANALYSIS_STRATEGIES, catalog);

    return {
      originalPolicy: policy,
      recommendations: mergeDuplicateStrategies(allRecommendations),
    };
  });
};

const appliesAt = (scope: string, target: string): boolean => {
  if (scope === '/') return true;
  const parent = scope.toLowerCase().replace(/\/+$/, '');
  return !!parent && `${target.toLowerCase()}/`.startsWith(`${parent}/`);
};

const coverageForPrincipal = (
  requiredActions: Set<string>,
  assignments: RoleAssignment[],
  rolesById: Map<string, RoleDefinition>,
  catalog: PermissionCatalog
): ExistingCoverageResult => {
  const covered = new Set<string>();
  const excess = new Map<string, string>();
  const roleMatches: ExistingCoverageResult['roleMatches'] = [];
  const processedRoles = new Set<string>();
  const conditionalRoles = new Set<string>();

  assignments.forEach(({ properties }) => {
    const roleDefId = properties.roleDefinitionId.split('/').pop()?.toLowerCase();
    if (!roleDefId || processedRoles.has(roleDefId)) return;
    const roleDef = rolesById.get(roleDefId);
    if (!roleDef) return;

    const { covered: c, excess: e } = calculateCoverage(requiredActions, roleDef, catalog);
    if (properties.condition) {
      if (c.size > 0) conditionalRoles.add(roleDef.properties.roleName);
      return;
    }
    processedRoles.add(roleDefId);
    conditionalRoles.delete(roleDef.properties.roleName);

    c.forEach((perm) => covered.add(perm));
    e.forEach((perm) => excess.set(perm.toLowerCase(), perm));

    if (c.size > 0) {
      roleMatches.push({
        roleName: roleDef.properties.roleName,
        covered: Array.from(c),
        excess: Array.from(e),
      });
    }
  });

  const missing = Array.from(requiredActions).filter((p) => !covered.has(p));

  return {
    isFullyCovered: requiredActions.size > 0 && missing.length === 0,
    ...(conditionalRoles.size && { conditionalRoles: [...conditionalRoles] }),
    coveredPermissions: Array.from(covered),
    missingPermissions: missing,
    excessPermissions: Array.from(excess.values()),
    roleMatches,
  };
};

const indexRoles = (roles: RoleDefinition[]) => new Map(roles.map((role) => [role.name.toLowerCase(), role]));

export const analyzeExistingCoverage = (
  policy: AccessPolicyEntry,
  assignments: RoleAssignment[],
  availableRoles: RoleDefinition[],
  scopeFilter: string | undefined,
  catalog: PermissionCatalog = defaultPermissionCatalog
): ExistingCoverageResult => coverageForPrincipal(
  catalog.getRequiredActions(policy),
  assignments.filter(({ properties }) =>
    properties.principalId.toLowerCase() === policy.objectId.toLowerCase() &&
    (!scopeFilter || appliesAt(properties.scope, scopeFilter))),
  indexRoles(availableRoles),
  catalog
);

/** Build the vault indexes once, then yield each policy as soon as its plan is ready. */
export function* analyzeVaultRows(
  vault: KeyVault,
  roles: RoleDefinition[],
  assignments: RoleAssignment[] | undefined,
  includeCustomRoles: boolean,
  planFromScratch = false
): Generator<MigrationAnalysis> {
  if (vault.enableRbacAuthorization) {
    throw new Error('This vault already uses Azure RBAC. Its legacy access policies are inactive.');
  }
  const catalog = defaultPermissionCatalog;
  const rolesById = indexRoles(roles);
  const byPrincipal = new Map<string, RoleAssignment[]>();
  for (const assignment of assignments ?? []) {
    if (!appliesAt(assignment.properties.scope, vault.id)) continue;
    const key = assignment.properties.principalId.toLowerCase();
    const group = byPrincipal.get(key);
    if (group) group.push(assignment);
    else byPrincipal.set(key, [assignment]);
  }
  const candidates = roles.filter(({ properties }) => {
    if (!includeCustomRoles && properties.type !== 'BuiltInRole') return false;
    if (vault.syntheticScope || !properties.assignableScopes.length) return true;
    return properties.assignableScopes.some((scope) => appliesAt(scope, vault.id) ||
      // ARM returned these roles at the subscription; pasted data cannot establish MG ancestry.
      (assignments !== undefined && /^\/providers\/Microsoft\.Management\/managementGroups\/[^/]+$/i.test(scope)));
  });
  for (const originalPolicy of vault.accessPolicies) {
    const required = catalog.getRequiredActions(originalPolicy);
    const existingCoverage = assignments && coverageForPrincipal(
      required, byPrincipal.get(originalPolicy.objectId.toLowerCase()) ?? [], rolesById, catalog
    );
    const recommendations = recommendRoles(
      required, candidates, ANALYSIS_STRATEGIES, catalog, planFromScratch ? undefined : existingCoverage
    );
    yield {
      originalPolicy,
      existingCoverage,
      planFromScratch: planFromScratch || !assignments,
      recommendations: mergeDuplicateStrategies(recommendations),
    };
  }
}

export const analyzeVault = (...args: Parameters<typeof analyzeVaultRows>): MigrationAnalysis[] =>
  Array.from(analyzeVaultRows(...args));

export type AnalysisRequest =
  | { policy: AccessPolicyEntry; roles: RoleDefinition[] }
  | {
      vault: KeyVault;
      roles: RoleDefinition[];
      assignments?: RoleAssignment[];
      includeCustomRoles: boolean;
      planFromScratch?: boolean;
    };

export function* analyzeRequest(request: AnalysisRequest): Generator<MigrationAnalysis> {
  if ('policy' in request) {
    yield* analyzePolicies([request.policy], request.roles);
  } else {
    const { vault, roles, assignments, includeCustomRoles, planFromScratch } = request;
    yield* analyzeVaultRows(vault, roles, assignments, includeCustomRoles, planFromScratch);
  }
}
