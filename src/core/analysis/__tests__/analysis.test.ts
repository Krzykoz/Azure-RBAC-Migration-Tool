import { describe, it, expect } from 'vitest';
import { analyzePolicies, analyzeExistingCoverage, analyzeVault } from '../engine';
import { runWeightedAnalysis } from '../strategies';
import { ANALYSIS_STRATEGIES } from '../../constants';
import { SuggestedRole } from '../../types';
import { makeRole, makePolicy, makeAssignment, ACTIONS } from '../../../testing/factories';

const byRoleNames = (recs: SuggestedRole[], roleNames: string[]) =>
  recs.find((r) => [...r.roleNames].sort().join(',') === [...roleNames].sort().join(','));

const strategyConfig = (name: string) => ANALYSIS_STRATEGIES.find((s) => s.name === name)!;

describe('vault migration planning', () => {
  const id = '/subscriptions/sub/resourceGroups/team/providers/Microsoft.KeyVault/vaults/vault';
  const policy = makePolicy({ secrets: ['Get', 'Delete'] });
  const vault = { id, name: 'vault', location: 'west', sku: 'Standard', accessPolicies: [policy] };
  const reader = makeRole('Reader', [ACTIONS.SECRET_GET, ACTIONS.SECRET_LIST], { type: 'CustomRole' });
  const assigned = makeAssignment(policy.objectId.toUpperCase(), reader.name, '/subscriptions/SUB/');
  const deleter = makeRole('Delete', [ACTIONS.SECRET_DELETE, ACTIONS.SECRET_LIST]);

  it('can replace an overbroad recommendation even when existing access covers everything', () => {
    const admin = makeRole('Admin', [ACTIONS.VAULT_WILDCARD]);
    const exact = makeRole('Exact', [ACTIONS.SECRET_GET, ACTIONS.SECRET_DELETE]);
    const assignments = [makeAssignment(policy.objectId, admin.name, id)];
    const [incremental] = analyzeVault(vault, [admin, exact], assignments, true);
    const [fresh] = analyzeVault(vault, [admin, exact], assignments, true, true);
    expect(incremental.recommendations[0].roleNames).toEqual([]);
    expect(fresh.existingCoverage).toEqual(incremental.existingCoverage);
    expect(fresh.recommendations[0]).toMatchObject({ roleNames: ['Exact'], confidence: 100, excessPermissions: [] });
  });

  it('scores the whole policy without crediting existing grants in a fresh plan', () => {
    const [fresh] = analyzeVault(vault, [reader, deleter], [assigned], false, true);
    expect(fresh.recommendations[0]).toMatchObject({
      confidence: 50, roleNames: ['Delete'], missingPermissions: [ACTIONS.SECRET_GET], excessPermissions: [ACTIONS.SECRET_LIST],
    });
  });

  it('optimizes only the gap while counting existing custom grants even with the toggle off', () => {
    const broad = makeRole('Broad', [ACTIONS.SECRET_GET, ACTIONS.SECRET_DELETE, ACTIONS.SECRET_PURGE]);
    const [result] = analyzeVault(vault, [reader, broad, deleter], [assigned], false);
    expect(result.existingCoverage?.excessPermissions).toEqual([ACTIONS.SECRET_LIST]);
    expect(result.recommendations).toHaveLength(1);
    expect(result.recommendations[0]).toMatchObject({
      roleNames: ['Delete'], confidence: 100, excessPermissions: [], missingPermissions: [],
      coveredPermissions: [ACTIONS.SECRET_GET, ACTIONS.SECRET_DELETE],
      roleBreakdown: [{ covered: [ACTIONS.SECRET_DELETE], excess: [] }],
    });
  });

  it('retains partial coverage when no role fills the gap, and requests nothing for full coverage', () => {
    const [partial] = analyzeVault(vault, [reader], [assigned], true);
    expect(partial.recommendations[0]).toMatchObject({
      confidence: 50, roleNames: [], missingPermissions: [ACTIONS.SECRET_DELETE],
    });
    const [full] = analyzeVault(vault, [reader, deleter], [
      assigned, makeAssignment(policy.objectId, deleter.name, id),
    ], true);
    expect(full.recommendations).toMatchObject([{ confidence: 100, roleNames: [], missingPermissions: [] }]);
    expect(full.existingCoverage?.isFullyCovered).toBe(true);
  });

  it('does not treat conditions as grants or let them mask unconditional duplicates', () => {
    const conditional = makeAssignment(policy.objectId, reader.name, id);
    conditional.properties.condition = 'condition';
    const [result] = analyzeVault(vault, [reader], [conditional], true);
    expect(result.existingCoverage).toMatchObject({ coveredPermissions: [], conditionalRoles: ['Reader'] });
    for (const assignments of [[assigned, conditional], [conditional, assigned]]) {
      const coverage = analyzeExistingCoverage(policy, assignments, [reader], id);
      expect(coverage.conditionalRoles).toBeUndefined();
      expect(coverage.coveredPermissions).toEqual([ACTIONS.SECRET_GET]);
    }
  });

  it('respects scope boundaries and distinguishes offline plans from assessed assignments', () => {
    const other = makeRole('Other', [ACTIONS.SECRET_GET, ACTIONS.SECRET_DELETE]);
    other.properties.assignableScopes = ['/subscriptions/sub/resourceGroups/tea', `${id}/secrets/child`];
    const [result] = analyzeVault(vault, [other], undefined, true);
    expect(result.recommendations[0].roleNames).toEqual([]);
    expect(result.existingCoverage).toBeUndefined();
    other.properties.assignableScopes.push('/subscriptions/sub/resourceGroups/TEAM/');
    expect(analyzeVault(vault, [other], undefined, true)[0].recommendations[0].roleNames).toEqual(['Other']);
  });

  it('refuses inactive policies and distinguishes an empty policy from existing access', () => {
    expect(() => analyzeVault({ ...vault, enableRbacAuthorization: true }, [reader], [], true)).toThrow(/inactive/);
    const [empty] = analyzeVault({ ...vault, accessPolicies: [makePolicy({})] }, [reader], [], true);
    expect(empty.existingCoverage?.isFullyCovered).toBe(false);
    expect(empty.recommendations[0]).toMatchObject({ confidence: 100, roleNames: [], missingPermissions: [] });
  });

  it('counts certificate release as excess for wildcard roles but never expands it from legacy All', () => {
    const [result] = analyzePolicies([makePolicy({ certificates: ['All'] })], [
      makeRole('Officer', ['Microsoft.KeyVault/vaults/certificates/*']),
    ]);
    expect(result.recommendations[0].excessPermissions).toContain('Microsoft.KeyVault/vaults/certificates/release/action');
  });
});

