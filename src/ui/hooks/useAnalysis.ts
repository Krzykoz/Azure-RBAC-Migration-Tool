import { useState, useCallback, useMemo } from 'react';
import {
  KeyVault,
  RoleDefinition,
  RoleAssignment,
  MigrationAnalysis,
  MigrationStatus,
  IdentityType,
} from '../../core/types';
import type { AnalysisRequest } from '../../core/analysis/engine';
import { useAnalysisWorker } from './useAnalysisWorker';
import { pickRecommendedIndex } from '../../core/presentation/recommendationPicker';
import { getPolicyKey } from '../../core/identity/policyKey';
import { resolveIdentityType } from '../../core/identity/identity';

interface UseAnalysisProps {
  selectedVault: KeyVault | null;
  availableRoles: RoleDefinition[];
  roleAssignments: RoleAssignment[] | undefined;
  resolvedNames: Record<string, { name: string; type: IdentityType }>;
  includeCustomRoles: boolean;
  planFromScratch?: boolean;
}

interface UseAnalysisResult {
  results: MigrationAnalysis[];
  status: MigrationStatus;
  error: string | null;
  selectedRoles: Record<string, number>;
  selectRole: (policyKey: string, index: number) => void;
  selectedForExport: Set<string>;
  setSelectedForExport: React.Dispatch<React.SetStateAction<Set<string>>>;
  runAnalysis: () => void;
  clearResults: () => void;
}

/** Owns analysis execution and the per-row strategy/export selection state. */
export const useAnalysis = ({
  selectedVault,
  availableRoles,
  roleAssignments,
  resolvedNames,
  includeCustomRoles,
  planFromScratch,
}: UseAnalysisProps): UseAnalysisResult => {
  const [request, setRequest] = useState<AnalysisRequest | null>(null);
  const { results, status, error } = useAnalysisWorker(request);
  const [overrides, setOverrides] = useState<Record<string, number>>({});
  const selectRole = useCallback((policyKey: string, index: number) => {
    setOverrides((prev) => ({ ...prev, [policyKey]: index }));
  }, []);
  const selectedRoles = useMemo(() => {
    const indices: Record<string, number> = {};
    for (const result of results) {
      const key = getPolicyKey(result.originalPolicy);
      indices[key] = overrides[key] ?? Math.max(0, pickRecommendedIndex(result.recommendations));
    }
    return indices;
  }, [results, overrides]);
  // Use names as they arrive, but freeze the selection once the user edits it.
  const [manualSelection, setManualSelection] = useState<Set<string> | null>(null);
  const selectedForExport = useMemo(() => manualSelection ?? new Set(
    results.filter((r) => resolveIdentityType(r.originalPolicy, resolvedNames) !== 'Unknown')
      .map((r) => getPolicyKey(r.originalPolicy))
  ), [manualSelection, results, resolvedNames]);
  const setSelectedForExport: UseAnalysisResult['setSelectedForExport'] = (update) => {
    setManualSelection((prev) => typeof update === 'function' ? update(prev ?? selectedForExport) : update);
  };

  const runAnalysis = useCallback(() => {
    if (!selectedVault) throw new Error('Select a Key Vault before running analysis.');

    setRequest({
      vault: selectedVault, roles: availableRoles, assignments: roleAssignments,
      includeCustomRoles, planFromScratch,
    });
    setOverrides({});
    setManualSelection(null);
  }, [selectedVault, includeCustomRoles, planFromScratch, roleAssignments, availableRoles]);

  const clearResults = useCallback(() => {
    setRequest(null);
    setOverrides({});
    setManualSelection(null);
  }, []);

  return {
    results,
    status,
    error,
    selectedRoles,
    selectRole,
    selectedForExport,
    setSelectedForExport,
    runAnalysis,
    clearResults,
  };
};
