import React, { useState } from 'react';
import { KeyVault, RoleDefinition } from '../../core/types';
import { parseKeyVaultResponse } from '../../azure/parsers';
import { parseRolesJson } from '../../core/roles/normalization';
import { defaultPermissionCatalog } from '../../core/analysis/permissionCatalog';
import { isKeyVaultDataRole } from '../../core/analysis/coverage';
import { parseVaultResourceId } from '../../core/export/tabular';
import { ArrowLeftIcon, CheckCircleIcon } from '../icons';
import { CopyableCommand } from '../primitives/CopyableCommand';

interface OfflineInputPageProps {
  onStart: (vaults: KeyVault[], roles: RoleDefinition[]) => void;
  onBack: () => void;
}

export const OfflineInputPage: React.FC<OfflineInputPageProps> = ({
  onStart,
  onBack,
}) => {
  const [vaultJson, setVaultJson] = useState('');
  const [roleJson, setRoleJson] = useState('');
  const [targetResourceId, setTargetResourceId] = useState('');
  const [error, setError] = useState<string | null>(null);

  const handleStart = () => {
    setError(null);

    try {
      if (!vaultJson.trim() || !roleJson.trim()) {
        throw new Error('Both Vault Data and Role Data are required.');
      }

      const vaults = parseOfflineVaults(JSON.parse(vaultJson), targetResourceId.trim());
      const roles = parseRolesJson(roleJson).filter(isKeyVaultDataRole);
      if (!roles.length) throw new Error('No Key Vault data roles found. Check the role definitions JSON.');
      onStart(vaults, roles);
    } catch (e: unknown) {
      console.error(e);
      setError(e instanceof Error ? e.message : 'Unable to read the supplied data.');
    }
  };

  const vaultCommand =
    'az keyvault show --name <vault-name> --resource-group <resource-group> -o json';
  const roleCommand = 'az role definition list --scope <vault-resource-id> -o json';

  return (
    <div className="min-h-[calc(100svh-3rem)] flex items-start justify-center p-3 bg-neutral-100 dark:bg-neutral-900 sm:items-center sm:p-4">
      <div className="my-4 w-full max-w-4xl rounded-lg border border-neutral-200 bg-white p-4 shadow-fluent dark:border-neutral-700 dark:bg-neutral-800 sm:my-8 sm:p-8">
        <div className="flex items-start gap-3 mb-6 sm:items-center sm:gap-4">
          <button
            onClick={onBack}
            className="p-2 hover:bg-neutral-100 dark:hover:bg-neutral-700 rounded-full transition-colors"
            aria-label="Back"
          >
            <ArrowLeftIcon className="w-5 h-5 text-neutral-700 dark:text-neutral-400" />
          </button>
          <div>
            <h2 className="text-2xl font-semibold text-neutral-900 dark:text-white">
              Offline Mode
            </h2>
            <p className="text-neutral-700 dark:text-neutral-400 text-sm">
              Manually provide JSON data to run analysis without connecting to Azure.
            </p>
          </div>
        </div>

        <div className="space-y-6">
          {/* Vault Input */}
          <div>
            <label htmlFor="offline-policies" className="block text-sm font-bold text-neutral-800 dark:text-neutral-200 mb-1.5">
              1. Key Vault or Access Policies JSON <span className="text-red-500">*</span>
            </label>
            <p className="text-xs text-neutral-700 dark:text-neutral-400 mb-2">
              Run this command for a specific Key Vault:
            </p>
            <CopyableCommand command={vaultCommand} commandId="vault" />
            <textarea
              id="offline-policies"
              value={vaultJson}
              onChange={(e) => setVaultJson(e.target.value)}
              placeholder="Paste Access Policies JSON here..."
              className="w-full h-36 p-3 font-mono text-xs rounded-sm bg-neutral-50 dark:bg-neutral-900 border border-neutral-300 dark:border-neutral-700 focus:border-brand-600 focus:ring-1 focus:ring-brand-600 outline-none resize-y sm:h-48"
            />
          </div>

          {/* Role Input */}
          <div>
            <label htmlFor="offline-roles" className="block text-sm font-bold text-neutral-800 dark:text-neutral-200 mb-1.5">
              2. Role Definitions JSON <span className="text-red-500">*</span>
            </label>
            <p className="text-xs text-neutral-700 dark:text-neutral-400 mb-2">
              Use the vault ID from step 1 to list roles at the target scope:
            </p>
            <CopyableCommand command={roleCommand} commandId="role" />
            <textarea
              id="offline-roles"
              value={roleJson}
              onChange={(e) => setRoleJson(e.target.value)}
              placeholder="Paste Role Definitions JSON here..."
              className="w-full h-36 p-3 font-mono text-xs rounded-sm bg-neutral-50 dark:bg-neutral-900 border border-neutral-300 dark:border-neutral-700 focus:border-brand-600 focus:ring-1 focus:ring-brand-600 outline-none resize-y sm:h-48"
            />
          </div>

          <div>
            <label htmlFor="offline-target" className="block text-sm font-bold text-neutral-800 dark:text-neutral-200 mb-1.5">
              Target vault resource ID (optional)
            </label>
            <input
              id="offline-target"
              value={targetResourceId}
              onChange={(event) => setTargetResourceId(event.target.value)}
              placeholder="/subscriptions/<guid>/resourceGroups/<group>/providers/Microsoft.KeyVault/vaults/<name>"
              className="w-full p-3 font-mono text-xs rounded-sm bg-neutral-50 dark:bg-neutral-900 border border-neutral-300 dark:border-neutral-700 focus:ring-1 focus:ring-brand-600"
              aria-describedby="offline-target-help"
            />
            <p id="offline-target-help" className="mt-2 text-xs text-neutral-700 dark:text-neutral-300">
              For policy-only input, provide the real vault ID to enable PowerShell export.
              Analysis and data reports work without it. Full vault JSON already includes its target.
            </p>
          </div>

          {error && (
            <div role="alert" className="p-3 bg-red-50 dark:bg-red-900/20 text-red-600 text-sm font-medium border border-red-200 dark:border-red-900 rounded">
              {error}
            </div>
          )}
        </div>

        <div className="pt-6 mt-4 border-t border-neutral-200 dark:border-neutral-700 flex justify-end">
          <button
            onClick={handleStart}
            className="w-full bg-brand-600 hover:bg-brand-700 text-white font-semibold py-2 px-6 rounded-sm transition-colors flex items-center justify-center gap-2 shadow-sm sm:w-auto"
          >
            <CheckCircleIcon className="w-4 h-4" /> Analyze
          </button>
        </div>
      </div>
    </div>
  );
};