describe('analyzePolicies — legacy verb → RBAC expansion', () => {
  it('maps a single legacy verb to its RBAC data action and reports full coverage', () => {
    const policy = makePolicy({ secrets: ['Get'] });
    const role = makeRole('Exact Get', [ACTIONS.SECRET_GET]);

    const [analysis] = analyzePolicies([policy], [role]);
    // All three strategies collapse to the same single role, so they merge into one rec.
    expect(analysis.recommendations).toHaveLength(1);
    const rec = analysis.recommendations[0];
    expect(rec.coveredPermissions).toContain(ACTIONS.SECRET_GET);
    expect(rec.missingPermissions).toEqual([]);
    expect(rec.confidence).toBe(100);
    expect(rec.strategy).toContain('/'); // merged label e.g. "Max Coverage / Minimize Excess / Balanced"
  });

  it('expands "Set" into two RBAC actions (setSecret + update)', () => {
    const policy = makePolicy({ secrets: ['Set'] });
    const role = makeRole('Setter', [ACTIONS.SECRET_SET, ACTIONS.SECRET_UPDATE]);

    const [analysis] = analyzePolicies([policy], [role]);
    const rec = analysis.recommendations[0];
    expect(new Set(rec.coveredPermissions)).toEqual(
      new Set([ACTIONS.SECRET_SET, ACTIONS.SECRET_UPDATE])
    );
    expect(rec.missingPermissions).toEqual([]);
  });

  it('treats "All" in a category as every mapped action except privileged Purge', () => {
    const policy = makePolicy({ secrets: ['All'] });
    const admin = makeRole('Admin', [ACTIONS.VAULT_WILDCARD]);

    const [analysis] = analyzePolicies([policy], [admin]);
    const rec = analysis.recommendations[0];
    expect(rec.coveredPermissions).toContain(ACTIONS.SECRET_GET);
    expect(rec.coveredPermissions).not.toContain(ACTIONS.SECRET_PURGE);
    expect(rec.excessPermissions).toContain(ACTIONS.SECRET_PURGE);
    expect(rec.missingPermissions).toEqual([]);
    expect(rec.confidence).toBe(100);
  });

  it('ignores roles with no Key Vault data actions', () => {
    const policy = makePolicy({ secrets: ['Get'] });
    const nonKv = makeRole('Storage Blob Reader', [
      'Microsoft.Storage/storageAccounts/blobServices/containers/read',
    ]);

    const [analysis] = analyzePolicies([policy], [nonKv]);
    // No KV role → "No Match" path.
    const rec = analysis.recommendations[0];
    expect(rec.roleNames).toEqual([]);
    expect(rec.confidence).toBe(0);
    expect(rec.missingPermissions).toContain(ACTIONS.SECRET_GET);
  });
});

