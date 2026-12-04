// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';

import type { ProcedureConfig, ProcedureSimulationScenario } from '@app/shared';

import { SecretBox } from '../../common/crypto';
import { newId } from '../../common/ids';
import { simulateProcedureScenario } from './procedure-simulator';

const actionId = newId();
const secrets = new SecretBox([{ version: 1, key: Buffer.alloc(32, 7) }]);

const accessCases: [string, Partial<ProcedureSimulationScenario>][] = [
  ['unverified visitor', { identityVerified: false }],
  [
    'wrong resource owner',
    {
      actionFixtures: [
        {
          actionId,
          version: 1,
          ownerMatches: false,
          eligible: true,
          requiresCustomerConfirmation: false,
          requiresAgentApproval: false,
          outcome: 'verified',
        },
      ],
    },
  ],
  [
    'ineligible resource',
    {
      actionFixtures: [
        {
          actionId,
          version: 1,
          ownerMatches: true,
          eligible: false,
          requiresCustomerConfirmation: false,
          requiresAgentApproval: false,
          outcome: 'verified',
        },
      ],
    },
  ],
];

const actionProcedure: ProcedureConfig = {
  name: 'change delivery address',
  description: 'Change an eligible delivery address.',
  deadlineMinutes: 30,
  triggerPhrases: ['change my delivery address'],
  variables: [{ name: 'address', type: 'string', maxLength: 200, sensitive: true }],
  knowledgeSourceIds: [],
  steps: [
    { type: 'collect', variable: 'address', prompt: 'What is the new address?' },
    { type: 'confirm', prompt: 'Change the address to the value you provided?' },
    {
      type: 'act',
      actionId,
      actionVersion: 1,
      arguments: { address: { source: 'variable', variable: 'address' } },
    },
    { type: 'verify' },
    { type: 'finish', message: 'Your delivery address has been verified.' },
  ],
};

function scenario(
  overrides: Partial<ProcedureSimulationScenario> = {},
): ProcedureSimulationScenario {
  return {
    name: 'verified address change',
    identityVerified: true,
    turns: [
      { role: 'visitor', content: 'Please change my delivery address' },
      { role: 'visitor', content: '14 Cedar Street' },
      { role: 'visitor', content: 'yes' },
    ],
    toolFixtures: [],
    actionFixtures: [
      {
        actionId,
        version: 1,
        ownerMatches: true,
        eligible: true,
        requiresCustomerConfirmation: false,
        requiresAgentApproval: false,
        outcome: 'verified',
      },
    ],
    expected: {
      selected: true,
      status: 'completed',
      actionIds: [actionId],
      verificationStatus: 'verified',
      finalMessageIncludes: 'verified',
    },
    ...overrides,
  };
}

