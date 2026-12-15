import React, { useState, useEffect } from 'react';
import { MigrationStatus, KeyVault, RoleDefinition, Subscription } from '../../core/types';
import { useAzureData } from '../hooks/useAzureData';
import { useAnalysis } from '../hooks/useAnalysis';
import { useExport, EXPORT_FORMATS } from '../hooks/useExport';
import { ArrowRightIcon, ShieldCheckIcon, CheckCircleIcon, DownloadIcon, LoaderIcon } from '../icons';
import { SidePanel } from '../components/SidePanel';
import { AnalysisResults } from '../components/AnalysisResults';
import { Checkbox } from '../primitives/Checkbox';
import { describeIdentity, isCompoundIdentity } from '../../core/identity/identity';
import { selectedRecommendationIndex } from '../../core/identity/policyKey';

interface DashboardProps {
  armToken: string;
  graphToken?: string;
  theme: 'light' | 'dark';
  offlineData?: { vaults: KeyVault[]; roles: RoleDefinition[] } | null;
}

export const Dashboard: React.FC<DashboardProps> = ({
  armToken,
  graphToken,
  theme,
  offlineData,
}) => {
  const [includeCustomRoles, setIncludeCustomRoles] = useState(true);
  const [planFromScratch, setPlanFromScratch] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);

  const {
    subscriptions,
    selectedSub,
    setSelectedSub,
    vaults,
    selectedVault,
    setSelectedVault,
    availableRoles,
    roleAssignments,
    resolvedNames,
    status: dataStatus,
    progress,
    resolvingNames,
    error: azureError,
    resolveIdentities,
  } = useAzureData({ armToken, graphToken, offlineData });

  const {
    results,
    status: analysisStatus,
    error: analysisError,
    selectedRoles,
    selectRole,
    selectedForExport,
    setSelectedForExport,
    runAnalysis,
    clearResults,
  } = useAnalysis({
    selectedVault,
    availableRoles,
    roleAssignments: offlineData ? undefined : roleAssignments,
    resolvedNames,
    includeCustomRoles,
    planFromScratch,
  });

  const { exportBlocker, handleExport } = useExport({
    results,
    selectedRoles,
    resolvedNames,
    selectedForExport,
    vaultName: selectedVault?.name || '',
    subscriptionId: selectedVault?.id.match(/^\/subscriptions\/([^/]+)\//i)?.[1] || selectedSub?.subscriptionId || '',
    vaultResourceId: selectedVault?.id || '',
    theme,
  });

  const status = dataStatus !== MigrationStatus.IDLE ? dataStatus : analysisStatus;
  const analyzing = status === MigrationStatus.ANALYZING;
  const activeVault = analyzing || status === MigrationStatus.COMPLETE ? selectedVault : null;
  const nextPolicy = activeVault?.accessPolicies[results.length];
  const latest = analyzing ? results.at(-1) : undefined;
  const recommendation = latest?.recommendations[selectedRecommendationIndex(latest, selectedRoles)];

  // Start one batched lookup alongside the worker, not one per incoming row.
  useEffect(() => {
    if (!activeVault || offlineData || !graphToken) return;
    const controller = new AbortController();
    const policies = activeVault.accessPolicies;
    void resolveIdentities(
      policies.map((policy) => policy.objectId),
      policies.filter(isCompoundIdentity).map((policy) => policy.applicationId!),
      controller.signal
    );
    return () => controller.abort();
  }, [activeVault, offlineData, graphToken, resolveIdentities]);

  const resetAnalysis = () => {
    setExportError(null);
    clearResults();
  };

  const handleSelectVault = (vault: KeyVault) => {
    if (vault === selectedVault) return;
    setSelectedVault(vault);
    resetAnalysis();
  };

  const handleSelectSubscription = (sub: Subscription | null) => {
    if (sub === selectedSub) return;
    setSelectedSub(sub);
    resetAnalysis();
  };

  const resetToSubscriptions = () => handleSelectSubscription(null);

  const resetToVaults = () => {
    setSelectedVault(null);
    resetAnalysis();
  };

  const canAnalyze = selectedVault && !selectedVault.enableRbacAuthorization && selectedVault.accessPolicies.length > 0;

  const builtInRoleCount = availableRoles.filter(
    (r) => r.properties.type === 'BuiltInRole'
  ).length;
  const customRoleCount = availableRoles.filter(
    (r) => r.properties.type === 'CustomRole'
  ).length;

  return (
    <div className="max-w-[1600px] mx-auto p-3 sm:p-4 lg:p-6">
      {/* Breadcrumb Navigation */}
      <nav
        aria-label="Breadcrumb"
        className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-neutral-700 dark:text-neutral-400 mb-4 sm:mb-6"
      >
        <button
          onClick={resetToSubscriptions}
          className="hover:underline cursor-pointer focus:outline-none focus:ring-2 focus:ring-brand-600 rounded px-1"
        >
          Home
        </button>
        <span aria-hidden="true">/</span>
        <button
          onClick={resetToSubscriptions}
          className={`hover:underline cursor-pointer focus:outline-none focus:ring-2 focus:ring-brand-600 rounded px-1 ${selectedSub ? 'text-neutral-900 dark:text-white font-semibold' : ''
            }`}
        >
          Subscriptions
        </button>
        {selectedSub && (
          <>
            <span aria-hidden="true">/</span>
            <button
              onClick={resetToVaults}
              className={`max-w-full min-w-0 truncate hover:underline cursor-pointer focus:outline-none focus:ring-2 focus:ring-brand-600 rounded px-1 ${selectedVault ? 'text-neutral-900 dark:text-white font-semibold' : ''
                }`}
            >
              {selectedSub.displayName}
            </button>
          </>
        )}
        {selectedVault && (
          <>
            <span aria-hidden="true">/</span>
            <span className="min-w-0 max-w-full break-all text-neutral-900 dark:text-white font-semibold" aria-current="page">
              {selectedVault.name}
            </span>
          </>
        )}
      </nav>

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 sm:gap-6 items-start">
        {/* Left Column: Selection Panel */}
        <SidePanel
          subscriptions={subscriptions}
          selectedSub={selectedSub}
          onSelectSub={handleSelectSubscription}
          vaults={vaults}
          selectedVault={selectedVault}
          onSelectVault={handleSelectVault}
          isLoading={status === MigrationStatus.LOADING}
        />

        {/* Right Column: Workspace */}
        <div className="xl:col-span-9 min-w-0 bg-white dark:bg-neutral-800 rounded border border-neutral-200 dark:border-neutral-700 shadow-sm min-h-[420px] sm:min-h-[600px] flex flex-col">
          {/* Workspace Header */}
          <div className="px-4 py-4 sm:px-6 border-b border-neutral-200 dark:border-neutral-700 flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:justify-between sm:items-center bg-neutral-50 dark:bg-neutral-800/50">
            <h2 className="min-w-0 break-words text-lg font-semibold text-neutral-900 dark:text-neutral-100">
              {selectedVault ? `Analysis: ${selectedVault.name}` : 'Migration Workspace'}
            </h2>
            <div className="flex w-full flex-col gap-3 sm:w-auto sm:flex-row sm:flex-wrap sm:items-center sm:gap-2">
              {/* Export Menu: a native popover anchored under its button (light dismiss and Esc for free) */}
              {status === MigrationStatus.COMPLETE && (
                <>
                  <span className="text-sm text-neutral-700 dark:text-neutral-300" role="status">
                    {selectedForExport.size} of {results.length} selected
                  </span>
                  <button
                    type="button"
                    popoverTarget="export-menu"
                    className="[anchor-name:--export-menu] w-full px-4 py-1.5 rounded text-sm font-medium bg-neutral-700 hover:bg-neutral-800 text-white flex items-center justify-center gap-2 transition-colors sm:w-auto"
                  >
                    <DownloadIcon className="w-4 h-4" /> Export
                  </button>
                  <div
                    id="export-menu"
                    popover="auto"
                    className="[position-anchor:--export-menu] [top:anchor(bottom)] [right:anchor(right)] bottom-auto left-auto m-0 mt-1 p-0 max-w-xs min-w-[160px] bg-white dark:bg-neutral-800 text-neutral-900 dark:text-neutral-100 border border-neutral-200 dark:border-neutral-700 rounded shadow-lg"
                  >
                    {EXPORT_FORMATS.map((format) => {
                      const blocker = exportBlocker(format);
                      return (
                        <button
                          key={format}
                          type="button"
                          popoverTarget="export-menu"
                          popoverTargetAction="hide"
                          disabled={blocker !== null}
                          onClick={() => {
                            setExportError(null);
                            void handleExport(format).catch((error: unknown) => {
                              setExportError(error instanceof Error ? error.message : 'Unable to generate the export.');
                            });
                          }}
                          className="w-full px-4 py-2 text-left text-sm hover:bg-neutral-100 dark:hover:bg-neutral-700 disabled:cursor-not-allowed disabled:text-neutral-600 disabled:hover:bg-transparent transition-colors"
                        >
                          Export as {format.toUpperCase()}
                          {blocker && <span className="block text-[10px] leading-snug text-neutral-700 dark:text-neutral-400">{blocker}</span>}
                        </button>
                      );
                    })}
                  </div>
                </>
              )}

              {/* Analysis Controls */}
              {canAnalyze && (
                <div className="flex w-full flex-col gap-3 text-sm font-medium sm:w-auto sm:flex-row sm:flex-wrap sm:items-center sm:gap-4">
                  <label className="flex items-center gap-2 cursor-pointer select-none">
                    <Checkbox
                      label="Include Custom Roles"
                      checked={includeCustomRoles}
                      onChange={(checked) => {
                        setIncludeCustomRoles(checked);
                        resetAnalysis();
                      }}
                      disabled={status === MigrationStatus.LOADING || !!azureError}
                    />
                    Include Custom Roles
                  </label>
                  {!offlineData && (
                    <label className="flex items-center gap-2 cursor-pointer select-none">
                      <Checkbox
                        label="Plan from scratch"
                        checked={planFromScratch}
                        onChange={(checked) => {
                          setPlanFromScratch(checked);
                          resetAnalysis();
                        }}
                        disabled={status === MigrationStatus.LOADING || !!azureError}
                      />
                      Plan from scratch
                    </label>
                  )}

                  {/* Analyze Button */}
                  <button
                    onClick={analyzing ? resetAnalysis : runAnalysis}
                    disabled={
                      status === MigrationStatus.COMPLETE ||
                      status === MigrationStatus.LOADING ||
                      !!azureError
                    }
                    className={`w-full justify-center px-4 py-1.5 rounded text-sm font-medium transition-colors flex items-center gap-2 sm:w-auto ${status === MigrationStatus.COMPLETE
                        ? 'bg-green-600 text-white cursor-default'
                        : 'bg-brand-600 hover:bg-brand-700 text-white shadow-sm'
                      }`}
                  >
                    {status === MigrationStatus.COMPLETE ? (
                      <>
                        <CheckCircleIcon className="w-4 h-4" /> Analysis Complete
                      </>
                    ) : status === MigrationStatus.LOADING ? (
                      'Waiting for Azure…'
                    ) : analyzing ? (
                      'Cancel analysis'
                    ) : (
                      <>
                        Run Analysis <ArrowRightIcon className="w-4 h-4" />
                      </>
                    )}
                  </button>
                </div>
              )}
            </div>
          </div>

          {/* Workspace Content */}
          <div className="min-w-0 p-4 sm:p-6 flex-1">
            {exportError && <p role="alert" className="mb-4 text-sm text-red-800 dark:text-red-300">Export failed: {exportError}</p>}
            {status === MigrationStatus.LOADING && (
              <div role="status" className="space-y-2 text-sm text-neutral-700 dark:text-neutral-300">
                <p className="flex items-center gap-2 font-medium">
                  <LoaderIcon className="h-4 w-4 animate-spin" />
                  {!selectedSub ? 'Loading subscriptions…' : progress.vaultTotal === undefined
                    ? 'Loading subscription data…'
                    : `Key Vaults loaded: ${vaults.length} of ${progress.vaultTotal}`}
                </p>
                {selectedSub && (
                  <p>
                    {progress.roles === undefined ? 'Loading roles…' : `Roles loaded: ${progress.roles}`}
                    {' · '}
                    {progress.assignments === undefined ? 'Loading assignments…' : `Assignments loaded: ${progress.assignments}`}
                  </p>
                )}
              </div>
            )}
            {analyzing && activeVault && (
              <div className="mb-4 space-y-1 text-sm text-neutral-800 dark:text-neutral-200">
                <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
                  <p role="status" className="shrink-0 font-medium tabular-nums">
                    Analyzed {results.length} of {activeVault.accessPolicies.length} identities
                  </p>
                  {nextPolicy && (
                    <p className="truncate text-neutral-700 dark:text-neutral-300">
                      Next: {describeIdentity(nextPolicy, resolvedNames).displayName || nextPolicy.objectId}
                    </p>
                  )}
                </div>
                <progress
                  aria-label="Identities analyzed"
                  className="block h-2 w-full accent-brand-600 dark:accent-brand-300"
                  value={results.length}
                  max={activeVault.accessPolicies.length}
                />
                {latest && (
                  <p className="truncate text-neutral-700 dark:text-neutral-300">
                    {recommendation ? `${recommendation.confidence}% coverage` : 'Latest result'}
                    {' · '}{describeIdentity(latest.originalPolicy, resolvedNames).displayName || latest.originalPolicy.objectId}
                    {recommendation && ` · ${recommendation.roleName}`}
                  </p>
                )}
              </div>
            )}
            {activeVault && resolvingNames && (
              <p role="status" className="mb-4 text-sm text-neutral-700 dark:text-neutral-300">Resolving identity names with Microsoft Graph…</p>
            )}
            {status === MigrationStatus.ERROR && (
              <div role="alert" className="rounded border border-red-200 bg-red-50 p-4 text-sm text-red-800 dark:border-red-900 dark:bg-red-900/20 dark:text-red-300">
                <p className="font-semibold">{analysisError || azureError || 'Unable to complete the operation.'}</p>
                <p className="mt-2">{analysisError
                  ? 'Check the vault policies and roles, then run the analysis again.'
                  : 'Select another subscription or vault, or sign out and reconnect with a fresh token.'}</p>
              </div>
            )}
            {/* Empty State - No Vault Selected */}
            {status === MigrationStatus.IDLE && !selectedVault && (
              <div className="h-full flex flex-col items-center justify-center text-center text-neutral-700 dark:text-neutral-400">
                <div className="bg-neutral-100 dark:bg-neutral-700/50 p-6 rounded-full mb-4">
                  <ShieldCheckIcon className="w-12 h-12 text-neutral-400 dark:text-neutral-500" />
                </div>
                <p className="text-lg font-medium text-neutral-800 dark:text-neutral-300">
                  No Vault Selected
                </p>
                <p className="text-sm text-neutral-700 dark:text-neutral-400">
                  Please select a Subscription and Key Vault from the left panel.
                </p>
              </div>
            )}

            {/* Ready State - Vault Selected */}
            {status === MigrationStatus.IDLE && selectedVault && !canAnalyze && (
              <p role="status" className="text-sm text-neutral-700 dark:text-neutral-300">
                {selectedVault.enableRbacAuthorization
                  ? 'This vault already uses Azure RBAC. Azure ignores its legacy access policies, so there is nothing to migrate.'
                  : 'This vault has no access policies to migrate.'}
              </p>
            )}
            {status === MigrationStatus.IDLE && selectedVault && canAnalyze && (
              <div className="h-full flex flex-col items-center justify-center">
                <div className="w-full max-w-2xl text-center">
                  <h3 className="text-xl font-semibold text-neutral-900 dark:text-neutral-100 mb-2">
                    Ready to Analyze
                  </h3>
                  <p className="text-neutral-700 dark:text-neutral-400 mb-4">
                    This vault has{' '}
                    <strong className="text-neutral-900 dark:text-white">
                      {selectedVault.accessPolicies.length}
                    </strong>{' '}
                    legacy access policies defined.
                  </p>
                  {!offlineData && (
                    <p className="mb-2 text-sm text-neutral-700 dark:text-neutral-300">
                      {planFromScratch
                        ? 'Find a complete role combination without relying on existing assignments.'
                        : 'Keep existing assignments and recommend roles only for missing permissions.'}
                    </p>
                  )}
                  <p className="text-sm text-neutral-700 dark:text-neutral-400 mb-8">
                    We have loaded{' '}
                    <strong className="text-neutral-900 dark:text-neutral-200">
                      {availableRoles.length}
                    </strong>{' '}
                    RBAC roles from {offlineData ? 'the supplied JSON' : 'your subscription'}.
                  </p>

                  <div className="grid grid-cols-1 gap-3 mb-8 sm:grid-cols-3 sm:gap-4">
                    <div className="p-4 bg-neutral-50 dark:bg-neutral-900/50 border border-neutral-200 dark:border-neutral-700 rounded">
                      <div className="text-2xl font-light text-brand-600">
                        {selectedVault.accessPolicies.length}
                      </div>
                      <div className="text-xs font-semibold uppercase text-neutral-700 dark:text-neutral-400 tracking-wide mt-1">
                        Total Policies
                      </div>
                    </div>
                    <div className="p-4 bg-neutral-50 dark:bg-neutral-900/50 border border-neutral-200 dark:border-neutral-700 rounded">
                      <div className="text-2xl font-light text-neutral-800 dark:text-neutral-200">
                        {builtInRoleCount}
                      </div>
                      <div className="text-xs font-semibold uppercase text-neutral-700 dark:text-neutral-400 tracking-wide mt-1">
                        Built-in Roles
                      </div>
                    </div>
                    <div className="p-4 bg-neutral-50 dark:bg-neutral-900/50 border border-neutral-200 dark:border-neutral-700 rounded">
                      <div className="text-2xl font-light text-neutral-800 dark:text-neutral-200">
                        {customRoleCount}
                      </div>
                      <div className="text-xs font-semibold uppercase text-neutral-700 dark:text-neutral-400 tracking-wide mt-1">
                        Custom Roles
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {activeVault && results.length > 0 && (
              <AnalysisResults
                results={results}
                selectedRoles={selectedRoles}
                resolvedNames={resolvedNames}
                onSelectRole={selectRole}
                selection={analyzing ? undefined : { selected: selectedForExport, onChange: setSelectedForExport }}
              />
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