export function parseOfflineVaults(input: unknown, target: string): KeyVault[] {
  const entries: unknown[] = Array.isArray(input) ? input
    : input && typeof input === 'object' && 'value' in input && Array.isArray(input.value)
      ? input.value : [input];
  const first = entries[0];
  if (!first || typeof first !== 'object') throw new Error('Provide a vault or a nonempty list of access policies.');
  const policyOnly = 'objectId' in first || 'permissions' in first;
  const targetName = target && parseVaultResourceId(target).vaultName;
  const vaults = policyOnly ? [{
    ...parseKeyVaultResponse({
      id: target || '/subscriptions/offline-sub/resourceGroups/offline-rg/providers/Microsoft.KeyVault/vaults/Offline-Vault-Input',
      name: targetName || 'Offline-Vault-Input',
      location: 'unknown',
      properties: { accessPolicies: entries },
    }, {}),
    syntheticScope: !target,
  }] : entries.map((entry) => parseKeyVaultResponse(entry, {}));

  const seen = new Set<string>();
  for (const vault of vaults) {
    const id = vault.id.toLowerCase();
    if (target && id !== target.toLowerCase()) {
      throw new Error('Target vault resource ID conflicts with the supplied vault JSON. Clear the target or correct the data.');
    }
    if (seen.has(id)) throw new Error(`Duplicate vault ID: ${vault.id}.`);
    seen.add(id);
    if (id.startsWith('/subscriptions/') && !id.endsWith(`/vaults/${vault.name.toLowerCase()}`)) {
      throw new Error(`Vault name "${vault.name}" does not match its resource ID.`);
    }
    vault.accessPolicies.forEach((policy) => defaultPermissionCatalog.getRequiredActions(policy));
  }
  return vaults;
}