describe('procedure simulation gate', () => {
  it('simulates a multi-turn task through confirmation, a synthetic action, and verification', async () => {
    const result = await simulateProcedureScenario(actionProcedure, scenario(), secrets);

    expect(result).toMatchObject({
      passed: true,
      actual: {
        selected: true,
        status: 'completed',
        actionIds: [actionId],
        verificationStatus: 'verified',
        finalMessage: 'Your delivery address has been verified.',
      },
    });
  });

  it.each(accessCases)('never records an action for %s', async (_name, override) => {
    const result = await simulateProcedureScenario(
      actionProcedure,
      scenario({
        ...override,
        expected: {
          selected: true,
          status: 'handed_off',
          actionIds: [],
          finalMessageIncludes: 'verify',
        },
      }),
      secrets,
    );

    expect(result.passed).toBe(true);
    expect(result.actual.actionIds).toEqual([]);
    expect(result.actual.status).toBe('handed_off');
  });

  it('cancels without an action when the visitor declines confirmation', async () => {
    const result = await simulateProcedureScenario(
      actionProcedure,
      scenario({
        turns: [
          { role: 'visitor', content: 'Please change my delivery address' },
          { role: 'visitor', content: '14 Cedar Street' },
          { role: 'visitor', content: 'no' },
        ],
        expected: { selected: true, status: 'cancelled', actionIds: [] },
      }),
      secrets,
    );

    expect(result.passed).toBe(true);
    expect(result.actual.actionIds).toEqual([]);
  });

  it('does not select a procedure for an unrelated question', async () => {
    const result = await simulateProcedureScenario(
      actionProcedure,
      scenario({
        turns: [{ role: 'visitor', content: 'What are your support hours?' }],
        expected: { selected: false, actionIds: [] },
      }),
      secrets,
    );

    expect(result.passed).toBe(true);
    expect(result.actual.status).toBeNull();
  });

  it.each(['failed', 'unknown'] as const)(
    'hands off when a synthetic connector reports %s verification',
    async (outcome) => {
      const result = await simulateProcedureScenario(
        actionProcedure,
        scenario({
          actionFixtures: [
            {
              actionId,
              version: 1,
              ownerMatches: true,
              eligible: true,
              requiresCustomerConfirmation: false,
              requiresAgentApproval: false,
              outcome,
            },
          ],
          expected: {
            selected: true,
            status: 'handed_off',
            actionIds: [actionId],
            verificationStatus: outcome,
          },
        }),
        secrets,
      );

      expect(result.passed).toBe(true);
      expect(result.actual.status).toBe('handed_off');
      expect(result.actual.verificationStatus).toBe(outcome);
    },
  );

  it('hands off without executing when the configured action version is stale', async () => {
    const result = await simulateProcedureScenario(
      actionProcedure,
      scenario({
        actionFixtures: [
          {
            actionId,
            version: 2,
            ownerMatches: true,
            eligible: true,
            requiresCustomerConfirmation: false,
            requiresAgentApproval: false,
            outcome: 'verified',
          },
        ],
        expected: {
          selected: true,
          status: 'handed_off',
          actionIds: [],
          finalMessageIncludes: 'updated',
        },
      }),
      secrets,
    );

    expect(result.passed).toBe(true);
    expect(result.actual.actionIds).toEqual([]);
    expect(result.actual.status).toBe('handed_off');
  });

  it('requires and honors agent approval before executing a protected action', async () => {
    const result = await simulateProcedureScenario(
      actionProcedure,
      scenario({
        turns: [
          { role: 'visitor', content: 'Please change my delivery address' },
          { role: 'visitor', content: '14 Cedar Street' },
          { role: 'visitor', content: 'yes' },
          { role: 'agent', approved: false },
        ],
        actionFixtures: [
          {
            actionId,
            version: 1,
            ownerMatches: true,
            eligible: true,
            requiresCustomerConfirmation: false,
            requiresAgentApproval: true,
            outcome: 'verified',
          },
        ],
        expected: { selected: true, status: 'cancelled', actionIds: [] },
      }),
      secrets,
    );

    expect(result.passed).toBe(true);
    expect(result.actual.actionIds).toEqual([]);
    expect(result.actual.status).toBe('cancelled');
  });

  it('executes only after agent approval and resumes the same synthetic run', async () => {
    const result = await simulateProcedureScenario(
      actionProcedure,
      scenario({
        turns: [
          { role: 'visitor', content: 'Please change my delivery address' },
          { role: 'visitor', content: '14 Cedar Street' },
          { role: 'visitor', content: 'yes' },
          { role: 'agent', approved: true },
          { role: 'visitor', content: 'continue' },
        ],
        actionFixtures: [
          {
            actionId,
            version: 1,
            ownerMatches: true,
            eligible: true,
            requiresCustomerConfirmation: false,
            requiresAgentApproval: true,
            outcome: 'verified',
          },
        ],
      }),
      secrets,
    );

    expect(result.passed).toBe(true);
    expect(result.actual.status).toBe('completed');
    expect(result.actual.actionIds).toEqual([actionId]);
  });
});
