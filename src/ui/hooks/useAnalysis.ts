import { useState, useCallback, useMemo } from 'react';
import {
  KeyVault,
  RoleDefinition,
  RoleAssignment,
  MigrationAnalysis,
  IdentityType,
} from '../../core/types';
import { analyzeVault } from '../../core/analysis/engine';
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
  selectedRoles: Record<string, number>;
  setSelectedRoles: React.Dispatch<React.SetStateAction<Record<string, number>>>;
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
  const [results, setResults] = useState<MigrationAnalysis[]>([]);
  const [selectedRoles, setSelectedRoles] = useState<Record<string, number>>({});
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

    const enhancedAnalysis = analyzeVault(selectedVault, availableRoles, roleAssignments, includeCustomRoles, planFromScratch);
    const defaults: Record<string, number> = {};
    enhancedAnalysis.forEach((analysis) => {
      const key = getPolicyKey(analysis.originalPolicy);
      defaults[key] = Math.max(0, pickRecommendedIndex(analysis.recommendations));
    });

    setResults(enhancedAnalysis);
    setSelectedRoles(defaults);
    setManualSelection(null);
  }, [selectedVault, includeCustomRoles, planFromScratch, roleAssignments, availableRoles]);

  const clearResults = useCallback(() => {
    setResults([]);
    setSelectedRoles({});
    setManualSelection(null);
  }, []);

  return {
    results,
    selectedRoles,
    setSelectedRoles,
    selectedForExport,
    setSelectedForExport,
    runAnalysis,
    clearResults,
  };
};
