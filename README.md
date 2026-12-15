# Azure Key Vault RBAC Migrator

A browser‑only tool that helps you migrate Azure Key Vault access policies to modern RBAC role mappings. The app runs entirely in the client, keeps tokens in memory only, and provides visual analysis of permissions.

## Overview

- **Token‑based authentication** – Paste Azure CLI tokens (Management and optional Graph) directly.
- **Manual / Interactive mode** – Hand‑pick Key Vault permissions and get live role suggestions, fully offline. See [Manual / Interactive Mode](#manual--interactive-mode).
- **Multi‑strategy analysis** – Three weighted strategies, each solved exactly:
  - **Minimize Excess** – Strict, avoids unnecessary permissions.
  - **Balanced** – Good trade‑off between coverage and security.
  - **Max Coverage** – Prioritises full permission coverage.
- **Export results** – Download analysis as CSV, JSON, PowerShell script, or a
  self‑contained interactive HTML report you can share with a colleague (no server
  or install needed – just open the file in a browser).
- **Dark / Light mode** – Tailwind‑based theming with enhanced contrast for readability.

## Prerequisites

- [Azure CLI](https://learn.microsoft.com/cli/azure/install-azure-cli) installed.
- Access to Azure subscriptions with Key Vaults.
- (Optional) Graph permissions to resolve identity names.

## Setup

```bash
# Clone the repo
git clone git@github.com:Krzykoz/Azure-RBAC-Migration-Tool.git
cd Azure-RBAC-Migration-Tool

# Install dependencies from the lockfile
npm ci

# Run development server
npm run dev
```

The app will be available at `http://localhost:3000` (configured in `vite.config.ts`).
The dev server listens on localhost only; run `npm run dev -- --host` to reach it
from another device.

## Build for Production

```bash
npm run build
```

The production bundle is emitted to the `dist` folder, which is already ignored via `.gitignore`.

## Usage

1. **Generate tokens**:
   ```bash
   # Management token (required)
   az account get-access-token --resource https://management.azure.com -o tsv --query accessToken

   # Graph token (optional, for name resolution)
   az account get-access-token --resource https://graph.microsoft.com -o tsv --query accessToken
   ```
2. Open the app, paste the Management token (and optionally the Graph token), and click **Connect**.
3. Select a subscription and a Key Vault, then click **Run Analysis**.
   Vaults appear as Azure returns their details. Analysis starts only after all
   required data loads. A browser worker calculates recommendations in the
   background, so you can review each identity and switch strategies as results
   arrive. **Cancel analysis** discards partial results. Export becomes available
   once all policies have been analyzed. Optional Graph lookups run in parallel.
   If the browser cannot start the worker, the page runs the same analysis locally,
   yielding between policies. Manual Mode uses the same fallback.
4. By default, online analysis recommends only **additional** roles for gaps.
   Check **Plan from scratch** to optimize the full policy instead, even if an
   existing role already covers it. Current assignments remain visible for
   comparison but do not affect scores. Offline analysis always starts from scratch.
   Changing either planning option clears the results; click **Run Analysis** again.
5. Check the selection count before using **Export**. Unknown identities are not
   selected by default. After you edit the selection, later name lookups do not change it. Choose
   **HTML** to produce a single shareable file that mirrors the analysis view –
   identities, object IDs, App IDs, suggested roles per strategy, confidence, and
   covered/missing/excess permissions – with a built‑in light/dark toggle.

### Migration safeguards

- Vaults marked `enableRbacAuthorization: true` already use RBAC. Azure ignores their
  legacy policies, so the app does not generate a migration plan for them.
- Default online analysis counts direct, unconditional assignments at the vault or its
  ancestors before recommending additional roles. Coverage includes those grants;
  excess counts **new** Key Vault data actions only. Existing custom roles still
  count when custom recommendations are disabled. JSON includes `existingCoverage`.
- Conditional grants are not assumed to apply. A relevant conditional assignment
  requires manual review; the generated script skips that identity. If the script
  encounters only conditional assignments for a proposed role at runtime, it stops.
- Compound identities (`objectId` plus `applicationId`) need manual review: an RBAC
  assignment cannot preserve the application restriction. PowerShell export skips
  them, while reports retain their details and a warning.
- By default PowerShell export also skips identities already covered by loaded
  direct assignments. **Plan from scratch** exports the full proposed combination
  and checks for duplicates at runtime. Neither mode removes existing assignments;
  review obsolete grants separately. The script selects the target subscription and stops on
  errors; it does not switch the vault's authorization model. It is safe to re-run
  after a partial failure: assignments already effective at the vault are skipped.
- Existing coverage is not a complete effective-access assessment. Group membership,
  management-group inheritance, deny assignments, and conditional access are not
  evaluated. Verify effective access before changing a production vault.
- Unmapped permissions and required Azure data-fetch failures stop analysis rather
  than being interpreted as missing or fully covered data.
- In Offline Mode, prefer full `az keyvault show` JSON and the output of
  `az role definition list --scope <vault-resource-id>`. Offline analysis does
  not load existing assignments. Full vault JSON supplies its target resource ID
  and authorization model. A conflicting target ID is rejected. For policy-only
  JSON, optionally enter the real **Target vault resource ID** before analysis.
  Without a real target, analysis and data reports work, but PowerShell export is
  blocked. Resource ID validation checks syntax, not whether the vault exists.
  Without a target the app cannot check role scopes. With a target, roles with
  explicit scopes must match the vault or an ancestor; offline data cannot
  establish management-group ancestry.

## Manual / Interactive Mode

Manual Mode lets you pick Key Vault permissions by hand and see matching RBAC
roles suggested **live** — no vault, subscription, or even an internet
connection required. Open it from the **Manual Mode** button on the login
screen.

1. **Pick a role source** (segmented control at the top):
   - **Built‑in (offline)** – Uses the bundled Azure Key Vault built‑in roles.
     This is the default and works with zero input. See
     [Updating Built‑in Roles](#updating-built-in-roles).
   - **Paste JSON** – Paste role definitions (e.g. `az role definition list`
     output, an ARM `{ "value": [...] }` response, or a single role object).
   - **Live token** – Paste a Management token, load subscriptions, and fetch
     role definitions directly from a subscription.
2. **Select permissions** – Tick the legacy Key Vault permissions you need
   across Keys, Secrets, Certificates, and Storage. The category checkbox
   selects/clears every permission in that category.
3. **Read the suggestions** – Role recommendations recompute automatically as
   you change the selection. Each suggestion shows:
   - **Coverage** – How much of your selection the role satisfies.
   - **Excess** – Extra Key Vault data actions the role grants beyond your
     selection (measured against known Key Vault data actions). Always review
     this — a high‑coverage role may grant more than you asked for.
   - **Missing** – Selected permissions the role does **not** cover.

   The best match (highest coverage, then least excess) is flagged
   **Recommended**.

## Updating Built‑in Roles

The offline built‑in roles are **data, not code**. They live in
`src/assets/builtInKeyVaultRoles.json` so they can be refreshed whenever Azure
adds or changes Key Vault roles, without touching application code.

To regenerate the file from live Azure metadata:

```bash
az login            # once, if not already authenticated
npm run update-roles
```

This runs `scripts/update-builtin-roles.mjs`, which calls
`az role definition list`, keeps only built-in roles that expose a Key Vault
data action, strips volatile fields, and rewrites the JSON in the shape the app
parses. The script aborts (without overwriting the bundled file) if no Key Vault
roles are returned. The JSON carries `_source` and `_generated` metadata
recording how and when it was produced.

## Architecture

The codebase is split into three layers: a framework‑agnostic **core** (domain
types, analysis engine, exporters), a thin **azure** API layer (fetch + response
parsing), and the React **ui/app** layer on top.

The HTML report is rendered from the same React components as the live analysis
view (`renderToStaticMarkup`, loaded only when exporting), with the app's CSS
inlined and a small script for strategy tabs, totals and the theme toggle.

## How It Works

1. **Data fetching** – Retrieves subscriptions, vaults, role definitions, and access policies via Azure ARM APIs.
2. **Mapping** – Loads `accessPolicyRbacMapping.csv` (identical to Microsoft's
   [access policy to RBAC comparison tool](https://github.com/Azure/KeyVault-AccessPolicyToRBAC-CompareTool)
   mapping) to map legacy permissions to RBAC data actions. `all` expands to every
   permission in its category except the privileged Purge and Release. The
   [RBAC-only certificate release action](https://learn.microsoft.com/azure/role-based-access-control/permissions/security#microsoftkeyvault)
   is also counted when a wildcard grants more than the policy requests.
3. **Analysis** – Each strategy scores a role set as covered × coverage weight −
   excess × excess weight − extra roles × role weight and returns the best-scoring
   set, found with an exact branch-and-bound search over the roles that cover
   something (duplicates and roles dominated by another are dropped first). Max
   Coverage maximizes coverage before score. Search time grows exponentially with
   the number of non-dominated roles in the worst case; in testing, 1,000 policies
   took about 0.2 s against the built-in roles and about 1 s with 20 extra custom roles.
4. **Scoring** – Confidence reflects how much of the policy a role set covers; excess permissions are reported separately so you can review over-grants.
5. **Presentation** – Visual breakdowns with charts, tooltips, and export options.

## Security

- Tokens are kept **in memory only**, not persisted to browser storage.
- Production builds ship a Content-Security-Policy that allows scripts and styles
  only from the app's own origin and network requests only to Azure Resource
  Manager and Microsoft Graph.
- Online mode sends the Management token to Azure Resource Manager and the optional
  Graph token to Microsoft Graph. Identity lookups send the requested identifiers
  to Graph. There is no application backend or telemetry endpoint.
- Analysis and export generation run locally. Offline inputs and bundled-role
  manual analysis do not make Azure requests.

## Troubleshooting

- **Token errors** – Ensure you use the correct token command for each field.
- **Expired tokens** – Tokens expire after ~1 hour; generate a new one.
- **GUIDs instead of names** – Provide the optional Graph token.
- **Build issues** – Use Node.js 24 as in CI and run `npm ci` without deleting `package-lock.json`.

## Technologies

- **React 19**
- **TypeScript**
- **Vite**
- **Tailwind CSS**

## License

MIT

## Contributing

Contributions are welcome! Open an issue or submit a pull request.
