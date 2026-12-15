import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import type { AnalysisMessage } from '../analysis.worker';
import type { AnalysisRequest } from '../../../core/analysis/engine';
import { makePolicy, makeRole, ACTIONS } from '../../../testing/factories';
import { Checkbox } from '../../primitives/Checkbox';
import { CopyableCommand } from '../../primitives/CopyableCommand';
import { parseOfflineVaults } from '../../screens/OfflineInputPage';

it('rejects conflicting offline targets and only uses a synthetic scope for untargeted policies', () => {
  const id = '/subscriptions/11111111-1111-1111-1111-111111111111/resourceGroups/rg/providers/Microsoft.KeyVault/vaults/test';
  const policy = makePolicy({ secrets: ['Get'] });
  const vault = { id, name: 'test', location: 'west', properties: { accessPolicies: [policy] } };
  expect(() => parseOfflineVaults(vault, `${id}2`)).toThrow(/conflicts/);
  expect(() => parseOfflineVaults({ ...vault, name: 'other' }, '')).toThrow(/does not match/);
  expect(parseOfflineVaults([policy], '')[0].syntheticScope).toBe(true);
  expect(parseOfflineVaults(policy, id)[0]).toMatchObject({ name: 'test', id, syntheticScope: false });
});

it('streams a valid policy before a failing one and never signals success on partial data', async () => {
  const messages: AnalysisMessage[] = [];
  const worker = {
    postMessage: (message: AnalysisMessage) => messages.push(message),
    onmessage: (_event: { data: AnalysisRequest }) => {},
  };
  vi.stubGlobal('self', worker);
  try {
    await import('../analysis.worker');
    const policy = makePolicy({ secrets: ['Get'] });
    const roles = [makeRole('Get', [ACTIONS.SECRET_GET])];
    const accessPolicies = [policy, makePolicy({ secrets: ['constructor'] }, { objectId: 'other' })];
    worker.onmessage({ data: {
      vault: { id: '/vaults/v', name: 'v', location: 'test', sku: 'Standard', accessPolicies },
      roles, includeCustomRoles: true,
    } });
    expect(messages).toMatchObject([
      { result: { originalPolicy: policy, recommendations: [{ confidence: 100 }] } },
      { error: expect.stringMatching(/Unsupported permission/) },
    ]);
    messages.length = 0;
    worker.onmessage({ data: { policy, roles } });
    expect(messages).toMatchObject([{ result: { originalPolicy: policy } }, { done: true }]);
  } finally {
    vi.unstubAllGlobals();
  }
});

it('names selection controls and makes copy commands native buttons', () => {
  expect(renderToStaticMarkup(createElement(Checkbox, { label: 'Select Alice', checked: false, onChange() {} })))
    .toContain('aria-label="Select Alice"');
  expect(renderToStaticMarkup(createElement(CopyableCommand, { command: 'az login', commandId: 'login' })))
    .toMatch(/^<button type="button" aria-label="Copy command: az login"/);
});