describe('runWeightedAnalysis — strategy scoring differentiation', () => {
  // required = {getSecret, setSecret, update}; exact role misses `update`, star role covers all
  // but adds excess. This separates the three strategies.
  const required = new Set([ACTIONS.SECRET_GET, ACTIONS.SECRET_SET, ACTIONS.SECRET_UPDATE]);
  const exact = makeRole('ExactRole', [ACTIONS.SECRET_GET, ACTIONS.SECRET_SET]);
  const star = makeRole('StarRole', [ACTIONS.SECRETS_WILDCARD]);

  it('Max Coverage prioritises full coverage even with excess', () => {
    const rec = runWeightedAnalysis(required, [exact, star], strategyConfig('Max Coverage'));
    expect(rec.roleNames).toEqual(['StarRole']);
    expect(rec.missingPermissions).toEqual([]);
    expect(rec.confidence).toBe(100);
  });

  it('Minimize Excess avoids over-grant, leaving a gap', () => {
    const rec = runWeightedAnalysis(required, [exact, star], strategyConfig('Minimize Excess'));
    expect(rec.roleNames).toEqual(['ExactRole']);
    expect(rec.missingPermissions).toEqual([ACTIONS.SECRET_UPDATE]);
    expect(rec.confidence).toBe(67); // 2 of 3
  });

  it('Balanced lands on the low-excess option here', () => {
    const rec = runWeightedAnalysis(required, [exact, star], strategyConfig('Balanced'));
    expect(rec.roleNames).toEqual(['ExactRole']);
    expect(rec.confidence).toBe(67);
  });

  it('counts wildcard excess against the known action universe', () => {
    const rec = runWeightedAnalysis(required, [star], strategyConfig('Max Coverage'));
    // secrets/* also grants the other 6 known secret actions not in the requirement.
    expect(rec.excessPermissions).toContain(ACTIONS.SECRET_DELETE);
    expect(rec.excessPermissions).toContain(ACTIONS.SECRET_PURGE);
    expect(rec.excessPermissions).toContain(ACTIONS.SECRET_LIST);
    expect(rec.excessPermissions).toHaveLength(6);
  });
});

