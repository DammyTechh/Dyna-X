export type BackslabsPatientState = {
  hasConnectedPatients: boolean;
  hasSelectedPatient: boolean;
  disabledReason: string | null;
};

export function getBackslabsPatientState(patientCount: number, patientId: string): BackslabsPatientState {
  const hasConnectedPatients = patientCount > 0;
  const hasSelectedPatient = hasConnectedPatients && patientId.trim().length > 0;
  return {
    hasConnectedPatients,
    hasSelectedPatient,
    disabledReason: hasSelectedPatient
      ? null
      : hasConnectedPatients
        ? 'Select an active connected patient to enable generation.'
        : 'Generation is disabled because this account has no active connected patients.',
  };
}
