// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import {
  improvementGroupsQuerySchema,
  improvementGroupMoveSchema,
  improvementSuggestionLinkSchema,
} from './improvements.js';

describe('improvement report schemas', () => {
  it('accepts a valid range through 90 days and rejects invalid, reversed, or oversized ranges', () => {
    expect(
      improvementGroupsQuerySchema.safeParse({ from: '2026-01-01', to: '2026-03-31' }).success,
    ).toBe(true);
    expect(
      improvementGroupsQuerySchema.safeParse({ from: '2026-01-01', to: '2026-04-01' }).success,
    ).toBe(false);
    expect(
      improvementGroupsQuerySchema.safeParse({ from: '2026-02-30', to: '2026-03-01' }).success,
    ).toBe(false);
    expect(
      improvementGroupsQuerySchema.safeParse({ from: '2026-03-02', to: '2026-03-01' }).success,
    ).toBe(false);
  });

  it('requires exactly one target when correcting a group assignment', () => {
    const source = {
      sourceType: 'message',
      sourceId: '00000000-0000-4000-8000-000000000001',
    };
    expect(
      improvementGroupMoveSchema.safeParse({
        ...source,
        targetGroupId: '00000000-0000-4000-8000-000000000002',
      }).success,
    ).toBe(true);
    expect(
      improvementGroupMoveSchema.safeParse({ ...source, newGroupLabel: 'Order status' }).success,
    ).toBe(true);
    expect(improvementGroupMoveSchema.safeParse(source).success).toBe(false);
    expect(
      improvementGroupMoveSchema.safeParse({
        ...source,
        targetGroupId: '00000000-0000-4000-8000-000000000002',
        newGroupLabel: 'Order status',
      }).success,
    ).toBe(false);
  });

  it('requires a published version for procedure links only', () => {
    const resourceId = '00000000-0000-4000-8000-000000000001';
    expect(
      improvementSuggestionLinkSchema.safeParse({
        resourceType: 'procedure_version',
        resourceId,
        resourceVersion: 2,
      }).success,
    ).toBe(true);
    expect(
      improvementSuggestionLinkSchema.safeParse({ resourceType: 'procedure_version', resourceId })
        .success,
    ).toBe(false);
    expect(
      improvementSuggestionLinkSchema.safeParse({
        resourceType: 'eval_case',
        resourceId,
        resourceVersion: 2,
      }).success,
    ).toBe(false);
  });
});
