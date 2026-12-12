import type { ProtocolId, WalkingProtocol } from '../src/types/kneesense.ts';

export const PATIENT_REPORT_DISCLAIMER =
  'This report presents wearable movement measurements and comparisons with available reference ranges. It is not a medical diagnosis. Discuss your results with a qualified doctor or physiotherapist.';

export const COMPARISON_NOTICE =
  'This comparison displays measurements from two assessments using the same protocol. A numerical difference between dates is not automatically interpreted as clinical improvement or decline. Review changes with a qualified doctor or physiotherapist.';

export interface MeasurementDefinition {
  key: string;
  name: string;
  unit: string;
  category: 'kinematics' | 'spatiotemporal' | 'fsr';
  decimals: number;
}

export const MEASUREMENT_DICTIONARY: Record<string, MeasurementDefinition> = {
  whole_stride_knee_rom: {
    key: 'whole_stride_knee_rom',
    name: 'Whole-Stride Knee Range of Motion',
    unit: 'degrees',
    category: 'kinematics',
    decimals: 1,
  },
  late_stance_min_knee_flexion: {
    key: 'late_stance_min_knee_flexion',
    name: 'Late-Stance Minimum Knee Flexion',
    unit: 'degrees',
    category: 'kinematics',
    decimals: 1,
  },
  comfortable_10m_walking_speed: {
    key: 'comfortable_10m_walking_speed',
    name: 'Comfortable 10 m Walking Speed',
    unit: 'm/s',
    category: 'spatiotemporal',
    decimals: 2,
  },
  fast_10m_walking_speed: {
    key: 'fast_10m_walking_speed',
    name: 'Fast 10 m Walking Speed',
    unit: 'm/s',
    category: 'spatiotemporal',
    decimals: 2,
  },
  stride_time: {
    key: 'stride_time',
    name: 'Stride Time',
    unit: 's',
    category: 'spatiotemporal',
    decimals: 2,
  },
  stance_time: {
    key: 'stance_time',
    name: 'Stance Time',
    unit: 's',
    category: 'spatiotemporal',
    decimals: 2,
  },
  swing_time: {
    key: 'swing_time',
    name: 'Swing Time',
    unit: 's',
    category: 'spatiotemporal',
    decimals: 2,
  },
  cadence: {
    key: 'cadence',
    name: 'Cadence',
    unit: 'steps/min',
    category: 'spatiotemporal',
    decimals: 1,
  },
  fsr_medial_heel_load: {
    key: 'fsr_medial_heel_load',
    name: 'Medial Heel Load Share',
    unit: '%',
    category: 'fsr',
    decimals: 1,
  },
  fsr_lateral_heel_load: {
    key: 'fsr_lateral_heel_load',
    name: 'Lateral Heel Load Share',
    unit: '%',
    category: 'fsr',
    decimals: 1,
  },
  fsr_medial_forefoot_load: {
    key: 'fsr_medial_forefoot_load',
    name: 'Medial Forefoot Load Share',
    unit: '%',
    category: 'fsr',
    decimals: 1,
  },
  fsr_lateral_forefoot_load: {
    key: 'fsr_lateral_forefoot_load',
    name: 'Lateral Forefoot Load Share',
    unit: '%',
    category: 'fsr',
    decimals: 1,
  },
};

export const WALKING_PROTOCOLS: WalkingProtocol[] = [
  {
    id: 'comfortable_10m_walk',
    title: 'Comfortable 10 m Walk',
    shortTitle: 'Comfortable Walk',
    shortInstruction: 'Walk 10 meters at your natural, everyday pace.',
    preparationInstruction: 'Stand comfortably behind the start line and walk smoothly at your everyday pace.',
    livePrompts: [
      'Please walk comfortably.',
      'Keep moving at your natural, steady pace.',
      'Keep following the assessment instructions.',
    ],
    targetDurationSec: 9,
    minValidDurationSec: 4,
    minValidStrides: 2,
    walkwayDistanceM: 10,
    supportedMeasurements: [
      'whole_stride_knee_rom',
      'late_stance_min_knee_flexion',
      'comfortable_10m_walking_speed',
      'stride_time',
      'stance_time',
      'swing_time',
      'cadence',
      'fsr_medial_heel_load',
      'fsr_lateral_heel_load',
      'fsr_medial_forefoot_load',
      'fsr_lateral_forefoot_load',
    ],
  },
  {
    id: 'fast_10m_walk',
    title: 'Fast-Paced 10 m Walk',
    shortTitle: 'Fast Walk',
    shortInstruction: 'Walk 10 meters briskly at your fastest safe pace.',
    preparationInstruction: 'Stand behind the start line and walk briskly without running, keeping safe balance.',
    livePrompts: [
      'Walk briskly at your safest fast pace.',
      'Keep your steps steady and controlled.',
      'Keep following the assessment instructions.',
    ],
    targetDurationSec: 7,
    minValidDurationSec: 3.5,
    minValidStrides: 2,
    walkwayDistanceM: 10,
    supportedMeasurements: [
      'whole_stride_knee_rom',
      'late_stance_min_knee_flexion',
      'fast_10m_walking_speed',
      'stride_time',
      'stance_time',
      'swing_time',
      'cadence',
      'fsr_medial_heel_load',
      'fsr_lateral_heel_load',
      'fsr_medial_forefoot_load',
      'fsr_lateral_forefoot_load',
    ],
  },
  {
    id: 'timed_up_and_go',
    title: 'Timed Up & Go (TUG)',
    shortTitle: 'Timed Up & Go',
    shortInstruction: 'Stand from a chair, walk 3 meters, turn, and sit back down.',
    preparationInstruction: 'Start seated with your back supported. Stand up smoothly, walk to the marker, turn, and return.',
    livePrompts: [
      'Stand up smoothly and walk forward comfortably.',
      'Turn steadily at the marker and walk back.',
      'Keep following the assessment instructions.',
    ],
    targetDurationSec: 11,
    minValidDurationSec: 4,
    minValidStrides: 2,
    walkwayDistanceM: null,
    supportedMeasurements: [
      'whole_stride_knee_rom',
      'stride_time',
      'stance_time',
      'swing_time',
      'cadence',
      'fsr_medial_heel_load',
      'fsr_lateral_heel_load',
      'fsr_medial_forefoot_load',
      'fsr_lateral_forefoot_load',
    ],
  },
  {
    id: 'stair_ascent_descent',
    title: 'Stair Ascent & Descent',
    shortTitle: 'Stair Walk',
    shortInstruction: 'Step calmly up and down the stairs using the handrail if needed.',
    preparationInstruction: 'Stand at the base of the steps and climb at a calm, comfortable rhythm using the handrail as needed.',
    livePrompts: [
      'Step calmly and steadily on each stair.',
      'Use the handrail for comfort whenever needed.',
      'Keep following the assessment instructions.',
    ],
    targetDurationSec: 10,
    minValidDurationSec: 4,
    minValidStrides: 2,
    walkwayDistanceM: null,
    supportedMeasurements: [
      'whole_stride_knee_rom',
      'stride_time',
      'stance_time',
      'swing_time',
      'cadence',
      'fsr_medial_heel_load',
      'fsr_lateral_heel_load',
      'fsr_medial_forefoot_load',
      'fsr_lateral_forefoot_load',
    ],
  },
];

export function getProtocolById(id: string): WalkingProtocol | undefined {
  return WALKING_PROTOCOLS.find((p) => p.id === id);
}

export function isValidProtocolId(id: string): id is ProtocolId {
  return WALKING_PROTOCOLS.some((p) => p.id === id);
}
