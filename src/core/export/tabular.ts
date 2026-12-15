import { MigrationAnalysis, IdentityType } from '../types';
import { selectedRecommendationIndex } from '../identity/policyKey';
import {
  describeIdentity,
  displayIdentityType,
  isCompoundIdentity,
  resolveIdentityType,
} from '../identity/identity';

// Escape a value for safe inclusion in a CSV cell.
// - Doubles embedded quotes (RFC 4180) so names containing `"` don't corrupt the row.
// - Neutralizes spreadsheet formula injection by prefixing values that begin with =, +, -, @, tab or CR.
const csvCell = (value: string | number): string => {
  let s = String(value ?? '');
  if (/^[=+\-@\t\r]/.test(s)) {
    s = `'${s}`;
  }
  return `"${s.replace(/"/g, '""')}"`;
};

// Escape a value for a PowerShell double-quoted string literal.
// PowerShell recognizes smart double quotes as delimiters too; escape them before interpolation.
const psEscape = (value: string | number): string =>
  String(value ?? '')
    .replace(/`/g, '``')
    .replace(/["\u201c\u201d\u201e]/g, '`$&')
    .replace(/\$/g, '`$')
    .replace(/[\r\n]+/g, ' ');

// Flatten a value for use in a single-line PowerShell comment.
const psComment = (value: string | number): string =>
  String(value ?? '').replace(/[\r\n]+/g, ' ');

export const exportToCSV = (
  results: MigrationAnalysis[],
  selectedRoles: Record<string, number>,
  resolvedNames: Record<string, { name: string; type: IdentityType }>
): string => {
  const headers = ['Identity Name', 'Object ID', 'Type', 'Strategy', 'Recommended Role', 'Confidence', 'Missing Permissions', 'Excess Permissions'];

  const rows = results.map((r) => {
    const rec = r.recommendations[selectedRecommendationIndex(r, selectedRoles)];
    const { displayName } = describeIdentity(r.originalPolicy, resolvedNames, { fallbackName: 'Unknown' });
    const type = displayIdentityType(r.originalPolicy, resolvedNames);

    return [
      displayName ?? 'Unknown',
      r.originalPolicy.objectId,
      type,
      rec.strategy,
      rec.roleName,
      `${rec.confidence}%`,
      rec.missingPermissions.length.toString(),
      rec.excessPermissions.length.toString(),
    ];
  });

  return [
    headers.join(','),
    ...rows.map((row) => row.map(csvCell).join(',')),
  ].join('\n');
};

export const exportToJSON = (
  results: MigrationAnalysis[],
  selectedRoles: Record<string, number>,
  resolvedNames: Record<string, { name: string; type: IdentityType }>
): string => {
  const exportData = results.map((r) => {
    const rec = r.recommendations[selectedRecommendationIndex(r, selectedRoles)];
    const { displayName, appName } = describeIdentity(r.originalPolicy, resolvedNames, { fallbackName: 'Unknown' });

    return {
      identity: {
        objectId: r.originalPolicy.objectId,
        name: displayName ?? 'Unknown',
        type: displayIdentityType(r.originalPolicy, resolvedNames),
        applicationId: r.originalPolicy.applicationId,
        applicationName: appName,
      },
      originalPermissions: r.originalPolicy.permissions,
      planFromScratch: r.planFromScratch,
      existingCoverage: r.existingCoverage,
      recommendation: {
        strategy: rec.strategy,
        roleName: rec.roleName,
        roleNames: rec.roleNames,
        confidence: rec.confidence,
        coveredPermissions: rec.coveredPermissions,
        missingPermissions: rec.missingPermissions,
        excessPermissions: rec.excessPermissions,
        roleBreakdown: rec.roleBreakdown,
      },
    };
  });

  return JSON.stringify(exportData, null, 2);
};

/** Validate a full vault scope syntactically; this does not verify its existence in Azure. */
export const parseVaultResourceId = (
  resourceId: string
): { subscriptionId: string; vaultName: string } => {
  const match = /^\/subscriptions\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/resourceGroups\/([^/]+)\/providers\/Microsoft\.KeyVault\/vaults\/([a-z][a-z0-9-]{1,22}[a-z0-9])$/i.exec(resourceId);
  if (
    !match || match[0] !== resourceId
    || !/^[\p{L}\p{N}_.()-]{1,90}$/u.test(match[2])
    || match[2].endsWith('.') || match[3].includes('--')
  ) {
    throw new Error(
      'Provide a valid full Key Vault resource ID: /subscriptions/<subscription-guid>/resourceGroups/<resource-group>/providers/Microsoft.KeyVault/vaults/<vault-name>. Copy the Resource ID from the target vault in Azure; offline placeholder scopes cannot be used for PowerShell export.'
    );
  }
  return { subscriptionId: match[1], vaultName: match[3] };
};

export const exportToPowerShell = (
  results: MigrationAnalysis[],
  selectedRoles: Record<string, number>,
  resolvedNames: Record<string, { name: string; type: IdentityType }>,
  scope: string
): string => {
  const { vaultName, subscriptionId } = parseVaultResourceId(scope);
  const script = [`# Azure Key Vault RBAC Migration Script
# Generated: ${new Date().toISOString()}
# Vault: ${psComment(vaultName)}
# Subscription: ${psComment(subscriptionId)}

# WARNING: Review this script carefully before running!
# This script will create role assignments for the Key Vault.
# It never removes existing assignments. Review obsolete roles separately.
# Safe to re-run: assignments already effective at the vault are skipped.
# Authenticate with Connect-AzAccount in the target tenant before running.

$ErrorActionPreference = "Stop"
$vaultName = "${psEscape(vaultName)}"
$subscriptionId = "${psEscape(subscriptionId)}"
$scope = "${psEscape(scope)}"

Set-AzContext -SubscriptionId $subscriptionId -ErrorAction Stop | Out-Null

# Get-AzRoleAssignment -Scope also returns assignments below the vault (single secrets, keys or
# certificates), which don't grant vault-wide access. Only the vault and the scopes above it count.
function Test-AssignedAtVault([string]$ObjectId, [string]$RoleName) {
  $matching = @(Get-AzRoleAssignment -ObjectId $ObjectId -RoleDefinitionName $RoleName -Scope $scope -ErrorAction Stop |
    Where-Object { "$scope/".StartsWith("$($_.Scope.TrimEnd('/'))/", [StringComparison]::OrdinalIgnoreCase) })
  if ($matching | Where-Object { -not $_.Condition }) { return $true }
  if ($matching.Count) { throw "Review conditional assignment for $ObjectId and $RoleName before continuing." }
  return $false
}

Write-Host "Starting RBAC migration for Key Vault: $vaultName" -ForegroundColor Green
Write-Host ""

`];

  // Categorize results by identity type
  const categorized: Record<string, MigrationAnalysis[]> = {
    'Applications & Service Principals': [],
    'Compound Identities': [],
    'Groups': [],
    'Users': [],
    'Unknown Identities': [],
  };

  results.forEach((r) => {
    const type = resolveIdentityType(r.originalPolicy, resolvedNames);

    // Compound identities have both objectId and applicationId
    if (isCompoundIdentity(r.originalPolicy)) {
      categorized['Compound Identities'].push(r);
    } else if (type === 'Application' || type === 'ServicePrincipal') {
      categorized['Applications & Service Principals'].push(r);
    } else if (type === 'Group') {
      categorized['Groups'].push(r);
    } else if (type === 'User') {
      categorized['Users'].push(r);
    } else {
      categorized['Unknown Identities'].push(r);
    }
  });

  const generateIdentityScript = (r: MigrationAnalysis) => {
    const { displayName } = describeIdentity(r.originalPolicy, resolvedNames, { fallbackName: 'Unknown' });
    script.push(`# ${psComment(displayName ?? 'Unknown')} (${psComment(r.originalPolicy.objectId)})`);

    if (isCompoundIdentity(r.originalPolicy)) {
      script.push(`# SKIPPED: Compound policy (applicationId: ${psComment(r.originalPolicy.applicationId!)}) requires manual migration. RBAC role assignments cannot preserve the application restriction; no assignment emitted.`);
      script.push('');
      return;
    }
    if (!r.planFromScratch && r.existingCoverage?.isFullyCovered) {
      script.push('# SKIPPED: Already fully covered by existing direct-principal RBAC assignments; no additional assignment needed.');
      script.push('');
      return;
    }

    if (r.existingCoverage?.conditionalRoles?.length) {
      script.push(`# SKIPPED: Conditional RBAC assignment requires manual review: ${psComment(r.existingCoverage.conditionalRoles.join(', '))}.`);
      script.push('');
      return;
    }

    const rec = r.recommendations[selectedRecommendationIndex(r, selectedRoles)];
    script.push(`# Strategy: ${psComment(rec.strategy)} | Confidence: ${rec.confidence}%`);

    if (rec.roleNames && rec.roleNames.length > 0) {
      rec.roleNames.forEach((roleName) => {
        if (!r.planFromScratch && r.existingCoverage?.roleMatches.some(
          (match) => match.roleName.toLowerCase() === roleName.toLowerCase()
        )) {
          script.push(`# SKIPPED: Role "${psComment(roleName)}" is already present in direct-principal RBAC coverage; no duplicate assignment emitted.`);
          return;
        }
        const objectId = psEscape(r.originalPolicy.objectId);
        const role = psEscape(roleName);
        // Re-runnable: skip assignments already effective at the vault (at or above its scope).
        script.push(`if (Test-AssignedAtVault -ObjectId "${objectId}" -RoleName "${role}") {`);
        script.push(`  Write-Host "Already assigned: ${role} -> ${objectId}"`);
        script.push(`} else {`);
        script.push(`  New-AzRoleAssignment \``);
        script.push(`    -ObjectId "${objectId}" \``);
        script.push(`    -RoleDefinitionName "${role}" \``);
        script.push(`    -Scope $scope \``);
        script.push(`    -ErrorAction Stop | Out-Null`);
        script.push(`}`);
      });
    } else if (rec.missingPermissions.length > 0) {
      script.push(`# No matching role found for this identity`);
    } else {
      script.push('# SKIPPED: No permissions requested.');
    }

    if (rec.missingPermissions.length > 0) {
      script.push(`# WARNING: ${rec.missingPermissions.length} permissions will NOT be covered:`);
      rec.missingPermissions.forEach((perm) => {
        script.push(`#   - ${psComment(perm)}`);
      });
    }

    if (rec.excessPermissions.length > 0) {
      script.push(`# NOTE: Additional permissions that will be granted:`);
      // Build a map of permission -> roles that add it
      const permissionToRoles: Record<string, string[]> = {};
      if (rec.roleBreakdown && rec.roleBreakdown.length > 0) {
        rec.roleBreakdown.forEach((rb) => {
          rb.excess.forEach((perm) => {
            if (!permissionToRoles[perm]) {
              permissionToRoles[perm] = [];
            }
            permissionToRoles[perm].push(rb.roleName);
          });
        });
      }

      rec.excessPermissions.forEach((perm) => {
        const roles = permissionToRoles[perm];
        if (roles && roles.length > 0) {
          script.push(`#   - ${psComment(perm)} (added by: ${psComment(roles.join(', '))})`);
        } else {
          script.push(`#   - ${psComment(perm)}`);
        }
      });
    }

    script.push('');
  };

  Object.entries(categorized).forEach(([category, items]) => {
    if (items.length > 0) {
      script.push(`${'#'.repeat(80)}`);
      script.push(`# ${category} (${items.length})`);
      script.push(`${'#'.repeat(80)}`);
      script.push('');

      items.forEach(generateIdentityScript);
    }
  });

  script.push(`Write-Host "Migration script completed" -ForegroundColor Green`);

  return script.join('\n');
};