describe('runWeightedAnalysis — wildcard matching subtleties', () => {
  it('accepts global and embedded Key Vault wildcards', () => {
    const policy = makePolicy({ secrets: ['Get'] });
    for (const action of ['*', 'Microsoft.KeyVault/*/secrets/*']) {
      const [analysis] = analyzePolicies([policy], [makeRole('Wildcard', [action])]);
      expect(analysis.recommendations[0].missingPermissions).toEqual([]);
    }
  });

  it('secrets/* matches children but NOT a sibling prefix (secretsbackup)', () => {
    const sibling = 'Microsoft.KeyVault/vaults/secretsbackup/read';
    const required = new Set([ACTIONS.SECRET_GET, sibling]);
    const star = makeRole('StarRole', [ACTIONS.SECRETS_WILDCARD]);

    const rec = runWeightedAnalysis(required, [star], strategyConfig('Max Coverage'));
    expect(rec.coveredPermissions).toContain(ACTIONS.SECRET_GET);
    expect(rec.missingPermissions).toContain(sibling);
  });

  describe('analysis safety and search bounds', () => {
    it('rejects unknown permissions rather than reporting full coverage', () => {
      for (const permission of ['GetTypo', 'constructor', '__proto__', ' All ']) {
        const policy = makePolicy({ secrets: ['Get', permission] });
        expect(() => analyzePolicies([policy], [makeRole('Get', [ACTIONS.SECRET_GET])]))
          .toThrow(/Unsupported permission/);
        expect(() => analyzeExistingCoverage(policy, [], [], '/vaults/v'))
          .toThrow(/Unsupported permission/);
      }
    });

    it('combines more than four roles when each covers a distinct action', () => {
      const verbs = ['Get', 'Delete', 'Recover', 'Backup', 'Restore'];
      const actions = ['getSecret/action', 'delete', 'recover/action', 'backup/action', 'restore/action'];
      const roles = actions.map((action) => makeRole(action, [`Microsoft.KeyVault/vaults/secrets/${action}`]));
      const [analysis] = analyzePolicies([makePolicy({ secrets: verbs })], roles);
      expect(analysis.recommendations[0].roleNames).toHaveLength(5);
      expect(analysis.recommendations[0].missingPermissions).toEqual([]);
    });

    it('handles a large set of equivalent roles without enumerating subsets', () => {
      const roles = Array.from({ length: 1000 }, (_, i) => makeRole(`Reader ${i}`, [ACTIONS.SECRET_GET]));
      const [analysis] = analyzePolicies([makePolicy({ secrets: ['Get'] })], roles);
      expect(analysis.recommendations[0].roleNames).toEqual(['Reader 0']);
      expect(analysis.recommendations[0].confidence).toBe(100);
    }, 1000);
  });

  it('respects notDataActions exclusions on wildcard roles', () => {
    const required = new Set([ACTIONS.SECRET_GET, ACTIONS.SECRET_DELETE]);
    const role = makeRole('NoDelete', [ACTIONS.SECRETS_WILDCARD], {
      notDataActions: [ACTIONS.SECRET_DELETE],
    });

    const rec = runWeightedAnalysis(required, [role], strategyConfig('Max Coverage'));
    expect(rec.coveredPermissions).toContain(ACTIONS.SECRET_GET);
    expect(rec.missingPermissions).toContain(ACTIONS.SECRET_DELETE);
  });

  it('unions permission entries without treating their exclusions as role-wide denies', () => {
    const role = makeRole('Restored Get', [ACTIONS.SECRETS_WILDCARD], {
      notDataActions: [ACTIONS.SECRET_GET],
    });
    role.properties.permissions.push(makeRole('Get', [ACTIONS.SECRET_GET]).properties.permissions[0]);
    const rec = runWeightedAnalysis(new Set([ACTIONS.SECRET_GET]), [role], strategyConfig('Max Coverage'));
    expect(rec.missingPermissions).toEqual([]);
  });

  it('returns a No Match when nothing meets the strategy threshold', () => {
    const required = new Set([ACTIONS.SECRET_GET]);
    const irrelevant = makeRole('KeysOnly', [ACTIONS.KEY_READ]);

    const rec = runWeightedAnalysis(required, [irrelevant], strategyConfig('Minimize Excess'));
    expect(rec.roleName).toBe('No Match');
    expect(rec.roleNames).toEqual([]);
    expect(rec.confidence).toBe(0);
  });
});

