import assert from 'node:assert/strict';
import test from 'node:test';

import { getBackslabsPatientState } from '../src/lib/backslabsPatientState.ts';

test('zero connected patients explains why generation is disabled', () => {
  const state = getBackslabsPatientState(0, '');
  assert.equal(state.hasConnectedPatients, false);
  assert.equal(state.hasSelectedPatient, false);
  assert.match(state.disabledReason ?? '', /no active connected patients/i);
});

test('one connected patient can be selected', () => {
  const state = getBackslabsPatientState(1, 'patient-id');
  assert.equal(state.hasConnectedPatients, true);
  assert.equal(state.hasSelectedPatient, true);
  assert.equal(state.disabledReason, null);
});

test('a connected patient must still be selected', () => {
  const state = getBackslabsPatientState(1, '');
  assert.equal(state.hasSelectedPatient, false);
  assert.match(state.disabledReason ?? '', /select an active connected patient/i);
});