describe('analyzePolicies — duplicate strategy merging', () => {
  it('does not merge a comma-bearing role name with a different multi-role combination', () => {
    // One extra role costs less than one excess action for every strategy except Max Coverage,
    // whose third role (0.2) outweighs the single role's purge excess (0.15).
    const roles = [
      makeRole('A,B,C', [ACTIONS.SECRET_GET, ACTIONS.SECRET_DELETE, ACTIONS.SECRET_RECOVER, ACTIONS.SECRET_PURGE]),
      makeRole('A', [ACTIONS.SECRET_GET]),
      makeRole('B', [ACTIONS.SECRET_DELETE]),
      makeRole('C', [ACTIONS.SECRET_RECOVER]),
    ];
    const [analysis] = analyzePolicies([makePolicy({ secrets: ['Get', 'Delete', 'Recover'] })], roles);
    expect(analysis.recommendations).toHaveLength(2);
    const narrow = analysis.recommendations.find((rec) => rec.roleNames.length === 3);
    expect(narrow?.strategy).toContain('Minimize Excess');
    expect(narrow?.excessPermissions).toEqual([]);
    expect(analysis.recommendations.find((rec) => rec.roleNames[0] === 'A,B,C')?.strategy)
      .toBe('Max Coverage');
  });

  it('merges strategies that yield identical role sets into one labelled recommendation', () => {
    const policy = makePolicy({ secrets: ['Get'] });
    const role = makeRole('Exact Get', [ACTIONS.SECRET_GET]);

    const [analysis] = analyzePolicies([policy], [role]);
    expect(analysis.recommendations).toHaveLength(1);
    expect(analysis.recommendations[0].strategy).toBe(
      'Max Coverage / Minimize Excess / Balanced'
    );
  });

  it('keeps distinct recommendations when strategies disagree', () => {
    const policy = makePolicy({ secrets: ['Get', 'Set'] });
    const exact = makeRole('ExactRole', [ACTIONS.SECRET_GET, ACTIONS.SECRET_SET]);
    const star = makeRole('StarRole', [ACTIONS.SECRETS_WILDCARD]);

    const [analysis] = analyzePolicies([policy], [exact, star]);
    expect(analysis.recommendations).toHaveLength(2);
    expect(byRoleNames(analysis.recommendations, ['StarRole'])?.strategy).toBe('Max Coverage');
    expect(byRoleNames(analysis.recommendations, ['ExactRole'])?.strategy).toBe(
      'Minimize Excess / Balanced'
    );
  });
});

describe('analyzeExistingCoverage — RBAC scope inheritance', () => {
  const VAULT = '/subscriptions/s/resourceGroups/rg/providers/Microsoft.KeyVault/vaults/v';
  const policy = makePolicy({ secrets: ['Get'] }, { objectId: 'user1' });
  const roleDefGuid = 'guid-secret-get';
  const role = makeRole('Secret Getter', [ACTIONS.SECRET_GET], { name: roleDefGuid });
  const roleDefId = `/subscriptions/s/providers/Microsoft.Authorization/roleDefinitions/${roleDefGuid}`;

  it('counts an assignment scoped directly to the vault', () => {
    const res = analyzeExistingCoverage(
      policy,
      [makeAssignment('user1', roleDefId, VAULT)],
      [role],
      VAULT
    );
    expect(res.isFullyCovered).toBe(true);
    expect(res.coveredPermissions).toContain(ACTIONS.SECRET_GET);
  });

  it('counts a root-scoped assignment (inherits down to everything)', () => {
    const res = analyzeExistingCoverage(
      policy,
      [makeAssignment('user1', roleDefId, '/')],
      [role],
      VAULT
    );
    expect(res.isFullyCovered).toBe(true);
  });

  it('counts an ancestor (subscription) scope', () => {
    const res = analyzeExistingCoverage(
      policy,
      [makeAssignment('user1', roleDefId, '/subscriptions/s')],
      [role],
      VAULT
    );
    expect(res.isFullyCovered).toBe(true);
  });

  it('does NOT count an assignment scoped to a child resource', () => {
    const res = analyzeExistingCoverage(
      policy,
      [makeAssignment('user1', roleDefId, `${VAULT}/secrets/single-secret`)],
      [role],
      VAULT
    );
    expect(res.isFullyCovered).toBe(false);
    expect(res.missingPermissions).toContain(ACTIONS.SECRET_GET);
  });

  it('ignores assignments for a different principal', () => {
    const res = analyzeExistingCoverage(
      policy,
      [makeAssignment('someone-else', roleDefId, VAULT)],
      [role],
      VAULT
    );
    expect(res.isFullyCovered).toBe(false);
    expect(res.roleMatches).toEqual([]);
  });

  it('ignores assignments without scope and matches identifiers case-insensitively', () => {
    expect(analyzeExistingCoverage(policy, [makeAssignment('user1', roleDefId, '')], [role], VAULT).isFullyCovered)
      .toBe(false);
    expect(analyzeExistingCoverage(policy, [makeAssignment('USER1', roleDefId.toUpperCase(), VAULT)], [role], VAULT).isFullyCovered)
      .toBe(true);
  });
});
